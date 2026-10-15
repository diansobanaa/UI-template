import assert from "node:assert/strict";
import fs from "node:fs";

console.log("================================================================================");
console.log(" TEST SUITE: PAIRED MIXING & FERTIGATION SCHEDULING (JIT COLLISION RESOLUTION)");
console.log("================================================================================");

const schedC = fs.readFileSync("esp32/main/services/scheduler.c", "utf8");
const servicesTs = fs.readFileSync("src/lib/services.ts", "utf8");
const drawerTsx = fs.readFileSync("src/components/schedule/AddFertigationDrawer.tsx", "utf8");
const schedMgrTsx = fs.readFileSync("src/components/fertigation/FertigationScheduleManager.tsx", "utf8");
const dailyListTsx = fs.readFileSync("src/components/greenhouse/DailyFertigationList.tsx", "utf8");

let passed = 0;
let total = 0;

function runTest(testId, name, fn) {
  total++;
  try {
    fn();
    passed++;
    console.log(`[PASS] Test ${testId}: ${name}`);
  } catch (err) {
    console.error(`[FAIL] Test ${testId}: ${name}`);
    console.error(err);
  }
}

// ---------------------------------------------------------------------------
// TEST 1: Collision Resolution Algorithm Logic
// ---------------------------------------------------------------------------
runTest("1", "Collision Resolution Algorithm Verification in services.ts", () => {
  assert.match(servicesTs, /resolveCollisionFreeMixingTime/, "services.ts must implement resolveCollisionFreeMixingTime");
  assert.match(servicesTs, /candidateStart\s*-=\s*mixingDurationMin/, "Must shift candidateStart backwards by mixing duration upon collision");
  assert.match(servicesTs, /parseTimeToMinutes/, "Must convert HH:MM to integer minutes");
  assert.match(servicesTs, /formatMinutesToTime/, "Must convert integer minutes back to HH:MM");
});

// ---------------------------------------------------------------------------
// TEST 2: Two Separate Paired Schedules Generated at Save Time
// ---------------------------------------------------------------------------
runTest("2", "Paired Schedules Generation (Mixing & Fertigasi)", () => {
  assert.match(servicesTs, /const\s+mixingSchedule:\s*FertigationSchedule\s*=\s*\{/, "Must generate separate mixing schedule");
  assert.match(servicesTs, /const\s+fertSchedule:\s*FertigationSchedule\s*=\s*\{/, "Must generate separate fertigation schedule");
  assert.match(servicesTs, /kind:\s*"mixing"/, "Mixing schedule must declare kind 'mixing'");
  assert.match(servicesTs, /action:\s*"MIXING"/, "Mixing schedule must declare action 'MIXING'");
  assert.match(servicesTs, /kind:\s*"fertigation"/, "Fertigation schedule must declare kind 'fertigation'");
  assert.match(servicesTs, /action:\s*"FERTIGATION"/, "Fertigation schedule must declare action 'FERTIGATION'");
  assert.match(servicesTs, /linkedScheduleId:\s*fertId/, "Mixing schedule must link to fertigation schedule");
  assert.match(servicesTs, /linkedScheduleId:\s*mixId/, "Fertigation schedule must link to mixing schedule");
});

// ---------------------------------------------------------------------------
// TEST 3: Configurable Mixing Lead Time in Drawer (Default 15 min)
// ---------------------------------------------------------------------------
runTest("3", "Drawer UI Mixing Lead Time Input (Default 15 min)", () => {
  assert.match(drawerTsx, /mixingLeadTimeMinutes/, "Drawer must have mixingLeadTimeMinutes state");
  assert.match(drawerTsx, /useState\("15"\)/, "Default mixing lead time must be 15 minutes");
  assert.match(drawerTsx, /Durasi Persiapan Mixing/, "Drawer must render label for Durasi Persiapan Mixing");
});

// ---------------------------------------------------------------------------
// TEST 4: UI Schedule Cards Visual Differentiation (Beaker vs Droplets)
// ---------------------------------------------------------------------------
runTest("4", "Schedule Manager Visual Differentiation (Beaker vs Droplets)", () => {
  assert.match(schedMgrTsx, /FlaskConical/, "Schedule Manager must use FlaskConical icon for mixing");
  assert.match(schedMgrTsx, /isMixing\s*=\s*s\.kind\s*===\s*"mixing"\s*\|\|\s*s\.action\s*===\s*"MIXING"/,
    "Must detect mixing schedule by kind or action");
  assert.match(schedMgrTsx, /Mixing\s*\(Peracikan Nutrisi\)|FlaskConical.*Mixing/, "Must display Mixing badge");
  assert.match(schedMgrTsx, /Droplets.*Fertigasi/, "Must display Fertigasi badge");
});

// ---------------------------------------------------------------------------
// TEST 5: Elimination of Unused Bloat & Premature Agitation in Firmware
// ---------------------------------------------------------------------------
runTest("5", "Elimination of 3-Minute Agitation and Greedy premature queue", () => {
  // 1. In try_enqueue_pending_preparations: MUST gate behind scheduled_timestamp
  const enqueueStart = schedC.lastIndexOf("static void try_enqueue_pending_preparations");
  const enqueueEnd = schedC.lastIndexOf("static void rebuild_dosing_queue_on_boot");
  const enqueueMethod = schedC.slice(enqueueStart, enqueueEnd);
  assert.match(enqueueMethod, /\(int64_t\)now\s*<\s*occ->scheduled_timestamp/,
    "try_enqueue_pending_preparations must skip occurrences whose scheduled time has not arrived (JIT check)");

  // 2. In evaluate_today_occurrences: NO 3-minute continuous agitation
  const evalStart = schedC.indexOf("static void evaluate_today_occurrences");
  const evalEnd = schedC.indexOf("static void check_distribution_completions");
  const evalMethod = schedC.slice(evalStart, evalEnd);
  assert.doesNotMatch(evalMethod, /t_agitate\s*=\s*occ->scheduled_timestamp\s*-\s*180/,
    "evaluate_today_occurrences must NOT run 3-minute pre-agitation (pumps stay completely off)");

  // 3. In check_distribution_completions: NO greedy next-batch chaining anywhere
  assert.doesNotMatch(schedC, /Next preparation chained for GH/,
    "scheduler.c must NOT eagerly chain next batch for later hours");
});

// ---------------------------------------------------------------------------
// TEST 6: Firmware Support for MIXING Action and Linking to Upcoming FERTIGATION
// ---------------------------------------------------------------------------
runTest("6", "Firmware MIXING Action Support & Paired FERTIGATION Occurrence Handover", () => {
  assert.match(schedC, /strcasecmp\s*\(\s*rs->action,\s*"mixing"\s*\)\s*==\s*0/,
    "Firmware must normalize action 'mixing' to 'MIXING'");
  assert.match(schedC, /Mixing occurrence %s completed preparation/,
    "Firmware must mark mixing occurrence completed on batch ready");
  assert.match(schedC, /Linked prepared batch %s to upcoming FERTIGATION occurrence/,
    "Firmware must link batch to upcoming FERTIGATION occurrence and set it to READY_TO_SEND");
});

// ---------------------------------------------------------------------------
// TEST 7: Daily Fertigation List Cleaned
// ---------------------------------------------------------------------------
runTest("7", "Daily Fertigation List Cleaned (No pre-mix T-3)", () => {
  assert.doesNotMatch(dailyListTsx, /"pre-mix"/,
    "DailyFertigationList must not contain dead pre-mix T-3 status");
});

console.log(`\n================================================================================`);
console.log(` TOTAL: ${total} TESTS | PASSED: ${passed} | FAILED: ${total - passed}`);
console.log(`================================================================================\n`);

if (passed !== total) {
  process.exit(1);
}
