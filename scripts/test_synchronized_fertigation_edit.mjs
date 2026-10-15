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
import { getOperationalSnapshot, replaceGreenhouse } from "../src/lib/operational-state.ts";

console.log("=== TEST SUITE: SYNCHRONIZED FERTIGATION & MIXING SCHEDULE EDIT ===");

// Setup dummy greenhouse and paired schedules
const ghId = "gh-test-sync";
const complexId = "complex-01";

const initialMix = {
  id: "mix-test-01",
  ghId,
  name: "[Mixing] Pagi Segar",
  kind: "mixing",
  action: "MIXING",
  time: "15:06",
  targetFertigationTime: "15:21",
  mixingLeadTimeMinutes: 15,
  linkedScheduleId: "fert-test-01",
  enabled: true,
  targetWaterL: 80,
  dosingAml: 1500,
  dosingBml: 2000,
  dosingChannels: [
    { componentId: "dosing_a", requestedMl: 1500 },
    { componentId: "dosing_b", requestedMl: 2000 },
  ],
  repeat: "Every Day",
  trigger: "specific-time",
  status: "scheduled",
};

const initialFert = {
  id: "fert-test-01",
  ghId,
  name: "[Fertigasi] Pagi Segar",
  kind: "fertigation",
  action: "FERTIGATION",
  time: "15:21",
  targetFertigationTime: "15:21",
  mixingLeadTimeMinutes: 15,
  linkedScheduleId: "mix-test-01",
  enabled: true,
  targetWaterL: 80,
  dosingAml: 1500,
  dosingBml: 2000,
  dosingChannels: [
    { componentId: "dosing_a", requestedMl: 1500 },
    { componentId: "dosing_b", requestedMl: 2000 },
  ],
  repeat: "Every Day",
  trigger: "specific-time",
  status: "scheduled",
};

// Reset greenhouse state
replaceGreenhouse({
  id: ghId,
  code: "GH-TEST",
  name: "Greenhouse Test",
  complexId,
  recipes: [],
  fertigationSchedules: [initialMix, initialFert],
  fanSchedules: [],
  lightingSchedules: [],
  crops: [],
  history: [],
});

let passed = 0;

// Test 1: Update via fertigation schedule ID with new time "17:21"
console.log("Test 1: Updating via fertigation schedule ID with time '17:21'");
await scheduleService.updateFertigation("fert-test-01", {
  time: "17:21",
  targetWaterL: 100,
  name: "Sore Segar",
});

const ghAfter1 = getOperationalSnapshot().greenhouses.find((g) => g.id === ghId);
const fert1 = ghAfter1.fertigationSchedules.find((s) => s.id === "fert-test-01");
const mix1 = ghAfter1.fertigationSchedules.find((s) => s.id === "mix-test-01");

assert.strictEqual(fert1.time, "17:21", "Fertigation time must be 17:21");
assert.strictEqual(mix1.time, "17:06", "Mixing time must be 17:06 (17:21 - 15m)");
assert.strictEqual(mix1.targetFertigationTime, "17:21", "Mixing targetFertigationTime must be 17:21");
assert.strictEqual(fert1.name, "[Fertigasi] Sore Segar", "Fertigasi name must update");
assert.strictEqual(mix1.name, "[Mixing] Sore Segar", "Mixing name must update");
assert.strictEqual(fert1.targetWaterL, 100, "Fertigasi targetWaterL must update to 100");
assert.strictEqual(mix1.targetWaterL, 100, "Mixing targetWaterL must update to 100");
console.log("PASS: Both fertigation (17:21) and mixing (17:06) updated simultaneously!");
passed++;

// Test 2: Update via mixing schedule ID with new time "18:30"
console.log("Test 2: Updating via mixing schedule ID with time '18:30'");
await scheduleService.updateFertigation("mix-test-01", {
  time: "18:30",
  name: "Malam Nutrisi",
  mixingLeadTimeMinutes: 20,
});

const ghAfter2 = getOperationalSnapshot().greenhouses.find((g) => g.id === ghId);
const fert2 = ghAfter2.fertigationSchedules.find((s) => s.id === "fert-test-01");
const mix2 = ghAfter2.fertigationSchedules.find((s) => s.id === "mix-test-01");

assert.strictEqual(fert2.time, "18:30", "Fertigation time must be 18:30");
assert.strictEqual(mix2.time, "18:10", "Mixing time must be 18:10 (18:30 - 20m)");
assert.strictEqual(fert2.mixingLeadTimeMinutes, 20, "Lead time must be 20m");
assert.strictEqual(mix2.mixingLeadTimeMinutes, 20, "Lead time must be 20m");
assert.strictEqual(fert2.name, "[Fertigasi] Malam Nutrisi", "Fertigasi name must update");
assert.strictEqual(mix2.name, "[Mixing] Malam Nutrisi", "Mixing name must update");
console.log("PASS: Both schedules updated when invoked via mixing ID!");
passed++;

console.log(`\n======================================================`);
console.log(`ALL ${passed} TESTS PASSED!`);
