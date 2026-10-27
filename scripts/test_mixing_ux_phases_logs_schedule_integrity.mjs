import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

// Native Node v24 module hook so production TypeScript modules with `@/` or extensionless `./` imports run directly
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const targetBase = path.join(repoRoot, "src", specifier.slice(2));
      for (const ext of ["", ".ts", ".tsx", "/index.ts"]) {
        const candidate = targetBase + ext;
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { shortCircuit: true, url: pathToFileURL(candidate).href };
        }
      }
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const targetBase = path.resolve(parentDir, specifier);
      for (const ext of ["", ".ts", ".tsx", "/index.ts"]) {
        const candidate = targetBase + ext;
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { shortCircuit: true, url: pathToFileURL(candidate).href };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { calculateMixingTimingAnalysis } = await import("../src/lib/calibration-math.ts");
const {
  resolveAuthoritativeCycleConfig,
  deriveFourMixingFertigationPhases,
  buildCleanOperationalLogs,
} = await import("../src/lib/mixingLifecyclePhases.ts");
const {
  calculateScheduleNextRun,
  buildFertigationPairedRows,
} = await import("../src/lib/fertigationPairedRows.ts");

console.log("================================================================================");
console.log(" TEST SUITE: MIXING CYCLE ANALYSIS UX, 4-PHASE LIFECYCLE, LOGS & SCHEDULE STATUS");
console.log("================================================================================");

let passed = 0;
let total = 0;

function runScenario(id, title, fn) {
  total++;
  try {
    fn();
    passed++;
    console.log(`[PASS] Skenario ${id}: ${title}`);
  } catch (err) {
    console.error(`[FAIL] Skenario ${id}: ${title}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const ghMelon = {
  id: "gh-melon",
  code: "GH-01",
  name: "Greenhouse Melon",
  complexId: "complex-01",
  crop: "Melon",
  recipes: [],
  fertigationSchedules: [],
};

const ghCabai = {
  id: "gh-cabai",
  code: "GH-02",
  name: "Greenhouse Cabai",
  complexId: "complex-01",
  crop: "Cabai",
  recipes: [],
  fertigationSchedules: [],
};

function makePairedSchedules({
  ghId = "gh-melon",
  baseId = "100",
  name = "Pagi Vegetatif",
  fertTime = "08:00",
  mixTime = "07:45",
  leadMin = 15,
  targetWaterL = 10,
  dosingAml = 40,
  dosingBml = 40,
  lastRun = null,
}) {
  const mixId = `mix-${baseId}`;
  const fertId = `fert-${baseId}`;
  return [
    {
      id: mixId,
      ghId,
      name,
      time: mixTime,
      targetFertigationTime: fertTime,
      mixingLeadTimeMinutes: leadMin,
      linkedScheduleId: fertId,
      kind: "mixing",
      action: "MIXING",
      trigger: "specific_time",
      repeat: "Every Day",
      enabled: true,
      targetWaterL,
      dosingAml,
      dosingBml,
      lastRun,
    },
    {
      id: fertId,
      ghId,
      name,
      time: fertTime,
      targetFertigationTime: fertTime,
      mixingLeadTimeMinutes: leadMin,
      linkedScheduleId: mixId,
      kind: "fertigation",
      action: "FERTIGATION",
      trigger: "specific_time",
      repeat: "Every Day",
      enabled: true,
      targetWaterL,
      dosingAml,
      dosingBml,
      lastRun,
    },
  ];
}

// -----------------------------------------------------------------------------
// SKENARIO 1: Target 10 L & 50 L akurat di semua komponen; 0 L -> tidak fallback ke 50/80 L
// -----------------------------------------------------------------------------
runScenario("01", "Jadwal 10 L dan 50 L menampilkan target tepat tanpa hardcode 50 L / 80 L", () => {
  const sched10 = makePairedSchedules({ targetWaterL: 10, dosingAml: 35, dosingBml: 35 });
  const cfg10 = resolveAuthoritativeCycleConfig({
    ghId: "gh-melon",
    gh: ghMelon,
    schedules: sched10,
  });
  assert.equal(cfg10.hasValidTarget, true);
  assert.equal(cfg10.targetWaterL, 10);
  assert.equal(cfg10.targetWaterMl, 10000);
  assert.equal(cfg10.thresholdWaterL, 2);
  assert.equal(cfg10.dosingAml, 35);
  assert.equal(cfg10.dosingBml, 35);

  const timing10 = calculateMixingTimingAnalysis({
    rawWaterTargetMl: cfg10.targetWaterMl,
    rawWaterRateMlSec: 150,
    flowPulsesPerL: 680.38,
    thresholdPercent: cfg10.thresholdPercent,
    postMixDurationSec: 20,
    channels: [
      { componentId: "pump_dosing_a", name: "Dosing A", targetVolumeMl: cfg10.dosingAml, rateMlSec: 1.75 },
      { componentId: "pump_dosing_b", name: "Dosing B", targetVolumeMl: cfg10.dosingBml, rateMlSec: 1.75 },
    ],
  });
  assert.equal(timing10.rawWaterPulses, Math.round(10 * 680.38)); // 6804 pulses, NOT 34019!
  assert.notEqual(timing10.rawWaterPulses, 34019);

  const rows10 = buildFertigationPairedRows(sched10, [ghMelon], 7 * 60, new Date("2026-10-27T07:00:00"));
  assert.equal(rows10.length, 1);
  assert.equal(rows10[0].targetWaterL, 10);
  assert.match(rows10[0].detail, /10\s*L/);

  // 50 L explicit schedule works when genuinely configured as 50 L
  const sched50 = makePairedSchedules({ targetWaterL: 50, dosingAml: 200, dosingBml: 200 });
  const cfg50 = resolveAuthoritativeCycleConfig({
    ghId: "gh-melon",
    gh: ghMelon,
    schedules: sched50,
  });
  assert.equal(cfg50.targetWaterL, 50);
  assert.equal(cfg50.thresholdWaterL, 10);

  // Unconfigured / empty schedule MUST NOT silently fall back to 50 L or 80 L!
  const cfgEmpty = resolveAuthoritativeCycleConfig({
    ghId: "gh-melon",
    gh: ghMelon,
    schedules: [],
  });
  assert.equal(cfgEmpty.hasValidTarget, false);
  assert.equal(cfgEmpty.targetWaterL, null);
  assert.equal(cfgEmpty.targetWaterMl, 0);
});

// -----------------------------------------------------------------------------
// SKENARIO 2: Perubahan target jadwal otomatis memperbarui seluruh analisis siklus
// -----------------------------------------------------------------------------
runScenario("02", "Perubahan target jadwal memperbarui seluruh analisis siklus secara konsisten", () => {
  const initialSched = makePairedSchedules({ targetWaterL: 10, dosingAml: 40, dosingBml: 40 });
  const updatedSched = makePairedSchedules({ targetWaterL: 25, dosingAml: 100, dosingBml: 100 });

  const cfgBefore = resolveAuthoritativeCycleConfig({ ghId: "gh-melon", schedules: initialSched });
  const cfgAfter = resolveAuthoritativeCycleConfig({ ghId: "gh-melon", schedules: updatedSched });

  const calcBefore = calculateMixingTimingAnalysis({
    rawWaterTargetMl: cfgBefore.targetWaterMl,
    rawWaterRateMlSec: 150,
    flowPulsesPerL: 660,
    thresholdPercent: cfgBefore.thresholdPercent,
    postMixDurationSec: 15,
    channels: [{ componentId: "pump_dosing_a", name: "A", targetVolumeMl: cfgBefore.dosingAml, rateMlSec: 2.0 }],
  });
  const calcAfter = calculateMixingTimingAnalysis({
    rawWaterTargetMl: cfgAfter.targetWaterMl,
    rawWaterRateMlSec: 150,
    flowPulsesPerL: 660,
    thresholdPercent: cfgAfter.thresholdPercent,
    postMixDurationSec: 15,
    channels: [{ componentId: "pump_dosing_a", name: "A", targetVolumeMl: cfgAfter.dosingAml, rateMlSec: 2.0 }],
  });

  assert.equal(calcBefore.rawWaterPulses, 6600);
  assert.equal(calcAfter.rawWaterPulses, 16500);
  assert.equal(calcBefore.thresholdVolumeMl, 2000);
  assert.equal(calcAfter.thresholdVolumeMl, 5000);
  assert.ok(calcAfter.rawWaterPump.runtimeSec > calcBefore.rawWaterPump.runtimeSec);
  assert.ok(calcAfter.totalTheoreticalTimeSec > calcBefore.totalTheoreticalTimeSec);
});

// -----------------------------------------------------------------------------
// SKENARIO 3: Polling telemetry berkala tidak membuat panjang batang timeline berfluktuasi
// -----------------------------------------------------------------------------
runScenario("03", "Polling telemetry berkala menjaga geometri timeline proyeksi 100% stabil & membedakan 3 mode estimasi", () => {
  const baseParams = {
    rawWaterTargetMl: 15000,
    rawWaterRateMlSec: 150,
    flowPulsesPerL: 660,
    thresholdPercent: 20,
    postMixDurationSec: 30,
    channels: [
      { componentId: "pump_dosing_a", name: "A", targetVolumeMl: 90, rateMlSec: 1.8 },
      { componentId: "pump_dosing_b", name: "B", targetVolumeMl: 90, rateMlSec: 1.8 },
    ],
  };

  // Mode 1: Standby theoretical config + calibration
  const standby = calculateMixingTimingAnalysis({
    ...baseParams,
    isActive: false,
  });
  assert.equal(standby.estimationMode, "THEORETICAL_CONFIG_CALIBRATION");
  assert.equal(standby.liveEstimatedTotalSec, null);

  // Mode 2: Live hardware polling with wildly fluctuating instantaneous flow rates
  const telemetryTicks = [
    { actualWaterMl: 1200, rawWaterPulsesActual: 792, flowRateLpm: 8.2, elapsedSec: 8 },
    { actualWaterMl: 2500, rawWaterPulsesActual: 1650, flowRateLpm: 9.7, elapsedSec: 16 },
    { actualWaterMl: 2500, rawWaterPulsesActual: 1650, flowRateLpm: 0.0, elapsedSec: 19 },
    { actualWaterMl: 6100, rawWaterPulsesActual: 4026, flowRateLpm: 11.4, elapsedSec: 38 },
  ];

  for (const tick of telemetryTicks) {
    const liveRes = calculateMixingTimingAnalysis({
      ...baseParams,
      isActive: true,
      ...tick,
    });
    // Projected Gantt bar durations & positions MUST stay strictly identical across every tick!
    assert.strictEqual(liveRes.rawWaterPump.runtimeSec, standby.rawWaterPump.runtimeSec);
    assert.strictEqual(liveRes.rawWaterPump.endTimeSec, standby.rawWaterPump.endTimeSec);
    assert.strictEqual(liveRes.thresholdReachedTimeSec, standby.thresholdReachedTimeSec);
    assert.strictEqual(liveRes.dosingChannels[0].runtimeSec, standby.dosingChannels[0].runtimeSec);
    assert.strictEqual(liveRes.dosingChannels[0].endTimeSec, standby.dosingChannels[0].endTimeSec);
    assert.strictEqual(liveRes.mixingPump.runtimeSec, standby.mixingPump.runtimeSec);
    assert.strictEqual(liveRes.totalTheoreticalTimeSec, standby.totalTheoreticalTimeSec);

    if (tick.flowRateLpm > 0) {
      assert.equal(liveRes.estimationMode, "LIVE_HARDWARE_TELEMETRY");
      assert.ok(liveRes.liveEstimatedTotalSec !== null && liveRes.liveEstimatedTotalSec > 0);
    } else {
      // Must NOT claim live hardware estimation when flow sensor reads 0!
      assert.equal(liveRes.estimationMode, "THEORETICAL_CONFIG_CALIBRATION");
    }
  }

  // Mode 3: Post-execution actual duration
  const postExec = calculateMixingTimingAnalysis({
    ...baseParams,
    isActive: false,
    actualDurationSec: 134,
  });
  assert.equal(postExec.estimationMode, "POST_EXECUTION_ACTUAL");
  assert.equal(postExec.actualCompletedDurationSec, 134);
});

// -----------------------------------------------------------------------------
// SKENARIO 4: Perubahan kalibrasi/konfigurasi yang sah memperbarui estimasi dengan benar
// -----------------------------------------------------------------------------
runScenario("04", "Perubahan kalibrasi/konfigurasi yang sah memperbarui estimasi & mendeteksi kalibrasi tidak valid", () => {
  const uncalibrated = calculateMixingTimingAnalysis({
    rawWaterTargetMl: 10000,
    rawWaterRateMlSec: 0,
    flowPulsesPerL: 0,
    channels: [{ componentId: "pump_dosing_a", name: "A", targetVolumeMl: 50, rateMlSec: 0 }],
  });
  assert.equal(uncalibrated.hasValidTarget, true);
  assert.equal(uncalibrated.hasValidCalibration, false);
  assert.equal(uncalibrated.rawWaterPulses, 0);

  const calibratedSlow = calculateMixingTimingAnalysis({
    rawWaterTargetMl: 10000,
    rawWaterRateMlSec: 100,
    flowPulsesPerL: 650,
    channels: [{ componentId: "pump_dosing_a", name: "A", targetVolumeMl: 50, rateMlSec: 1.0 }],
  });
  const calibratedFast = calculateMixingTimingAnalysis({
    rawWaterTargetMl: 10000,
    rawWaterRateMlSec: 200,
    flowPulsesPerL: 700,
    channels: [{ componentId: "pump_dosing_a", name: "A", targetVolumeMl: 50, rateMlSec: 2.5 }],
  });
  assert.equal(calibratedSlow.hasValidCalibration, true);
  assert.equal(calibratedSlow.rawWaterPulses, 6500);
  assert.equal(calibratedFast.rawWaterPulses, 7000);
  assert.ok(calibratedFast.totalTheoreticalTimeSec < calibratedSlow.totalTheoreticalTimeSec);
});

// -----------------------------------------------------------------------------
// SKENARIO 5: Fase 1 (Persiapan Air Baku) aktif saat pengisian sebelum threshold
// -----------------------------------------------------------------------------
runScenario("05", "Fase 1 (Persiapan Air Baku) berstatus ACTIVE saat pengisian air baku berlangsung", () => {
  const sched = makePairedSchedules({ targetWaterL: 12, dosingAml: 48, dosingBml: 48 });
  const evalP1 = deriveFourMixingFertigationPhases({
    ghId: "gh-melon",
    gh: ghMelon,
    schedules: sched,
    liveStatus: {
      ghId: "gh-melon",
      scheduleId: "mix-100",
      batchId: "batch-p1",
      runtimeState: "FILLING",
      currentPhase: "FILLING",
      targetWaterMl: 12000,
      actualWaterMl: 1500,
      thresholdPercent: 20,
      thresholdReached: false,
      rawWaterCompleted: false,
      allDosingCompleted: false,
      volumeMeasured: true,
    },
  });
  assert.equal(evalP1.phases.length, 4);
  assert.equal(evalP1.phases[0].state, "ACTIVE");
  assert.equal(evalP1.phases[1].state, "WAITING");
  assert.equal(evalP1.phases[2].state, "WAITING");
  assert.equal(evalP1.phases[3].state, "WAITING");
  assert.match(evalP1.phases[0].description, /12\s*L/);
});

// -----------------------------------------------------------------------------
// SKENARIO 6: Fase 2 (Dosing Dimasukkan) aktif saat dosing simultan berjalan
// -----------------------------------------------------------------------------
runScenario("06", "Fase 2 (Dosing Dimasukkan) berstatus ACTIVE saat dosing & agitasi berjalan", () => {
  const sched = makePairedSchedules({ targetWaterL: 12, dosingAml: 48, dosingBml: 48 });
  const evalP2Simul = deriveFourMixingFertigationPhases({
    ghId: "gh-melon",
    gh: ghMelon,
    schedules: sched,
    liveStatus: {
      ghId: "gh-melon",
      scheduleId: "mix-100",
      batchId: "batch-p2",
      runtimeState: "DOSING",
      currentPhase: "DOSING",
      targetWaterMl: 12000,
      actualWaterMl: 6000,
      dosingAml: 48,
      dosingBml: 48,
      thresholdPercent: 20,
      thresholdReached: true,
      rawWaterCompleted: false,
      allDosingCompleted: false,
      volumeMeasured: true,
    },
  });
  // Threshold reached -> Phase 2 is ACTIVE; simultaneous raw water filling is transparently reflected
  assert.equal(evalP2Simul.phases[1].state, "ACTIVE");
  assert.equal(evalP2Simul.phases[2].state, "WAITING");
  assert.equal(evalP2Simul.phases[3].state, "WAITING");
  assert.match(evalP2Simul.phases[1].description, /48\s*mL/);

  // Once rawWaterCompleted === true while dosing/post-mix continues, Phase 1 is COMPLETED and Phase 2 stays ACTIVE
  const evalP2WaterDone = deriveFourMixingFertigationPhases({
    ghId: "gh-melon",
    gh: ghMelon,
    schedules: sched,
    liveStatus: {
      ghId: "gh-melon",
      scheduleId: "mix-100",
      batchId: "batch-p2",
      runtimeState: "FINAL_MIXING",
      currentPhase: "FINAL_MIXING",
      targetWaterMl: 12000,
      actualWaterMl: 12000,
      dosingAml: 48,
      dosingBml: 48,
      thresholdPercent: 20,
      thresholdReached: true,
      rawWaterCompleted: true,
      allDosingCompleted: true,
      volumeMeasured: true,
    },
  });
  assert.equal(evalP2WaterDone.phases[0].state, "COMPLETED");
  assert.equal(evalP2WaterDone.phases[1].state, "ACTIVE");
});

// -----------------------------------------------------------------------------
// SKENARIO 7: Batch selesai mixing sebelum jadwal fertigasi -> Fase 3 Waiting for Fertigate aktif
// -----------------------------------------------------------------------------
runScenario("07", "Batch siap sebelum jadwal fertigasi mengaktifkan Fase 3 (Waiting for Fertigate) & status jadwal WAITING", () => {
  const sched = makePairedSchedules({
    targetWaterL: 15,
    dosingAml: 60,
    dosingBml: 60,
    mixTime: "07:45",
    fertTime: "08:00",
  });
  const todaySchedule = [
    {
      occurrenceId: "occ-mix-100",
      scheduleId: "mix-100",
      pairedScheduleId: "fert-100",
      ghId: "gh-melon",
      action: "MIXING",
      status: "COMPLETED",
      batchId: "batch-100",
      targetWaterMl: 15000,
      dosingAml: 60,
      dosingBml: 60,
    },
    {
      occurrenceId: "occ-fert-100",
      scheduleId: "fert-100",
      pairedScheduleId: "mix-100",
      ghId: "gh-melon",
      action: "FERTIGATION",
      status: "READY_TO_SEND",
      batchId: "batch-100",
      targetWaterMl: 15000,
      timeStr: "08:00",
    },
  ];
  const activeDeliveries = [
    {
      slot: 0,
      occupied: true,
      transferActive: false,
      state: "READY_TO_SEND",
      ghId: "gh-melon",
      scheduleId: "fert-100",
      occurrenceId: "occ-fert-100",
      batchId: "batch-100",
      deliveryTargetMl: 15000,
      dosingAml: 60,
      dosingBml: 60,
    },
  ];

  const evalP3 = deriveFourMixingFertigationPhases({
    ghId: "gh-melon",
    gh: ghMelon,
    schedules: sched,
    liveStatus: { state: "IDLE", runtimeState: "IDLE", todaySchedule, activeDeliveries },
    todaySchedule,
    activeDeliveries,
  });
  assert.equal(evalP3.phases[0].state, "COMPLETED");
  assert.equal(evalP3.phases[1].state, "COMPLETED");
  assert.equal(evalP3.phases[2].state, "ACTIVE");
  assert.equal(evalP3.phases[3].state, "WAITING");
  assert.match(evalP3.phases[2].description, /08:00/);

  // Schedule table MUST NOT claim fertigation is COMPLETED while waiting for 08:00!
  const rows = buildFertigationPairedRows(
    sched,
    [ghMelon],
    7 * 60 + 55, // 07:55 (mixing done, fertigation at 08:00)
    new Date("2026-10-27T07:55:00"),
    todaySchedule,
    null,
    activeDeliveries
  );
  assert.equal(rows[0].status, "waiting");
  assert.notEqual(rows[0].status, "completed");
});

// -----------------------------------------------------------------------------
// SKENARIO 8: Waktu fertigasi tiba & transfer berjalan -> Fase 4 (Fertigasi) aktif
// -----------------------------------------------------------------------------
runScenario("08", "Saat transfer berjalan (termasuk catch-up setelah mixing selesai), Fase 4 (Fertigasi) ACTIVE", () => {
  const sched = makePairedSchedules({ targetWaterL: 15, dosingAml: 60, dosingBml: 60, fertTime: "08:00" });
  const todaySchedule = [
    {
      occurrenceId: "occ-mix-100",
      scheduleId: "mix-100",
      ghId: "gh-melon",
      action: "MIXING",
      status: "COMPLETED",
      batchId: "batch-100",
    },
    {
      occurrenceId: "occ-fert-100",
      scheduleId: "fert-100",
      ghId: "gh-melon",
      action: "FERTIGATION",
      status: "DISTRIBUTING",
      batchId: "batch-100",
    },
  ];
  const activeDeliveries = [
    {
      slot: 0,
      occupied: true,
      transferActive: true,
      state: "DISTRIBUTING",
      ghId: "gh-melon",
      scheduleId: "fert-100",
      occurrenceId: "occ-fert-100",
      batchId: "batch-100",
      deliveryTargetMl: 15000,
      transferDeliveredMl: 5000,
      transferVolumeMeasured: true,
    },
  ];

  const evalP4 = deriveFourMixingFertigationPhases({
    ghId: "gh-melon",
    gh: ghMelon,
    schedules: sched,
    liveStatus: { state: "FERT_STATE_DELIVERING", runtimeState: "DELIVERING", ghId: "gh-melon", todaySchedule, activeDeliveries },
    todaySchedule,
    activeDeliveries,
  });
  assert.equal(evalP4.phases[0].state, "COMPLETED");
  assert.equal(evalP4.phases[1].state, "COMPLETED");
  assert.equal(evalP4.phases[2].state, "COMPLETED");
  assert.equal(evalP4.phases[3].state, "ACTIVE");

  // Even if catch-up runs 75 minutes after 08:00 (09:15), schedule status is RUNNING, NOT MISSED!
  const rowsCatchUp = buildFertigationPairedRows(
    sched,
    [ghMelon],
    9 * 60 + 15,
    new Date("2026-10-27T09:15:00"),
    todaySchedule,
    null,
    activeDeliveries
  );
  assert.equal(rowsCatchUp[0].status, "running");
});

// -----------------------------------------------------------------------------
// SKENARIO 9: Mixing gagal -> tidak menampilkan batch siap atau sukses fertigasi
// -----------------------------------------------------------------------------
runScenario("09", "Kegagalan mixing menandai fase gagal tanpa klaim palsu batch siap atau sukses fertigasi", () => {
  const sched = makePairedSchedules({ targetWaterL: 20, dosingAml: 80, dosingBml: 80, fertTime: "08:00" });
  const todaySchedule = [
    {
      occurrenceId: "occ-mix-100",
      scheduleId: "mix-100",
      pairedScheduleId: "fert-100",
      ghId: "gh-melon",
      action: "MIXING",
      status: "FAILED",
      errorCode: "MIX_ERR_RAW_WATER_NO_FLOW",
      scheduledTimestamp: Math.floor(new Date("2026-10-27T07:45:00").getTime() / 1000),
      targetWaterMl: 20000,
    },
    {
      occurrenceId: "occ-fert-100",
      scheduleId: "fert-100",
      pairedScheduleId: "mix-100",
      ghId: "gh-melon",
      action: "FERTIGATION",
      status: "FAILED",
      errorCode: "NO_READY_BATCH_AT_CUTOFF",
      scheduledTimestamp: Math.floor(new Date("2026-10-27T08:00:00").getTime() / 1000),
      targetWaterMl: 20000,
    },
  ];

  const evalFail = deriveFourMixingFertigationPhases({
    ghId: "gh-melon",
    gh: ghMelon,
    schedules: sched,
    liveStatus: { state: "IDLE", runtimeState: "IDLE", todaySchedule, activeDeliveries: [] },
    todaySchedule,
    activeDeliveries: [],
  });
  assert.equal(evalFail.phases[0].state, "FAILED");
  assert.notEqual(evalFail.phases[2].state, "ACTIVE");
  assert.notEqual(evalFail.phases[2].state, "COMPLETED");
  assert.notEqual(evalFail.phases[3].state, "COMPLETED");

  const rows = buildFertigationPairedRows(
    sched,
    [ghMelon],
    9 * 60,
    new Date("2026-10-27T09:00:00"),
    todaySchedule,
    null,
    []
  );
  assert.equal(rows[0].status, "failed");
  assert.ok(rows[0].statusReason && rows[0].statusReason.length > 5);
});

// -----------------------------------------------------------------------------
// SKENARIO 10: Transfer gagal -> status fertigasi gagal dengan alasan jelas (tidak dianggap sukses karena mixing sukses)
// -----------------------------------------------------------------------------
runScenario("10", "Kegagalan transfer fertigasi menandai Fase 4 FAILED & status jadwal failed meskipun mixing sukses", () => {
  const sched = makePairedSchedules({ targetWaterL: 20, dosingAml: 80, dosingBml: 80, fertTime: "08:00" });
  const todaySchedule = [
    {
      occurrenceId: "occ-mix-100",
      scheduleId: "mix-100",
      pairedScheduleId: "fert-100",
      ghId: "gh-melon",
      action: "MIXING",
      status: "COMPLETED",
      batchId: "batch-200",
      scheduledTimestamp: Math.floor(new Date("2026-10-27T07:45:00").getTime() / 1000),
    },
    {
      occurrenceId: "occ-fert-100",
      scheduleId: "fert-100",
      pairedScheduleId: "mix-100",
      ghId: "gh-melon",
      action: "FERTIGATION",
      status: "FAILED",
      errorCode: "DRY_TANK_ABORT",
      batchId: "batch-200",
      scheduledTimestamp: Math.floor(new Date("2026-10-27T08:00:00").getTime() / 1000),
    },
  ];
  const activeDeliveries = [
    {
      slot: 0,
      occupied: false,
      state: "FAULTED",
      fault: "DRY_TANK_ABORT",
      ghId: "gh-melon",
      scheduleId: "fert-100",
      occurrenceId: "occ-fert-100",
      batchId: "batch-200",
      completedAtMs: new Date("2026-10-27T08:04:00").getTime(),
    },
  ];

  const evalXferFail = deriveFourMixingFertigationPhases({
    ghId: "gh-melon",
    gh: ghMelon,
    schedules: sched,
    todaySchedule,
    activeDeliveries,
  });
  assert.equal(evalXferFail.phases[0].state, "COMPLETED");
  assert.equal(evalXferFail.phases[1].state, "COMPLETED");
  assert.equal(evalXferFail.phases[2].state, "COMPLETED");
  assert.equal(evalXferFail.phases[3].state, "FAILED");
  assert.match(evalXferFail.phases[3].description, /pelampung|dry|habis/i);

  const rows = buildFertigationPairedRows(
    sched,
    [ghMelon],
    9 * 60 + 30,
    new Date("2026-10-27T09:30:00"),
    todaySchedule,
    null,
    activeDeliveries
  );
  assert.equal(rows[0].status, "failed");
});

// -----------------------------------------------------------------------------
// SKENARIO 11: Jadwal yang telah selesai TIDAK berubah menjadi MISSED setelah evaluasi ulang
// -----------------------------------------------------------------------------
runScenario("11", "Jadwal yang sudah COMPLETED tidak pernah tertimpa menjadi MISSED pada re-evaluasi berikutnya", () => {
  // Include 30-min lead time (previously broke +-20m window!) and re-evaluate hours later at 16:30
  const sched = makePairedSchedules({
    targetWaterL: 18,
    dosingAml: 72,
    dosingBml: 72,
    mixTime: "07:30",
    fertTime: "08:00",
    leadMin: 30,
    lastRun: null, // Simulate 5s refresh where static intent had null lastRun, relying on runtime snapshot!
  });
  const todaySchedule = [
    {
      occurrenceId: "occ-mix-100",
      scheduleId: "mix-100",
      pairedScheduleId: "fert-100",
      ghId: "gh-melon",
      action: "MIXING",
      status: "COMPLETED",
      batchId: "batch-done",
      scheduledTimestamp: Math.floor(new Date("2026-10-27T07:30:00").getTime() / 1000),
    },
    {
      occurrenceId: "occ-fert-100",
      scheduleId: "fert-100",
      pairedScheduleId: "mix-100",
      ghId: "gh-melon",
      action: "FERTIGATION",
      status: "COMPLETED",
      batchId: "batch-done",
      scheduledTimestamp: Math.floor(new Date("2026-10-27T08:00:00").getTime() / 1000),
    },
  ];

  for (const evalHour of [8.5, 11, 16.5, 22]) {
    const mins = Math.round(evalHour * 60);
    const rows = buildFertigationPairedRows(
      sched,
      [ghMelon],
      mins,
      new Date("2026-10-27T16:30:00"),
      todaySchedule,
      null,
      []
    );
    assert.equal(rows[0].status, "completed", `Expected completed at minute ${mins}, got ${rows[0].status}`);
    assert.notEqual(rows[0].status, "missed");
  }

  // Genuine unexecuted past occurrence after cutoff IS marked missed
  const unexecutedSched = makePairedSchedules({ fertTime: "06:00", mixTime: "05:45", lastRun: null });
  const missedRows = buildFertigationPairedRows(
    unexecutedSched,
    [ghMelon],
    14 * 60,
    new Date("2026-10-27T14:00:00"),
    [],
    null,
    []
  );
  assert.equal(missedRows[0].status, "missed");
});

// -----------------------------------------------------------------------------
// SKENARIO 12: Restart ESP32 & latest-missed recovery menjaga status terminal & alasan superseded
// -----------------------------------------------------------------------------
runScenario("12", "Recovery setelah restart & kebijakan latest-missed mempertahankan status terminal sah", () => {
  const schedC = fs.readFileSync(path.join(repoRoot, "esp32/main/services/scheduler.c"), "utf8");
  const fertMgrC = fs.readFileSync(path.join(repoRoot, "esp32/main/services/fertigation_mgr.c"), "utf8");

  // 1. marker_update never downgrades MARKER_COMPLETE
  assert.match(schedC, /m->state\s*==\s*\(uint8_t\)MARKER_COMPLETE[\s\S]*?state\s*!=\s*MARKER_COMPLETE/);
  // 2. Interval completion bitmask persisted in m->reserved
  assert.match(schedC, /interval_mask\s*\|=\s*\(uint16_t\)\(1U\s*<<\s*step_idx\)/);
  assert.match(schedC, /m->reserved\s*=\s*interval_mask;/);
  // 3. Atomic worker handover BEFORE s_mixing_running = false
  const regIdx = schedC.indexOf("fertigation_mgr_register_ready_batch(");
  const flagFalseIdx = schedC.indexOf("s_mixing_running = false;", regIdx);
  assert.ok(regIdx > 0 && flagFalseIdx > regIdx, "Ready batch registration must happen BEFORE clearing s_mixing_running");
  // 4. ready_slots.json persists dosing & batch metadata across reboot
  assert.match(fertMgrC, /"dosingAml"/);
  assert.match(fertMgrC, /"scheduledFertigationTs"/);

  // 5. Superseded cycle maps to "cancelled" (distinct from "failed" and "missed") with explicit reason
  const schedSup = makePairedSchedules({ fertTime: "06:00", mixTime: "05:45" });
  const supRows = buildFertigationPairedRows(
    schedSup,
    [ghMelon],
    10 * 60,
    new Date("2026-10-27T10:00:00"),
    [
      {
        occurrenceId: "occ-fert-100",
        scheduleId: "fert-100",
        ghId: "gh-melon",
        action: "FERTIGATION",
        status: "FAILED",
        errorCode: "SCHEDULE_MISSED_SUPERSEDED",
        scheduledTimestamp: Math.floor(new Date("2026-10-27T06:00:00").getTime() / 1000),
      },
    ],
    null,
    []
  );
  assert.equal(supRows[0].status, "cancelled");
  assert.match(supRows[0].statusReason || "", /digantikan|terbaru/i);
});

// -----------------------------------------------------------------------------
// SKENARIO 13: Log operasional ringkas, terdeduplikasi per siklus, dan jujur soal pengukuran sensor
// -----------------------------------------------------------------------------
runScenario("13", "Log operasional terdeduplikasi (1 entri/fase/siklus), bebas spam diagnostik, & jujur soal volume terukur", () => {
  const sched = makePairedSchedules({ targetWaterL: 10, dosingAml: 40, dosingBml: 40 });
  const nowMs = new Date("2026-10-27T08:10:00").getTime();

  const rawEvents = [
    // Diagnostic noise (must NOT enter operationalLogs!)
    { id: "e1", timestamp: "2026-10-27T07:45:01", category: "MIXING_DIAG", code: "START_MIXING", message: "gh=gh-melon batch=batch-77 cycle=occ-mix-100" },
    { id: "e2", timestamp: "2026-10-27T07:45:02", category: "MIXING_DIAG", code: "START_RAW_WATER", message: "gh=gh-melon batch=batch-77" },
    { id: "e3", timestamp: "2026-10-27T07:46:10", category: "MIXING_DIAG", code: "START_DOSING_PUMP", message: "gh=gh-melon batch=batch-77" },
    { id: "e4", timestamp: "2026-10-27T08:00:01", category: "FERTIGATION_DIAG", code: "FERTIGATION_STARTED", message: "gh=gh-melon occ=occ-fert-100 batch=batch-77" },
    // Terminal operational events
    {
      id: "e5",
      timestamp: "2026-10-27T07:48:00",
      category: "MIXING",
      level: "INFO",
      code: "MIXING_COMPLETED",
      ghId: "gh-melon",
      message: "MIXING — SUKSES [gh=gh-melon occ=occ-mix-100 batch=batch-77 target_ml=10000 actual_ml=10100 measured=1 dosing_a_ml=40 dosing_b_ml=40 duration_s=179]",
    },
    {
      id: "e6",
      timestamp: "2026-10-27T08:04:00",
      category: "FERTIGATION",
      level: "INFO",
      code: "FERTIGATION_COMPLETED",
      ghId: "gh-melon",
      // Distribution has NO flow sensor pulses -> measured=0!
      message: "FERTIGASI — SUKSES [gh=gh-melon occ=occ-fert-100 batch=batch-77 target_ml=10000 delivered_ml=0 measured=0 duration_s=240]",
    },
  ];

  // Simultaneously feed overlapping todaySchedule AND activeDeliveries for the SAME cycle!
  const todaySchedule = [
    {
      occurrenceId: "occ-mix-100",
      scheduleId: "mix-100",
      ghId: "gh-melon",
      action: "MIXING",
      status: "COMPLETED",
      batchId: "batch-77",
      scheduledTimestamp: Math.floor(new Date("2026-10-27T07:45:00").getTime() / 1000),
      targetWaterMl: 10000,
      actualWaterMl: 10100,
      volumeMeasured: true,
      dosingAml: 40,
      dosingBml: 40,
    },
    {
      occurrenceId: "occ-fert-100",
      scheduleId: "fert-100",
      ghId: "gh-melon",
      action: "FERTIGATION",
      status: "COMPLETED",
      batchId: "batch-77",
      scheduledTimestamp: Math.floor(new Date("2026-10-27T08:00:00").getTime() / 1000),
      targetWaterMl: 10000,
      deliveredVolumeMl: 0,
      volumeMeasured: false,
    },
    // Non-terminal active occurrence for next cycle MUST NOT appear in operationalLogs!
    {
      occurrenceId: "occ-fert-101",
      scheduleId: "fert-100",
      ghId: "gh-melon",
      action: "FERTIGATION",
      status: "READY_TO_SEND",
      batchId: "batch-78",
      scheduledTimestamp: Math.floor(new Date("2026-10-27T08:05:00").getTime() / 1000),
      targetWaterMl: 10000,
    },
  ];

  const activeDeliveries = [
    {
      slot: 0,
      occupied: false,
      state: "COMPLETE",
      ghId: "gh-melon",
      scheduleId: "fert-100",
      occurrenceId: "occ-fert-100",
      batchId: "batch-77",
      deliveryTargetMl: 10000,
      transferDeliveredMl: 0,
      transferVolumeMeasured: false,
      completedAtMs: new Date("2026-10-27T08:04:00").getTime(),
    },
  ];

  const { operationalLogs, diagnosticLogs } = buildCleanOperationalLogs({
    events: rawEvents,
    todaySchedule,
    activeDeliveries,
    schedules: sched,
    greenhouses: [ghMelon],
    resetCutoffMs: 0,
    nowMs,
  });

  // 4 diagnostic events isolated in diagnosticLogs
  assert.equal(diagnosticLogs.length, 4);
  // Deduplicated to EXACTLY 2 operational entries: 1 MIXING — SUKSES + 1 FERTIGASI — SUKSES
  assert.equal(operationalLogs.length, 2);

  const mixLog = operationalLogs.find((x) => x.type === "MIXING");
  const fertLog = operationalLogs.find((x) => x.type === "FERTIGATION");
  assert.ok(mixLog && fertLog);

  assert.equal(mixLog.outcome, "SUKSES");
  assert.equal(mixLog.targetWaterL, 10);
  assert.equal(mixLog.volumeMeasured, true);
  assert.equal(mixLog.measuredWaterL, 10.1);
  assert.equal(mixLog.dosingAml, 40);
  assert.equal(mixLog.dosingBml, 40);
  assert.equal(mixLog.ratioTargetAmlPerL, 4);
  assert.ok(mixLog.ratioActualAmlPerL !== null && mixLog.ratioActualAmlPerL < 4);
  assert.equal(mixLog.durationSec, 179);

  // Fertigation did NOT measure flow pulses -> MUST NOT fabricate measuredWaterL!
  assert.equal(fertLog.outcome, "SUKSES");
  assert.equal(fertLog.volumeMeasured, false);
  assert.equal(fertLog.measuredWaterL, null);
  assert.equal(fertLog.targetWaterL, 10);

  // Verify C firmware never truncates occ/batch/cycle tags with %.24s or %.32s
  const transferMgrC = fs.readFileSync(path.join(repoRoot, "esp32/main/services/transfer_mgr.c"), "utf8");
  const schedulerC = fs.readFileSync(path.join(repoRoot, "esp32/main/services/scheduler.c"), "utf8");
  const protocolMixingC = fs.readFileSync(path.join(repoRoot, "esp32/main/services/protocol_mixing.c"), "utf8");
  assert.ok(!/occ=%\.\d+s|batch=%\.\d+s|cycle=%\.\d+s/.test(transferMgrC), "transfer_mgr.c must not truncate occ/batch/cycle tags");
  assert.ok(!/occ=%\.\d+s|batch=%\.\d+s|cycle=%\.\d+s/.test(schedulerC), "scheduler.c must not truncate occ/batch/cycle tags");
  assert.ok(!/occ=%\.\d+s|batch=%\.\d+s|cycle=%\.\d+s/.test(protocolMixingC), "protocol_mixing.c must not truncate occ/batch/cycle tags");
});

// -----------------------------------------------------------------------------
// SKENARIO 14: Isolasi Multi-GH (GH-01 Melon 10 L vs GH-02 Cabai 35 L)
// -----------------------------------------------------------------------------
runScenario("14", "Multi-GH menampilkan target, tahapan 4 fase, dan riwayat masing-masing GH tanpa saling silang", () => {
  const schedMelon = makePairedSchedules({
    ghId: "gh-melon",
    baseId: "m1",
    name: "Melon Pagi",
    targetWaterL: 10,
    dosingAml: 30,
    dosingBml: 30,
    fertTime: "08:00",
    mixTime: "07:45",
  });
  const schedCabai = makePairedSchedules({
    ghId: "gh-cabai",
    baseId: "c1",
    name: "Cabai Pagi",
    targetWaterL: 35,
    dosingAml: 140,
    dosingBml: 140,
    fertTime: "08:30",
    mixTime: "08:15",
  });
  const allScheds = [...schedMelon, ...schedCabai];

  // GH-01 is Waiting for Fertigate (10 L), while GH-02 is actively Filling Raw Water (35 L)
  const liveStatus = {
    ghId: "gh-cabai",
    scheduleId: "mix-c1",
    batchId: "batch-cabai",
    runtimeState: "FILLING",
    currentPhase: "FILLING",
    targetWaterMl: 35000,
    actualWaterMl: 4000,
    dosingAml: 140,
    dosingBml: 140,
    thresholdPercent: 20,
    thresholdReached: false,
    rawWaterCompleted: false,
    allDosingCompleted: false,
    volumeMeasured: true,
  };
  const activeDeliveries = [
    {
      slot: 0,
      occupied: true,
      transferActive: false,
      state: "READY_TO_SEND",
      ghId: "gh-melon",
      scheduleId: "fert-m1",
      occurrenceId: "occ-fert-m1",
      batchId: "batch-melon",
      deliveryTargetMl: 10000,
      dosingAml: 30,
      dosingBml: 30,
    },
  ];
  const todaySchedule = [
    {
      occurrenceId: "occ-mix-m1",
      scheduleId: "mix-m1",
      ghId: "gh-melon",
      action: "MIXING",
      status: "COMPLETED",
      batchId: "batch-melon",
      targetWaterMl: 10000,
      dosingAml: 30,
      dosingBml: 30,
      scheduledTimestamp: Math.floor(new Date("2026-10-27T07:45:00").getTime() / 1000),
    },
    {
      occurrenceId: "occ-fert-m1",
      scheduleId: "fert-m1",
      ghId: "gh-melon",
      action: "FERTIGATION",
      status: "READY_TO_SEND",
      batchId: "batch-melon",
      targetWaterMl: 10000,
      scheduledTimestamp: Math.floor(new Date("2026-10-27T08:00:00").getTime() / 1000),
    },
  ];

  const evalMelon = deriveFourMixingFertigationPhases({
    ghId: "gh-melon",
    gh: ghMelon,
    schedules: schedMelon,
    liveStatus,
    todaySchedule,
    activeDeliveries,
  });
  const evalCabai = deriveFourMixingFertigationPhases({
    ghId: "gh-cabai",
    gh: ghCabai,
    schedules: schedCabai,
    liveStatus,
    todaySchedule,
    activeDeliveries,
  });

  assert.equal(evalMelon.config.targetWaterL, 10);
  assert.equal(evalMelon.config.dosingAml, 30);
  assert.equal(evalMelon.overallStage, "WAITING_FOR_FERTIGATE");
  assert.equal(evalMelon.phases[2].state, "ACTIVE");

  assert.equal(evalCabai.config.targetWaterL, 35);
  assert.equal(evalCabai.config.dosingAml, 140);
  assert.equal(evalCabai.overallStage, "RAW_WATER_PREP");
  assert.equal(evalCabai.phases[0].state, "ACTIVE");

  const rows = buildFertigationPairedRows(
    allScheds,
    [ghMelon, ghCabai],
    7 * 60 + 55,
    new Date("2026-10-27T07:55:00"),
    todaySchedule,
    { ghId: "gh-cabai", scheduleId: "mix-c1", phase: "MIXING" },
    activeDeliveries
  );
  const rowMelon = rows.find((r) => r.ghId === "gh-melon");
  const rowCabai = rows.find((r) => r.ghId === "gh-cabai");
  assert.equal(rowMelon?.targetWaterL, 10);
  assert.equal(rowMelon?.status, "waiting");
  assert.equal(rowCabai?.targetWaterL, 35);
  assert.equal(rowCabai?.status, "running");
});

console.log("--------------------------------------------------------------------------------");
console.log(`RESULT: ${passed}/${total} mandatory scenarios PASSED.`);
console.log("================================================================================");
if (passed !== total) {
  process.exit(1);
}
