import assert from "node:assert";
import { resolveAuthoritativeCycleConfig, deriveFourMixingFertigationPhases } from "../src/lib/mixingLifecyclePhases.ts";

console.log("=== RUNNING MIXING TANK CARD DATA SOURCE VERIFICATION ===");

// 1. Setup multi-schedule scenarios for GH-01
const gh01Schedules = [
  {
    id: "fert-gh01-01",
    ghId: "gh-01",
    name: "Jadwal Pagi GH-01",
    time: "06:00",
    enabled: true,
    targetWaterL: 10,
    dosingAml: 20,
    dosingBml: 20,
    recipeId: "rec-pagi",
    action: "FERTIGATION",
    kind: "fertigation",
  },
  {
    id: "fert-gh01-02",
    ghId: "gh-01",
    name: "Jadwal Siang GH-01",
    time: "12:00",
    enabled: true,
    targetWaterL: 25,
    dosingAml: 50,
    dosingBml: 50,
    recipeId: "rec-siang",
    action: "FERTIGATION",
    kind: "fertigation",
  },
  {
    id: "fert-gh01-03",
    ghId: "gh-01",
    name: "Jadwal Sore GH-01",
    time: "18:00",
    enabled: true,
    targetWaterL: 40,
    dosingAml: 80,
    dosingBml: 80,
    recipeId: "rec-sore",
    action: "FERTIGATION",
    kind: "fertigation",
  },
];

// GH-02 has NO schedules
const gh02Schedules = [];

const allSchedules = [...gh01Schedules, ...gh02Schedules];
const testDate = new Date("2026-10-27T00:00:00Z");

// Test A: At 10:00 AM (currentMinutes = 600), upcoming schedule for GH-01 is Schedule 2 (12:00, 25L)
console.log("\n[Test A] Testing upcoming schedule selection at 10:00 AM...");
const cfgMorning = resolveAuthoritativeCycleConfig({
  ghId: "gh-01",
  schedules: allSchedules,
  currentMinutes: 600, // 10:00
  currentDate: testDate,
  todaySchedule: [],
  activeDeliveries: [],
});

assert.strictEqual(cfgMorning.scheduleId, "fert-gh01-02", "Must resolve to Schedule 2 (12:00), NOT fallback to Schedule 1 (06:00)");
assert.strictEqual(cfgMorning.targetWaterL, 25, "Target volume must be 25L from Schedule 2");
assert.strictEqual(cfgMorning.fertigationTimeStr, "12:00", "Time must be 12:00 from Schedule 2");
console.log("PASS: Test A resolved correctly to upcoming Schedule 2 (12:00, 25L)");

// Test B: At 15:00 (currentMinutes = 900), upcoming schedule for GH-01 is Schedule 3 (18:00, 40L)
console.log("\n[Test B] Testing upcoming schedule selection at 15:00 (3 PM)...");
const cfgAfternoon = resolveAuthoritativeCycleConfig({
  ghId: "gh-01",
  schedules: allSchedules,
  currentMinutes: 900, // 15:00
  currentDate: testDate,
  todaySchedule: [],
  activeDeliveries: [],
});

assert.strictEqual(cfgAfternoon.scheduleId, "fert-gh01-03", "Must resolve to Schedule 3 (18:00), NOT fallback to Schedule 1 (06:00)");
assert.strictEqual(cfgAfternoon.targetWaterL, 40, "Target volume must be 40L from Schedule 3");
assert.strictEqual(cfgAfternoon.fertigationTimeStr, "18:00", "Time must be 18:00 from Schedule 3");
console.log("PASS: Test B resolved correctly to upcoming Schedule 3 (18:00, 40L)");

// Test C1: At 21:00 (currentMinutes = 1260), recurring schedules for GH-01 wrap to tomorrow's earliest (06:00, 10L)
console.log("\n[Test C1] Testing recurring schedule selection at 21:00 (wraps to tomorrow 06:00)...");
const cfgNightRecurring = resolveAuthoritativeCycleConfig({
  ghId: "gh-01",
  schedules: allSchedules,
  currentMinutes: 1260, // 21:00
  currentDate: testDate,
  todaySchedule: [],
  activeDeliveries: [],
});

assert.strictEqual(cfgNightRecurring.scheduleId, "fert-gh01-01", "Recurring schedules wrap to earliest tomorrow run (Schedule 1, 06:00)");
assert.strictEqual(cfgNightRecurring.targetWaterL, 10, "Target volume is 10L for tomorrow morning");
console.log("PASS: Test C1 correctly resolved next day's earliest recurring schedule (Tomorrow 06:00, 10L)");

// Test C2: When schedules are one-time only (repeat: 'Once') and have passed at 21:00, NO upcoming schedule exists
console.log("\n[Test C2] Testing one-time (repeat: 'Once') schedules after execution time (21:00)...");
const oneTimeSchedules = gh01Schedules.map((s) => ({ ...s, repeat: "Once" }));
const cfgNightOneTime = resolveAuthoritativeCycleConfig({
  ghId: "gh-01",
  schedules: oneTimeSchedules,
  currentMinutes: 1260, // 21:00
  currentDate: testDate,
  todaySchedule: [],
  activeDeliveries: [],
});

assert.strictEqual(cfgNightOneTime.scheduleId, null, "Must NOT fall back to Schedule 1 when one-time schedules passed");
assert.strictEqual(cfgNightOneTime.hasValidTarget, false, "Must indicate hasValidTarget = false");
assert.strictEqual(cfgNightOneTime.targetWaterL, null, "targetWaterL must be null");
assert.strictEqual(cfgNightOneTime.fertigationTimeStr, null, "fertigationTimeStr must be null");
console.log("PASS: Test C2 correctly returns hasValidTarget = false, targetWaterL = null for passed one-time schedules");

// Test C3: When all schedules are disabled, NO fallback occurs
console.log("\n[Test C3] Testing all schedules disabled (enabled: false)...");
const disabledSchedules = gh01Schedules.map((s) => ({ ...s, enabled: false }));
const cfgDisabled = resolveAuthoritativeCycleConfig({
  ghId: "gh-01",
  schedules: disabledSchedules,
  currentMinutes: 600,
  currentDate: testDate,
  todaySchedule: [],
  activeDeliveries: [],
});

assert.strictEqual(cfgDisabled.scheduleId, null, "Must NOT fall back to any schedule when all are disabled");
assert.strictEqual(cfgDisabled.hasValidTarget, false, "Must indicate hasValidTarget = false");
assert.strictEqual(cfgDisabled.targetWaterL, null, "targetWaterL must be null");
console.log("PASS: Test C3 correctly returns hasValidTarget = false when all schedules are disabled");

// Test D: Strict Greenhouse Isolation (GH-02 has NO schedules)
console.log("\n[Test D] Testing Greenhouse isolation for GH-02 (no schedules)...");
const cfgGh02 = resolveAuthoritativeCycleConfig({
  ghId: "gh-02",
  schedules: allSchedules, // Contains GH-01 schedules
  currentMinutes: 600,
  currentDate: testDate,
  todaySchedule: [],
  activeDeliveries: [],
});

assert.strictEqual(cfgGh02.scheduleId, null, "GH-02 must NOT inherit GH-01 schedules");
assert.strictEqual(cfgGh02.hasValidTarget, false, "GH-02 hasValidTarget must be false");
assert.strictEqual(cfgGh02.targetWaterL, null, "GH-02 targetWaterL must be null");
assert.strictEqual(cfgGh02.fertigationTimeStr, null, "GH-02 fertigationTimeStr must be null");
console.log("PASS: Test D strictly isolated GH-02 from GH-01 schedules");

// Test E: Active Ready Batch in Mixing Tank takes precedence
console.log("\n[Test E] Testing ready batch in tank precedence over schedules...");
const cfgReady = resolveAuthoritativeCycleConfig({
  ghId: "gh-01",
  schedules: allSchedules,
  currentMinutes: 600,
  currentDate: testDate,
  todaySchedule: [
    {
      gh_id: "gh-01",
      schedule_id: "fert-gh01-03", // Prepared batch for evening schedule
      batch_id: "batch-evening-ready",
      targetWaterMl: 40000,
      status: "READY_TO_SEND",
      action: "FERTIGATION",
    },
  ],
  activeDeliveries: [
    {
      gh_id: "gh-01",
      scheduleId: "fert-gh01-03",
      batchId: "batch-evening-ready",
      state: "READY",
      targetVolumeMl: 40000,
      occupied: true,
    },
  ],
});

assert.strictEqual(cfgReady.batchId, "batch-evening-ready", "Must match ready batch in tank");
assert.strictEqual(cfgReady.scheduleId, "fert-gh01-03", "Must bind to ready batch schedule");
assert.strictEqual(cfgReady.targetWaterL, 40, "Must reflect ready batch 40L target");
console.log("PASS: Test E correctly bound to active ready batch in mixing tank");

// Test F: deriveFourMixingFertigationPhases returns clean Standby when no schedule is active
console.log("\n[Test F] Testing deriveFourMixingFertigationPhases on GH-02 (no schedules)...");
const lifecycleGh02 = deriveFourMixingFertigationPhases({
  ghId: "gh-02",
  schedules: allSchedules,
  currentMinutes: 600,
  currentDate: testDate,
  todaySchedule: [],
  activeDeliveries: [],
});

assert.strictEqual(lifecycleGh02.config.hasValidTarget, false, "Must have hasValidTarget = false");
assert.strictEqual(lifecycleGh02.phases[0].description, "Target air baku belum tersedia pada jadwal aktif", "Phase 1 must show clear unavailable status");
console.log("PASS: Test F lifecycle evaluation shows clear 'Target air baku belum tersedia' without false defaults");

console.log("\n=== ALL MIXING TANK CARD DATA SOURCE TESTS PASSED! ===");
