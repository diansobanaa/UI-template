import assert from "node:assert";
import { resolveAuthoritativeCycleConfig, deriveFourMixingFertigationPhases } from "../src/lib/mixingLifecyclePhases.ts";

console.log("=== RUNNING FALSE BATCH READY RECONCILIATION TEST SUITE ===");

const testDate = new Date("2026-10-28T09:00:00Z");

const schedGh01 = [
  {
    id: "sched-0800",
    ghId: "gh-01",
    name: "Fertigasi Pagi",
    time: "08:00",
    enabled: true,
    targetWaterL: 20,
    dosingAml: 40,
    dosingBml: 40,
    action: "FERTIGATION",
    kind: "fertigation",
  },
  {
    id: "sched-1324",
    ghId: "gh-01",
    name: "Fertigasi Siang",
    time: "13:24",
    enabled: true,
    targetWaterL: 20,
    dosingAml: 40,
    dosingBml: 40,
    action: "FERTIGATION",
    kind: "fertigation",
  },
];

const schedGh02 = [
  {
    id: "sched-gh02-1400",
    ghId: "gh-02",
    name: "Fertigasi GH 2",
    time: "14:00",
    enabled: true,
    targetWaterL: 30,
    dosingAml: 60,
    dosingBml: 60,
    action: "FERTIGATION",
    kind: "fertigation",
  },
];

const allSchedules = [...schedGh01, ...schedGh02];

const occs0800Completed = [
  {
    id: "occ-mix-0800",
    occurrenceId: "occ-mix-0800",
    ghId: "gh-01",
    scheduleId: "sched-0800",
    action: "MIXING",
    status: "COMPLETED",
    batchId: "batch-0800",
  },
  {
    id: "occ-fert-0800",
    occurrenceId: "occ-fert-0800",
    ghId: "gh-01",
    scheduleId: "sched-0800",
    action: "FERTIGATION",
    status: "COMPLETED",
    batchId: "batch-0800",
  },
  {
    id: "occ-fert-1324",
    occurrenceId: "occ-fert-1324",
    ghId: "gh-01",
    scheduleId: "sched-1324",
    action: "FERTIGATION",
    status: "SCHEDULED",
  },
];

const delivs0800Completed = [
  {
    ghId: "gh-01",
    scheduleId: "sched-0800",
    occurrenceId: "occ-fert-0800",
    batchId: "batch-0800",
    state: "COMPLETE",
    status: "COMPLETED",
  },
];

// -----------------------------------------------------------------------------------------
// [Test 1] Skenario Reproduksi: 08:00 Selesai, waktu 09:00, jadwal 13:24 belum mixing & tank kering
// -----------------------------------------------------------------------------------------
console.log("\n[Test 1] Skenario Reproduksi: 08:00 selesai, sekarang 09:00, jadwal 13:24 belum mixing...");
const res1 = deriveFourMixingFertigationPhases({
  ghId: "gh-01",
  schedules: schedGh01,
  currentMinutes: 540, // 09:00
  currentDate: testDate,
  todaySchedule: occs0800Completed,
  activeDeliveries: delivs0800Completed,
  liveStatus: {
    state: "IDLE",
    runtimeState: "IDLE",
    floatLowerOk: false,
    isDry: true,
    todaySchedule: occs0800Completed,
    activeDeliveries: delivs0800Completed,
    mixingTank: { status: "EMPTY", volumeL: 0 },
  },
});

assert.strictEqual(res1.config.scheduleId, "sched-1324", "Target schedule must be 13:24");
assert.notStrictEqual(res1.overallStage, "WAITING_FOR_FERTIGATE", "Must NOT be WAITING_FOR_FERTIGATE when mixing has not occurred");
assert.notStrictEqual(res1.phases[2].state, "ACTIVE", "Phase 3 must NOT be ACTIVE for 13:24");
assert.strictEqual(res1.phases[2].state, "WAITING", "Phase 3 must be WAITING");
assert.strictEqual(res1.phases[0].state, "WAITING", "Phase 1 must be WAITING");
assert.strictEqual(res1.phases[1].state, "WAITING", "Phase 2 must be WAITING");
assert.strictEqual(res1.phases[3].state, "WAITING", "Phase 4 must be WAITING");
assert.strictEqual(res1.activePhaseIndex, null, "No phase active in standby");
console.log("PASS: Test 1 correctly keeps 13:24 in WAITING/IDLE standby without false batch ready.");

// -----------------------------------------------------------------------------------------
// [Test 2] Skenario Pre-Mix Sahih: 13:24 telah dilakukan mixing dan batch siap
// -----------------------------------------------------------------------------------------
console.log("\n[Test 2] Skenario Pre-Mix Sahih: 13:24 telah di-mixing, batch valid siap di tangki...");
const occs1324Ready = [
  ...occs0800Completed,
  {
    id: "occ-mix-1324",
    occurrenceId: "occ-mix-1324",
    ghId: "gh-01",
    scheduleId: "sched-1324",
    action: "MIXING",
    status: "COMPLETED",
    batchId: "batch-1324",
    volumeMeasured: true,
    actualWaterMl: 20000,
  },
  {
    id: "occ-fert-1324",
    occurrenceId: "occ-fert-1324",
    ghId: "gh-01",
    scheduleId: "sched-1324",
    action: "FERTIGATION",
    status: "READY_TO_SEND",
    batchId: "batch-1324",
  },
];

const delivs1324Ready = [
  {
    ghId: "gh-01",
    scheduleId: "sched-1324",
    occurrenceId: "occ-fert-1324",
    batchId: "batch-1324",
    state: "READY_TO_SEND",
    status: "READY",
    actualRawWaterMl: 20000,
    rawVolumeMeasured: true,
    occupied: true,
    transferActive: false,
  },
];

const res2 = deriveFourMixingFertigationPhases({
  ghId: "gh-01",
  schedules: schedGh01,
  currentMinutes: 720, // 12:00
  currentDate: testDate,
  todaySchedule: occs1324Ready,
  activeDeliveries: delivs1324Ready,
  liveStatus: {
    state: "IDLE",
    runtimeState: "IDLE",
    floatLowerOk: true,
    isDry: false,
    todaySchedule: occs1324Ready,
    activeDeliveries: delivs1324Ready,
    mixingTank: { status: "READY_TO_FERTIGATE", volumeL: 20 },
  },
});

assert.strictEqual(res2.config.scheduleId, "sched-1324");
assert.strictEqual(res2.overallStage, "WAITING_FOR_FERTIGATE", "Must be WAITING_FOR_FERTIGATE when pre-mix for 13:24 completed");
assert.strictEqual(res2.phases[2].state, "ACTIVE", "Phase 3 must be ACTIVE when batch is legitimately ready");
assert.strictEqual(res2.activePhaseIndex, 3, "Active phase index must be 3 (Phase 3)");
console.log("PASS: Test 2 correctly recognizes legitimately ready pre-mixed batch for 13:24.");

// -----------------------------------------------------------------------------------------
// [Test 3] Tangki ada air (float OK), tapi TIDAK ADA batch untuk jadwal 13:24
// -----------------------------------------------------------------------------------------
console.log("\n[Test 3] Tangki ada air/float OK tetapi tidak ada mixing batch untuk 13:24...");
const res3 = deriveFourMixingFertigationPhases({
  ghId: "gh-01",
  schedules: schedGh01,
  currentMinutes: 540,
  currentDate: testDate,
  todaySchedule: occs0800Completed,
  activeDeliveries: delivs0800Completed,
  liveStatus: {
    state: "IDLE",
    runtimeState: "IDLE",
    floatLowerOk: true, // Float switch triggered by residual / rinsing water
    isDry: false,
    todaySchedule: occs0800Completed,
    activeDeliveries: delivs0800Completed,
    mixingTank: { status: "EMPTY", volumeL: 5 }, // 5 L residual water, but no cycle batch
  },
});

assert.strictEqual(res3.config.scheduleId, "sched-1324");
assert.notStrictEqual(res3.overallStage, "WAITING_FOR_FERTIGATE", "Must NOT be WAITING_FOR_FERTIGATE without valid batch");
assert.strictEqual(res3.phases[2].state, "WAITING", "Phase 3 must be WAITING");
console.log("PASS: Test 3 prevents residual water in tank from falsely asserting Phase 3 batch readiness.");

// -----------------------------------------------------------------------------------------
// [Test 4] Isolasi Multi-GH: GH-01 ada batch siap, GH-02 belum mixing
// -----------------------------------------------------------------------------------------
console.log("\n[Test 4] Isolasi Multi-GH: GH-01 batch siap, GH-02 tidak boleh ikut menjadi siap...");
const occsMultiGh = [
  ...occs1324Ready,
  {
    id: "occ-fert-gh02-1400",
    occurrenceId: "occ-fert-gh02-1400",
    ghId: "gh-02",
    scheduleId: "sched-gh02-1400",
    action: "FERTIGATION",
    status: "SCHEDULED",
  },
];

const resGh02 = deriveFourMixingFertigationPhases({
  ghId: "gh-02",
  schedules: allSchedules,
  currentMinutes: 720,
  currentDate: testDate,
  todaySchedule: occsMultiGh,
  activeDeliveries: delivs1324Ready, // Contains GH-01 ready slot
  liveStatus: {
    state: "IDLE",
    runtimeState: "IDLE",
    floatLowerOk: false,
    isDry: true,
    todaySchedule: occsMultiGh,
    activeDeliveries: delivs1324Ready,
  },
});

assert.strictEqual(resGh02.config.scheduleId, "sched-gh02-1400");
assert.strictEqual(resGh02.phases[2].state, "WAITING", "GH-02 must NOT inherit GH-01 ready slot!");
assert.notStrictEqual(resGh02.overallStage, "WAITING_FOR_FERTIGATE");
console.log("PASS: Test 4 confirms strict isolation between GH-01 and GH-02.");

// -----------------------------------------------------------------------------------------
// [Test 5] Polling / Refresh Idempotence
// -----------------------------------------------------------------------------------------
console.log("\n[Test 5] Polling Idempotence: Verifikasi hasil deterministik setelah multiple cycles...");
for (let poll = 1; poll <= 5; poll++) {
  const pollRes = deriveFourMixingFertigationPhases({
    ghId: "gh-01",
    schedules: schedGh01,
    currentMinutes: 540 + poll * 2, // 09:02, 09:04, etc.
    currentDate: testDate,
    todaySchedule: occs0800Completed,
    activeDeliveries: delivs0800Completed,
    liveStatus: {
      state: "IDLE",
      runtimeState: "IDLE",
      floatLowerOk: false,
      isDry: true,
      todaySchedule: occs0800Completed,
      activeDeliveries: delivs0800Completed,
      mixingTank: { status: "EMPTY", volumeL: 0 },
    },
  });
  assert.strictEqual(pollRes.phases[2].state, "WAITING", `Poll #${poll} must remain WAITING`);
}
console.log("PASS: Test 5 confirms 100% deterministic polling idempotence.");

// -----------------------------------------------------------------------------------------
// [Test 6] Dynamic Schedule Addition: Menambahkan jadwal baru sebelum jadwal lama dieksekusi
// -----------------------------------------------------------------------------------------
console.log("\n[Test 6] Dynamic Schedule Addition: Jadwal baru dimasukkan di antara dua siklus...");
const dynamicScheds = [
  ...schedGh01,
  {
    id: "sched-1100",
    ghId: "gh-01",
    name: "Fertigasi Ekstra Menjelang Siang",
    time: "11:00",
    enabled: true,
    targetWaterL: 15,
    dosingAml: 30,
    dosingBml: 30,
    action: "FERTIGATION",
    kind: "fertigation",
  },
];

const resDynamic = deriveFourMixingFertigationPhases({
  ghId: "gh-01",
  schedules: dynamicScheds,
  currentMinutes: 540, // 09:00
  currentDate: testDate,
  todaySchedule: occs0800Completed,
  activeDeliveries: delivs0800Completed,
  liveStatus: {
    state: "IDLE",
    runtimeState: "IDLE",
    floatLowerOk: false,
    isDry: true,
  },
});

assert.strictEqual(resDynamic.config.scheduleId, "sched-1100", "Nearest upcoming schedule must be 11:00");
assert.strictEqual(resDynamic.phases[2].state, "WAITING", "Phase 3 must be WAITING for new 11:00 schedule");
console.log("PASS: Test 6 confirms new schedule inherits clean WAITING state without false ready flags.");

// -----------------------------------------------------------------------------------------
// [Test 7] Completed 08:00 delivery slot retains in activeDeliveries array from ESP32
// -----------------------------------------------------------------------------------------
console.log("\n[Test 7] Delivery slot with state COMPLETE/COMPLETED does not contaminate upcoming cycle...");
const completedDeliverySlotsFromEsp32 = [
  {
    slotIndex: 0,
    ghId: "gh-01",
    scheduleId: "sched-0800",
    occurrenceId: "occ-fert-0800",
    batchId: "batch-0800",
    state: "COMPLETE",
    status: "COMPLETED",
    occupied: false,
    transferActive: false,
  },
  {
    slotIndex: 1,
    ghId: "gh-01",
    scheduleId: null,
    occurrenceId: null,
    batchId: null,
    state: 0, // C enum DELIVERY_SLOT_FREE
    status: "FREE",
    occupied: false,
    transferActive: false,
  },
];

const res7 = deriveFourMixingFertigationPhases({
  ghId: "gh-01",
  schedules: schedGh01,
  currentMinutes: 540,
  currentDate: testDate,
  todaySchedule: occs0800Completed,
  activeDeliveries: completedDeliverySlotsFromEsp32,
  liveStatus: {
    state: "IDLE",
    runtimeState: "IDLE",
    floatLowerOk: false,
    isDry: true,
    activeDeliveries: completedDeliverySlotsFromEsp32,
  },
});

assert.strictEqual(res7.config.scheduleId, "sched-1324");
assert.strictEqual(res7.phases[2].state, "WAITING", "Phase 3 must be WAITING");
assert.strictEqual(res7.phases[3].state, "WAITING", "Phase 4 must be WAITING");
console.log("PASS: Test 7 confirms free and completed slots do not falsely trigger ready state.");

console.log("\n=======================================================");
console.log("ALL 7 RECONCILIATION SCENARIOS PASSED WITH ZERO ERRORS!");
console.log("=======================================================");
