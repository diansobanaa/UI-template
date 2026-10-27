import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';

console.log('=== TEST SUITE: WEB UI MANUAL WELL PUMP CONFIGURABLE DURATION ===');

function read(relPath) {
  return fs.readFileSync(path.resolve(relPath), 'utf8');
}

let passCount = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passCount++;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exit(1);
  }
}

// ----------------------------------------------------
// 1. Firmware Header (well_pump_mgr.h) Assertions
// ----------------------------------------------------
const wellPumpH = read('esp32/main/services/well_pump_mgr.h');

test('well_pump_mgr.h defines default 15-minute manual runtime (900s)', () => {
  assert.match(wellPumpH, /#define\s+WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC\s+900U/);
});

test('well_pump_mgr.h preserves 30-minute global safety ceilings', () => {
  assert.match(wellPumpH, /#define\s+WELL_PUMP_MAX_MANUAL_RUNTIME_SEC\s+1800U/);
  assert.match(wellPumpH, /#define\s+WELL_PUMP_MAX_SCHEDULE_RUNTIME_SEC\s+1800U/);
});

test('well_pump_mgr.h defines source enum and status source field', () => {
  assert.match(wellPumpH, /typedef\s+enum\s*\{[\s\S]*?WELL_PUMP_SOURCE_WEB_UI[\s\S]*?WELL_PUMP_SOURCE_PHYSICAL_BTN[\s\S]*?WELL_PUMP_SOURCE_SCHEDULE[\s\S]*?\}\s*well_pump_source_t;/);
  assert.match(wellPumpH, /char\s+source\[20\];/);
});

// ----------------------------------------------------
// 2. Firmware C Implementation (well_pump_mgr.c) Assertions
// ----------------------------------------------------
const wellPumpC = read('esp32/main/services/well_pump_mgr.c');

test('well_pump_mgr_init initializes with default 15-min (900s) and SOURCE_NONE', () => {
  const initFn = wellPumpC.slice(wellPumpC.indexOf('well_pump_mgr_init('), wellPumpC.indexOf('well_pump_manual_start('));
  assert.match(initFn, /s_max_runtime_sec\s*=\s*WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;/);
  assert.match(initFn, /s_session_source\s*=\s*WELL_PUMP_SOURCE_NONE;/);
  assert.match(initFn, /s_manual_session_active\s*=\s*false;/);
});

test('well_pump_manual_start uses 15m default if duration is 0, and clamps to 30m ceiling', () => {
  const startFn = wellPumpC.slice(wellPumpC.indexOf('well_pump_manual_start('), wellPumpC.indexOf('well_pump_manual_stop('));
  assert.match(startFn, /if\s*\(duration_sec\s*==\s*0\)\s*\{\s*duration_sec\s*=\s*WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;\s*\}\s*else\s*if\s*\(duration_sec\s*>\s*WELL_PUMP_MAX_MANUAL_RUNTIME_SEC\)\s*\{\s*duration_sec\s*=\s*WELL_PUMP_MAX_MANUAL_RUNTIME_SEC;\s*\}/);
});

test('well_pump_manual_start prevents session hijacking when pump is already running', () => {
  const startFn = wellPumpC.slice(wellPumpC.indexOf('well_pump_manual_start('), wellPumpC.indexOf('well_pump_manual_stop('));
  assert.match(startFn, /if\s*\(actuator_hal_get_state\(ACTUATOR_WELL_PUMP\)\)\s*\{[\s\S]*?Preserving active session and deadline[\s\S]*?return\s+ESP_OK;\s*\}/);
});

test('well_pump_manual_start marks session source as WELL_PUMP_SOURCE_WEB_UI', () => {
  const startFn = wellPumpC.slice(wellPumpC.indexOf('well_pump_manual_start('), wellPumpC.indexOf('well_pump_manual_stop('));
  assert.match(startFn, /s_session_source\s*=\s*WELL_PUMP_SOURCE_WEB_UI;/);
  assert.match(startFn, /s_max_runtime_sec\s*=\s*duration_sec;/);
});

test('well_pump_manual_stop cancels timer, resets to default 15m, and marks SOURCE_NONE', () => {
  const stopFn = wellPumpC.slice(wellPumpC.indexOf('well_pump_manual_stop('), wellPumpC.indexOf('well_pump_toggle_physical('));
  assert.match(stopFn, /s_manual_session_active\s*=\s*false;/);
  assert.match(stopFn, /s_session_source\s*=\s*WELL_PUMP_SOURCE_NONE;/);
  assert.match(stopFn, /s_max_runtime_sec\s*=\s*WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;/);
});

test('well_pump_toggle_physical preserves original 30-minute ceiling and physical source', () => {
  const physFn = wellPumpC.slice(wellPumpC.indexOf('well_pump_toggle_physical('), wellPumpC.indexOf('well_pump_emergency_stop('));
  assert.match(physFn, /s_session_source\s*=\s*WELL_PUMP_SOURCE_PHYSICAL_BTN;/);
  assert.match(physFn, /s_max_runtime_sec\s*=\s*WELL_PUMP_MAX_MANUAL_RUNTIME_SEC;/);
});

test('well_pump_monitor_task enforces configured runtime limit and resets on timeout', () => {
  const monFn = wellPumpC.slice(wellPumpC.indexOf('well_pump_monitor_task('), wellPumpC.indexOf('well_pump_mgr_init('));
  assert.match(monFn, /if\s*\(elapsed_sec\s*>=\s*s_max_runtime_sec\)/);
  assert.match(monFn, /s_max_runtime_sec\s*=\s*WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;/);
  assert.match(monFn, /s_session_source\s*=\s*WELL_PUMP_SOURCE_NONE;/);
  assert.match(monFn, /strncpy\(s_stop_reason,\s*"MANUAL_RUNTIME_LIMIT_REACHED"/);
});

test('well_pump_get_status returns accurate source string', () => {
  const statFn = wellPumpC.slice(wellPumpC.indexOf('well_pump_get_status('));
  assert.match(statFn, /case\s+WELL_PUMP_SOURCE_WEB_UI:\s*strncpy\(out_status->source,\s*"WEB_UI"/);
  assert.match(statFn, /case\s+WELL_PUMP_SOURCE_PHYSICAL_BTN:\s*strncpy\(out_status->source,\s*"PHYSICAL_BTN"/);
  assert.match(statFn, /case\s+WELL_PUMP_SOURCE_SCHEDULE:\s*strncpy\(out_status->source,\s*"SCHEDULE"/);
});

// ----------------------------------------------------
// 3. HTTP Handlers (api_device_handlers.c) Assertions
// ----------------------------------------------------
const deviceHandlersC = read('esp32/main/http/api_device_handlers.c');

test('handler_get_well_pump serializes source field in JSON response', () => {
  const getFn = deviceHandlersC.slice(deviceHandlersC.indexOf('handler_get_well_pump('), deviceHandlersC.indexOf('handler_post_well_pump('));
  assert.match(getFn, /cJSON_AddStringToObject\(data,\s*"source",\s*st\.source\);/);
});

test('handler_post_well_pump parses durationSeconds and defaults to 15m (900s)', () => {
  const postFn = deviceHandlersC.slice(deviceHandlersC.indexOf('handler_post_well_pump('), deviceHandlersC.indexOf('handler_post_sensor_retry('));
  assert.match(postFn, /cJSON_GetObjectItem\(target,\s*"durationSeconds"\)/);
  assert.match(postFn, /uint32_t\s+dur\s*=\s*WELL_PUMP_DEFAULT_WEB_MANUAL_RUNTIME_SEC;/);
  assert.match(postFn, /well_pump_manual_start\(dur\);/);
});

// ----------------------------------------------------
// 4. API Client & Service Assertions
// ----------------------------------------------------
const esp32ClientTs = read('src/lib/api/esp32-client.ts');
const servicesTs = read('src/lib/services.ts');
const contractsTs = read('src/lib/api/contracts.ts');

test('contracts.ts WellPumpDetails includes source property', () => {
  assert.match(contractsTs, /source\?:\s*"WEB_UI"\s*\|\s*"PHYSICAL_BTN"\s*\|\s*"SCHEDULE"\s*\|\s*"NONE";/);
});

test('esp32-client.ts setWellPump defaults to 900s (15m)', () => {
  assert.match(esp32ClientTs, /async\s+setWellPump\(on:\s*boolean,\s*durationSeconds\s*=\s*900,/);
});

test('services.ts setWellPump accepts durationSeconds with default 900s (15m)', () => {
  assert.match(servicesTs, /async\s+setWellPump\(complexId:\s*string,\s*on:\s*boolean,\s*durationSeconds\s*=\s*900\):\s*Promise<void>/);
});

// ----------------------------------------------------
// 5. Frontend UI Component (WellPumpControlCard.tsx) Assertions
// ----------------------------------------------------
const cardTsx = read('src/components/WellPumpControlCard.tsx');

test('WellPumpControlCard initializes with 15-minute default state', () => {
  assert.match(cardTsx, /const\s*\[durationMinutes,\s*setDurationMinutes\]\s*=\s*useState<number>\(15\);/);
});

test('WellPumpControlCard resets duration to 15m default after pump turns OFF', () => {
  assert.match(cardTsx, /if\s*\(prevOnRef\.current\s*&&\s*!details\?\.on\)\s*\{\s*setDurationMinutes\(15\);/);
});

test('WellPumpControlCard includes preset options 5, 10, 15, 20, 30 min', () => {
  assert.match(cardTsx, /durationPresets\s*=\s*\[5,\s*10,\s*15,\s*20,\s*30\]/);
});

test('WellPumpControlCard includes stepper controls (- and +) bounded between 1 and 30 min', () => {
  assert.match(cardTsx, /Math\.max\(1,\s*Math\.min\(30,\s*prev\s*\+\s*delta\)\)/);
});

test('WellPumpControlCard passes durationSec = durationMinutes * 60 to setWellPump', () => {
  assert.match(cardTsx, /const\s+durationSec\s*=\s*turnOn\s*\?\s*Math\.max\(60,\s*Math\.min\(1800,\s*durationMinutes\s*\*\s*60\)\)\s*:\s*0;/);
  assert.match(cardTsx, /await\s+fertigationService\.setWellPump\([\s\S]*?turnOn,\s*durationSec\);/);
});

test('WellPumpControlCard displays activation source badge and auto-shutoff notice', () => {
  assert.match(cardTsx, /sourceLabel/);
  assert.match(cardTsx, /details\?\.stopReason\s*===\s*"MANUAL_RUNTIME_LIMIT_REACHED"/);
});

// ----------------------------------------------------
// 6. OpenAPI Contract (contracts/UI_ESP32_OPENAPI.yaml) Assertions
// ----------------------------------------------------
const openapiYaml = read('contracts/UI_ESP32_OPENAPI.yaml');

test('OpenAPI contract includes POST /api/v1/well-pump and source enum in WellPumpDetails', () => {
  assert.match(openapiYaml, /\/api\/v1\/well-pump:[\s\S]*?post:[\s\S]*?operationId:\s*setWellPump/);
  assert.match(openapiYaml, /source:[\s\S]*?enum:\s*\[WEB_UI,\s*PHYSICAL_BTN,\s*SCHEDULE,\s*NONE\]/);
});

console.log(`\nAll ${passCount}/18 automated assertions PASSED successfully!`);
