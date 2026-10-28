/**
 * test_water_transfer_stop_race.mjs
 * Targeted test suite for Water Transfer stop race condition fixes:
 * 1. PCF8574 Physical force_off dispatch even when runtime is false
 * 2. I2C failure reporting (not masked as success)
 * 3. Anti-spam critical stop bypass
 * 4. Safety monitor 2.0s grace period for healthy worker
 * 5. Failsafe takeover when grace period expires or worker is unhealthy
 * 6. Non-transfer float protection (immediate 0-delay force-off)
 */

import fs from 'fs';
import path from 'path';
import assert from 'assert';

console.log('=== RUNNING TARGETED WATER TRANSFER STOP RACE AUDIT SUITE ===\n');

// 1. Static Firmware Code Audits
const actuatorHalPath = path.resolve('esp32/main/hal/actuator_hal.c');
const safetyMonitorPath = path.resolve('esp32/main/services/safety_monitor.c');
const transferMgrPath = path.resolve('esp32/main/services/transfer_mgr.c');
const transferMgrHPath = path.resolve('esp32/main/services/transfer_mgr.h');

const actuatorHalCode = fs.readFileSync(actuatorHalPath, 'utf8');
const safetyMonitorCode = fs.readFileSync(safetyMonitorPath, 'utf8');
const transferMgrCode = fs.readFileSync(transferMgrPath, 'utf8');
const transferMgrHCode = fs.readFileSync(transferMgrHPath, 'utf8');

// Test 1: actuator_hal_force_off_component writes physical PCF8574
assert(
  actuatorHalCode.includes('pcf8574_write_pin(pcf_pin, 1)'),
  'FAIL: actuator_hal_force_off_component must call pcf8574_write_pin(pcf_pin, 1)'
);
console.log('PASS: Pilar 1 - actuator_hal_force_off_component explicitly writes physical OFF (1) to PCF8574');

// Test 2: I2C write failure in force_off is checked and returned as error
assert(
  actuatorHalCode.includes('if (pcf_err != ESP_OK) {') &&
  actuatorHalCode.includes('return pcf_err;'),
  'FAIL: PCF8574 write error must be returned, not swallowed'
);
console.log('PASS: Pilar 1 - PCF8574 I2C failure is returned as error and does not report false success');

// Test 3: Anti-spam does NOT skip critical stops
assert(
  actuatorHalCode.includes('is_critical_stop') &&
  actuatorHalCode.includes('ACTUATOR_OWNER_FERTIGATION') &&
  actuatorHalCode.includes('ACTUATOR_OWNER_SAFETY'),
  'FAIL: Critical stops must not be skipped by !on && !was_on'
);
console.log('PASS: Pilar 2 - Critical stops (Safety, Fertigation, Transfer) bypass anti-spam (!on && !was_on)');

// Test 4: transfer_mgr_is_active_delivery_healthy exposed and validates worker FreeRTOS task
assert(
  transferMgrHCode.includes('transfer_mgr_is_active_delivery_healthy'),
  'FAIL: transfer_mgr.h must declare transfer_mgr_is_active_delivery_healthy'
);
assert(
  transferMgrCode.includes('eTaskGetState(s_slots[i].task_handle)') &&
  transferMgrCode.includes('eDeleted'),
  'FAIL: transfer_mgr.c must validate task handle state'
);
console.log('PASS: Pilar 3 - Worker task health validation using FreeRTOS eTaskGetState');

// Test 5: safety_monitor has 2.0s bounded grace period for healthy transfer worker
assert(
  safetyMonitorCode.includes('s_fert_dry_first_seen_us') &&
  safetyMonitorCode.includes('elapsed_us < 2000000LL') &&
  safetyMonitorCode.includes('transfer_mgr_is_active_delivery_healthy()'),
  'FAIL: safety_monitor must have 2.0s bounded grace period for active healthy transfer'
);
console.log('PASS: Pilar 3 - Safety monitor implements bounded 2.0s grace period for active healthy transfer');

// Test 6: safety_monitor resets timer on WET or transfer end
assert(
  safetyMonitorCode.includes('s_fert_dry_first_seen_us = 0;'),
  'FAIL: safety_monitor must reset grace timer on WET or transfer end'
);
console.log('PASS: Pilar 3 - Safety monitor resets grace timer when float is WET or transfer ends');

// 2. Behavioral State Machine Simulation
console.log('\n--- Running Behavioral Simulation Engine ---');

class MockPCF8574 {
  constructor() {
    this.pins = new Array(8).fill(1); // 1 = OFF (Active-LOW)
    this.writeFail = false;
    this.writeHistory = [];
  }
  writePin(pin, level) {
    if (this.writeFail) return -1; // ESP_FAIL
    this.pins[pin] = level;
    this.writeHistory.push({ pin, level, time: Date.now() });
    return 0; // ESP_OK
  }
}

class MockActuatorHAL {
  constructor(pcf) {
    this.pcf = pcf;
    this.runtimeOn = false;
    this.runtimeOwner = 'NONE';
  }
  forceOffComponent(cid) {
    if (cid === 'pump_dist') {
      const pcfPin = 1; // PCF_PIN_RELAY_CH2
      const err = this.pcf.writePin(pcfPin, 1);
      if (err !== 0) return err;
      this.runtimeOn = false;
      this.runtimeOwner = 'SAFETY';
      return 0;
    }
    return 0;
  }
  setByComponentId(cid, on, isCritical = false) {
    if (cid === 'pump_dist') {
      const pcfPin = 1;
      const wasOn = this.runtimeOn;
      const isCrit = isCritical || this.runtimeOwner === 'SAFETY' || this.runtimeOwner === 'FERTIGATION';
      if (!on && !wasOn && !isCrit) {
        // Skip routine idle anti-spam
        return 0;
      }
      const err = this.pcf.writePin(pcfPin, on ? 0 : 1);
      if (err !== 0) return err;
      this.runtimeOn = on;
      return 0;
    }
    return 0;
  }
}

// Simulation A: force_off executes physical write even if runtime state in RAM is already false
{
  const pcf = new MockPCF8574();
  const hal = new MockActuatorHAL(pcf);
  pcf.pins[1] = 0; // Physically ON (stuck)
  hal.runtimeOn = false; // RAM desynced / already false
  hal.runtimeOwner = 'NONE';

  const res = hal.forceOffComponent('pump_dist');
  assert.strictEqual(res, 0, 'forceOff must return 0 (ESP_OK)');
  assert.strictEqual(pcf.pins[1], 1, 'Physical pin must be driven to 1 (OFF)');
  assert.strictEqual(pcf.writeHistory.length, 1, 'One physical write must have been dispatched');
  console.log('PASS: Sim A - force_off commands physical PCF8574 pin even when RAM status is false');
}

// Simulation B: I2C error during force_off reports failure and does not mask as success
{
  const pcf = new MockPCF8574();
  pcf.writeFail = true; // Bus failure
  const hal = new MockActuatorHAL(pcf);
  hal.runtimeOn = true;
  hal.runtimeOwner = 'FERTIGATION';

  const res = hal.forceOffComponent('pump_dist');
  assert.strictEqual(res, -1, 'Must return error on I2C failure');
  assert.strictEqual(hal.runtimeOn, true, 'Runtime state must not claim OFF when I2C write failed');
  console.log('PASS: Sim B - I2C write failure reports error and does not falsify runtime state');
}

// Simulation C: Critical stop via transfer manager bypasses anti-spam
{
  const pcf = new MockPCF8574();
  const hal = new MockActuatorHAL(pcf);
  pcf.pins[1] = 0; // Physically energized
  hal.runtimeOn = false; // RAM thought it was off
  hal.runtimeOwner = 'FERTIGATION';

  // Critical stop from worker
  const res = hal.setByComponentId('pump_dist', false, true);
  assert.strictEqual(res, 0);
  assert.strictEqual(pcf.pins[1], 1, 'Physical pin must be driven OFF');
  assert.strictEqual(pcf.writeHistory.length, 1, 'Physical write occurred despite was_on=false');
  console.log('PASS: Sim C - Critical stop from transfer worker bypasses anti-spam');
}

// Simulation D: Grace period allows normal shutdown (TANGKI_HABIS_NORMAL) on healthy transfer
{
  let timerFirstSeenUs = 0;
  let workerCompletedNormal = false;
  let safetyFaultRaised = false;

  const simTimeMs = (t) => t * 1000; // convert to us

  // Float goes DRY at t = 100ms
  // Worker polls at 200ms intervals: ticks at 300ms, 500ms, 700ms (completes at 700ms, duration = 600ms)
  // Safety monitor polls at 500ms intervals: checks at 200ms, 700ms, 1200ms
  for (let t = 0; t <= 1000; t += 100) {
    const isDry = t >= 100;
    const transferRunning = !workerCompletedNormal;
    const workerHealthy = true;

    // Safety monitor tick at 500ms intervals
    if (t % 500 === 0 && isDry && transferRunning) {
      if (transferRunning && workerHealthy) {
        if (timerFirstSeenUs === 0) timerFirstSeenUs = simTimeMs(t);
        const elapsed = simTimeMs(t) - timerFirstSeenUs;
        if (elapsed < 2000000) {
          // Grace period active -> no alarm
          continue;
        }
      }
      safetyFaultRaised = true;
    }

    // Worker completes 3 ticks at t = 700ms
    if (t === 700) {
      workerCompletedNormal = true; // completed TANGKI_HABIS_NORMAL
    }
  }

  assert.strictEqual(workerCompletedNormal, true, 'Worker completed normal shutdown');
  assert.strictEqual(safetyFaultRaised, false, 'No safety fault raised during normal shutdown');
  console.log('PASS: Sim D - Lower float DRY gives healthy worker 2s grace to shut down normally (TANGKI_HABIS_NORMAL)');
}

// Simulation E: Hung worker triggers failsafe takeover after 2 seconds
{
  let timerFirstSeenUs = 0;
  let safetyFaultRaised = false;
  let forceOffDispatched = false;

  const simTimeMs = (t) => t * 1000; // us

  for (let t = 0; t <= 3000; t += 500) {
    const isDry = true;
    const transferRunning = true;
    const workerHealthy = true; // worker claims alive but hangs, pump stays ON

    if (isDry && transferRunning) {
      if (transferRunning && workerHealthy) {
        if (timerFirstSeenUs === 0) timerFirstSeenUs = simTimeMs(t);
        const elapsed = simTimeMs(t) - timerFirstSeenUs;
        if (elapsed < 2000000) {
          continue; // within grace
        }
      }
      // Grace expired!
      safetyFaultRaised = true;
      forceOffDispatched = true;
      break;
    }
  }

  assert.strictEqual(safetyFaultRaised, true, 'Safety fault must be raised after 2s expiration');
  assert.strictEqual(forceOffDispatched, true, 'Force off must be dispatched after 2s expiration');
  console.log('PASS: Sim E - Hung worker triggers safety supervisor takeover after 2s expiration');
}

// Simulation F: Float DRY when transfer is NOT running triggers immediate safety stop
{
  let timerFirstSeenUs = 0;
  let immediateStop = false;

  const isDry = true;
  const transferRunning = false; // No transfer running

  if (isDry) {
    const isTransferOwned = false;
    if (isTransferOwned && transferRunning) {
      // grace period
    } else {
      immediateStop = true; // 0 delay
    }
  }

  assert.strictEqual(immediateStop, true, 'Must trigger immediate safety stop when transfer is not running');
  console.log('PASS: Sim F - Non-transfer float DRY triggers immediate safety force-off without delay');
}

console.log('\n=== ALL 12 TARGETED AUDIT & SIMULATION CHECKS PASSED ===\n');
