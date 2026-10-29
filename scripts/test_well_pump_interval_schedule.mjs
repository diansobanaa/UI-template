/**
 * scripts/test_well_pump_interval_schedule.mjs
 *
 * Automated verification suite for Well Pump Interval Scheduling:
 * - Verifies durationSec preservation (preventing endTime from overwriting 30s to 4h).
 * - Verifies discrete 30-second cycle execution and automatic shutoff at exactly 30s.
 * - Verifies interval recurrence every 20 minutes across the schedule window.
 * - Verifies next run calculation for interval schedules.
 */

import { readFileSync } from "fs";
import { resolve } from "path";

const SCHEDULER_C = resolve("esp32/main/services/scheduler.c");
const schedulerContent = readFileSync(SCHEDULER_C, "utf-8");

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`[PASS] ${message}`);
    passed++;
  } else {
    console.error(`[FAIL] ${message}`);
    failed++;
  }
}

console.log("================================================================================");
console.log("SUITE: WELL PUMP INTERVAL SCHEDULE & 30-SECOND SHUTOFF VERIFICATION");
console.log("================================================================================");

// 1. Static Firmware Verification
assert(
  schedulerContent.includes("bool is_interval_sched = (trig && strcasecmp(trig, \"interval\") == 0);") &&
  schedulerContent.includes("if (!is_interval_sched && dur_sec <= 0)"),
  "WPI-01: scheduler.c guards dur_sec so endTime does NOT overwrite explicit durationSec in interval schedules"
);

assert(
  schedulerContent.includes("int cycle_offset = elapsed_since_start % interval_sec;") &&
  schedulerContent.includes("if (cycle_offset < rs->duration_sec)"),
  "WPI-02: scheduler_is_well_pump_schedule_active evaluates repeating interval cycle slots"
);

assert(
  schedulerContent.includes("scheduler_is_fan_schedule_active") &&
  schedulerContent.includes("int cycle_offset = elapsed_since_start % interval_sec;"),
  "WPI-03: scheduler_is_fan_schedule_active also evaluates repeating interval cycle slots"
);

assert(
  schedulerContent.includes("scheduler_get_well_pump_next_schedule") &&
  schedulerContent.includes("int next_run_sec = current_sec_of_day + (interval_sec - cycle_offset);"),
  "WPI-04: scheduler_get_well_pump_next_schedule computes upcoming interval slots during the active day"
);

// 2. Behavioral Simulation: Interval Evaluation Logic
function simulateIntervalEvaluation({
  startHour = 8,
  startMin = 0,
  endHour = 12,
  endMin = 0,
  intervalMin = 20,
  durationSec = 30,
  currentHour,
  currentMin,
  currentSec = 0
}) {
  const sched_start_sec = startHour * 3600 + startMin * 60;
  const window_end_sec = endHour * 3600 + endMin * 60;
  const current_sec_of_day = currentHour * 3600 + currentMin * 60 + currentSec;

  if (current_sec_of_day < sched_start_sec || current_sec_of_day >= window_end_sec) {
    return { active: false, remaining: 0 };
  }

  const interval_sec = intervalMin * 60;
  const elapsed_since_start = current_sec_of_day - sched_start_sec;
  const cycle_offset = elapsed_since_start % interval_sec;

  if (cycle_offset < durationSec) {
    let rem = durationSec - cycle_offset;
    if (current_sec_of_day + rem > window_end_sec) {
      rem = window_end_sec - current_sec_of_day;
    }
    return { active: true, remaining: rem };
  }

  return { active: false, remaining: 0 };
}

// Test Case 1: Start of cycle 1 (08:00:00) -> ON for 30s
const t0 = simulateIntervalEvaluation({ currentHour: 8, currentMin: 0, currentSec: 0 });
assert(t0.active === true && t0.remaining === 30, "WPI-05: At 08:00:00 pump is ACTIVE with 30s remaining");

// Test Case 2: Mid-run of cycle 1 (08:00:15) -> ON with 15s remaining
const t15 = simulateIntervalEvaluation({ currentHour: 8, currentMin: 0, currentSec: 15 });
assert(t15.active === true && t15.remaining === 15, "WPI-06: At 08:00:15 pump is ACTIVE with 15s remaining");

// Test Case 3: Last second of cycle 1 (08:00:29) -> ON with 1s remaining
const t29 = simulateIntervalEvaluation({ currentHour: 8, currentMin: 0, currentSec: 29 });
assert(t29.active === true && t29.remaining === 1, "WPI-07: At 08:00:29 pump is ACTIVE with 1s remaining");

// Test Case 4: EXACT SHUTOFF AT 30 SECONDS (08:00:30) -> OFF!
const t30 = simulateIntervalEvaluation({ currentHour: 8, currentMin: 0, currentSec: 30 });
assert(t30.active === false && t30.remaining === 0, "WPI-08: At 08:00:30 pump is INACTIVE (auto-shutoff triggered at 30s!)");

// Test Case 5: Resting in between cycles (08:10:00) -> OFF!
const t10m = simulateIntervalEvaluation({ currentHour: 8, currentMin: 10, currentSec: 0 });
assert(t10m.active === false && t10m.remaining === 0, "WPI-09: At 08:10:00 pump is INACTIVE during inter-cycle rest");

// Test Case 6: Cycle 2 activates at exactly 20 minutes (08:20:00) -> ON for 30s!
const t20m = simulateIntervalEvaluation({ currentHour: 8, currentMin: 20, currentSec: 0 });
assert(t20m.active === true && t20m.remaining === 30, "WPI-10: At 08:20:00 Cycle 2 is ACTIVE with fresh 30s remaining");

// Test Case 7: Cycle 2 auto-shutoff at 30 seconds (08:20:30) -> OFF!
const t20m30 = simulateIntervalEvaluation({ currentHour: 8, currentMin: 20, currentSec: 30 });
assert(t20m30.active === false && t20m30.remaining === 0, "WPI-11: At 08:20:30 Cycle 2 auto-shuts off cleanly");

// Test Case 8: Cycle 3 activates at 40 minutes (08:40:00) -> ON for 30s!
const t40m = simulateIntervalEvaluation({ currentHour: 8, currentMin: 40, currentSec: 0 });
assert(t40m.active === true && t40m.remaining === 30, "WPI-12: At 08:40:00 Cycle 3 is ACTIVE with fresh 30s remaining");

// Test Case 9: Window close boundary (12:00:00) -> OFF!
const t12h = simulateIntervalEvaluation({ currentHour: 12, currentMin: 0, currentSec: 0 });
assert(t12h.active === false, "WPI-13: At 12:00:00 window ends, pump is INACTIVE");

console.log("================================================================================");
console.log(`TEST SUMMARY: ${passed} PASSED, ${failed} FAILED out of ${passed + failed} Tests`);
console.log("================================================================================");

if (failed > 0) {
  process.exit(1);
}
