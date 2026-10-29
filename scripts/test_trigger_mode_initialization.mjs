import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Verify file syntax & exports
import { resolveFertigationTrigger, resolveWellPumpTrigger } from "../src/lib/scheduleTriggers.ts";

console.log("================================================================================");
console.log("SUITE: TRIGGER MODE INITIALIZATION AUDIT & VERIFICATION ON EDIT SCHEDULE");
console.log("================================================================================");

let passed = 0;
let failed = 0;

function check(testName, fn) {
  try {
    fn();
    console.log(`[PASS] ${testName}`);
    passed++;
  } catch (err) {
    console.error(`[FAIL] ${testName}`);
    console.error(err);
    failed++;
  }
}

// -----------------------------------------------------------------------------
// PART A: FERTIGATION SCHEDULE TRIGGER RESOLUTION (4 ACTUAL MODES)
// Modes: "specific-time" | "days-of-week" | "interval" | "specific-date"
// -----------------------------------------------------------------------------
console.log("\n--- PART A: Fertigation Schedule Triggers (4 Modes) ---");

// 1. SPECIFIC TIME MODE
check("A1. Fertigation: Default create mode (null/undefined) resolves to 'specific-time'", () => {
  assert.equal(resolveFertigationTrigger(null), "specific-time");
  assert.equal(resolveFertigationTrigger(undefined), "specific-time");
});

check("A2. Fertigation: Direct string 'specific-time' resolves correctly", () => {
  const sched = {
    id: "fert-1",
    name: "Pagi Segar",
    trigger: "specific-time",
    time: "06:00",
    repeat: "Every Day",
  };
  assert.equal(resolveFertigationTrigger(sched), "specific-time");
});

check("A3. Fertigation: Firmware object { type: 'DAILY' } with 'Every Day' resolves to 'specific-time'", () => {
  const schedFromEsp32 = {
    id: "fert-2",
    name: "Pagi Segar",
    trigger: { type: "DAILY", hour: 6, minute: 0, daysOfWeek: 127 },
    time: "06:00",
    repeat: "Every Day",
  };
  assert.equal(resolveFertigationTrigger(schedFromEsp32), "specific-time");
});

check("A4. Fertigation: Firmware object { type: 'DAILY' } with 'Every Weekday' resolves to 'specific-time'", () => {
  const schedFromEsp32 = {
    id: "fert-3",
    name: "Weekday Feed",
    trigger: { type: "DAILY", hour: 7, minute: 0, daysOfWeek: 31 },
    time: "07:00",
    repeat: "Every Weekday",
  };
  assert.equal(resolveFertigationTrigger(schedFromEsp32), "specific-time");
});

// 2. DAYS OF WEEK MODE
check("A5. Fertigation: Direct string 'days-of-week' resolves correctly", () => {
  const sched = {
    id: "fert-4",
    name: "Selang Seling",
    trigger: "days-of-week",
    time: "06:00",
    repeat: "Mon, Wed, Fri",
  };
  assert.equal(resolveFertigationTrigger(sched), "days-of-week");
});

check("A6. Fertigation: Firmware object { type: 'DAILY' } with comma-separated days resolves to 'days-of-week'", () => {
  const schedFromEsp32 = {
    id: "fert-5",
    name: "Jadwal Ganjil",
    trigger: { type: "DAILY", hour: 6, minute: 0, daysOfWeek: 21 },
    time: "06:00",
    repeat: "Mon, Wed, Fri",
  };
  assert.equal(resolveFertigationTrigger(schedFromEsp32), "days-of-week");
});

check("A7. Fertigation: Single day selected (e.g. 'Tue') in repeat resolves to 'days-of-week'", () => {
  const schedSingleDay = {
    id: "fert-6",
    name: "Selasa Saja",
    trigger: { type: "DAILY", hour: 6, minute: 0, daysOfWeek: 2 },
    time: "06:00",
    repeat: "Tue",
  };
  assert.equal(resolveFertigationTrigger(schedSingleDay), "days-of-week");
});

// 3. INTERVAL MODE
check("A8. Fertigation: Direct string 'interval' resolves correctly", () => {
  const sched = {
    id: "fert-7",
    name: "Interval Siang",
    trigger: "interval",
    time: "08:00",
    endTime: "16:00",
    intervalMin: 120,
    repeat: "Every Day",
  };
  assert.equal(resolveFertigationTrigger(sched), "interval");
});

check("A9. Fertigation: Firmware object { type: 'INTERVAL' } resolves to 'interval'", () => {
  const schedFromEsp32 = {
    id: "fert-8",
    name: "Interval Siang",
    trigger: { type: "INTERVAL", intervalMin: 240, startTime: "06:00", endTime: "12:00" },
    time: "06:00",
    endTime: "12:00",
    intervalMin: 240,
    repeat: "Interval",
  };
  assert.equal(resolveFertigationTrigger(schedFromEsp32), "interval");
});

check("A10. Fertigation: Schedule with intervalHours resolves to 'interval'", () => {
  const schedHours = {
    id: "fert-9",
    name: "Interval 4 Jam",
    trigger: { type: "DAILY", hour: 6, minute: 0 },
    time: "06:00",
    endTime: "18:00",
    intervalHours: 4,
    repeat: "Every Day",
  };
  assert.equal(resolveFertigationTrigger(schedHours), "interval");
});

// 4. SPECIFIC DATE MODE
check("A11. Fertigation: Direct string 'specific-date' resolves correctly", () => {
  const sched = {
    id: "fert-10",
    name: "Uji Panen",
    trigger: "specific-date",
    time: "09:00",
    date: "2026-11-15",
    repeat: "Once",
  };
  assert.equal(resolveFertigationTrigger(sched), "specific-date");
});

check("A12. Fertigation: Firmware object { type: 'ONCE' } resolves to 'specific-date'", () => {
  const schedFromEsp32 = {
    id: "fert-11",
    name: "Uji Panen",
    trigger: { type: "ONCE", timestamp: 1794733200 },
    time: "09:00",
    date: "2026-11-15",
    repeat: "Once",
  };
  assert.equal(resolveFertigationTrigger(schedFromEsp32), "specific-date");
});


// -----------------------------------------------------------------------------
// PART B: WELL PUMP SCHEDULE TRIGGER RESOLUTION (3 ACTUAL MODES)
// Modes: "time" | "days" | "interval"
// -----------------------------------------------------------------------------
console.log("\n--- PART B: Well Pump Schedule Triggers (3 Modes) ---");

// 1. TIME MODE
check("B1. Well Pump: Default create mode (null/undefined) resolves to 'time'", () => {
  assert.equal(resolveWellPumpTrigger(null), "time");
  assert.equal(resolveWellPumpTrigger(undefined), "time");
});

check("B2. Well Pump: Direct string 'time' resolves correctly", () => {
  const sched = {
    id: "pump-1",
    task: "Isi Tangki Pagi",
    trigger: "time",
    time: "08:00",
    repeat: "Every Day",
  };
  assert.equal(resolveWellPumpTrigger(sched), "time");
});

check("B3. Well Pump: Firmware object { type: 'DAILY' } resolves to 'time'", () => {
  const schedFromEsp32 = {
    id: "pump-2",
    task: "Isi Tangki Pagi",
    trigger: { type: "DAILY", hour: 8, minute: 0, daysOfWeek: 127 },
    time: "08:00",
    repeat: "Every Day",
  };
  assert.equal(resolveWellPumpTrigger(schedFromEsp32), "time");
});

// 2. DAYS MODE
check("B4. Well Pump: Direct string 'days' with days array resolves correctly", () => {
  const sched = {
    id: "pump-3",
    task: "Pengisian Berkala",
    trigger: "days",
    time: "08:00",
    days: ["Mon", "Wed", "Fri"],
    repeat: "Mon, Wed, Fri",
  };
  assert.equal(resolveWellPumpTrigger(sched), "days");
});

check("B5. Well Pump: Firmware object { type: 'DAILY' } with days array resolves to 'days'", () => {
  const schedFromEsp32 = {
    id: "pump-4",
    task: "Pengisian Berkala",
    trigger: { type: "DAILY", hour: 8, minute: 0, daysOfWeek: 21 },
    time: "08:00",
    days: ["Mon", "Wed", "Fri"],
    repeat: "Mon, Wed, Fri",
  };
  assert.equal(resolveWellPumpTrigger(schedFromEsp32), "days");
});

check("B6. Well Pump: Single day selected (e.g. days: ['Mon']) resolves to 'days'", () => {
  const schedSingleDay = {
    id: "pump-5",
    task: "Senin Bersih",
    trigger: { type: "DAILY", hour: 8, minute: 0, daysOfWeek: 1 },
    time: "08:00",
    days: ["Mon"],
    repeat: "Mon",
  };
  assert.equal(resolveWellPumpTrigger(schedSingleDay), "days");
});

// 3. INTERVAL MODE
check("B7. Well Pump: Direct string 'interval' resolves correctly", () => {
  const sched = {
    id: "pump-6",
    task: "Siklus Rutin",
    trigger: "interval",
    time: "08:00",
    endTime: "12:00",
    intervalMin: 30,
    repeat: "Every Day",
  };
  assert.equal(resolveWellPumpTrigger(sched), "interval");
});

check("B8. Well Pump: Firmware object { type: 'INTERVAL' } resolves to 'interval'", () => {
  const schedFromEsp32 = {
    id: "pump-7",
    task: "Siklus Rutin",
    trigger: { type: "INTERVAL", intervalMin: 30, startTime: "08:00", endTime: "12:00" },
    time: "08:00",
    endTime: "12:00",
    intervalMin: 30,
    repeat: "Interval",
  };
  assert.equal(resolveWellPumpTrigger(schedFromEsp32), "interval");
});

check("B9. Well Pump: Schedule with intervalMin > 0 resolves to 'interval'", () => {
  const schedInt = {
    id: "pump-8",
    task: "Interval 20m",
    trigger: { type: "DAILY", hour: 8, minute: 0 },
    time: "08:00",
    endTime: "12:00",
    intervalMin: 20,
    repeat: "Every Day",
  };
  assert.equal(resolveWellPumpTrigger(schedInt), "interval");
});


// -----------------------------------------------------------------------------
// PART C: DRAWER IMPLEMENTATION AUDIT & STATE ISOLATION
// -----------------------------------------------------------------------------
console.log("\n--- PART C: Drawer Implementation & Lifecycle Audit ---");

const fertDrawerCode = fs.readFileSync(path.resolve("src/components/schedule/AddFertigationDrawer.tsx"), "utf-8");
const pumpDrawerCode = fs.readFileSync(path.resolve("src/components/schedule/AddWellPumpDrawer.tsx"), "utf-8");

check("C1. Fertigation Drawer: uses resolveFertigationTrigger for useState initialization", () => {
  assert.ok(
    fertDrawerCode.includes("const [trigger, setTrigger] = useState<TriggerType>(() => resolveFertigationTrigger(initial));"),
    "FAIL: AddFertigationDrawer useState must initialize trigger using resolveFertigationTrigger(initial)"
  );
});

check("C2. Fertigation Drawer: resets loadedFor when drawer is closed (!open)", () => {
  assert.ok(
    fertDrawerCode.includes("if (!open) {\n      setLoadedFor(null);\n      return;\n    }"),
    "FAIL: AddFertigationDrawer must reset loadedFor to null when !open to prevent stale state"
  );
});

check("C3. Fertigation Drawer: updates trigger with resolveFertigationTrigger on open", () => {
  assert.ok(
    fertDrawerCode.includes("setTrigger(resolveFertigationTrigger(initial));"),
    "FAIL: AddFertigationDrawer must call setTrigger(resolveFertigationTrigger(initial)) when opening"
  );
});

check("C4. Fertigation Drawer: dirty check uses resolveFertigationTrigger to avoid false dirty on open", () => {
  assert.ok(
    fertDrawerCode.includes("trigger !== resolveFertigationTrigger(initial)"),
    "FAIL: AddFertigationDrawer dirty check must compare against resolveFertigationTrigger(initial)"
  );
});

check("C5. Well Pump Drawer: uses resolveWellPumpTrigger for useState initialization", () => {
  assert.ok(
    pumpDrawerCode.includes('const [trigger, setTrigger] = useState<"time" | "days" | "interval">(() => resolveWellPumpTrigger(initial));'),
    "FAIL: AddWellPumpDrawer useState must initialize trigger using resolveWellPumpTrigger(initial)"
  );
});

check("C6. Well Pump Drawer: resets loadedFor when drawer is closed (!open)", () => {
  assert.ok(
    pumpDrawerCode.includes("if (!open) {\n      setLoadedFor(null);\n      return;\n    }"),
    "FAIL: AddWellPumpDrawer must reset loadedFor to null when !open to prevent stale state"
  );
});

check("C7. Well Pump Drawer: updates trigger with resolveWellPumpTrigger on open", () => {
  assert.ok(
    pumpDrawerCode.includes("const trig = resolveWellPumpTrigger(initial);\n      setTrigger(trig);"),
    "FAIL: AddWellPumpDrawer must resolve trigger using resolveWellPumpTrigger(initial) when opening"
  );
});

check("C8. Well Pump Drawer: dirty check uses resolveWellPumpTrigger to avoid false dirty on open", () => {
  assert.ok(
    pumpDrawerCode.includes("const initialTrig = resolveWellPumpTrigger(initial);") &&
    pumpDrawerCode.includes("trigger !== initialTrig"),
    "FAIL: AddWellPumpDrawer dirty check must compare against resolveWellPumpTrigger(initial)"
  );
});

// -----------------------------------------------------------------------------
// PART D: SIMULATING SWITCHING BETWEEN DIFFERENT SCHEDULES
// -----------------------------------------------------------------------------
console.log("\n--- PART D: Simulating Switching Between Schedules (No Stale Carryover) ---");

check("D1. Switching Fertigation: Interval schedule -> Days-of-Week schedule -> Specific Time", () => {
  const sched1Interval = {
    id: "fert-101",
    name: "Jadwal 1 (Interval)",
    trigger: { type: "INTERVAL", intervalMin: 180 },
    time: "06:00",
    endTime: "15:00",
    intervalMin: 180,
    repeat: "Interval",
  };
  const sched2Days = {
    id: "fert-102",
    name: "Jadwal 2 (Hari)",
    trigger: { type: "DAILY", daysOfWeek: 21 },
    time: "07:30",
    repeat: "Mon, Wed, Fri",
  };
  const sched3Time = {
    id: "fert-103",
    name: "Jadwal 3 (Harian)",
    trigger: { type: "DAILY", daysOfWeek: 127 },
    time: "09:00",
    repeat: "Every Day",
  };

  // Step 1: Open Sched 1 -> should resolve to interval
  assert.equal(resolveFertigationTrigger(sched1Interval), "interval");
  // Step 2: Close drawer and open Sched 2 -> should resolve to days-of-week
  assert.equal(resolveFertigationTrigger(sched2Days), "days-of-week");
  // Step 3: Close drawer and open Sched 3 -> should resolve to specific-time
  assert.equal(resolveFertigationTrigger(sched3Time), "specific-time");
  // Step 4: Open Create Schedule -> should resolve to default specific-time
  assert.equal(resolveFertigationTrigger(null), "specific-time");
});

check("D2. Switching Well Pump: Interval schedule -> Days schedule -> Time schedule", () => {
  const pump1Interval = {
    id: "pump-101",
    task: "Pompa 1 (Interval)",
    trigger: { type: "INTERVAL", intervalMin: 30 },
    time: "08:00",
    endTime: "12:00",
    intervalMin: 30,
    repeat: "Interval",
  };
  const pump2Days = {
    id: "pump-102",
    task: "Pompa 2 (Hari)",
    trigger: { type: "DAILY", daysOfWeek: 10 },
    time: "10:00",
    days: ["Tue", "Thu"],
    repeat: "Tue, Thu",
  };
  const pump3Time = {
    id: "pump-103",
    task: "Pompa 3 (Waktu)",
    trigger: { type: "DAILY", daysOfWeek: 127 },
    time: "07:00",
    repeat: "Every Day",
  };

  // Step 1: Open Sched 1 -> should resolve to interval
  assert.equal(resolveWellPumpTrigger(pump1Interval), "interval");
  // Step 2: Close drawer and open Sched 2 -> should resolve to days
  assert.equal(resolveWellPumpTrigger(pump2Days), "days");
  // Step 3: Close drawer and open Sched 3 -> should resolve to time
  assert.equal(resolveWellPumpTrigger(pump3Time), "time");
  // Step 4: Open Create Schedule -> should resolve to default time
  assert.equal(resolveWellPumpTrigger(null), "time");
});

console.log("\n================================================================================");
console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log("================================================================================");

if (failed > 0) {
  process.exit(1);
}
