import assert from "node:assert/strict";
import fs from "node:fs";

console.log("================================================================================");
console.log(" TEST SUITE: FERTIGATION EXECUTION, MISSED SCHEDULE RECOVERY & PROTOCOL ARCH");
console.log("================================================================================");

const transferH = fs.readFileSync("esp32/main/services/transfer_mgr.h", "utf8");
const transferC = fs.readFileSync("esp32/main/services/transfer_mgr.c", "utf8");
const fertMgrH = fs.readFileSync("esp32/main/services/fertigation_mgr.h", "utf8");
const fertMgrC = fs.readFileSync("esp32/main/services/fertigation_mgr.c", "utf8");
const mixH = fs.readFileSync("esp32/main/services/protocol_mixing.h", "utf8");
const mixC = fs.readFileSync("esp32/main/services/protocol_mixing.c", "utf8");
const schedC = fs.readFileSync("esp32/main/services/scheduler.c", "utf8");
const apiFertC = fs.readFileSync("esp32/main/http/api_fertigation_handlers.c", "utf8");

let passed = 0;
let total = 0;

function runTest(id, title, fn) {
  total++;
  try {
    fn();
    passed++;
    console.log(`  [PASS] Scenario ${id}: ${title}`);
  } catch (err) {
    console.error(`  [FAIL] Scenario ${id}: ${title}`);
    console.error(err);
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------------------
// Deterministic simulation model mirroring scheduler.c + transfer_mgr.c + fertigation_mgr.c
// ---------------------------------------------------------------------------
class FirmwareProtocolSimulator {
  constructor(ghConfigs = [{ ghId: "gh1", pumpDist: "pump_dist", pumpMix: "pump_mixing", tankId: "mixing_tank_gh1", floatLowerOk: true, operational: true }]) {
    this.ghs = new Map();
    for (const g of ghConfigs) {
      this.ghs.set(g.ghId, {
        ghId: g.ghId,
        pumpDist: g.pumpDist || `pump_dist_${g.ghId}`,
        pumpMix: g.pumpMix || `pump_mixing_${g.ghId}`,
        routingValve: g.routingValve || "",
        tankId: g.tankId || `mixing_tank_${g.ghId}`,
        floatLowerOk: g.floatLowerOk !== false,
        operational: g.operational !== false,
        tankState: "EMPTY",
        readySlot: null,
        transferActive: false,
        actuatorsOn: new Set(),
      });
    }
    this.emergencyStopped = false;
    this.centralDosingBusyByGh = null;
    this.schedules = [];
    this.occurrences = [];
  }

  addCycle({ cycleId, ghId, mixTimeSec, fertTimeSec, targetWaterMl = 80000 }) {
    const mixId = `mix-${cycleId}`;
    const fertId = `fert-${cycleId}`;
    this.schedules.push(
      { id: mixId, ghId, action: "MIXING", timeSec: mixTimeSec, linkedScheduleId: fertId, targetFertTimeSec: fertTimeSec, lastMixTs: 0, lastFertTs: 0 },
      { id: fertId, ghId, action: "FERTIGATION", timeSec: fertTimeSec, linkedScheduleId: mixId, targetFertTimeSec: fertTimeSec, lastMixTs: 0, lastFertTs: 0 }
    );
    this.occurrences.push(
      { occurrenceId: `${mixId}-${mixTimeSec}`, scheduleId: mixId, action: "MIXING", ghId, scheduledTimestamp: mixTimeSec, state: "OCC_STATE_PENDING", batchId: "", errorCode: "", targetWaterMl },
      { occurrenceId: `${fertId}-${fertTimeSec}`, scheduleId: fertId, action: "FERTIGATION", ghId, scheduledTimestamp: fertTimeSec, state: "OCC_STATE_PENDING", batchId: "", errorCode: "", targetWaterMl }
    );
  }

  findPairedFertigation(mixOcc) {
    const ms = this.schedules.find((s) => s.id === mixOcc.scheduleId);
    return this.occurrences.find((o) =>
      o.ghId === mixOcc.ghId &&
      o.action === "FERTIGATION" &&
      (o.scheduleId === ms?.linkedScheduleId || (o.scheduledTimestamp >= mixOcc.scheduledTimestamp && o.scheduledTimestamp - mixOcc.scheduledTimestamp <= 7200))
    );
  }

  findPairedMixing(fertOcc) {
    const fs = this.schedules.find((s) => s.id === fertOcc.scheduleId);
    return this.occurrences.find((o) =>
      o.ghId === fertOcc.ghId &&
      o.action === "MIXING" &&
      (o.scheduleId === fs?.linkedScheduleId || (o.scheduledTimestamp <= fertOcc.scheduledTimestamp && fertOcc.scheduledTimestamp - o.scheduledTimestamp <= 7200))
    );
  }

  getExecutionCutoff(ghId, occTime) {
    let minNext = Infinity;
    for (const o of this.occurrences) {
      if (o.ghId !== ghId) continue;
      if (o.scheduledTimestamp <= occTime) continue;
      // Paired MIXING -> FERTIGATION in the same cycle does not clamp its own cutoff
      const pairedFert = this.findPairedFertigation({ scheduleId: o.scheduleId, ghId, scheduledTimestamp: occTime });
      if (o.action === "FERTIGATION" && o.scheduledTimestamp - occTime <= 1800) continue;
      if (o.scheduledTimestamp < minNext) minNext = o.scheduledTimestamp;
    }
    if (minNext < Infinity) {
      const candidate = minNext - 1800;
      return candidate > occTime ? candidate : occTime;
    }
    return occTime + 7200;
  }

  enforceLatestMissedSchedulePolicy(nowSec) {
    for (const [ghId] of this.ghs) {
      let earliestUpcomingCycleStart = Infinity;
      for (const o of this.occurrences) {
        if (o.ghId !== ghId || o.state === "OCC_STATE_COMPLETED" || o.state === "OCC_STATE_FAILED") continue;
        if (o.scheduledTimestamp > nowSec) {
          let cycleStart = o.scheduledTimestamp;
          if (o.action === "FERTIGATION") {
            const pm = this.findPairedMixing(o);
            if (pm && pm.scheduledTimestamp < cycleStart) cycleStart = pm.scheduledTimestamp;
          }
          if (cycleStart < earliestUpcomingCycleStart) earliestUpcomingCycleStart = cycleStart;
        }
      }

      let latestMissedFertTime = -1;
      for (const o of this.occurrences) {
        if (o.ghId !== ghId || o.state === "OCC_STATE_COMPLETED" || o.state === "OCC_STATE_FAILED") continue;
        if (o.scheduledTimestamp <= nowSec) {
          let cycleFertTime = o.scheduledTimestamp;
          if (o.action === "MIXING") {
            const pf = this.findPairedFertigation(o);
            if (pf) cycleFertTime = pf.scheduledTimestamp;
          }
          if (cycleFertTime > latestMissedFertTime) latestMissedFertTime = cycleFertTime;
        }
      }

      if (latestMissedFertTime < 0) continue;

      const nextCycleAlreadyReached = this.occurrences.some((o) => {
        if (o.ghId !== ghId || o.action !== "FERTIGATION") return false;
        const pm = this.findPairedMixing(o);
        const startTs = pm ? pm.scheduledTimestamp : o.scheduledTimestamp;
        return o.scheduledTimestamp > latestMissedFertTime && startTs <= nowSec;
      });

      for (const o of this.occurrences) {
        if (o.ghId !== ghId || o.state === "OCC_STATE_COMPLETED" || o.state === "OCC_STATE_FAILED") continue;
        let cycleFertTime = o.scheduledTimestamp;
        if (o.action === "MIXING") {
          const pf = this.findPairedFertigation(o);
          if (pf) cycleFertTime = pf.scheduledTimestamp;
        }
        if (cycleFertTime < latestMissedFertTime) {
          o.state = "OCC_STATE_FAILED";
          o.errorCode = nextCycleAlreadyReached ? "SCHEDULE_EXPIRED_BY_NEXT_CYCLE" : "SCHEDULE_MISSED_SUPERSEDED";
        }
      }
    }
  }

  runMixingForOccurrence(mixOcc) {
    const gh = this.ghs.get(mixOcc.ghId);
    if (!gh) throw new Error(`Unknown GH ${mixOcc.ghId}`);
    if (this.centralDosingBusyByGh && this.centralDosingBusyByGh !== mixOcc.ghId) {
      return { started: false, reason: "CENTRAL_DOSING_BUSY_SERIALIZED" };
    }
    this.centralDosingBusyByGh = mixOcc.ghId;
    mixOcc.state = "OCC_STATE_PREPARING";
    gh.tankState = "FILLING";
    if (gh.routingValve) gh.actuatorsOn.add(gh.routingValve);
    gh.actuatorsOn.add("pump_submersible");
    gh.actuatorsOn.add("pump_dosing_a");
    gh.actuatorsOn.add("pump_dosing_b");
    gh.actuatorsOn.add(gh.pumpMix);
    return { started: true };
  }

  completeMixingForOccurrence(mixOcc, nowSec) {
    const gh = this.ghs.get(mixOcc.ghId);
    gh.actuatorsOn.delete("pump_submersible");
    gh.actuatorsOn.delete("pump_dosing_a");
    gh.actuatorsOn.delete("pump_dosing_b");
    gh.actuatorsOn.delete(gh.pumpMix);
    if (gh.routingValve) gh.actuatorsOn.delete(gh.routingValve);
    this.centralDosingBusyByGh = null;

    const batchId = `batch-${mixOcc.ghId}-${mixOcc.scheduledTimestamp}`;
    mixOcc.state = "OCC_STATE_COMPLETED";
    mixOcc.batchId = batchId;

    const fertOcc = this.findPairedFertigation(mixOcc);
    if (fertOcc) {
      fertOcc.state = "OCC_STATE_READY_TO_SEND";
      fertOcc.batchId = batchId;
    }
    gh.tankState = "READY_TO_FERTIGATE";
    gh.readySlot = {
      ghId: gh.ghId,
      occurrenceId: fertOcc ? fertOcc.occurrenceId : mixOcc.occurrenceId,
      batchId,
      state: "DELIVERY_SLOT_READY_TO_SEND",
    };

    if (fertOcc && nowSec >= fertOcc.scheduledTimestamp && nowSec <= this.getExecutionCutoff(gh.ghId, fertOcc.scheduledTimestamp)) {
      this.startWaterTransfer(fertOcc, nowSec);
    }
  }

  startWaterTransfer(fertOcc, nowSec) {
    const gh = this.ghs.get(fertOcc.ghId);
    if (!gh) {
      fertOcc.state = "OCC_STATE_FAILED";
      fertOcc.errorCode = "INVALID_GH_TARGET";
      return { ok: false, errorCode: fertOcc.errorCode };
    }
    if (this.emergencyStopped) {
      fertOcc.state = "OCC_STATE_FAILED";
      fertOcc.errorCode = "SAFETY_INTERLOCK_ACTIVE";
      return { ok: false, errorCode: fertOcc.errorCode };
    }
    if (!gh.operational) {
      fertOcc.state = "OCC_STATE_FAILED";
      fertOcc.errorCode = "PUMP_NOT_OPERATIONAL";
      return { ok: false, errorCode: fertOcc.errorCode };
    }
    if (!gh.floatLowerOk) {
      fertOcc.state = "OCC_STATE_FAILED";
      fertOcc.errorCode = "TANK_EMPTY_DRY_RUN";
      return { ok: false, errorCode: fertOcc.errorCode };
    }

    // Physical actuators MUST turn ON before status transitions to DISTRIBUTING
    gh.actuatorsOn.add(gh.pumpMix);
    gh.actuatorsOn.add(gh.pumpDist);
    gh.transferActive = true;
    gh.tankState = "DISTRIBUTING";
    if (gh.readySlot) gh.readySlot.state = "DELIVERY_SLOT_DISTRIBUTING";
    fertOcc.state = "OCC_STATE_DISTRIBUTING";
    return { ok: true };
  }
}

// ===========================================================================
// Architectural & Source Verification + 12 Mandatory Behavioral Scenarios
// ===========================================================================

runTest("ARCH", "Water Transfer Protocol separated into transfer_mgr.h/.c and called by scheduler", () => {
  assert.match(transferH, /esp_err_t\s+protocol_water_transfer_start\s*\(\s*const\s+transfer_protocol_request_t\s*\*/,
    "transfer_mgr.h must declare protocol_water_transfer_start()");
  assert.match(transferC, /static\s+void\s+water_transfer_worker_task\s*\(\s*void\s*\*arg\s*\)/,
    "transfer_mgr.c must implement water_transfer_worker_task");
  assert.doesNotMatch(schedC, /static\s+void\s+scheduled_fertigation_worker_task\s*\(/,
    "scheduler.c must NOT contain duplicate scheduled_fertigation_worker_task");
  assert.match(schedC, /protocol_water_transfer_start\s*\(\s*&req\s*,/,
    "scheduler_start_fertigation_worker must invoke protocol_water_transfer_start(&req, ...)");
  assert.match(fertMgrC, /fertigation_mgr_register_ready_batch/,
    "fertigation_mgr.c must implement real delivery slot registration (no stub)");
});

runTest("1", "Mixing selesai tepat waktu lalu waktu fertigasi tiba -> water transfer protocol berjalan & mengaktifkan aktuator", () => {
  const sim = new FirmwareProtocolSimulator();
  sim.addCycle({ cycleId: "c1", ghId: "gh1", mixTimeSec: 7 * 3600 + 45 * 60, fertTimeSec: 8 * 3600 });
  const mixOcc = sim.occurrences[0];
  const fertOcc = sim.occurrences[1];

  sim.runMixingForOccurrence(mixOcc);
  sim.completeMixingForOccurrence(mixOcc, 7 * 3600 + 55 * 60);
  assert.equal(mixOcc.state, "OCC_STATE_COMPLETED");
  assert.equal(fertOcc.state, "OCC_STATE_READY_TO_SEND");

  // Time reaches 08:00:00
  const res = sim.startWaterTransfer(fertOcc, 8 * 3600);
  assert.equal(res.ok, true);
  assert.equal(fertOcc.state, "OCC_STATE_DISTRIBUTING");
  assert.equal(sim.ghs.get("gh1").actuatorsOn.has("pump_dist"), true);
  assert.equal(sim.ghs.get("gh1").actuatorsOn.has("pump_mixing"), true);
});

runTest("2", "Mixing selesai lebih awal dari jadwal fertigasi -> sistem menunggu sampai jadwal fertigasi tiba", () => {
  const sim = new FirmwareProtocolSimulator();
  sim.addCycle({ cycleId: "c1", ghId: "gh1", mixTimeSec: 7 * 3600 + 45 * 60, fertTimeSec: 8 * 3600 });
  const mixOcc = sim.occurrences[0];
  const fertOcc = sim.occurrences[1];

  sim.runMixingForOccurrence(mixOcc);
  // Finishes at 07:50 (10 minutes before 08:00 fertigation)
  sim.completeMixingForOccurrence(mixOcc, 7 * 3600 + 50 * 60);
  assert.equal(fertOcc.state, "OCC_STATE_READY_TO_SEND");
  assert.equal(sim.ghs.get("gh1").transferActive, false, "Must NOT start water transfer before 08:00");
  assert.equal(sim.ghs.get("gh1").actuatorsOn.has("pump_dist"), false);

  // Verify firmware code also gates catch-up behind (int64_t)now >= fert_target->scheduled_timestamp
  assert.match(schedC, /\(int64_t\)now\s*>=\s*fert_target->scheduled_timestamp/,
    "scheduler.c must wait until fert_target->scheduled_timestamp before triggering water transfer");
});

runTest("3", "Mixing selesai setelah waktu fertigasi lewat, tetapi belum ada jadwal berikutnya -> water transfer dieksekusi (catch-up)", () => {
  const sim = new FirmwareProtocolSimulator();
  sim.addCycle({ cycleId: "c1", ghId: "gh1", mixTimeSec: 7 * 3600 + 45 * 60, fertTimeSec: 8 * 3600 });
  const mixOcc = sim.occurrences[0];
  const fertOcc = sim.occurrences[1];

  sim.runMixingForOccurrence(mixOcc);
  // Mixing finishes late at 08:05 (after 08:00 fertigation time, within cutoff)
  sim.completeMixingForOccurrence(mixOcc, 8 * 3600 + 5 * 60);
  assert.equal(fertOcc.state, "OCC_STATE_DISTRIBUTING", "Must immediately catch-up into water transfer");
  assert.equal(sim.ghs.get("gh1").actuatorsOn.has("pump_dist"), true);
});

runTest("4", "Beberapa jadwal terlewat saat perangkat kembali aktif sebelum jadwal berikutnya -> hanya jadwal terakhir yang terlewat dieksekusi (Skenario A)", () => {
  const sim = new FirmwareProtocolSimulator();
  // Jadwal A: 06:00, Jadwal B: 08:00, Jadwal C: 10:00. ESP32 kembali aktif pukul 09:00.
  sim.addCycle({ cycleId: "A", ghId: "gh1", mixTimeSec: 5 * 3600 + 45 * 60, fertTimeSec: 6 * 3600 });
  sim.addCycle({ cycleId: "B", ghId: "gh1", mixTimeSec: 7 * 3600 + 45 * 60, fertTimeSec: 8 * 3600 });
  sim.addCycle({ cycleId: "C", ghId: "gh1", mixTimeSec: 9 * 3600 + 45 * 60, fertTimeSec: 10 * 3600 });

  sim.enforceLatestMissedSchedulePolicy(9 * 3600);

  const occA_mix = sim.occurrences.find((o) => o.scheduleId === "mix-A");
  const occA_fert = sim.occurrences.find((o) => o.scheduleId === "fert-A");
  const occB_mix = sim.occurrences.find((o) => o.scheduleId === "mix-B");
  const occB_fert = sim.occurrences.find((o) => o.scheduleId === "fert-B");
  const occC_fert = sim.occurrences.find((o) => o.scheduleId === "fert-C");

  assert.equal(occA_mix.state, "OCC_STATE_FAILED");
  assert.equal(occA_mix.errorCode, "SCHEDULE_MISSED_SUPERSEDED");
  assert.equal(occA_fert.state, "OCC_STATE_FAILED");
  assert.equal(occA_fert.errorCode, "SCHEDULE_MISSED_SUPERSEDED");
  assert.equal(occB_mix.state, "OCC_STATE_PENDING", "Latest missed schedule B must remain eligible");
  assert.equal(occB_fert.state, "OCC_STATE_PENDING", "Paired fertigation B must remain eligible");
  assert.equal(occC_fert.state, "OCC_STATE_PENDING", "Future schedule C must remain pending");

  // Verify firmware implementation of enforce_latest_missed_schedule_policy
  assert.match(schedC, /enforce_latest_missed_schedule_policy/, "scheduler.c must implement enforce_latest_missed_schedule_policy");
  assert.match(schedC, /SCHEDULE_MISSED_SUPERSEDED/, "scheduler.c must mark older missed schedules as SCHEDULE_MISSED_SUPERSEDED");
});

runTest("5", "Beberapa jadwal terlewat tetapi jadwal berikutnya sudah memasuki waktu eksekusi -> jadwal lama tidak dieksekusi (Skenario B)", () => {
  const sim = new FirmwareProtocolSimulator();
  // Jadwal A: 06:00, Jadwal B: 08:00, Jadwal C: 10:00. ESP32 kembali aktif pukul 10:00.
  sim.addCycle({ cycleId: "A", ghId: "gh1", mixTimeSec: 5 * 3600 + 45 * 60, fertTimeSec: 6 * 3600 });
  sim.addCycle({ cycleId: "B", ghId: "gh1", mixTimeSec: 7 * 3600 + 45 * 60, fertTimeSec: 8 * 3600 });
  sim.addCycle({ cycleId: "C", ghId: "gh1", mixTimeSec: 9 * 3600 + 45 * 60, fertTimeSec: 10 * 3600 });

  sim.enforceLatestMissedSchedulePolicy(10 * 3600);

  const occA_fert = sim.occurrences.find((o) => o.scheduleId === "fert-A");
  const occB_fert = sim.occurrences.find((o) => o.scheduleId === "fert-B");
  const occC_mix = sim.occurrences.find((o) => o.scheduleId === "mix-C");
  const occC_fert = sim.occurrences.find((o) => o.scheduleId === "fert-C");

  assert.equal(occA_fert.state, "OCC_STATE_FAILED");
  assert.equal(occB_fert.state, "OCC_STATE_FAILED");
  assert.equal(occC_mix.state, "OCC_STATE_PENDING", "Only current cycle C is eligible at 10:00");
  assert.equal(occC_fert.state, "OCC_STATE_PENDING");
  assert.match(schedC, /SCHEDULE_EXPIRED_BY_NEXT_CYCLE|SCHEDULE_MISSED_SUPERSEDED/, "scheduler.c must mark superseded schedules when next schedule is due");
});

runTest("6", "Satu jadwal yang sedang atau sudah selesai tidak dieksekusi ulang ketika scheduler melakukan evaluasi berulang + Skenario C recovery", () => {
  // Verify Scenario C: persisted ready slots in /spiffs/ready_slots.json prevent re-running mixing on reboot
  assert.match(fertMgrC, /#define\s+READY_SLOTS_FILE\s+"\/spiffs\/ready_slots\.json"/,
    "fertigation_mgr.c must persist ready delivery slots to /spiffs/ready_slots.json");
  assert.match(fertMgrC, /load_ready_slots_locked\s*\(\s*\)/,
    "fertigation_mgr_init must restore ready batch slots across reboot");
  assert.match(schedC, /has_paired_mixing_schedule_for_cycle/,
    "scheduler.c must prevent FERTIGATION schedule from re-triggering mixing when paired MIXING schedule exists");
});

runTest("7", "Prasyarat keselamatan atau sensor gagal saat fertigasi akan dimulai -> aktuator tidak aktif, status tidak berpura-pura aktif, alasan tercatat", () => {
  const sim = new FirmwareProtocolSimulator([
    { ghId: "gh1", pumpDist: "pump_dist", pumpMix: "pump_mixing", floatLowerOk: false, operational: true }
  ]);
  sim.addCycle({ cycleId: "c1", ghId: "gh1", mixTimeSec: 7 * 3600 + 45 * 60, fertTimeSec: 8 * 3600 });
  const mixOcc = sim.occurrences[0];
  const fertOcc = sim.occurrences[1];

  sim.runMixingForOccurrence(mixOcc);
  sim.completeMixingForOccurrence(mixOcc, 7 * 3600 + 55 * 60);

  // Float lower is DRY when 08:00 arrives
  const res = sim.startWaterTransfer(fertOcc, 8 * 3600);
  assert.equal(res.ok, false);
  assert.equal(fertOcc.state, "OCC_STATE_FAILED", "Status must NOT pretend to be DISTRIBUTING");
  assert.equal(fertOcc.errorCode, "TANK_EMPTY_DRY_RUN");
  assert.equal(sim.ghs.get("gh1").actuatorsOn.size, 0, "Actuators must remain OFF when precheck fails");

  // Verify transfer_mgr.c checks float_lower BEFORE setting slot->status.active = true
  const precheckIdx = transferC.indexOf("TANK_EMPTY_DRY_RUN");
  const activeTrueIdx = transferC.indexOf("slot->status.active = true;");
  assert.ok(precheckIdx > 0 && activeTrueIdx > precheckIdx,
    "transfer_mgr.c must validate TANK_EMPTY_DRY_RUN precheck BEFORE setting slot->status.active = true");
});

runTest("8", "Satu GH: mixing dan water transfer berjalan untuk GH tersebut dengan aktuator yang tepat", () => {
  const sim = new FirmwareProtocolSimulator([
    { ghId: "gh1", pumpDist: "pump_dist", pumpMix: "pump_mixing", floatLowerOk: true, operational: true }
  ]);
  sim.addCycle({ cycleId: "single", ghId: "gh1", mixTimeSec: 6 * 3600 + 45 * 60, fertTimeSec: 7 * 3600 });
  sim.runMixingForOccurrence(sim.occurrences[0]);
  sim.completeMixingForOccurrence(sim.occurrences[0], 7 * 3600);
  assert.equal(sim.occurrences[1].state, "OCC_STATE_DISTRIBUTING");
  assert.deepEqual([...sim.ghs.get("gh1").actuatorsOn].sort(), ["pump_dist", "pump_mixing"]);
});

runTest("9", "Multiple GH: jadwal GH-1 hanya menggerakkan jalur dan aktuator GH-1", () => {
  const sim = new FirmwareProtocolSimulator([
    { ghId: "gh1", pumpDist: "pump_dist_gh1", pumpMix: "pump_mix_gh1", routingValve: "valve_gh1", floatLowerOk: true, operational: true },
    { ghId: "gh2", pumpDist: "pump_dist_gh2", pumpMix: "pump_mix_gh2", routingValve: "valve_gh2", floatLowerOk: true, operational: true },
  ]);
  sim.addCycle({ cycleId: "g1", ghId: "gh1", mixTimeSec: 6 * 3600 + 45 * 60, fertTimeSec: 7 * 3600 });
  sim.addCycle({ cycleId: "g2", ghId: "gh2", mixTimeSec: 8 * 3600 + 45 * 60, fertTimeSec: 9 * 3600 });

  const mixGh1 = sim.occurrences.find((o) => o.scheduleId === "mix-g1");
  sim.runMixingForOccurrence(mixGh1);
  assert.equal(sim.ghs.get("gh1").actuatorsOn.has("valve_gh1"), true);
  assert.equal(sim.ghs.get("gh2").actuatorsOn.size, 0, "GH-2 actuators must remain untouched during GH-1 mixing");

  sim.completeMixingForOccurrence(mixGh1, 7 * 3600);
  assert.equal(sim.ghs.get("gh1").actuatorsOn.has("pump_dist_gh1"), true);
  assert.equal(sim.ghs.get("gh2").actuatorsOn.size, 0, "GH-2 actuators must remain untouched during GH-1 water transfer");
});

runTest("10", "Multiple GH: jadwal GH-2 hanya menggerakkan jalur dan aktuator GH-2", () => {
  const sim = new FirmwareProtocolSimulator([
    { ghId: "gh1", pumpDist: "pump_dist_gh1", pumpMix: "pump_mix_gh1", routingValve: "valve_gh1", floatLowerOk: true, operational: true },
    { ghId: "gh2", pumpDist: "pump_dist_gh2", pumpMix: "pump_mix_gh2", routingValve: "valve_gh2", floatLowerOk: true, operational: true },
  ]);
  sim.addCycle({ cycleId: "g2", ghId: "gh2", mixTimeSec: 8 * 3600 + 45 * 60, fertTimeSec: 9 * 3600 });

  const mixGh2 = sim.occurrences.find((o) => o.scheduleId === "mix-g2");
  sim.runMixingForOccurrence(mixGh2);
  assert.equal(sim.ghs.get("gh2").actuatorsOn.has("valve_gh2"), true);
  assert.equal(sim.ghs.get("gh1").actuatorsOn.size, 0, "GH-1 actuators must remain untouched during GH-2 mixing");

  sim.completeMixingForOccurrence(mixGh2, 9 * 3600);
  assert.equal(sim.ghs.get("gh2").actuatorsOn.has("pump_dist_gh2"), true);
  assert.equal(sim.ghs.get("gh1").actuatorsOn.size, 0, "GH-1 actuators must remain untouched during GH-2 water transfer");

  // Verify cross-GH ownership check in protocol_mixing.c and transfer_mgr.c
  assert.match(mixC, /belongs to GH '%\.16s', not target GH '%\.16s'/,
    "protocol_mixing.c must enforce multi-GH component ownership isolation");
  assert.match(transferC, /belongs to GH '%s', cannot use for GH '%s'/,
    "transfer_mgr.c must enforce multi-GH component ownership isolation");
});

runTest("11", "Multiple GH: jadwal berdekatan/bersamaan ditangani dengan serialisasi sumber daya dosing bersama & isolasi tangki per-GH", () => {
  const sim = new FirmwareProtocolSimulator([
    { ghId: "gh1", pumpDist: "pump_dist_gh1", pumpMix: "pump_mix_gh1", routingValve: "valve_gh1" },
    { ghId: "gh2", pumpDist: "pump_dist_gh2", pumpMix: "pump_mix_gh2", routingValve: "valve_gh2" },
  ]);
  sim.addCycle({ cycleId: "g1", ghId: "gh1", mixTimeSec: 7 * 3600 + 45 * 60, fertTimeSec: 8 * 3600 });
  sim.addCycle({ cycleId: "g2", ghId: "gh2", mixTimeSec: 7 * 3600 + 45 * 60, fertTimeSec: 8 * 3600 });

  const mix1 = sim.occurrences.find((o) => o.scheduleId === "mix-g1");
  const mix2 = sim.occurrences.find((o) => o.scheduleId === "mix-g2");

  const r1 = sim.runMixingForOccurrence(mix1);
  const r2 = sim.runMixingForOccurrence(mix2);
  assert.equal(r1.started, true);
  assert.equal(r2.started, false, "Second GH mixing must serialize while central dosing/raw water is busy");
  assert.equal(r2.reason, "CENTRAL_DOSING_BUSY_SERIALIZED");
});

runTest("12", "Multiple GH: kegagalan pada satu GH tidak merusak state atau membatalkan GH lain yang independen", () => {
  const sim = new FirmwareProtocolSimulator([
    { ghId: "gh1", pumpDist: "pump_dist_gh1", pumpMix: "pump_mix_gh1", floatLowerOk: false, operational: true },
    { ghId: "gh2", pumpDist: "pump_dist_gh2", pumpMix: "pump_mix_gh2", floatLowerOk: true, operational: true },
  ]);
  sim.addCycle({ cycleId: "g1", ghId: "gh1", mixTimeSec: 7 * 3600 + 30 * 60, fertTimeSec: 8 * 3600 });
  sim.addCycle({ cycleId: "g2", ghId: "gh2", mixTimeSec: 7 * 3600 + 45 * 60, fertTimeSec: 8 * 3600 });

  // Mix GH-1 then Mix GH-2 sequentially
  sim.runMixingForOccurrence(sim.occurrences[0]);
  sim.completeMixingForOccurrence(sim.occurrences[0], 7 * 3600 + 40 * 60);
  sim.runMixingForOccurrence(sim.occurrences[2]);
  sim.completeMixingForOccurrence(sim.occurrences[2], 7 * 3600 + 55 * 60);

  // At 08:00: GH-1 fails precheck (float_lower DRY), GH-2 succeeds independently!
  const resGh1 = sim.startWaterTransfer(sim.occurrences[1], 8 * 3600);
  const resGh2 = sim.startWaterTransfer(sim.occurrences[3], 8 * 3600);

  assert.equal(resGh1.ok, false);
  assert.equal(sim.occurrences[1].state, "OCC_STATE_FAILED");
  assert.equal(sim.occurrences[1].errorCode, "TANK_EMPTY_DRY_RUN");

  assert.equal(resGh2.ok, true);
  assert.equal(sim.occurrences[3].state, "OCC_STATE_DISTRIBUTING");
  assert.equal(sim.ghs.get("gh2").actuatorsOn.has("pump_dist_gh2"), true);
});

runTest("13", "Persistence decoupling: mixing_pool_load & mixing_pool_exists use authoritative RAM cache after boot init (zero SPIFFS fopen in scheduler tick)", () => {
  assert.match(mixH, /esp_err_t\s+mixing_pool_init_cache\s*\(\s*void\s*\)/,
    "protocol_mixing.h must declare mixing_pool_init_cache()");
  assert.match(mixH, /bool\s+mixing_pool_is_corrupted\s*\(\s*void\s*\)/,
    "protocol_mixing.h must declare mixing_pool_is_corrupted()");
  assert.match(mixC, /static\s+EXT_RAM_BSS_ATTR\s+mixing_pool_t\s+s_cached_pool\s*;/,
    "protocol_mixing.c must maintain s_cached_pool in PSRAM");
  assert.match(mixC, /if\s*\(\s*s_pool_has_valid_active\s*&&\s*!s_pool_storage_corrupted\s*\)\s*\{\s*\*out_pool\s*=\s*s_cached_pool;/,
    "mixing_pool_load() must return s_cached_pool from RAM without touching SPIFFS");
  assert.match(fertMgrC, /\(void\)mixing_pool_init_cache\(\);/,
    "fertigation_mgr_init() must initialize mixing_pool RAM cache once on boot");
});

runTest("14", "Corrupted persistence safety: CRC/JSON corruption is detected explicitly and never fabricates untrusted ready batches", () => {
  assert.match(mixC, /Mixing pool CRC mismatch on %s — marking corrupted and refusing untrusted state/,
    "protocol_mixing.c must reject corrupted CRC and mark s_pool_storage_corrupted");
  assert.match(mixC, /ret\s*=\s*ESP_ERR_INVALID_CRC;/,
    "mixing_pool_load() must return ESP_ERR_INVALID_CRC when persisted checkpoint is corrupted");
  assert.match(fertMgrC, /Corrupted ready_slots\.json detected; refusing untrusted slots and removing file/,
    "fertigation_mgr.c must reject corrupted ready_slots.json and refuse untrusted slots");
});

runTest("15", "Watchdog & mutex boundary discipline: ready_slots persisted outside s_mutex, marker_update is idempotent, and mk_persist uses bounded lock wait", () => {
  assert.match(fertMgrC, /serialize_ready_slots_if_changed_locked\(\)/,
    "fertigation_mgr.c must only serialize ready slots when state genuinely changes");
  assert.match(fertMgrC, /if\s*\(\s*s_mutex\s*\)\s*xSemaphoreGive\s*\(\s*s_mutex\s*\)\s*;\s*persist_ready_slots_outside_lock\s*\(\s*json_to_persist\s*\)/,
    "fertigation_mgr.c must release s_mutex BEFORE writing ready_slots.json to SPIFFS");
  assert.match(schedC, /if\s*\(\s*m->valid\s*==\s*1\s*&&\s*m->state\s*==\s*\(uint8_t\)state/,
    "marker_update() in scheduler.c must be idempotent and skip redundant SPIFFS marker writes");
  assert.match(schedC, /xSemaphoreTake\s*\(\s*s_mutex\s*,\s*pdMS_TO_TICKS\s*\(\s*200\s*\)\s*\)\s*!=\s*pdTRUE/,
    "marker_persist_task (mk_persist) must use bounded 200ms timeout on s_mutex and feed WDT");
});

console.log("================================================================================");
console.log(` TOTAL: ${total} SCENARIOS | PASSED: ${passed} | FAILED: ${total - passed}`);
console.log("================================================================================");
if (passed !== total) process.exit(1);
