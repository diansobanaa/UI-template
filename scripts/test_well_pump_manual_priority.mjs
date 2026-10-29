/**
 * scripts/test_well_pump_manual_priority.mjs
 *
 * Mandatory Verification Suite for Well Pump Manual Priority over Automated Schedules:
 * - Test A: Manual activation via Web UI (15 min) preserves full duration across schedule intervals
 * - Test B: Manual activation via Physical Button preserves manual session across schedule intervals
 * - Test C: Normal automated interval schedule (5m OFF, 30s ON) works seamlessly without manual session
 * - Test D: Seamless transition at manual expiration — returns to schedule control without infinite runs or conflicts
 * - Test E: Automated schedule OFF cycle does NOT shut off pump during manual session, while safety E-stop is preserved
 * - Static C Code Verification: verifies firmware guards, removal of takeover logic, and source isolation
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';

console.log('================================================================================');
console.log('SUITE: WELL PUMP MANUAL PRIORITY OVER INTERVAL & AUTOMATED SCHEDULES');
console.log('================================================================================\n');

let passCount = 0;
let failCount = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`[PASS] ${name}`);
    passCount++;
  } catch (err) {
    console.error(`[FAIL] ${name}`);
    console.error(err);
    failCount++;
    process.exit(1);
  }
}

// =============================================================================
// 1. STATIC FIRMWARE VERIFICATION (C Source Audit)
// =============================================================================

const wellPumpC = fs.readFileSync(path.resolve('esp32/main/services/well_pump_mgr.c'), 'utf8');

test('C Audit 1: well_pump_reconcile_schedule guards active manual session with early return', () => {
  const reconcileFn = wellPumpC.slice(wellPumpC.indexOf('well_pump_reconcile_schedule('), wellPumpC.indexOf('well_pump_get_status('));
  assert.match(
    reconcileFn,
    /if\s*\(s_manual_session_active\)\s*\{\s*xSemaphoreGive\(s_mutex\);\s*return\s+ESP_OK;\s*\}/,
    'well_pump_reconcile_schedule must return immediately when s_manual_session_active is true'
  );
});

test('C Audit 2: well_pump_monitor_task does NOT contain schedule takeover of manual session', () => {
  assert.ok(
    !wellPumpC.includes('Active schedule took over the stop boundary'),
    'Takeover log and logic must be completely eliminated'
  );
  assert.ok(
    !wellPumpC.includes('s_schedule_inherited_manual_run'),
    's_schedule_inherited_manual_run must be removed'
  );
  assert.ok(
    !wellPumpC.includes('s_manual_started_during_schedule'),
    's_manual_started_during_schedule must be removed'
  );
});

test('C Audit 3: well_pump_manual_start promotes schedule run to manual session with priority', () => {
  const startFn = wellPumpC.slice(wellPumpC.indexOf('well_pump_manual_start('), wellPumpC.indexOf('well_pump_manual_stop('));
  assert.match(
    startFn,
    /if\s*\(actuator_hal_get_state\(ACTUATOR_WELL_PUMP\)\)\s*\{[\s\S]*?if\s*\(s_manual_session_active\)[\s\S]*?return\s+ESP_OK;[\s\S]*?Manual ON taking priority over running schedule/
  );
});

test('C Audit 4: well_pump_monitor_task transitions seamlessly on manual expiration if schedule is active', () => {
  const monFn = wellPumpC.slice(wellPumpC.indexOf('well_pump_monitor_task('), wellPumpC.indexOf('well_pump_mgr_init('));
  assert.match(
    monFn,
    /if\s*\(sched_active\s*&&\s*!s_schedule_cap_latched\)\s*\{[\s\S]*?s_session_source\s*=\s*WELL_PUMP_SOURCE_SCHEDULE;/
  );
});

test('C Audit 5: Safety E-stop retains absolute Priority 1 and immediately terminates manual session', () => {
  const estopFn = wellPumpC.slice(wellPumpC.indexOf('well_pump_emergency_stop('), wellPumpC.indexOf('well_pump_reconcile_schedule('));
  assert.match(estopFn, /well_pump_apply_relay\(false,\s*ACTUATOR_OWNER_SAFETY\);/);
  assert.match(estopFn, /s_manual_session_active\s*=\s*false;/);
  assert.match(estopFn, /strncpy\(s_stop_reason,\s*"SAFETY_ESTOP"/);
});

// =============================================================================
// 2. BEHAVIORAL SIMULATION OF WELL PUMP STATE MACHINE
// =============================================================================

class MockWellPumpController {
  constructor() {
    this.relayOn = false;
    this.manualSessionActive = false;
    this.manualStartSec = 0;
    this.maxRuntimeSec = 900;
    this.sessionSource = "NONE";
    this.stopReason = "";
    this.activeScheduleId = "";
    this.scheduleStartSec = 0;
    this.scheduleCapLatched = false;
    this.manualScheduleSuppression = false;
    this.emergencyStopped = false;

    // Schedule config: 5 min cycle (300s): ON for first 30s, OFF for remaining 270s
    this.intervalSec = 300;
    this.intervalDurationSec = 30;
    this.scheduleEnabled = false;
  }

  isScheduleActive(currentSec) {
    if (!this.scheduleEnabled) return false;
    const cycleOffset = currentSec % this.intervalSec;
    return cycleOffset < this.intervalDurationSec;
  }

  getScheduleRemainingSec(currentSec) {
    if (!this.isScheduleActive(currentSec)) return 0;
    const cycleOffset = currentSec % this.intervalSec;
    return this.intervalDurationSec - cycleOffset;
  }

  manualStart(source = "WEB_UI", durationSec = 900, currentSec = 0) {
    if (this.emergencyStopped) return false;

    if (durationSec === 0) durationSec = 900;
    if (durationSec > 1800) durationSec = 1800;

    if (this.relayOn) {
      if (this.manualSessionActive) {
        // Idempotent: repeated clicks do not extend runtime
        return true;
      }
      // Running under schedule: promote to manual session!
    }

    this.relayOn = true;
    this.manualSessionActive = true;
    this.sessionSource = source;
    this.manualStartSec = currentSec;
    this.maxRuntimeSec = durationSec;
    this.manualScheduleSuppression = false;
    this.stopReason = "";
    this.activeScheduleId = "";
    this.scheduleStartSec = 0;
    return true;
  }

  manualStop(reason = "OPERATOR_OFF", currentSec = 0) {
    const schedActive = this.isScheduleActive(currentSec);
    this.relayOn = false;
    this.manualSessionActive = false;
    this.manualScheduleSuppression = schedActive;
    this.sessionSource = "NONE";
    this.activeScheduleId = "";
    this.scheduleStartSec = 0;
    this.maxRuntimeSec = 900;
    this.stopReason = reason;
    return true;
  }

  togglePhysical(currentSec = 0) {
    if (this.emergencyStopped) return;
    if (!this.relayOn) {
      this.manualStart("PHYSICAL_BTN", 1800, currentSec);
    } else {
      this.manualStop("PHYSICAL_TOGGLE_OFF", currentSec);
    }
  }

  emergencyStop() {
    this.emergencyStopped = true;
    this.relayOn = false;
    this.manualSessionActive = false;
    this.manualScheduleSuppression = false;
    this.sessionSource = "NONE";
    this.activeScheduleId = "";
    this.scheduleStartSec = 0;
    this.scheduleCapLatched = false;
    this.maxRuntimeSec = 900;
    this.stopReason = "SAFETY_ESTOP";
  }

  // Monitor task runs every tick
  monitorTick(currentSec) {
    if (this.emergencyStopped) {
      if (this.relayOn) {
        this.relayOn = false;
        this.manualSessionActive = false;
        this.sessionSource = "NONE";
        this.stopReason = "SAFETY_ESTOP";
      }
      return;
    }

    // Manual session timeout check
    if (this.manualSessionActive) {
      const elapsedSec = currentSec - this.manualStartSec;
      if (elapsedSec >= this.maxRuntimeSec) {
        this.manualSessionActive = false;
        this.stopReason = "MANUAL_RUNTIME_LIMIT_REACHED";
        const expiredLimit = this.maxRuntimeSec;
        this.maxRuntimeSec = 900;

        const schedActive = this.isScheduleActive(currentSec);
        if (schedActive && !this.scheduleCapLatched) {
          // Seamless transition to schedule
          this.sessionSource = "SCHEDULE";
          this.scheduleStartSec = currentSec;
          this.activeScheduleId = "sched-interval-1";
        } else {
          this.relayOn = false;
          this.sessionSource = "NONE";
          this.activeScheduleId = "";
        }
      }
    }

    // Schedule 30-min cap check
    if (this.scheduleStartSec !== 0 && !this.manualSessionActive && this.relayOn) {
      const elapsedSec = currentSec - this.scheduleStartSec;
      if (elapsedSec >= 1800) {
        this.relayOn = false;
        this.scheduleStartSec = 0;
        this.scheduleCapLatched = true;
        this.activeScheduleId = "";
        this.sessionSource = "NONE";
        this.stopReason = "SCHEDULE_RUNTIME_LIMIT_REACHED";
      }
    }
  }

  // Reconcile schedule runs every 1 second
  reconcileSchedule(currentSec) {
    if (this.emergencyStopped) {
      if (this.relayOn) {
        this.relayOn = false;
        this.manualSessionActive = false;
        this.sessionSource = "NONE";
        this.activeScheduleId = "";
      }
      return;
    }

    // CRITICAL: Manual Priority Protection
    if (this.manualSessionActive) {
      return; // Absolute precedence, no action
    }

    const isActive = this.isScheduleActive(currentSec);

    if (isActive) {
      if (this.manualScheduleSuppression) {
        return;
      }
      if (this.scheduleCapLatched) {
        if (this.relayOn) {
          this.relayOn = false;
        }
      } else if (!this.relayOn) {
        this.relayOn = true;
        this.scheduleStartSec = currentSec;
        this.sessionSource = "SCHEDULE";
        this.activeScheduleId = "sched-interval-1";
      }
    } else {
      this.manualScheduleSuppression = false;
      this.scheduleStartSec = 0;
      this.scheduleCapLatched = false;
      if (this.relayOn && !this.manualSessionActive && this.activeScheduleId !== "") {
        this.relayOn = false;
        this.activeScheduleId = "";
        this.sessionSource = "NONE";
        this.maxRuntimeSec = 900;
        this.stopReason = "SCHEDULE_STOP";
      } else if (this.activeScheduleId !== "") {
        this.activeScheduleId = "";
        this.sessionSource = "NONE";
        this.maxRuntimeSec = 900;
      }
    }
  }

  // Advance time by 1 second and execute scheduler tick & monitor tick
  tick(currentSec) {
    this.reconcileSchedule(currentSec);
    this.monitorTick(currentSec);
  }
}

// =============================================================================
// TEST A: MANUAL MELALUI WEB UI (15 MENIT)
// =============================================================================
test('Test A: Web UI manual (15 min) preserves full runtime across multiple schedule intervals', () => {
  const pump = new MockWellPumpController();
  pump.scheduleEnabled = true;

  // 1. At T=100s, pump is OFF (interval OFF cycle: 100 % 300 = 100 > 30s)
  pump.tick(100);
  assert.equal(pump.relayOn, false, 'Pump must be OFF prior to manual activation');

  // 2. Activate manual via Web UI with 15-minute duration (900 seconds)
  pump.manualStart("WEB_UI", 900, 100);
  assert.equal(pump.relayOn, true, 'Pump must turn ON immediately');
  assert.equal(pump.sessionSource, "WEB_UI");
  assert.equal(pump.manualSessionActive, true);
  assert.equal(pump.maxRuntimeSec, 900);

  // 3. Simulate passage of time through Schedule Interval 1 (at T=300 to 330)
  // At T=299: OFF slot of schedule
  for (let t = 101; t <= 299; t++) {
    pump.tick(t);
  }
  assert.equal(pump.relayOn, true, 'Pump must be ON at T=299');
  assert.equal(pump.sessionSource, "WEB_UI");

  // At T=300: Schedule ON arrives! (300 to 330)
  pump.tick(300);
  assert.equal(pump.relayOn, true, 'Pump must NOT be stopped when schedule ON arrives');
  assert.equal(pump.sessionSource, "WEB_UI", 'Schedule must NOT steal control source');
  assert.equal(pump.manualSessionActive, true, 'Manual session must remain active');

  // At T=330: Schedule ON slot ends! (330 to 599 is schedule OFF)
  // This was where the OLD code stopped the pump after ~4 minutes!
  pump.tick(330);
  assert.equal(pump.relayOn, true, 'CRITICAL: Schedule end-of-slot must NOT shut off manual pump at T=330 (4m elapsed)');
  assert.equal(pump.sessionSource, "WEB_UI", 'Source must remain WEB_UI');
  assert.equal(pump.manualSessionActive, true);

  // 4. Simulate passage through Schedule Interval 2 (T=600 to 630) and Interval 3 (T=900 to 930)
  for (let t = 331; t <= 999; t++) {
    pump.tick(t);
    assert.equal(pump.relayOn, true, `Pump must stay ON at T=${t}`);
    assert.equal(pump.sessionSource, "WEB_UI");
  }

  // 5. At T=1000s (exactly 100 + 900s = 15 minutes manual duration completed):
  // At T=1000s, 1000 % 300 = 100 > 30s (no schedule active)
  pump.tick(1000);
  assert.equal(pump.relayOn, false, 'Pump must stop at exactly 15 minutes (900 seconds)');
  assert.equal(pump.manualSessionActive, false);
  assert.equal(pump.stopReason, "MANUAL_RUNTIME_LIMIT_REACHED");
});

// =============================================================================
// TEST B: MANUAL MELALUI TOMBOL FISIK
// =============================================================================
test('Test B: Physical button toggle preserves manual session across schedule intervals', () => {
  const pump = new MockWellPumpController();
  pump.scheduleEnabled = true;

  // Pump OFF at T=50s
  pump.tick(50);
  assert.equal(pump.relayOn, false);

  // Toggle physical button ON at T=50s (sets 1800s manual session)
  pump.togglePhysical(50);
  assert.equal(pump.relayOn, true);
  assert.equal(pump.sessionSource, "PHYSICAL_BTN");
  assert.equal(pump.manualSessionActive, true);

  // Schedule ON arrives at T=300 (250s later)
  for (let t = 51; t <= 335; t++) {
    pump.tick(t);
  }
  // At T=335 (after 30s schedule slot ends)
  assert.equal(pump.relayOn, true, 'Pump must stay ON through schedule window');
  assert.equal(pump.sessionSource, "PHYSICAL_BTN", 'Control source must remain PHYSICAL_BTN');
  assert.equal(pump.manualSessionActive, true);

  // User presses physical button again at T=400 to toggle OFF
  pump.togglePhysical(400);
  assert.equal(pump.relayOn, false, 'Physical toggle turns pump OFF');
  assert.equal(pump.manualSessionActive, false);
  assert.equal(pump.stopReason, "PHYSICAL_TOGGLE_OFF");
});

// =============================================================================
// TEST C: JADWAL OTOMATIS NORMAL
// =============================================================================
test('Test C: Normal automated interval schedule (5m OFF, 30s ON) works seamlessly without manual intervention', () => {
  const pump = new MockWellPumpController();
  pump.scheduleEnabled = true;

  // Cycle 1: T=0 to 29 (ON)
  pump.tick(0);
  assert.equal(pump.relayOn, true, 'Cycle 1 start: ON');
  assert.equal(pump.sessionSource, "SCHEDULE");
  assert.equal(pump.activeScheduleId, "sched-interval-1");

  pump.tick(29);
  assert.equal(pump.relayOn, true, 'At 29s: still ON');

  pump.tick(30);
  assert.equal(pump.relayOn, false, 'At 30s: Cycle 1 shutoff executed');
  assert.equal(pump.sessionSource, "NONE");
  assert.equal(pump.stopReason, "SCHEDULE_STOP");

  // Cycle 1 rest: T=31 to 299 (OFF for 270s)
  for (let t = 31; t < 300; t += 30) {
    pump.tick(t);
    assert.equal(pump.relayOn, false, `During rest at T=${t}: must be OFF`);
  }

  // Cycle 2: T=300 to 330 (ON for 30s)
  pump.tick(300);
  assert.equal(pump.relayOn, true, 'Cycle 2 start at T=300: ON');
  assert.equal(pump.sessionSource, "SCHEDULE");

  pump.tick(330);
  assert.equal(pump.relayOn, false, 'Cycle 2 shutoff at T=330: OFF');
  assert.equal(pump.stopReason, "SCHEDULE_STOP");
});

// =============================================================================
// TEST D: AKHIR SESI MANUAL & TRANSISI KE JADWAL OTOMATIS
// =============================================================================
test('Test D: After manual timer expires, system returns to schedule control without infinite runs or conflicts', () => {
  const pump = new MockWellPumpController();
  pump.scheduleEnabled = true;

  // Start manual at T=0 for 300 seconds (5 minutes)
  pump.manualStart("WEB_UI", 300, 0);
  assert.equal(pump.relayOn, true);

  // At T=300, manual session expires!
  // At T=300, Schedule Cycle 2 (300 to 330) is STARTING!
  pump.tick(300);

  // Smooth transition: pump does NOT glitch OFF/ON, but transfers to SCHEDULE
  assert.equal(pump.relayOn, true, 'Pump remains ON smoothly for active schedule slot');
  assert.equal(pump.manualSessionActive, false, 'Manual session completed');
  assert.equal(pump.sessionSource, "SCHEDULE", 'Source transitioned to SCHEDULE');

  // Advance to end of schedule slot at T=330
  for (let t = 301; t < 330; t++) {
    pump.tick(t);
    assert.equal(pump.relayOn, true);
  }
  pump.tick(330);
  assert.equal(pump.relayOn, false, 'Schedule automatically shuts OFF at T=330 (no infinite run!)');
  assert.equal(pump.stopReason, "SCHEDULE_STOP");

  // Advance to next cycle at T=600: regular schedule resumes normally
  for (let t = 331; t < 600; t += 30) {
    pump.tick(t);
    assert.equal(pump.relayOn, false);
  }
  pump.tick(600);
  assert.equal(pump.relayOn, true, 'Next schedule cycle resumes at T=600');
  pump.tick(630);
  assert.equal(pump.relayOn, false, 'Next schedule cycle turns OFF at T=630');
});

// =============================================================================
// TEST E: KONFLIK PERINTAH OFF & SAFETY E-STOP PRESERVATION
// =============================================================================
test('Test E: Automated schedule OFF cycle does NOT turn off pump during active manual session, but Safety E-stop terminates immediately', () => {
  const pump = new MockWellPumpController();
  pump.scheduleEnabled = true;

  // Start manual at T=280 for 300s (until T=580)
  pump.manualStart("WEB_UI", 300, 280);

  // Schedule slot starts at T=300 and ends at T=330
  pump.tick(300); // Schedule ON arrives -> ignored, manual keeps running
  pump.tick(330); // Schedule OFF arrives -> ignored!
  assert.equal(pump.relayOn, true, 'Schedule OFF must NOT turn off pump during manual session');
  assert.equal(pump.sessionSource, "WEB_UI");

  // At T=350, Emergency Stop trips!
  pump.emergencyStop();
  assert.equal(pump.relayOn, false, 'Safety E-stop MUST override manual session immediately');
  assert.equal(pump.manualSessionActive, false, 'Manual session invalidated');
  assert.equal(pump.stopReason, "SAFETY_ESTOP");

  // Subsequent ticks cannot reactivate pump while E-stop active
  pump.tick(360);
  assert.equal(pump.relayOn, false, 'Pump remains OFF while E-stop active');
});

console.log(`\n================================================================================`);
console.log(`ALL ${passCount} TEST ASSERTIONS PASSED SUCCESSFULLY (0 FAILURES)!`);
console.log(`================================================================================`);
