import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const drawerPath = path.resolve("src/components/schedule/AddWellPumpDrawer.tsx");
const content = fs.readFileSync(drawerPath, "utf-8");

console.log("=== VERIFYING ADD WELL PUMP DRAWER CLEANUP ===");

// 1. Verify Flow Rate is removed
assert.ok(!content.includes("Flow Rate"), "FAIL: 'Flow Rate' should not appear in AddWellPumpDrawer");
assert.ok(!content.includes("12.4"), "FAIL: Flow Rate value '12.4' should not appear");
console.log("✓ PASS: 'Flow Rate' removed from Pump Configuration");

// 2. Verify Target Volume is removed
assert.ok(!content.includes("Target Volume"), "FAIL: 'Target Volume' should not appear in AddWellPumpDrawer");
assert.ok(!content.includes("setTargetL"), "FAIL: 'setTargetL' should not appear in AddWellPumpDrawer");
assert.ok(!content.includes("errors.targetL"), "FAIL: 'errors.targetL' should not appear in AddWellPumpDrawer");
assert.ok(!/\btargetL\b/.test(content), "FAIL: 'targetL' variable should not appear in AddWellPumpDrawer");
console.log("✓ PASS: 'Target Volume (optional)' and targetL state removed from Pump Operation");

// 3. Verify Radar Sensor Behavior section is removed
assert.ok(!content.includes("Radar Sensor Behavior"), "FAIL: 'Radar Sensor Behavior' section title should not appear");
assert.ok(!content.includes("Use radar sensor as pump interlock"), "FAIL: 'Use radar sensor as pump interlock' should not appear");
assert.ok(!content.includes("Dalam Pengisian"), "FAIL: 'Dalam Pengisian' status should not appear");
assert.ok(!content.includes("Penuh"), "FAIL: 'Penuh' status should not appear");
assert.ok(!content.includes("Tank is still filling"), "FAIL: Radar description should not appear");
assert.ok(!content.includes("Tank is full — pump must remain OFF"), "FAIL: Radar description should not appear");
assert.ok(!content.includes("useRadar"), "FAIL: 'useRadar' state should not appear in AddWellPumpDrawer");
assert.ok(!content.includes("<Toggle"), "FAIL: Toggle primitive should not appear in AddWellPumpDrawer");
console.log("✓ PASS: 'Radar Sensor Behavior', checkbox, statuses, and explanations completely removed");

// 4. Verify Max Runtime and Pump Configuration section are removed
assert.ok(!content.includes("Max Runtime"), "FAIL: 'Max Runtime' should not appear in AddWellPumpDrawer");
assert.ok(!content.includes("Pump Configuration"), "FAIL: 'Pump Configuration' should not appear in AddWellPumpDrawer");
console.log("✓ PASS: 'Max Runtime' and 'Pump Configuration' section completely removed");

// 5. Verify required elements are preserved
assert.ok(content.includes("Task Name"), "FAIL: 'Task Name' must be preserved");
assert.ok(content.includes("Target Pump"), "FAIL: 'Target Pump' must be preserved");
assert.ok(content.includes('title="Time" subtitle="Daily at a set time"'), "FAIL: Trigger 'Time' must be preserved");
assert.ok(content.includes('title="Days" subtitle="Selected weekdays"'), "FAIL: Trigger 'Days' must be preserved");
assert.ok(content.includes('title="Interval" subtitle="Every N minutes"'), "FAIL: Trigger 'Interval' must be preserved");
assert.ok(content.includes("Start Time"), "FAIL: 'Start Time' must be preserved");
assert.ok(content.includes("Repeat"), "FAIL: 'Repeat' must be preserved");
assert.ok(content.includes("Duration"), "FAIL: 'Duration' must be preserved");
console.log("✓ PASS: All required schedule elements preserved (Task Name, Target Pump, Trigger options, Start Time, Repeat, Duration)");

// 6. Verify Section numbers are 1, 2, 3
assert.ok(content.includes('Header index={1} title="Schedule Information"'), "FAIL: Section 1 should be Schedule Information");
assert.ok(content.includes('Header index={2} title="Trigger / Schedule Time"'), "FAIL: Section 2 should be Trigger / Schedule Time");
assert.ok(content.includes('Header index={3} title="Pump Operation"'), "FAIL: Section 3 should be Pump Operation");
assert.ok(!content.includes("Header index={4}"), "FAIL: Section 4 should not exist");
assert.ok(!content.includes("Header index={5}"), "FAIL: Section 5 should not exist");
console.log("✓ PASS: Section numbering correctly updated (1 to 3)");

// 6. Verify submission shape compatibility
assert.ok(content.includes("onSubmit("), "FAIL: onSubmit function call preserved");
assert.ok(content.includes("complexId,"), "FAIL: complexId in payload");
assert.ok(content.includes("task: task.trim()"), "FAIL: task in payload");
assert.ok(content.includes("pump,"), "FAIL: pump in payload");
assert.ok(content.includes("durationMin: durMin,"), "FAIL: durationMin in payload");
assert.ok(content.includes("durationSec: durSec,"), "FAIL: durationSec in payload");
assert.ok(content.includes("targetLiters: initial?.targetLiters,"), "FAIL: targetLiters properly handled for compatibility");
console.log("✓ PASS: Payload shape and compatibility preserved");

console.log("\nALL ADD WELL PUMP DRAWER CHECKS PASSED (100%)!");
