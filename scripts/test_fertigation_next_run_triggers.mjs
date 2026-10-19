import assert from "node:assert";
import {
  calculateScheduleNextRun,
  calculateWaterTransferNextRun,
  getUpcomingSchedule,
  extractNextScheduleDisplayTime,
  buildFertigationPairedRows,
  parseTimeToMinutes,
  formatMinutesToTime,
} from "../src/lib/fertigationPairedRows.ts";

console.log("=== TEST SUITE: FERTIGATION NEXT RUN & TRIGGER SYNCHRONIZATION ===");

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

// Fixed reference date: Monday, October 19, 2026 at 09:30 AM (570 minutes from midnight)
// Day of week: 1 (Monday)
const refDate = new Date(2026, 9, 19, 9, 30, 0); // Month 9 is October (0-indexed)
const refMinutes = 9 * 60 + 30; // 570 mins

// 1. SPECIFIC-TIME TRIGGER: Daily
test("1. Specific-time: 'Every Day' future & past times", () => {
  // Future today: 14:00 (840 mins > 570 mins)
  const schedFuture = {
    id: "s1",
    name: "Jadwal Siang",
    ghId: "gh-1",
    time: "14:00",
    trigger: "specific-time",
    repeat: "Every Day",
    enabled: true,
    status: "scheduled",
  };
  const resFuture = calculateScheduleNextRun(schedFuture, refDate, refMinutes);
  assert.strictEqual(resFuture.nextRun, "Today 14:00");
  assert.strictEqual(resFuture.status, "scheduled");
  assert.strictEqual(resFuture.isPast, false);

  // Past today: 06:00 (360 mins < 570 mins)
  const schedPast = {
    id: "s2",
    name: "Jadwal Pagi",
    ghId: "gh-1",
    time: "06:00",
    trigger: "specific-time",
    repeat: "Every Day",
    enabled: true,
    status: "scheduled",
  };
  const resPast = calculateScheduleNextRun(schedPast, refDate, refMinutes);
  assert.strictEqual(resPast.nextRun, "Tomorrow 06:00");
  assert.strictEqual(resPast.status, "missed");
  assert.strictEqual(resPast.isPast, true);
});

// 2. SPECIFIC-TIME TRIGGER: Once / Only Today
test("2. Specific-time: 'Once' / onlyToday behavior", () => {
  // Future today
  const sFutureOnce = {
    id: "s-once-1",
    name: "Sekali Saja Siang",
    ghId: "gh-1",
    time: "15:00",
    trigger: "specific-time",
    repeat: "Once",
    enabled: true,
    status: "scheduled",
  };
  const resOnceFuture = calculateScheduleNextRun(sFutureOnce, refDate, refMinutes);
  assert.strictEqual(resOnceFuture.nextRun, "Today 15:00");

  // Past today without completion -> missed, nextRun is "–"
  const sPastOnce = {
    id: "s-once-2",
    name: "Sekali Saja Pagi",
    ghId: "gh-1",
    time: "07:00",
    trigger: "specific-time",
    repeat: "Once",
    enabled: true,
    status: "scheduled",
  };
  const resOncePast = calculateScheduleNextRun(sPastOnce, refDate, refMinutes);
  assert.strictEqual(resOncePast.nextRun, "–");
  assert.strictEqual(resOncePast.status, "missed");

  // Past today with completion -> completed, nextRun is "Completed"
  const sCompletedOnce = {
    ...sPastOnce,
    status: "completed",
    lastRun: "Today 07:00",
  };
  const resCompleted = calculateScheduleNextRun(sCompletedOnce, refDate, refMinutes);
  assert.strictEqual(resCompleted.nextRun, "Completed");
  assert.strictEqual(resCompleted.status, "completed");
});

// 3. SPECIFIC-TIME TRIGGER: Every Weekday & Every Weekend
test("3. Specific-time: 'Every Weekday' & 'Every Weekend'", () => {
  // Today is Monday (weekday).
  // Future today: 16:00 -> Today 16:00
  const sWeekdayFuture = {
    id: "s-wkd-1",
    name: "Hari Kerja",
    ghId: "gh-1",
    time: "16:00",
    trigger: "specific-time",
    repeat: "Every Weekday",
    enabled: true,
    status: "scheduled",
  };
  assert.strictEqual(calculateScheduleNextRun(sWeekdayFuture, refDate, refMinutes).nextRun, "Today 16:00");

  // Past today (Monday 06:00) -> Tomorrow 06:00 (Tuesday)
  const sWeekdayPast = {
    ...sWeekdayFuture,
    time: "06:00",
  };
  assert.strictEqual(calculateScheduleNextRun(sWeekdayPast, refDate, refMinutes).nextRun, "Tomorrow 06:00");

  // Friday reference date: October 23, 2026 at 18:00
  const fridayEvening = new Date(2026, 9, 23, 18, 0, 0); // Friday
  const sFridayPast = {
    ...sWeekdayFuture,
    time: "06:00",
  };
  // Friday past time must wrap to Mon 06:00
  assert.strictEqual(calculateScheduleNextRun(sFridayPast, fridayEvening, 18 * 60).nextRun, "Mon 06:00");

  // 'Every Weekend' evaluated on Monday -> next Saturday
  const sWeekend = {
    id: "s-wke-1",
    name: "Akhir Pekan",
    ghId: "gh-1",
    time: "08:00",
    trigger: "specific-time",
    repeat: "Every Weekend",
    enabled: true,
    status: "scheduled",
  };
  assert.strictEqual(calculateScheduleNextRun(sWeekend, refDate, refMinutes).nextRun, "Sat 08:00");
});

// 4. DAYS-OF-WEEK TRIGGER
test("4. Days-of-week trigger: specific days pattern (e.g. Mon, Wed, Fri)", () => {
  // Today is Monday.
  // 1. Future today on Monday: 11:00 -> Today 11:00
  const sMWF = {
    id: "s-mwf",
    name: "Senin Rabu Jumat",
    ghId: "gh-1",
    time: "11:00",
    trigger: "days-of-week",
    repeat: "Mon, Wed, Fri",
    enabled: true,
    status: "scheduled",
  };
  assert.strictEqual(calculateScheduleNextRun(sMWF, refDate, refMinutes).nextRun, "Today 11:00");

  // 2. Past today on Monday: 06:00 -> next is Wednesday: Wed 06:00
  const sMWFPast = {
    ...sMWF,
    time: "06:00",
  };
  assert.strictEqual(calculateScheduleNextRun(sMWFPast, refDate, refMinutes).nextRun, "Wed 06:00");

  // 3. Repeat Tue, Thu evaluated on Monday -> Tomorrow 07:00 (Tuesday)
  const sTueThu = {
    id: "s-tt",
    name: "Selasa Kamis",
    ghId: "gh-1",
    time: "07:00",
    trigger: "days-of-week",
    repeat: "Tue, Thu",
    enabled: true,
    status: "scheduled",
  };
  assert.strictEqual(calculateScheduleNextRun(sTueThu, refDate, refMinutes).nextRun, "Tomorrow 07:00");
});

// 5. INTERVAL TRIGGER: Dynamic Step Evaluation
test("5. Interval trigger: step progression within daily window", () => {
  // Starts at 06:00, every 4 hours -> slots: 06:00 (360), 10:00 (600), 14:00 (840), 18:00 (1080), 22:00 (1320)
  // At 09:30 (570 mins): next slot is 10:00 (600 mins)
  const sInterval = {
    id: "s-int",
    name: "Interval Rutin",
    ghId: "gh-1",
    time: "06:00",
    trigger: "interval",
    intervalHours: 4,
    enabled: true,
    status: "scheduled",
  };
  const resInterval = calculateScheduleNextRun(sInterval, refDate, refMinutes);
  assert.strictEqual(resInterval.nextRun, "Today 10:00");
  assert.strictEqual(resInterval.nextExecutionMinutes, 600);

  // At 14:15 (855 mins): next slot is 18:00
  const resIntervalAfternoon = calculateScheduleNextRun(sInterval, refDate, 14 * 60 + 15);
  assert.strictEqual(resIntervalAfternoon.nextRun, "Today 18:00");

  // At 23:00 (1380 mins): all today's slots have passed -> Tomorrow 06:00
  const resIntervalNight = calculateScheduleNextRun(sInterval, refDate, 23 * 60);
  assert.strictEqual(resIntervalNight.nextRun, "Tomorrow 06:00");

  // Combined Hours and Minutes: 1 hour 30 minutes (90 minutes) starting at 06:00
  // Slots: 06:00 (360), 07:30 (450), 09:00 (540), 10:30 (630)...
  const sIntervalCustom = {
    id: "s-interval-custom",
    name: "Interval Jam & Menit (90m)",
    ghId: "gh-1",
    time: "06:00",
    trigger: "interval",
    intervalMin: 90,
    intervalHours: 1.5,
    enabled: true,
    status: "scheduled",
  };
  // At 08:00 (480 mins): next slot is 09:00 (540 mins)
  const resCustomMorning = calculateScheduleNextRun(sIntervalCustom, refDate, 8 * 60);
  assert.strictEqual(resCustomMorning.nextRun, "Today 09:00");
  assert.strictEqual(resCustomMorning.nextExecutionMinutes, 540);

  // At 09:10 (550 mins): next slot is 10:30 (630 mins)
  const resCustomMid = calculateScheduleNextRun(sIntervalCustom, refDate, 9 * 60 + 10);
  assert.strictEqual(resCustomMid.nextRun, "Today 10:30");
  assert.strictEqual(resCustomMid.nextExecutionMinutes, 630);
});

// 6. SPECIFIC-DATE TRIGGER: Calendar Matching
test("6. Specific-date trigger: exact calendar date handling", () => {
  // Date is today (2026-10-19), future time: 13:00 -> Today 13:00
  const sDateToday = {
    id: "s-date-1",
    name: "Tanggal Hari Ini",
    ghId: "gh-1",
    time: "13:00",
    trigger: "specific-date",
    date: "2026-10-19",
    enabled: true,
    status: "scheduled",
  };
  assert.strictEqual(calculateScheduleNextRun(sDateToday, refDate, refMinutes).nextRun, "Today 13:00");

  // Date is tomorrow (2026-10-20) -> Tomorrow 08:00
  const sDateTomorrow = {
    ...sDateToday,
    time: "08:00",
    date: "2026-10-20",
  };
  assert.strictEqual(calculateScheduleNextRun(sDateTomorrow, refDate, refMinutes).nextRun, "Tomorrow 08:00");

  // Date is future (2026-10-25) -> 2026-10-25 08:00
  const sDateFuture = {
    ...sDateToday,
    time: "08:00",
    date: "2026-10-25",
  };
  assert.strictEqual(calculateScheduleNextRun(sDateFuture, refDate, refMinutes).nextRun, "2026-10-25 08:00");

  // Date is past (2026-10-18) -> –
  const sDatePast = {
    ...sDateToday,
    time: "08:00",
    date: "2026-10-18",
  };
  assert.strictEqual(calculateScheduleNextRun(sDatePast, refDate, refMinutes).nextRun, "–");
});

// 7. DISABLED & RUNNING STATUSES
test("7. Disabled and Running status handling", () => {
  const sDisabled = {
    id: "s-dis",
    name: "Nonaktif",
    ghId: "gh-1",
    time: "10:00",
    trigger: "specific-time",
    repeat: "Every Day",
    enabled: false,
    status: "disabled",
  };
  const resDis = calculateScheduleNextRun(sDisabled, refDate, refMinutes);
  assert.strictEqual(resDis.nextRun, "–");
  assert.strictEqual(resDis.isEnabled, false);
  assert.strictEqual(resDis.status, "disabled");

  const sRunning = {
    id: "s-run",
    name: "Sedang Berjalan",
    ghId: "gh-1",
    time: "09:30",
    trigger: "specific-time",
    repeat: "Every Day",
    enabled: true,
  };
  const liveActiveJob = {
    id: "job-run",
    scheduleId: "s-run",
    status: "RUNNING",
    phase: "MIXING",
  };
  const resRun = calculateScheduleNextRun(sRunning, refDate, refMinutes, undefined, undefined, liveActiveJob);
  assert.strictEqual(resRun.nextRun, "Running now");
  assert.strictEqual(resRun.status, "running");
});

// 8. WATER TRANSFER SCHEDULE NEXT RUN
test("8. calculateWaterTransferNextRun accuracy", () => {
  // Enabled future: 15:00 -> Today 15:00
  assert.strictEqual(
    calculateWaterTransferNextRun({ time: "15:00", enabled: true }, refDate, refMinutes),
    "Today 15:00"
  );
  // Enabled past: 05:00 -> Tomorrow 05:00
  assert.strictEqual(
    calculateWaterTransferNextRun({ time: "05:00", enabled: true }, refDate, refMinutes),
    "Tomorrow 05:00"
  );
  // Disabled -> –
  assert.strictEqual(
    calculateWaterTransferNextRun({ time: "15:00", enabled: false }, refDate, refMinutes),
    "–"
  );
});

// 9. getUpcomingSchedule & extractNextScheduleDisplayTime
test("9. getUpcomingSchedule selects earliest upcoming & extractNextScheduleDisplayTime cleans label", () => {
  const scheds = [
    { id: "s-pagi", time: "06:00", trigger: "specific-time", repeat: "Every Day", enabled: true }, // Past today
    { id: "s-interval", time: "06:00", trigger: "interval", intervalHours: 4, enabled: true }, // Next slot: Today 10:00
    { id: "s-sore", time: "16:00", trigger: "specific-time", repeat: "Every Day", enabled: true }, // Today 16:00
  ];
  // Earliest upcoming at 09:30 is s-interval (at 10:00)
  const earliest = getUpcomingSchedule(scheds, refDate, refMinutes);
  assert.strictEqual(earliest?.id, "s-interval");

  // Display time extraction
  assert.strictEqual(extractNextScheduleDisplayTime("Today 10:00"), "10:00");
  assert.strictEqual(extractNextScheduleDisplayTime("Tomorrow 06:00"), "Tomorrow 06:00");
  assert.strictEqual(extractNextScheduleDisplayTime("Mon 06:00"), "Mon 06:00");
  assert.strictEqual(extractNextScheduleDisplayTime("–"), null);
  assert.strictEqual(extractNextScheduleDisplayTime("Completed"), null);
});

// 10. buildFertigationPairedRows integration
test("10. buildFertigationPairedRows incorporates trigger-aware nextRun", () => {
  const greenhouses = [{ id: "gh-1", code: "GH-1", name: "Greenhouse 1" }];
  const mixedSchedules = [
    {
      id: "f1",
      name: "Interval Pump",
      ghId: "gh-1",
      time: "06:00",
      trigger: "interval",
      intervalHours: 4,
      enabled: true,
      status: "scheduled",
    },
    {
      id: "f2",
      name: "Sore Santai",
      ghId: "gh-1",
      time: "17:00",
      trigger: "specific-time",
      repeat: "Every Day",
      enabled: true,
      status: "scheduled",
    },
  ];

  const rows = buildFertigationPairedRows(mixedSchedules, greenhouses, refMinutes, refDate);
  assert.strictEqual(rows.length, 2);

  const rowInterval = rows.find((r) => r.id === "f1");
  const rowSore = rows.find((r) => r.id === "f2");

  assert.strictEqual(rowInterval?.nextRun, "Today 10:00");
  assert.strictEqual(rowSore?.nextRun, "Today 17:00");
});

// 11. JIT PRE-MIX ENGINE SYNCHRONIZATION
test("11. JIT Pre-Mix engine: mixingTime and nextMixRun accurately derived", () => {
  const schedJit = {
    id: "s-jit",
    name: "Fertigasi Pagi JIT",
    ghId: "gh-1",
    time: "06:00",
    mixingLeadTimeMinutes: 15,
    trigger: "specific-time",
    repeat: "Every Day",
    enabled: true,
    status: "scheduled",
  };
  // Pre-mix starts at 05:45 (-15m)
  const res = calculateScheduleNextRun(schedJit, refDate, 5 * 60); // 05:00 AM
  assert.strictEqual(res.nextRun, "Today 06:00");
  assert.strictEqual(res.nextMixRun, "Today 05:45");
  assert.strictEqual(res.mixingTime, "05:45");
  assert.strictEqual(res.mixingLeadTimeMinutes, 15);
});

// 12. REAL OCCURRENCE: PENDING IN QUEUE (LATE RUN) DOES NOT JUMP TO TOMORROW
test("12. ESP32 todaySchedule: PENDING in queue preserves Today (Antre) instead of Tomorrow", () => {
  const schedPending = {
    id: "s-pend",
    name: "Jadwal Mengantre",
    ghId: "gh-1",
    time: "06:00",
    trigger: "specific-time",
    repeat: "Every Day",
    enabled: true,
    status: "scheduled",
  };
  // Current time is 09:30 AM (refMinutes = 570), sched is 06:00 (360).
  // Without occurrences, it would jump to "Tomorrow 06:00".
  // With todaySchedule showing PENDING on ESP32:
  const liveOccurrences = [
    {
      scheduleId: "s-pend",
      ghId: "gh-1",
      scheduledTimestamp: 1792364400,
      status: "PENDING",
    },
  ];
  const res = calculateScheduleNextRun(schedPending, refDate, refMinutes, undefined, liveOccurrences);
  assert.strictEqual(res.nextRun, "Today 06:00 (Antre)");
  assert.strictEqual(res.status, "scheduled");
  assert.strictEqual(res.isPast, false);
});

// 13. REAL OCCURRENCE: AWAITING_DECISION & RUNNING
test("13. ESP32 todaySchedule: AWAITING_DECISION & ACTIVE RUNNING states", () => {
  const schedDecision = {
    id: "s-dec",
    name: "Jadwal Mati Lampu",
    ghId: "gh-1",
    time: "06:00",
    enabled: true,
  };
  const occDecision = [{ scheduleId: "s-dec", ghId: "gh-1", status: "AWAITING_DECISION" }];
  const resDec = calculateScheduleNextRun(schedDecision, refDate, refMinutes, undefined, occDecision);
  assert.strictEqual(resDec.nextRun, "Menunggu Keputusan");
  assert.strictEqual(resDec.realOccurrenceState, "AWAITING_DECISION");

  const schedRunning = {
    id: "s-run-live",
    name: "Jadwal Sedang Distribusi",
    ghId: "gh-1",
    time: "09:30",
    enabled: true,
  };
  const occRunning = [{ scheduleId: "s-run-live", ghId: "gh-1", status: "DISTRIBUTING" }];
  const resRun = calculateScheduleNextRun(schedRunning, refDate, refMinutes, undefined, occRunning);
  assert.strictEqual(resRun.nextRun, "Running now");
  assert.strictEqual(resRun.status, "running");
  assert.strictEqual(resRun.phase, "distribution");
});

// 14. REAL OCCURRENCE: COMPLETED SIKLUS HARI INI
test("14. ESP32 todaySchedule: COMPLETED occurrence resolves lastRun and advances nextRun", () => {
  const schedCompleted = {
    id: "s-comp",
    name: "Jadwal Sudah Tuntas",
    ghId: "gh-1",
    time: "06:00",
    trigger: "specific-time",
    repeat: "Every Day",
    enabled: true,
    lastRun: null,
  };
  const occComp = [
    {
      scheduleId: "s-comp",
      ghId: "gh-1",
      scheduledTimestamp: 1792364400, // 06:00
      status: "COMPLETED",
    },
  ];
  const greenhouses = [{ id: "gh-1", code: "GH-01", name: "Melon Suite" }];
  const rows = buildFertigationPairedRows([schedCompleted], greenhouses, refMinutes, refDate, occComp);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].nextRun, "Tomorrow 06:00");
  assert.strictEqual(rows[0].status, "completed");
  assert.ok(rows[0].lastRun && rows[0].lastRun.includes("Today"));
});

// 15. REGRESSION GUARD: activationState 'ACTIVE' must NOT cause false 'Running now' or status 'running'
test("15. Regression Guard: activationState 'ACTIVE' does NOT mark schedules as 'Running now'", () => {
  const schedActiveFuture = {
    id: "s-future-active",
    name: "Jadwal Siang Aktif",
    ghId: "gh-1",
    time: "14:00",
    trigger: "specific-time",
    repeat: "Every Day",
    enabled: true,
    status: "scheduled",
    activationState: "ACTIVE", // Life-cycle state in UI / service layer
  };
  const schedActivePast = {
    id: "s-past-active",
    name: "Jadwal Pagi Aktif",
    ghId: "gh-1",
    time: "06:00",
    trigger: "specific-time",
    repeat: "Every Day",
    enabled: true,
    status: "scheduled",
    activationState: "ACTIVE",
  };

  // At refMinutes = 570 (09:30 AM):
  // 1. Future schedule (14:00) must be Today 14:00 with status 'scheduled'
  const resFuture = calculateScheduleNextRun(schedActiveFuture, refDate, refMinutes);
  assert.strictEqual(resFuture.nextRun, "Today 14:00");
  assert.strictEqual(resFuture.status, "scheduled");
  assert.notStrictEqual(resFuture.status, "running");
  assert.notStrictEqual(resFuture.nextRun, "Running now");

  // 2. Past schedule (06:00) without occurrence must be Tomorrow 06:00 with status 'missed'
  const resPast = calculateScheduleNextRun(schedActivePast, refDate, refMinutes);
  assert.strictEqual(resPast.nextRun, "Tomorrow 06:00");
  assert.strictEqual(resPast.status, "missed");
  assert.notStrictEqual(resPast.status, "running");
  assert.notStrictEqual(resPast.nextRun, "Running now");

  // 3. ActiveJob targeting ONLY s-future-active should NOT make s-past-active run
  const activeJobForFutureOnly = {
    id: "job-1",
    scheduleId: "s-future-active",
    ghId: "gh-1",
    status: "RUNNING",
    phase: "MIXING",
    scheduledTimeStr: "14:00",
  };
  const resPastWithOtherJob = calculateScheduleNextRun(schedActivePast, refDate, refMinutes, undefined, undefined, activeJobForFutureOnly);
  assert.strictEqual(resPastWithOtherJob.nextRun, "Tomorrow 06:00");
  assert.strictEqual(resPastWithOtherJob.status, "missed");

  // At 09:30 (outside window), future 14:00 schedule must NOT show "Running now"
  const resFutureAt930 = calculateScheduleNextRun(schedActiveFuture, refDate, refMinutes, undefined, undefined, activeJobForFutureOnly);
  assert.strictEqual(resFutureAt930.nextRun, "Today 14:00");
  assert.strictEqual(resFutureAt930.status, "scheduled");

  // At 14:00 (within window), it genuinely shows "Running now"
  const resFutureAt1400 = calculateScheduleNextRun(schedActiveFuture, refDate, 14 * 60, undefined, undefined, activeJobForFutureOnly);
  assert.strictEqual(resFutureAt1400.nextRun, "Running now");
  assert.strictEqual(resFutureAt1400.status, "running");
});

// 16. REGRESSION GUARD: PREPARING, WAITING_BATCH, and READY_TO_SEND must NOT show 'Running now'
test("16. Regression Guard: occurrences in PREPARING, WAITING_BATCH, or READY_TO_SEND do NOT show 'Running now'", () => {
  const schedFuture = {
    id: "s-future-prep",
    name: "Jadwal Belum Berjalan (Siang)",
    ghId: "gh-1",
    time: "14:00",
    trigger: "specific-time",
    repeat: "Every Day",
    enabled: true,
    status: "scheduled",
  };
  const schedPastQueued = {
    id: "s-past-prep",
    name: "Jadwal Belum Berjalan (Antre)",
    ghId: "gh-1",
    time: "06:00",
    trigger: "specific-time",
    repeat: "Every Day",
    enabled: true,
    status: "scheduled",
  };

  // 1. Future occurrence enqueued in PREPARING state must display "Today 14:00" and status "scheduled"
  const occFuturePrep = [{ scheduleId: "s-future-prep", ghId: "gh-1", status: "PREPARING" }];
  const resFuturePrep = calculateScheduleNextRun(schedFuture, refDate, refMinutes, undefined, occFuturePrep);
  assert.strictEqual(resFuturePrep.nextRun, "Today 14:00");
  assert.strictEqual(resFuturePrep.status, "scheduled");
  assert.notStrictEqual(resFuturePrep.status, "running");
  assert.notStrictEqual(resFuturePrep.nextRun, "Running now");

  // 2. Past occurrence waiting in PREPARING state must display "Today 06:00 (Antre)" and status "scheduled"
  const occPastPrep = [{ scheduleId: "s-past-prep", ghId: "gh-1", status: "PREPARING" }];
  const resPastPrep = calculateScheduleNextRun(schedPastQueued, refDate, refMinutes, undefined, occPastPrep);
  assert.strictEqual(resPastPrep.nextRun, "Today 06:00 (Antre)");
  assert.strictEqual(resPastPrep.status, "scheduled");
  assert.notStrictEqual(resPastPrep.status, "running");
  assert.notStrictEqual(resPastPrep.nextRun, "Running now");

  // 3. WAITING_BATCH must display "Today 06:00 (Antre)" and status "scheduled"
  const occWaitingBatch = [{ scheduleId: "s-past-prep", ghId: "gh-1", status: "WAITING_BATCH" }];
  const resWaiting = calculateScheduleNextRun(schedPastQueued, refDate, refMinutes, undefined, occWaitingBatch);
  assert.strictEqual(resWaiting.nextRun, "Today 06:00 (Antre)");
  assert.strictEqual(resWaiting.status, "scheduled");
  assert.notStrictEqual(resWaiting.status, "running");
  assert.notStrictEqual(resWaiting.nextRun, "Running now");

  // 4. READY_TO_SEND must display status "scheduled", "Today 06:00 (Siap Kirim)", and not "Running now"
  const occReady = [{ scheduleId: "s-past-prep", ghId: "gh-1", status: "READY_TO_SEND" }];
  const resReady = calculateScheduleNextRun(schedPastQueued, refDate, refMinutes, undefined, occReady);
  assert.strictEqual(resReady.status, "scheduled");
  assert.strictEqual(resReady.nextRun, "Today 06:00 (Siap Kirim)");
  assert.notStrictEqual(resReady.status, "running");
  assert.notStrictEqual(resReady.nextRun, "Running now");
});

// 17. REGRESSION GUARD: Static template schedule.status = 'running' must NEVER force unstarted schedule to 'Running now'
test("17. Regression Guard: static schedule.status = 'running' does NOT force unstarted schedule to 'Running now'", () => {
  const schedUnstarted = {
    id: "s-unstarted",
    name: "Jadwal Sore",
    ghId: "gh-1",
    time: "16:00",
    trigger: "specific-time",
    repeat: "Every Day",
    enabled: true,
    status: "running", // Statically stored/stale status from prior command/NVS
  };
  const res = calculateScheduleNextRun(schedUnstarted, refDate, refMinutes);
  assert.strictEqual(res.nextRun, "Today 16:00");
  assert.strictEqual(res.status, "scheduled");
  assert.notStrictEqual(res.nextRun, "Running now");
  assert.notStrictEqual(res.status, "running");
});

// 18. REGRESSION GUARD: Future schedule at 15:14 evaluated before execution window (e.g. 09:30 or 01:46)
// must NEVER display 'Running now' even if activeJob or todaySchedule has DISTRIBUTING/MIXING state
test("18. Future 15:14 schedule outside physical execution window NEVER shows 'Running now'", () => {
  const sched1514 = {
    id: "fert-15-14",
    name: "Jadwal Fertigasi 15:14",
    ghId: "gh-1",
    time: "15:14",
    trigger: "specific-time",
    repeat: "Every Day",
    enabled: true,
    status: "scheduled",
    mixingLeadTimeMinutes: 15,
  };

  // 1. With an activeJob matching scheduleId (e.g. from prior test or Central Dosing)
  const activeJobStale = {
    id: "batch-15-14",
    scheduleId: "fert-15-14",
    status: "RUNNING",
    phase: "MIXING",
  };
  const resActiveJob = calculateScheduleNextRun(sched1514, refDate, refMinutes, undefined, undefined, activeJobStale);
  assert.strictEqual(resActiveJob.nextRun, "Today 15:14");
  assert.strictEqual(resActiveJob.status, "scheduled");
  assert.notStrictEqual(resActiveJob.nextRun, "Running now");
  assert.notStrictEqual(resActiveJob.status, "running");

  // 2. With an occurrence in todaySchedule in DISTRIBUTING state
  const occDistributing = [{ scheduleId: "fert-15-14", ghId: "gh-1", status: "DISTRIBUTING" }];
  const resOccDist = calculateScheduleNextRun(sched1514, refDate, refMinutes, undefined, occDistributing);
  assert.strictEqual(resOccDist.nextRun, "Today 15:14 (Siap Kirim)");
  assert.strictEqual(resOccDist.status, "scheduled");
  assert.notStrictEqual(resOccDist.nextRun, "Running now");
  assert.notStrictEqual(resOccDist.status, "running");

  // 3. In buildFertigationPairedRows: row status must be 'scheduled', nextRun must be 'Today 15:14'
  const rows = buildFertigationPairedRows(
    [sched1514],
    [{ id: "gh-1", code: "GH-1", name: "Greenhouse 1" }],
    refMinutes,
    refDate,
    occDistributing,
    activeJobStale
  );
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].status, "scheduled");
  assert.strictEqual(rows[0].nextRun, "Today 15:14 (Siap Kirim)");
  assert.notStrictEqual(rows[0].status, "running");
  assert.notStrictEqual(rows[0].nextRun, "Running now");
});

// 19. Valid physical execution window at 15:14 genuinely shows 'Running now'
test("19. Valid execution window at 15:14 genuinely shows 'Running now'", () => {
  const sched1514 = {
    id: "fert-15-14",
    name: "Jadwal Fertigasi 15:14",
    ghId: "gh-1",
    time: "15:14",
    trigger: "specific-time",
    repeat: "Every Day",
    enabled: true,
    status: "scheduled",
    mixingLeadTimeMinutes: 15,
  };
  const activeDelivery = {
    id: "job-live",
    scheduleId: "fert-15-14",
    status: "RUNNING",
    phase: "DISTRIBUTING",
  };
  // Evaluated at 15:14 (914 mins)
  const resLive = calculateScheduleNextRun(sched1514, refDate, 15 * 60 + 14, undefined, undefined, activeDelivery);
  assert.strictEqual(resLive.nextRun, "Running now");
  assert.strictEqual(resLive.status, "running");
  assert.strictEqual(resLive.phase, "distribution");
});

console.log(`\n======================================================`);
console.log(`TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
if (failed > 0) process.exit(1);

