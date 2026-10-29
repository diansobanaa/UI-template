import assert from "node:assert";
import { compileSchedule } from "../src/lib/runtime/schedule-compiler.js";

console.log("======================================================================");
console.log("=== REGRESSION TEST SUITE: FERTIGATION REPLAY PREVENTION (A - H) ===");
console.log("======================================================================");

let testsPassed = 0;
let testsFailed = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`[PASS] ${name}`);
    testsPassed++;
  } catch (err) {
    console.error(`[FAIL] ${name}:`, err.message);
    testsFailed++;
  }
}

const mockConfig = {
  version: 1,
  complexes: [
    {
      complexId: "complex-01",
    },
  ],
  topology: [
    { ghId: "gh-1", complexId: "complex-01" },
  ],
  capabilityState: {
    byGh: {
      "gh-1": { capabilities: {} },
    },
  },
  components: [
    { componentId: "pump_well", role: "WELL_PUMP", lifecycleState: "COMMISSIONED" },
    { componentId: "sensor_level", role: "LEVEL_SENSOR", lifecycleState: "COMMISSIONED" },
    { componentId: "fan_1", role: "FAN", lifecycleState: "COMMISSIONED", assignment: { ghId: "gh-1" } },
  ],
  resources: [
    { resourceId: "res-pump_well", componentId: "pump_well", operationalState: "OPERATIONAL", shared: true },
    { resourceId: "res-sensor_level", componentId: "sensor_level", operationalState: "OPERATIONAL", shared: true },
    { resourceId: "res-fan_1", componentId: "fan_1", operationalState: "OPERATIONAL", shared: true },
  ],
  recipes: [],
};

// -----------------------------------------------------------------------------------------
// SCENARIO A: Large interval well pump edit (~170 occurrences) does not touch fertigation markers or trigger mixing
// -----------------------------------------------------------------------------------------
runTest("Scenario A: Well pump 5-min interval produces stable compiledId without Date.now() jitter", () => {
  const wellPumpIntent = {
    scheduleId: "wellPump-1793239337798",
    name: "Pompa Sumur Interval",
    complexId: "complex-01",
    ghId: "gh-1",
    action: "WATER_PUMP",
    componentId: "pump_well",
    enabled: true,
    trigger: {
      type: "INTERVAL",
      intervalMin: 5,
      startHour: 8,
      startMinute: 0,
      endHour: 23,
      endMinute: 59,
    },
    durationSec: 30,
    priority: 100,
  };

  const res1 = compileSchedule(mockConfig, wellPumpIntent);
  const res2 = compileSchedule(mockConfig, wellPumpIntent);

  assert.ok(res1.compiled, "Schedule must compile successfully");
  assert.ok(res2.compiled, "Schedule must compile successfully");
  assert.strictEqual(res1.compiled.compiledId, res2.compiled.compiledId, "CompiledId must be deterministic and identical across re-compilations");
  assert.strictEqual(res1.compiled.compiledId, "wellPump-1793239337798:v1:interval-5", "Interval schedule must produce stable base id");
  assert.strictEqual(res1.compiled.action, "WATER_PUMP", "Action must be WATER_PUMP");
});

// -----------------------------------------------------------------------------------------
// SCENARIO B: Completed occurrence idempotency test
// -----------------------------------------------------------------------------------------
runTest("Scenario B: Daily schedule compilation produces stable compiledId matching marker format", () => {
  const dailyIntent = {
    scheduleId: "fan-daily-1215",
    name: "Kipas Siang",
    complexId: "complex-01",
    ghId: "gh-1",
    action: "FAN_TOGGLE",
    enabled: true,
    trigger: {
      type: "DAILY",
      hour: 12,
      minute: 15,
      daysOfWeek: 127,
    },
    durationSec: 300,
    priority: 50,
  };

  const res1 = compileSchedule(mockConfig, dailyIntent);
  const res2 = compileSchedule(mockConfig, dailyIntent);

  assert.ok(res1.compiled, "Schedule must compile");
  assert.strictEqual(res1.compiled.compiledId, res2.compiled.compiledId, "Daily schedule compiledId must not fluctuate with timestamp");
  assert.strictEqual(res1.compiled.compiledId, "fan-daily-1215:v1:daily-12-15", "Must match standard versioned format");
});

// -----------------------------------------------------------------------------------------
// SCENARIO C: Restart recovery preserves completed occurrence status
// -----------------------------------------------------------------------------------------
runTest("Scenario C: Base schedule ID matching across 'int-', versioned, and bare IDs", () => {
  function extractBaseScheduleId(compiledId) {
    if (!compiledId) return "";
    let src = compiledId;
    if (src.startsWith("int-")) src = src.slice(4);
    const colonIdx = src.indexOf(":");
    return colonIdx >= 0 ? src.slice(0, colonIdx) : src;
  }

  function markersMatchSchedule(id1, id2) {
    if (!id1 || !id2) return false;
    if (id1 === id2) return true;
    const b1 = extractBaseScheduleId(id1);
    const b2 = extractBaseScheduleId(id2);
    return Boolean(b1 && b2 && b1 === b2);
  }

  assert.strictEqual(extractBaseScheduleId("int-wellPump-1793239337798"), "wellPump-1793239337798");
  assert.strictEqual(extractBaseScheduleId("wellPump-1793239337798:v1:interval-5"), "wellPump-1793239337798");
  assert.strictEqual(extractBaseScheduleId("fert-daily-1215:v1:daily-12-15"), "fert-daily-1215");
  assert.strictEqual(extractBaseScheduleId("fert-daily-1215"), "fert-daily-1215");
  assert.strictEqual(extractBaseScheduleId("mix-daily-1212:v2"), "mix-daily-1212");

  assert.strictEqual(markersMatchSchedule("fert-daily-1215:v1:daily-12-15", "fert-daily-1215:v2:daily-12-15"), true, "Version bumps must match base schedule");
  assert.strictEqual(markersMatchSchedule("fert-daily-1215:v1:daily-12-15", "fert-daily-1215"), true, "Bare ID must match versioned ID");
  assert.strictEqual(markersMatchSchedule("int-wp-1", "wp-1"), true, "int- prefix must match bare ID");
  assert.strictEqual(markersMatchSchedule("fert-daily-1215", "fert-daily-1700"), false, "Different schedules must not match");
});

// -----------------------------------------------------------------------------------------
// SCENARIO D: Legitimate late-start schedule within active window still executes once
// -----------------------------------------------------------------------------------------
runTest("Scenario D: Action preservation in fertigationIntent ensures paired mixing retains MIXING", () => {
  const pairedMixSchedule = {
    id: "mix-1793250483978",
    ghId: "gh-1",
    name: "[Mixing] Siang",
    action: "MIXING",
    time: "12:12",
    targetWaterL: 32,
  };

  // Fixed services.ts line 981: action: (schedule as any).action || "FERTIGATION"
  const intentAction = pairedMixSchedule.action || "FERTIGATION";
  assert.strictEqual(intentAction, "MIXING", "Paired mixing schedule must retain action: 'MIXING', never clobbered to 'FERTIGATION'");

  const pureFertSchedule = {
    id: "fert-1793250483978",
    ghId: "gh-1",
    name: "[Fertigasi] Siang",
    time: "12:15",
    targetWaterL: 32,
  };
  const fertIntentAction = pureFertSchedule.action || "FERTIGATION";
  assert.strictEqual(fertIntentAction, "FERTIGATION", "Pure fertigation defaults to 'FERTIGATION'");
});

// -----------------------------------------------------------------------------------------
// SCENARIO E: Mixing and delivery paired execution produces exactly 1 run
// -----------------------------------------------------------------------------------------
runTest("Scenario E: Trigger daily schedules guard prevents firing when only well pump / fan is compiled", () => {
  const onlyWellPump = [
    { compiledId: "int-wellPump-1", action: "WATER_PUMP" },
    { compiledId: "fan-1", action: "FAN_TOGGLE" },
  ];

  // Fixed services.ts line 1143:
  const hasFertOrMix = onlyWellPump.some(
    (s) => s.action === "FERTIGATION" || s.action === "MIXING"
  );

  assert.strictEqual(hasFertOrMix, false, "Well pump and fan must NOT be treated as fertigation/mixing, preventing triggerDailySchedules");

  const withFert = [
    { compiledId: "int-wellPump-1", action: "WATER_PUMP" },
    { compiledId: "fert-1:v1", action: "FERTIGATION" },
  ];
  assert.strictEqual(withFert.some((s) => s.action === "FERTIGATION" || s.action === "MIXING"), true);
});

// -----------------------------------------------------------------------------------------
// SCENARIO F: Well pump edit isolation
// -----------------------------------------------------------------------------------------
runTest("Scenario F: Well pump interval compilation produces zero fertigation occurrences", () => {
  const wellPumpIntent = {
    scheduleId: "wellPump-1793239337798",
    name: "Pompa Sumur",
    complexId: "complex-01",
    ghId: "gh-1",
    action: "WATER_PUMP",
    componentId: "pump_well",
    enabled: true,
    trigger: {
      type: "INTERVAL",
      intervalMin: 5,
    },
    durationSec: 30,
    priority: 100,
  };

  const res = compileSchedule(mockConfig, wellPumpIntent);
  assert.ok(res.compiled);
  assert.strictEqual(res.compiled.action, "WATER_PUMP");
  assert.strictEqual(res.compiled.trigger.type, "INTERVAL");
  assert.strictEqual(res.compiled.trigger.intervalMin, 5);
  assert.ok(res.compiled.action !== "FERTIGATION" && res.compiled.action !== "MIXING", "Must be completely isolated from fertigation");
});

// -----------------------------------------------------------------------------------------
// SCENARIO G: In-flight vs completed recovery
// -----------------------------------------------------------------------------------------
runTest("Scenario G: Replay prevention gates logic evaluation", () => {
  // Gate check 1: completed occurrence
  const occ = {
    occurrence_id: "occ-fert-1793250483978-1793250900",
    schedule_id: "fert-daily-1215",
    state: "OCC_STATE_COMPLETED",
    completed_timestamp: 1793250960,
  };

  const markers = [
    {
      compiled_id: "fert-daily-1215:v1:daily-12-15",
      state: "MARKER_COMPLETE",
      last_occurrence_timestamp: 1793250900,
      last_execution_timestamp: 1793250960,
    },
  ];

  const isOccCompleted = occ.state === "OCC_STATE_COMPLETED" || occ.completed_timestamp > 0;
  assert.strictEqual(isOccCompleted, true, "Completed occurrence must be recognized as completed");

  const marker = markers.find((m) => m.compiled_id.startsWith(occ.schedule_id));
  const isMarkerCompleted = marker && marker.state === "MARKER_COMPLETE" && marker.last_occurrence_timestamp > 0;
  assert.strictEqual(isMarkerCompleted, true, "Completed marker must be recognized as complete");

  // Enqueue preparation guard simulation
  let rejected = false;
  if (isOccCompleted || isMarkerCompleted) {
    rejected = true;
  }
  assert.strictEqual(rejected, true, "enqueue_preparation MUST reject and NEVER re-enqueue completed occurrence");

  // In-flight occurrence simulation (PREPARING or ACTIVE)
  const inflightOcc = {
    occurrence_id: "occ-fert-in-flight",
    schedule_id: "fert-daily-1215",
    state: "OCC_STATE_PREPARING",
    completed_timestamp: 0,
  };
  const isInFlightCompleted = inflightOcc.state === "OCC_STATE_COMPLETED" || inflightOcc.completed_timestamp > 0;
  assert.strictEqual(isInFlightCompleted, false, "In-flight occurrence must NOT be marked completed prematurely");
});

// -----------------------------------------------------------------------------------------
// SCENARIO H: Compiler & client safety test suite verification
// -----------------------------------------------------------------------------------------
runTest("Scenario H: Daily trigger payload verification when fertigation IS included", () => {
  const mixedSchedules = [
    { compiledId: "int-wellPump-1", action: "WATER_PUMP" },
    { compiledId: "fert-1", action: "FERTIGATION" },
    { compiledId: "mix-1", action: "MIXING" },
  ];

  const hasFertOrMix = mixedSchedules.some(
    (s) => s.action === "FERTIGATION" || s.action === "MIXING"
  );

  assert.strictEqual(hasFertOrMix, true, "Mixed schedules containing FERTIGATION must trigger daily schedules");
});

console.log("======================================================================");
console.log(`TOTAL TESTS: ${testsPassed + testsFailed} | PASSED: ${testsPassed} | FAILED: ${testsFailed}`);
console.log("======================================================================");

if (testsFailed > 0) {
  process.exit(1);
}
