import assert from "node:assert";
import { stripPrefixes, buildFertigationPairedRows } from "../src/lib/fertigationPairedRows.ts";
import { isScheduleActiveOnDate, parseClockToMinutes } from "../src/components/timeline/TimelineEngine.ts";

console.log("=== TEST SUITE: SCHEDULE NO DOUBLE, ONLY TODAY & TIMELINE ACTIVE ===");

// 1. stripPrefixes test
console.log("Test 1: stripPrefixes");
assert.strictEqual(stripPrefixes("[Fertigasi] [Fertigasi] test 1"), "test 1");
assert.strictEqual(stripPrefixes("[Mixing] [Mixing] test 1"), "test 1");
assert.strictEqual(stripPrefixes("[Mixing] test 1"), "test 1");
assert.strictEqual(stripPrefixes("[Fertigasi] test 1"), "test 1");
assert.strictEqual(stripPrefixes("test 1"), "test 1");
console.log("PASS: stripPrefixes works recursively");

// 2. buildFertigationPairedRows with 2 items from ESP32 produces EXACTLY 1 unified row (fertigasi dengan mixing)
console.log("Test 2: buildFertigationPairedRows 1 unified row");
const schedules = [
  {
    id: "mix-123",
    ghId: "gh-01",
    name: "[Mixing] test 1",
    time: "11:47",
    targetFertigationTime: "12:02",
    mixingLeadTimeMinutes: 15,
    enabled: true,
    onlyToday: true,
  },
  {
    id: "fert-123",
    ghId: "gh-01",
    name: "[Fertigasi] test 1",
    time: "12:02",
    mixingLeadTimeMinutes: 15,
    enabled: true,
    onlyToday: true,
  },
];
const greenhouses = [{ id: "gh-01", code: "GH-01", name: "Greenhouse 01" }];
// Current time: 12:02 (722 minutes)
const rows = buildFertigationPairedRows(schedules, greenhouses, 722);
console.log(`Generated rows count: ${rows.length}`);
assert.strictEqual(rows.length, 1, "Must produce exactly 1 unified row for table!");
assert.strictEqual(rows[0].pairedRowRole, "fertigation");
assert.strictEqual(rows[0].name, "test 1");
assert.strictEqual(rows[0].time, "12:02");
assert.strictEqual(rows[0].mixingTime, "11:47");
console.log("PASS: Exactly 1 unified row produced for schedule");

// 3. nextRun with onlyToday remains Today
console.log("Test 3: nextRun for onlyToday remains Today");
assert.ok(rows[0].nextRun.includes("Today 12:02"), `Next run should be Today 12:02, got ${rows[0].nextRun}`);
assert.ok(!rows[0].nextRun.includes("Tomorrow"), "Next run must NOT be Tomorrow");
console.log("PASS: nextRun remains Today for onlyToday schedule");

// 4. isScheduleActiveOnDate with onlyToday
console.log("Test 4: isScheduleActiveOnDate with onlyToday");
const today = new Date(2026, 9, 15); // Oct 15, 2026
const tomorrow = new Date(2026, 9, 16);
const sched = {
  enabled: true,
  time: "11:47",
  onlyToday: true,
  repeat: "Every Day",
  nextRun: "Today 11:47",
};
assert.strictEqual(isScheduleActiveOnDate(sched, today, today), true, "Must be active on today");
assert.strictEqual(isScheduleActiveOnDate(sched, tomorrow, today), false, "Must NOT be active on tomorrow when onlyToday is true");
console.log("PASS: isScheduleActiveOnDate strictly activates only on today");

console.log("======================================================");
console.log("ALL TESTS PASSED SUCCESSFULLY!");
