import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import {
  buildFertigationPairedRows,
  subtractMinutes,
  addMinutes,
  parseTimeToMinutes,
  formatMinutesToTime,
} from "../src/lib/fertigationPairedRows.ts";

console.log("=== TEST SUITE: FERTIGATION PAIRED ROWS & SCHEDULE TAB ===");

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    failed++;
  }
}

// 1. Time arithmetic
test("1. Time arithmetic functions (parse, format, add, subtract)", () => {
  assert.strictEqual(parseTimeToMinutes("06:00"), 360);
  assert.strictEqual(parseTimeToMinutes("00:00"), 0);
  assert.strictEqual(parseTimeToMinutes("23:59"), 1439);

  assert.strictEqual(formatMinutesToTime(360), "06:00");
  assert.strictEqual(formatMinutesToTime(0), "00:00");
  assert.strictEqual(formatMinutesToTime(1439), "23:59");

  assert.strictEqual(subtractMinutes("06:00", 15), "05:45");
  assert.strictEqual(subtractMinutes("00:10", 15), "23:55"); // wrap midnight

  assert.strictEqual(addMinutes("05:45", 15), "06:00");
  assert.strictEqual(addMinutes("23:55", 15), "00:10"); // wrap midnight
});

// 2. buildFertigationPairedRows outputs exactly 1 unified row per schedule
test("2. buildFertigationPairedRows generates 1 unified row: Fertigasi as single unit with mixing", () => {
  const dummyGreenhouses = [
    { id: "gh-1", code: "GH-1", name: "Greenhouse 1" },
  ];

  const dummySchedule = {
    id: "fert-001",
    name: "Pagi Standar",
    ghId: "gh-1",
    time: "06:00",
    repeat: "Every Day",
    targetWaterL: 80,
    dosingAml: 150,
    dosingBml: 150,
    mixingLeadTimeMinutes: 15,
    enabled: true,
    status: "scheduled",
    kind: "fertigation",
  };

  const rows = buildFertigationPairedRows([dummySchedule], dummyGreenhouses, 300); // current: 05:00
  assert.strictEqual(rows.length, 1, "Must produce exactly 1 unified row");

  const fertRow = rows[0];

  // Unified Fertigasi row
  assert.strictEqual(fertRow.pairedRowRole, "fertigation");
  assert.strictEqual(fertRow.kind, "fertigation");
  assert.strictEqual(fertRow.time, "06:00");
  assert.strictEqual(fertRow.mixingTime, "05:45");
  assert.strictEqual(fertRow.mixingLeadTimeMinutes, 15);
  assert.strictEqual(fertRow.name, "Pagi Standar");
  assert.match(fertRow.detail, /Distribusi Nutrisi/);
  assert.strictEqual(fertRow.sortKey, "06:00_1_fert");
});

// 3. Tab "Jadwal Fertigasi" is present in Schedule Page
test("3. Tab 'Jadwal Fertigasi' is present in schedule page tab bar", () => {
  const file = fs.readFileSync(path.resolve("src/app/schedule/page.tsx"), "utf8");
  assert.match(file, /label:\s*"Jadwal Fertigasi"/, "Tab label must be 'Jadwal Fertigasi'");
  assert.match(file, /buildFertigationPairedRows/, "Must use buildFertigationPairedRows for fertigation tab");
});

// 4. Reset Log Fertigasi button is present in FertigationMixingLogContainer
test("4. Reset Log Fertigasi button & confirm dialog is present in FertigationMixingLogContainer", () => {
  const file = fs.readFileSync(path.resolve("src/components/fertigation/FertigationMixingLogContainer.tsx"), "utf8");
  assert.match(file, /Reset Log Fertigasi/, "Reset Log button must be present in container");
  assert.match(file, /confirmResetLogs/, "Reset handler must be present");
  assert.match(file, /localStorage\.removeItem\(STORAGE_KEY\)/, "Must remove storage key on reset");
});

// 5. Trigger / Schedule Time column is present in FertigationTransferTable
test("5. Column 'Trigger / Schedule Time' is present in FertigationTransferTable", () => {
  const file = fs.readFileSync(path.resolve("src/components/fertigation/FertigationTransferTable.tsx"), "utf8");
  assert.match(file, /<th[^>]*>Trigger \/ Schedule Time<\/th>/, "Must contain 'Trigger / Schedule Time' table header");
  assert.match(file, /INTERVAL/, "Must render INTERVAL badge");
  assert.match(file, /SPECIFIC TIME/, "Must render SPECIFIC TIME badge");
});

// 6. buildFertigationPairedRows carries trigger information
test("6. buildFertigationPairedRows populates trigger field", () => {
  const dummyGreenhouses = [{ id: "gh-1", code: "GH-1", name: "Greenhouse 1" }];
  const intervalSched = {
    id: "fert-002",
    name: "Sore Interval",
    ghId: "gh-1",
    time: "14:00",
    trigger: "interval",
    intervalMin: 90,
    repeat: "Every Day",
    targetWaterL: 60,
    enabled: true,
    status: "scheduled",
  };
  const rows = buildFertigationPairedRows([intervalSched], dummyGreenhouses, 300);
  assert.strictEqual(rows[0].trigger, "interval");
  assert.strictEqual(rows[0].intervalMin, 90);
});

console.log(`\n======================================================`);
console.log(`TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
if (failed > 0) process.exit(1);
