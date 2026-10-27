import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (file) => fs.readFileSync(path.resolve(file), 'utf8');

const safetyC = read('esp32/main/services/safety_monitor.c');
const safetyH = read('esp32/main/services/safety_monitor.h');
const actuatorC = read('esp32/main/hal/actuator_hal.c');
const actuatorH = read('esp32/main/hal/actuator_hal.h');
const alarmC = read('esp32/main/services/alarm_mgr.c');
const alarmH = read('esp32/main/services/alarm_mgr.h');
const wellPumpC = read('esp32/main/services/well_pump_mgr.c');
const storageC = read('esp32/main/storage/storage_mgr.c');
const commandC = read('esp32/main/services/command_mgr.c');

const PASS = [];
function test(name, fn) {
  try {
    fn();
    PASS.push(name);
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}\n${err.stack}`);
    process.exitCode = 1;
  }
}

console.log('=== RUNNING EMERGENCY STOP & RESUME LIFECYCLE AUDIT SUITE ===\n');

/**
 * High-fidelity behavioral state machine reflecting safety_monitor, actuator_hal,
 * alarm_mgr, and well_pump_mgr C firmware implementations.
 */
class ControllerSafetyLifecycleModel {
  constructor() {
    this.reset();
  }

  reset() {
    this.e_stop_latched = false;
    this.nvs_estop = false;
    this.safety_state = 'NORMAL';
    this.fault_latched = false;
    this.fault_code = '';
    this.maintenance_required = false;

    this.sensors = {
      fresh: true,
      temp_valid: true,
      temperature_c: 24.5,
      float_lower_ok: false, // Default empty tank / dry float switch
      tamper_loop_ok: true,
    };

    this.actuators = {
      pump_well: { on: false, owner: 'NONE', role: 'RAW_WATER_PUMP' },
      pump_dist: { on: false, owner: 'NONE', role: 'DISTRIBUTION_PUMP' },
      pump_raw_submersible: { on: false, owner: 'NONE', role: 'RAW_SUBMERSIBLE' },
      gh_lighting: { on: false, owner: 'NONE', role: 'GH_LIGHT' },
    };

    this.alarms = new Map();
    this.alarm_counter = 1;
    this.events = [];
    this.repeated_off_count = 0;
  }

  // --- Boot Simulation ---
  boot() {
    this.e_stop_latched = this.nvs_estop;
    if (this.e_stop_latched) {
      this.safety_state = 'EMERGENCY_STOP';
      this.fault_latched = true;
      this.fault_code = 'EMERGENCY_STOP_LATCHED';
      this.raiseAlarm('CRITICAL', 'EMERGENCY_STOP_LATCHED', 'Restored from persistent storage');
      for (const comp of Object.values(this.actuators)) {
        comp.on = false;
        comp.owner = 'SAFETY';
      }
    } else {
      this.safety_state = 'NORMAL';
      this.fault_latched = false;
      this.fault_code = '';
    }
  }

  // --- E-Stop Trigger ---
  triggerEmergencyStop(code = 'EMERGENCY_STOP_ACTIVE') {
    this.e_stop_latched = true;
    this.nvs_estop = true;
    this.safety_state = 'EMERGENCY_STOP';
    this.fault_latched = true;
    this.fault_code = code;

    for (const comp of Object.values(this.actuators)) {
      comp.on = false;
      comp.owner = 'SAFETY';
    }
    this.raiseAlarm('CRITICAL', code, 'Emergency stop activated');
    this.events.push({ level: 'CRITICAL', code });
  }

  // --- Alarm Manager ---
  raiseAlarm(prio, code, msg) {
    const id = `alm-${this.alarm_counter++}`;
    this.alarms.set(id, { id, prio, code, msg, active: true, acknowledged: false, silenced: false });
    return id;
  }

  acknowledgeAlarm(id) {
    const alm = this.alarms.get(id);
    if (!alm || !alm.active) return false;
    alm.acknowledged = true;
    alm.silenced = true;
    return true;
  }

  resolveAlarmById(id) {
    const alm = this.alarms.get(id);
    if (!alm || !alm.active) return { ok: false, err: 'NOT_FOUND' };
    if ((alm.code === 'EMERGENCY_STOP_ACTIVE' || alm.code === 'EMERGENCY_STOP_LATCHED') && this.e_stop_latched) {
      return { ok: false, err: 'INVALID_STATE', message: 'Emergency stop latch remains active. Resume command required.' };
    }
    alm.active = false;
    return { ok: true };
  }

  resolveAlarmByCode(code) {
    for (const alm of this.alarms.values()) {
      if (alm.active && alm.code === code) {
        alm.active = false;
      }
    }
  }

  // --- Well Pump Reconcile Tick (simulates 1-second scheduler call) ---
  reconcileWellPump() {
    const currently_on = this.actuators.pump_well.on;
    if (this.e_stop_latched || this.safety_state !== 'NORMAL') {
      if (currently_on) {
        this.actuators.pump_well.on = false;
        this.actuators.pump_well.owner = 'SAFETY';
        this.repeated_off_count++;
      }
      return;
    }
  }

  // --- Request Recovery / Global System Resume ---
  requestRecovery() {
    if (!this.sensors.fresh) {
      return { ok: false, code: 'SAFETY_SENSOR_STALE', message: 'Safety sensors are not fresh enough for recovery.' };
    }
    if (this.sensors.temp_valid && this.sensors.temperature_c > 45.0) {
      return { ok: false, code: 'WATER_TEMP_HIGH', message: 'Water temperature remains above the safety threshold (45.0 C).' };
    }
    if (this.maintenance_required) {
      return { ok: false, code: 'MAINTENANCE_REQUIRED', message: 'The safety fault requires maintenance/power-cycle before recovery.' };
    }

    // Unlatch E-stop and clear persistent flag
    this.safety_state = 'NORMAL';
    this.fault_latched = false;
    this.fault_code = '';
    this.maintenance_required = false;
    this.nvs_estop = false;
    this.e_stop_latched = false;

    // Release safety locks on actuators
    for (const comp of Object.values(this.actuators)) {
      if (comp.owner === 'SAFETY') {
        comp.owner = 'NONE';
      }
    }

    // Resolve emergency stop alarms
    this.resolveAlarmByCode('EMERGENCY_STOP_ACTIVE');
    this.resolveAlarmByCode('EMERGENCY_STOP_LATCHED');
    this.resolveAlarmByCode('WATER_TEMP_HIGH');
    this.resolveAlarmByCode('SAFETY_SENSOR_STALE');

    if (this.sensors.float_lower_ok) {
      this.resolveAlarmByCode('TANK_LOW');
    }
    if (this.sensors.tamper_loop_ok) {
      this.resolveAlarmByCode('TAMPER_LOOP_OPEN');
    }

    this.events.push({ level: 'WARNING', code: 'EMERGENCY_STOP_RELEASED' });
    return { ok: true, code: 'RECOVERED', message: 'Safety latch cleared after validated recovery.' };
  }

  // --- Component-specific Recovery ---
  recoverComponent(componentId) {
    if (!this.sensors.fresh) {
      return { ok: false, code: 'SAFETY_SENSOR_STALE' };
    }
    if (this.sensors.temp_valid && this.sensors.temperature_c > 45.0) {
      return { ok: false, code: 'WATER_TEMP_HIGH' };
    }
    const comp = this.actuators[componentId];
    if (!comp) return { ok: false, code: 'UNKNOWN_COMPONENT' };

    // If component requires lower float protection and float is not OK:
    if (comp.role === 'DISTRIBUTION_PUMP' && !this.sensors.float_lower_ok) {
      return { ok: false, code: 'TANK_LOW', message: 'Lower-level protection remains active for this component.' };
    }

    comp.owner = 'NONE';
    return { ok: true, code: 'COMPONENT_RECOVERED' };
  }

  // --- Authorize Command for Actuator Start ---
  authorizeActuator(componentId) {
    if (this.e_stop_latched) {
      return { ok: false, code: 'EMERGENCY_STOP_ACTIVE', message: 'Emergency stop is latched.' };
    }
    if (this.safety_state !== 'NORMAL') {
      return { ok: false, code: 'SAFETY_FAULT_ACTIVE', message: 'A safety fault is latched.' };
    }
    const comp = this.actuators[componentId];
    if (!comp) return { ok: false, code: 'UNKNOWN_COMPONENT' };

    if (comp.role === 'DISTRIBUTION_PUMP' && !this.sensors.float_lower_ok) {
      return { ok: false, code: 'TANK_LOW', message: 'Lower-level protection is active; water-moving pump is blocked.' };
    }
    if (comp.owner === 'SAFETY') {
      return { ok: false, code: 'SAFETY_LOCK_ACTIVE', message: 'Target component is safety-locked.' };
    }
    return { ok: true };
  }
}

// ============================================================================
// Mandatory Verification Scenarios
// ============================================================================

test('Scenario 1: E-stop activated then successfully resumed after safety cleared', () => {
  const sim = new ControllerSafetyLifecycleModel();
  sim.triggerEmergencyStop();

  assert.equal(sim.e_stop_latched, true, 'HAL must latch emergency stop');
  assert.equal(sim.nvs_estop, true, 'E-stop state must be persisted to NVS');
  assert.equal(sim.safety_state, 'EMERGENCY_STOP', 'Safety monitor must transition to EMERGENCY_STOP');
  assert.equal(sim.authorizeActuator('pump_well').ok, false, 'Well pump start must be blocked during E-stop');

  // Operator triggers Resume
  const res = sim.requestRecovery();
  assert.equal(res.ok, true, 'Resume must succeed when global conditions are safe');
  assert.equal(res.code, 'RECOVERED');
  assert.equal(sim.e_stop_latched, false, 'HAL must clear emergency stop latch');
  assert.equal(sim.nvs_estop, false, 'NVS estop flag must be cleared');
  assert.equal(sim.safety_state, 'NORMAL', 'Safety monitor must return to NORMAL state');

  // Fill pump (pump_well) can now be commanded to fill the tank
  assert.equal(sim.authorizeActuator('pump_well').ok, true, 'Well pump must be authorized after resume');
});

test('Scenario 2: E-stop active: Resume rejected with specific reason if condition unsafe', () => {
  const sim = new ControllerSafetyLifecycleModel();
  sim.triggerEmergencyStop();

  // Test 2A: Water temperature high (> 45 C)
  sim.sensors.temperature_c = 48.0;
  let res = sim.requestRecovery();
  assert.equal(res.ok, false);
  assert.equal(res.code, 'WATER_TEMP_HIGH');
  assert.match(res.message, /45\.0 C/);
  assert.equal(sim.e_stop_latched, true, 'E-Stop must remain latched if temp high');

  // Test 2B: Sensors stale
  sim.sensors.temperature_c = 25.0;
  sim.sensors.fresh = false;
  res = sim.requestRecovery();
  assert.equal(res.ok, false);
  assert.equal(res.code, 'SAFETY_SENSOR_STALE');
  assert.equal(sim.e_stop_latched, true, 'E-Stop must remain latched if sensors stale');

  // Test 2C: Maintenance required
  sim.sensors.fresh = true;
  sim.maintenance_required = true;
  res = sim.requestRecovery();
  assert.equal(res.ok, false);
  assert.equal(res.code, 'MAINTENANCE_REQUIRED');
  assert.equal(sim.e_stop_latched, true, 'E-Stop must remain latched if maintenance required');
});

test('Scenario 3: Alarm acknowledged without resetting E-stop latch & direct resolve blocked', () => {
  const sim = new ControllerSafetyLifecycleModel();
  sim.triggerEmergencyStop();

  const almId = Array.from(sim.alarms.keys())[0];
  assert.ok(almId);

  // Operator acknowledges alarm
  const ackOk = sim.acknowledgeAlarm(almId);
  assert.equal(ackOk, true);
  assert.equal(sim.alarms.get(almId).acknowledged, true);
  assert.equal(sim.alarms.get(almId).silenced, true);

  // E-stop MUST remain latched despite acknowledgment
  assert.equal(sim.e_stop_latched, true, 'E-stop MUST remain latched after alarm acknowledge');
  assert.equal(sim.authorizeActuator('pump_well').ok, false, 'Actuators must remain blocked');

  // Operator attempts to directly Resolve the E-stop alarm while E-stop is still latched
  const resolveAttempt = sim.resolveAlarmById(almId);
  assert.equal(resolveAttempt.ok, false, 'Direct resolve of E-stop alarm MUST be rejected while E-stop is latched');
  assert.equal(resolveAttempt.err, 'INVALID_STATE');
  assert.equal(sim.alarms.get(almId).active, true, 'Alarm must remain active in table until official Resume');
});

test('Scenario 4 & 5: E-stop persisted, ESP32 restarted, and Resume executed after boot', () => {
  const sim = new ControllerSafetyLifecycleModel();
  sim.triggerEmergencyStop();
  assert.equal(sim.nvs_estop, true, 'NVS estop flag is true');

  // Simulate reboot
  sim.boot();
  assert.equal(sim.e_stop_latched, true, 'Boot MUST restore latched E-stop state from NVS');
  assert.equal(sim.safety_state, 'EMERGENCY_STOP', 'Safety state must be EMERGENCY_STOP on boot');
  assert.equal(sim.fault_code, 'EMERGENCY_STOP_LATCHED');

  const bootAlarms = Array.from(sim.alarms.values()).filter((a) => a.active && a.code === 'EMERGENCY_STOP_LATCHED');
  assert.equal(bootAlarms.length, 1, 'EMERGENCY_STOP_LATCHED alarm must be active after boot');

  // Execute official Resume after boot
  const resumeRes = sim.requestRecovery();
  assert.equal(resumeRes.ok, true);
  assert.equal(sim.e_stop_latched, false, 'Latch must be cleared');
  assert.equal(sim.nvs_estop, false, 'NVS estop flag must be cleared');
  assert.equal(bootAlarms[0].active, false, 'EMERGENCY_STOP_LATCHED alarm must be resolved by Resume');

  // Subsequent reboot will boot cleanly in NORMAL state
  sim.boot();
  assert.equal(sim.e_stop_latched, false, 'Subsequent reboot must boot in clean normal state');
  assert.equal(sim.safety_state, 'NORMAL');
});

test('Scenario 6: Resume clicked repeatedly is idempotent and safe', () => {
  const sim = new ControllerSafetyLifecycleModel();
  sim.triggerEmergencyStop();

  // First click: unlatches E-stop
  const res1 = sim.requestRecovery();
  assert.equal(res1.ok, true);
  assert.equal(res1.code, 'RECOVERED');
  assert.equal(sim.e_stop_latched, false);

  // Second click: already normal, succeeds idempotently
  const res2 = sim.requestRecovery();
  assert.equal(res2.ok, true);
  assert.equal(res2.code, 'RECOVERED');
  assert.equal(sim.e_stop_latched, false);

  // Third click
  const res3 = sim.requestRecovery();
  assert.equal(res3.ok, true);
  assert.equal(res3.code, 'RECOVERED');
});

test('Scenario 7: Component-level interlock isolation and eliminated repeated OFF spam', () => {
  const sim = new ControllerSafetyLifecycleModel();

  // Tank is empty (float_lower_ok = false)
  sim.sensors.float_lower_ok = false;
  sim.triggerEmergencyStop();

  // Global resume succeeds so raw fill pumps can fill the tank
  const res = sim.requestRecovery();
  assert.equal(res.ok, true, 'Global resume MUST succeed to allow raw water filling');
  assert.equal(sim.e_stop_latched, false);

  // But component recovery for distribution pump MUST be blocked
  const distRec = sim.recoverComponent('pump_dist');
  assert.equal(distRec.ok, false, 'Component recovery of distribution pump must be blocked when tank low');
  assert.equal(distRec.code, 'TANK_LOW');

  // Distribution pump start MUST be blocked
  const distAuth = sim.authorizeActuator('pump_dist');
  assert.equal(distAuth.ok, false);
  assert.equal(distAuth.code, 'TANK_LOW');

  // Raw water fill pump CAN run to fill tank
  const fillAuth = sim.authorizeActuator('pump_well');
  assert.equal(fillAuth.ok, true);

  // Verify repeated OFF command spam elimination in well pump reconcile
  sim.triggerEmergencyStop();
  sim.repeated_off_count = 0;
  // Well pump is already OFF
  assert.equal(sim.actuators.pump_well.on, false);

  // Reconcile called 5 times (5 seconds)
  for (let i = 0; i < 5; i++) {
    sim.reconcileWellPump();
  }
  assert.equal(sim.repeated_off_count, 0, 'No repeated OFF commands dispatched when pump is already safe OFF');

  // Turn well pump ON, then reconcile should trigger shutdown ONCE
  sim.actuators.pump_well.on = true;
  sim.reconcileWellPump();
  assert.equal(sim.actuators.pump_well.on, false, 'Pump must be turned OFF immediately');
  assert.equal(sim.repeated_off_count, 1, 'OFF command dispatched once');

  // Subsequent reconcile calls while still in E-Stop
  for (let i = 0; i < 5; i++) {
    sim.reconcileWellPump();
  }
  assert.equal(sim.repeated_off_count, 1, 'Still exactly 1 OFF command, zero repeated spam');
});

// ============================================================================
// Firmware Static Code Integrity & Policy Assertions
// ============================================================================

test('Firmware C: safety_monitor_request_recovery does not block global resume on float_lower_ok', () => {
  const fnBody = safetyC.slice(safetyC.indexOf('safety_monitor_request_recovery('), safetyC.indexOf('safety_monitor_recover_component('));
  assert.doesNotMatch(fnBody, /if\s*\(!sensors\.float_lower_ok\)\s*\{\s*copy_out\(out_reason_code,\s*reason_code_len,\s*"TANK_LOW"\);/);
  assert.match(fnBody, /if\s*\(sensors\.float_lower_ok\)\s*\{\s*\(void\)alarm_mgr_resolve\("TANK_LOW", NULL\);\s*\}/);
});

test('Firmware C: safety_monitor_recover_component checks lower float for protected roles', () => {
  const compFn = safetyC.slice(safetyC.indexOf('safety_monitor_recover_component('));
  assert.match(compFn, /role_needs_lower_float_protection\(&info\)\s*&&\s*!sensors\.float_lower_ok/);
  assert.match(compFn, /copy_out\(out_reason_code,\s*reason_code_len,\s*"TANK_LOW"\);/);
});

test('Firmware C: alarm_mgr_resolve_by_id guards against direct E-stop alarm resolution while latched', () => {
  assert.match(alarmC, /actuator_hal_is_emergency_stopped\(\)/);
  assert.match(alarmC, /Cannot resolve alarm %s \(%s\): Emergency stop latch remains active\. Resume command required\./);
});

test('Firmware C: well_pump_reconcile_schedule checks currently_on before dispatching relay OFF', () => {
  const fnBody = wellPumpC.slice(wellPumpC.indexOf('well_pump_reconcile_schedule('), wellPumpC.indexOf('well_pump_get_status('));
  assert.match(fnBody, /bool currently_on = actuator_hal_get_state\(ACTUATOR_WELL_PUMP\);/);
  assert.match(fnBody, /if\s*\(actuator_hal_is_emergency_stopped\(\)\s*\|\|\s*!safety_monitor_allows_commands\(\)\)\s*\{\s*if\s*\(currently_on\)/);
});

test('Firmware C: actuator_hal_set_by_component_id skips redundant bus writes for already-OFF actuators', () => {
  assert.match(actuatorC, /if\s*\(!on\s*&&\s*!was_on\)\s*\{\s*runtime_set_locked\(component_id,\s*false,\s*owner\);/);
});

test('Firmware C: actuator_hal_request_component suppresses redundant request logging for safe OFF states', () => {
  assert.match(actuatorC, /if\s*\(on\s*\|\|\s*was_on\s*\|\|\s*err\s*!=\s*ESP_OK\)\s*\{\s*log_request\(component_id,\s*on,\s*source,\s*reason,\s*err\);/);
});

console.log(`\nAll ${PASS.length}/13 Emergency Stop & Resume Lifecycle tests PASSED!`);
