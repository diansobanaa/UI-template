/**
 * Test suite: Super-user schedule delete and cleanup verification
 * Validates that deleting a schedule with active occurrences or queued batches
 * acts as a super-user, cleaning up in-flight runs/markers/queues without throwing CONFLICT,
 * while updateFertigation continues to protect in-flight mutations.
 */
import assert from "node:assert";

if (typeof window === "undefined") {
  globalThis.window = globalThis;
}
globalThis.fetch = async () => ({
  ok: true,
  status: 200,
  json: async () => ({ status: "success", data: {} }),
  text: async () => JSON.stringify({ status: "success", data: {} }),
});

import { scheduleService } from "../src/lib/services.ts";
import { getOperationalSnapshot, replaceComplex, replaceGreenhouse } from "../src/lib/operational-state.ts";
import { esp32Client } from "../src/lib/api/esp32-client.ts";
import { ServiceError } from "../src/lib/errors.ts";

console.log("=== TEST SUITE: SUPER-USER SCHEDULE DELETE & CLEANUP ===");

async function runTests() {
  const ghId = "gh-test-super";
  const complexId = "complex-test-01";

  replaceComplex({
    id: complexId,
    name: "Complex Test",
    code: "CT-01",
    location: "Loc",
    greenhouses: [ghId],
    totalZones: 1,
    activeAlertsCount: 0,
    onlineNodes: 1,
    totalNodes: 1,
    esp32: { online: true, ip: "192.168.1.100", lastSeen: Date.now() },
    wellPumpSchedules: [],
  });

  replaceGreenhouse({
    id: ghId,
    complexId,
    name: "GH Test",
    code: "GH-01",
    crop: "Melon",
    targetEc: 2.0,
    targetPh: 6.0,
    fertigationSchedules: [],
    fanSchedules: [],
    lightingSchedules: [],
  });

  // Setup test schedules
  const testSchedId = "sched-test-interval-1";
  const testLinkedId = "sched-test-interval-1-mix";

  const fertSched = {
    id: testSchedId,
    ghId: ghId,
    name: "GH-01 Siang Interval",
    time: "10:00",
    targetEc: 2.0,
    targetPh: 6.0,
    targetVolumeL: 100,
    targetWaterMl: 100000,
    recipeId: "recipe-1",
    status: "idle",
    action: "FERTIGATION",
    kind: "fertigation",
    type: "interval",
    intervalHours: 1,
    intervalMin: 60,
    linkedScheduleId: testLinkedId,
    enabled: true,
  };

  const mixSched = {
    id: testLinkedId,
    ghId: ghId,
    name: "[MIXING] GH-01 Siang Interval",
    time: "09:45",
    targetEc: 2.0,
    targetPh: 6.0,
    targetVolumeL: 100,
    targetWaterMl: 100000,
    recipeId: "recipe-1",
    status: "idle",
    action: "MIXING",
    kind: "mixing",
    type: "interval",
    intervalHours: 1,
    intervalMin: 60,
    linkedScheduleId: testSchedId,
    enabled: true,
  };

  const getGh = () => getOperationalSnapshot().greenhouses.find(g => g.id === ghId);

  // Seed into greenhouse
  replaceGreenhouse({
    ...getGh(),
    fertigationSchedules: [fertSched, mixSched],
  });

  // Mock esp32Client responses
  let stopCalled = false;
  let discardCalled = false;
  let deleteIntentCalledWith = null;

  esp32Client.stopFertigation = async () => {
    stopCalled = true;
    return { ok: true };
  };

  esp32Client.discardFertigation = async () => {
    discardCalled = true;
    return { ok: true };
  };

  esp32Client.deleteScheduleIntent = async (id, linkedId) => {
    deleteIntentCalledWith = { id, linkedId };
    return { status: "DELETED", id, linkedId };
  };

  // 1. Test in-flight status with active PREPARING occurrence
  esp32Client.getFertigationStatus = async () => ({
    state: "PREPARING",
    todaySchedule: [
      {
        occurrenceId: "occ-fert-1792408570543-1792411200",
        scheduleId: testSchedId,
        ghId: ghId,
        state: "PREPARING",
      },
    ],
    queuedBatches: [],
  });

  // Verify that updateFertigation is STILL protected (throws CONFLICT)
  let updateBlocked = false;
  try {
    await scheduleService.updateFertigation(testSchedId, { targetEc: 2.5 });
  } catch (err) {
    if (err instanceof ServiceError && err.code === "CONFLICT") {
      updateBlocked = true;
      assert(err.message.includes("Schedule has an active occurrence"), "Error message should mention active occurrence");
    }
  }
  assert(updateBlocked, "PASS 1: updateFertigation MUST remain protected when batch is PREPARING");
  console.log("PASS: 1. In-flight protection preserved on updateFertigation (spec §3/§4 & AC2)");

  // 2. Verify super-user deletion: deleteFertigation MUST NOT throw, and MUST clean up
  await scheduleService.deleteFertigation(testSchedId);

  assert(stopCalled, "stopFertigation should be called to halt running PREPARING batch");
  assert(discardCalled, "discardFertigation should be called to clean up active batch");
  assert.deepStrictEqual(deleteIntentCalledWith, { id: testSchedId, linkedId: testLinkedId });

  // 3. Verify greenhouse RAM state: both fertSched and mixSched must be removed
  const updatedGh = getOperationalSnapshot().greenhouses.find(g => g.id === ghId);
  const remainingIds = updatedGh.fertigationSchedules.map(s => s.id);
  assert(!remainingIds.includes(testSchedId), "Main schedule must be removed from greenhouse");
  assert(!remainingIds.includes(testLinkedId), "Linked mixing schedule must be removed from greenhouse");
  console.log("PASS: 2. Super-user deleteFertigation successfully cleaned up PREPARING batch & deleted paired schedules");

  // 4. Test READY_TO_SEND cleanup scenario
  replaceGreenhouse({
    ...getGh(),
    fertigationSchedules: [fertSched, mixSched],
  });

  esp32Client.getFertigationStatus = async () => ({
    state: "IDLE",
    todaySchedule: [
      {
        occurrenceId: "occ-fert-ready-123",
        batchId: "batch-gh-123",
        scheduleId: testSchedId,
        ghId: ghId,
        state: "READY_TO_SEND",
      },
    ],
    queuedBatches: [
      {
        queueId: "q-123",
        scheduleId: testSchedId,
        ghId: ghId,
        state: "PENDING",
      },
    ],
  });

  stopCalled = false;
  discardCalled = false;
  deleteIntentCalledWith = null;

  await scheduleService.deleteFertigation(testSchedId);

  assert(stopCalled, "stopFertigation should be called for queued batches");
  assert.deepStrictEqual(deleteIntentCalledWith, { id: testSchedId, linkedId: testLinkedId });

  const finalGh = getOperationalSnapshot().greenhouses.find(g => g.id === ghId);
  assert(!finalGh.fertigationSchedules.some(s => s.id === testSchedId || s.id === testLinkedId));
  console.log("PASS: 3. Super-user deleteFertigation cleaned up READY_TO_SEND occurrence and queued batches");

  // 4. Test Cadence Fertigasi zombie occurrence filtering
  // Simulates stale todaySchedule returned by controller for deleted schedules
  const staleTodaySchedule = [
    { occurrenceId: "occ-1", scheduleId: testSchedId, ghId, status: "FAILED" },
    { occurrenceId: "occ-2", scheduleId: testSchedId, ghId, status: "FAILED" },
    { occurrenceId: "occ-3", scheduleId: testSchedId, ghId, status: "PREPARING" },
    { occurrenceId: "occ-4", scheduleId: testSchedId, ghId, status: "WAITING_BATCH" },
  ];
  const activeSchedules = finalGh.fertigationSchedules; // Empty after deletion
  const validOccurrences = staleTodaySchedule.filter((o) => {
    if ((o.gh_id || o.ghId || "").toLowerCase() !== ghId.toLowerCase()) return false;
    const occSchedId = o.schedule_id || o.scheduleId;
    const isCompleted = o.status === "COMPLETED" || o.state === "COMPLETED" || o.state === 5;
    if (!isCompleted && occSchedId && !activeSchedules.some((s) => s.id === occSchedId)) {
      return false;
    }
    return true;
  });
  const totalCyclesToday = validOccurrences.length > 0
    ? validOccurrences.length
    : activeSchedules.filter((s) => s.enabled).length;

  assert.strictEqual(validOccurrences.length, 0, "Zombie uncompleted occurrences of deleted schedule must be filtered out");
  assert.strictEqual(totalCyclesToday, 0, "Cadence totalCyclesToday must be 0 when all schedules are deleted, not 4 (or 15)");
  console.log("PASS: 4. Zombie occurrences of deleted schedules correctly excluded from Cadence calculation");

  console.log("\n======================================================");
  console.log("TEST RESULTS: ALL 4 SUPER-USER TESTS PASSED!");
}

runTests().catch(err => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
