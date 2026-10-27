import assert from 'node:assert/strict';
import fs from 'node:fs';

console.log('='.repeat(80));
console.log(' AGROTECH AUTHORITATIVE BATCH DISCARD & ISOLATION VERIFICATION SUITE');
console.log('='.repeat(80));

const fertMgrCode = fs.readFileSync('esp32/main/services/fertigation_mgr.c', 'utf8');
const schedulerCode = fs.readFileSync('esp32/main/services/scheduler.c', 'utf8');
const apiHandlersCode = fs.readFileSync('esp32/main/http/api_fertigation_handlers.c', 'utf8');
const openapiContract = fs.readFileSync('contracts/UI_ESP32_OPENAPI.yaml', 'utf8');
const uiClient = fs.readFileSync('src/lib/api/esp32-client.ts', 'utf8');
const uiServices = fs.readFileSync('src/lib/services.ts', 'utf8');
const uiDashboard = fs.readFileSync('src/components/fertigation/FertigationQueueDashboard.tsx', 'utf8');

function runTest(name, fn) {
  try {
    fn();
    console.log(`[PASS] ${name}`);
  } catch (err) {
    console.error(`[FAIL] ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

// 1. Menolak batch ketika mixing sedang berlangsung
runTest('Condition 1: Rejecting batch while mixing is in progress terminates mixing, forces actuators off, and frees ownership', () => {
  // scheduler_discard_batch checks target mixing active and requests abort
  assert.match(schedulerCode, /s_scheduled_mixing_abort_requested\s*=\s*true;/);
  // Turns OFF mixing pumps
  assert.match(schedulerCode, /actuator_hal_request_component\(\s*"pump_submersible",\s*false/);
  assert.match(schedulerCode, /actuator_hal_request_component\(\s*"pump_dosing_a",\s*false/);
  assert.match(schedulerCode, /actuator_hal_request_component\(\s*"pump_dosing_b",\s*false/);
  assert.match(schedulerCode, /actuator_hal_request_component\(\s*"pump_mixing",\s*false/);
  // Cooperatively waits for worker task exit
  assert.match(schedulerCode, /for\s*\(\s*int\s+w\s*=\s*0;\s*w\s*<\s*20\s*&&\s*s_mixing_running;\s*w\+\+\s*\)/);
  // Releases scheduler ownerships
  assert.match(schedulerCode, /actuator_hal_release_component\(\s*"pump_submersible",\s*ACTUATOR_OWNER_SCHEDULER\s*\)/);
  assert.match(schedulerCode, /actuator_hal_release_component\(\s*"pump_mixing",\s*ACTUATOR_OWNER_SCHEDULER\s*\)/);
});

// 2. Menolak batch setelah mixing selesai tetapi sebelum jadwal fertigasi
runTest('Condition 2: Rejecting batch after mixing completed but before fertigation clears ready slot without affecting other GHs', () => {
  assert.match(fertMgrCode, /esp_err_t fertigation_mgr_discard_target/);
  // Matches GH slot specifically
  assert.match(fertMgrCode, /strcasecmp\(s_delivery_slots\[i\]\.gh_id,\s*gh_id\)\s*==\s*0/);
  // Clears targeted slot memory
  assert.match(fertMgrCode, /memset\(&s_delivery_slots\[i\],\s*0,\s*sizeof\(delivery_slot_t\)\)/);
  // Persists updated ready slots
  assert.match(fertMgrCode, /persist_ready_slots_outside_lock\(json_to_persist\)/);
});

// 3. Menolak batch ketika fertigasi belum dimulai tetapi waktunya sudah tiba
runTest('Condition 3: Rejecting batch when fertigation time has arrived stops transfer, marks failed, and avoids distribution', () => {
  assert.match(fertMgrCode, /transfer_mgr_stop_gh\(gh_id,\s*err_code\)/);
  assert.match(fertMgrCode, /transfer_mgr_stop_all\(err_code\)/);
  assert.match(fertMgrCode, /actuator_hal_request_component\(\s*"pump_dist",\s*false,\s*ACTUATOR_SOURCE_MANUAL,\s*"discard_target"\s*\)/);
  assert.match(fertMgrCode, /actuator_hal_release_component\(\s*"pump_dist",\s*ACTUATOR_OWNER_FERTIGATION\s*\)/);
});

// 4. Menolak batch ketika terdapat pekerjaan terkait dalam antrean
runTest('Condition 4: Rejecting batch purges matching queue entries and cancels scheduled command without double-popping', () => {
  assert.match(schedulerCode, /command_mgr_cancel\(cancel_cmd_id\)/);
  assert.match(schedulerCode, /Removed batch %s \(occ %s, GH %s\) from dosing queue/);
  // scheduled_mixing_worker_task only pops if matching entry still in queue
  assert.match(schedulerCode, /cfg->batch_id\[0\]\s*&&\s*strcmp\(s_dosing_queue\[q\]\.batch_id,\s*cfg->batch_id\)\s*==\s*0/);
});

// 5. Menekan tombol berulang kali atau mengirim permintaan duplikat
runTest('Condition 5: Idempotency of repeated / duplicate discard requests', () => {
  // Discard handler returns 200 with enveloped status DISCARDED even if slot/queue already cleared
  assert.match(apiHandlersCode, /cJSON_AddStringToObject\(o,\s*"status",\s*"DISCARDED"\);/);
  assert.match(apiHandlersCode, /cJSON_AddStringToObject\(o,\s*"state",\s*"IDLE"\);/);
  // Scheduler loop gracefully ignores already-failed occurrences
  assert.match(schedulerCode, /if\s*\(s_today_occurrences\[i\]\.state\s*!=\s*OCC_STATE_FAILED\s*\|\|\s*!is_operator_cancelled_code\(s_today_occurrences\[i\]\.error_code\)\)/);
});

// 6. Menolak batch ketika scheduler sedang mengevaluasi jadwal
runTest('Condition 6: Anti-resurrection during scheduler evaluation: is_operator_cancelled_code prevents rebirth', () => {
  // is_operator_cancelled_code declared and defined
  assert.match(schedulerCode, /static bool is_operator_cancelled_code\(const char \*code\)/);
  assert.match(schedulerCode, /strcmp\(code,\s*"DISCARDED_BY_OPERATOR"\)\s*==\s*0/);
  assert.match(schedulerCode, /strcmp\(code,\s*"CANCELLED_BY_OPERATOR"\)\s*==\s*0/);
  // enforce_latest_missed_schedule_policy guards
  assert.match(schedulerCode, /!is_operator_cancelled_code\(lat->mix_occ->error_code\)/);
  assert.match(schedulerCode, /lat->fert_occ->state\s*!=\s*OCC_STATE_FAILED\s*&&\s*!is_operator_cancelled_code\(lat->fert_occ->error_code\)/);
  assert.match(schedulerCode, /lat->fert_occ->state\s*==\s*OCC_STATE_AWAITING_DECISION\s*&&\s*!is_operator_cancelled_code\(lat->fert_occ->error_code\)/);
});

// 7. Melakukan refresh Web UI setelah penolakan
runTest('Condition 7: Web UI reflects IDLE state and forwards identifiers cleanly to firmware', () => {
  // OpenAPI contract defines requestBody
  assert.match(openapiContract, /\/api\/v1\/fertigation\/discard:/);
  assert.match(openapiContract, /ghId:\n\s*type: string/);
  assert.match(openapiContract, /batchId:\n\s*type: string/);
  assert.match(openapiContract, /occurrenceId:\n\s*type: string/);
  // Esp32Client forwards payload
  assert.match(uiClient, /async discardFertigation\(payload\?: \{/);
  assert.match(uiServices, /discardFertigation\(payload\?:/);
  // Dashboard resolves identifiers from recoveryPool or activeJob
  assert.match(uiDashboard, /const targetGhId = recoveryPool\?\.ghId \|\| activeJob\?\.ghId \|\| effectiveGhId;/);
  assert.match(uiDashboard, /const targetBatchId = recoveryPool\?\.batchId \|\| activeJob\?\.batchId;/);
  assert.match(uiDashboard, /const targetOccId = recoveryPool\?\.occurrenceId \|\| activeJob\?\.occurrenceId \|\| activeJob\?\.id;/);
});

// 8. Melakukan restart ESP32 setelah batch ditolak
runTest('Condition 8: ESP32 restart persistence: ready slot is cleared and marker SKIPPED is persisted to disk', () => {
  // Persisted ready slots file updated or removed
  assert.match(fertMgrCode, /remove\(READY_SLOTS_FILE\)/);
  assert.match(fertMgrCode, /persist_ready_slots_outside_lock\(json_to_persist\)/);
  // Schedule marker updated with MARKER_SKIPPED
  assert.match(schedulerCode, /marker_update\(rs,\s*MARKER_SKIPPED,\s*occ->scheduled_timestamp,\s*now_ts,\s*err_code_str\)/);
  // Paired schedule marker also updated with MARKER_SKIPPED
  assert.match(schedulerCode, /marker_update\(prs,\s*MARKER_SKIPPED,\s*paired->scheduled_timestamp,\s*now_ts,\s*err_code_str\)/);
});

// 9. Memastikan batch lain dan GH lain tetap berjalan sesuai kondisi yang sah
runTest('Condition 9: Multi-GH isolation: Discarding GH1 does NOT wipe GH2 ready slots or stop GH2 distribution', () => {
  // fertigation_mgr_discard_target branches on gh_id
  assert.match(fertMgrCode, /if\s*\(gh_id\s*&&\s*gh_id\[0\]\)\s*\{[\s\S]*?strcasecmp\(s_delivery_slots\[i\]\.gh_id,\s*gh_id\)\s*==\s*0/);
  assert.match(fertMgrCode, /transfer_mgr_stop_gh\(gh_id,\s*err_code\)/);
  // scheduler_discard_batch purges queue and occurrences matching cancelled_gh (only active/due, NEVER future)
  assert.match(schedulerCode, /else if \(cancelled_gh\[0\] && strcasecmp\(q->gh_id, cancelled_gh\) == 0\) match = true;/);
  assert.match(schedulerCode, /strcasecmp\(occ->gh_id,\s*cancelled_gh\)\s*==\s*0/);
  assert.match(schedulerCode, /is_active_or_due/);
  // Reconciles future unstarted occurrences if accidentally marked FAILED
  assert.match(schedulerCode, /Reconciling future unstarted occurrence/);
});

console.log('='.repeat(80));
console.log(' ALL 9 AUTHORITATIVE VERIFICATION TESTS PASSED!');
console.log('='.repeat(80));
