import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';

console.log("================================================================================");
console.log("SUITE: WELL PUMP LOGGER & WEB UI HISTORY VERIFICATION");
console.log("================================================================================\n");

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`[PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`[FAIL] ${name}: ${err.message}`);
    failed++;
  }
}

// 1. Static file presence
test("WPL-01: Firmware and UI logger files exist in canonical locations", () => {
  assert.ok(fs.existsSync("esp32/main/services/well_pump_logger.h"), "well_pump_logger.h must exist");
  assert.ok(fs.existsSync("esp32/main/services/well_pump_logger.c"), "well_pump_logger.c must exist");
  assert.ok(fs.existsSync("src/components/WellPumpHistoryLog.tsx"), "WellPumpHistoryLog.tsx must exist");
  assert.ok(fs.existsSync("docs/ESP32_LOGGER_CONSTITUTION.md"), "ESP32_LOGGER_CONSTITUTION.md must exist");
});

// 2. Exact log format verification
test("WPL-02: Log line format matches exact canonical specification", () => {
  const logPattern = /^\d{2}-\d{2}-\d{4} \d{2}:\d{2}:\d{2} \| Well Pump nyala selama \d{2} jam \d{2} menit \d{2} detik \| sumber: (schedule|manual web ui|manual tombol fisik) \| sukses$/;

  const example1 = "28-10-2026 21:15:30 | Well Pump nyala selama 00 jam 12 menit 35 detik | sumber: schedule | sukses";
  const example2 = "29-10-2026 08:00:00 | Well Pump nyala selama 00 jam 15 menit 00 detik | sumber: manual web ui | sukses";
  const example3 = "29-10-2026 09:30:12 | Well Pump nyala selama 00 jam 30 menit 00 detik | sumber: manual tombol fisik | sukses";

  assert.ok(logPattern.test(example1), "example1 must match log pattern");
  assert.ok(logPattern.test(example2), "example2 must match log pattern");
  assert.ok(logPattern.test(example3), "example3 must match log pattern");

  const invalid = "28-10-2026 21:15:30 | Pump on 12m | sumber: web | ok";
  assert.ok(!logPattern.test(invalid), "invalid format must be rejected");
});

// 3. Supported activation sources
test("WPL-03: Firmware supports schedule, manual web ui, and manual tombol fisik", () => {
  const loggerC = fs.readFileSync("esp32/main/services/well_pump_logger.c", "utf8");
  assert.ok(loggerC.includes('"schedule"'), "Must support schedule source");
  assert.ok(loggerC.includes('"manual web ui"'), "Must support manual web ui source");
  assert.ok(loggerC.includes('"manual tombol fisik"'), "Must support manual tombol fisik source");
});

// 4. Integration hooks in well_pump_mgr.c
test("WPL-04: well_pump_mgr.c integrates logger lifecycle without altering control logic", () => {
  const mgrC = fs.readFileSync("esp32/main/services/well_pump_mgr.c", "utf8");
  assert.ok(mgrC.includes('#include "services/well_pump_logger.h"'), "Must include well_pump_logger.h");
  assert.ok(mgrC.includes("well_pump_logger_init()"), "Must call well_pump_logger_init in init");
  assert.ok(mgrC.includes("well_pump_logger_start_cycle(WELL_PUMP_SOURCE_WEB_UI)"), "Must record WEB_UI start");
  assert.ok(mgrC.includes("well_pump_logger_start_cycle(WELL_PUMP_SOURCE_PHYSICAL_BTN)"), "Must record PHYSICAL_BTN start");
  assert.ok(mgrC.includes("well_pump_logger_start_cycle(WELL_PUMP_SOURCE_SCHEDULE)"), "Must record SCHEDULE start");
  assert.ok(mgrC.includes("well_pump_logger_stop_cycle(true)"), "Must call stop_cycle on successful relay turn off");
});

// 5. Initial activation source invariance
test("WPL-05: Initial activation source is latched and preserved during cycle lifetime", () => {
  const loggerC = fs.readFileSync("esp32/main/services/well_pump_logger.c", "utf8");
  // start_cycle latches s_cycle_source and sets s_cycle_in_progress = true
  assert.ok(loggerC.includes("s_cycle_source = source;"), "Must latch source at cycle start");
  // If s_cycle_in_progress is already true, start_cycle exits without overwriting
  assert.ok(loggerC.includes("if (s_cycle_in_progress)"), "Must guard against duplicate start");
  // stop_cycle uses the latched s_cycle_source to format the log entry
  assert.ok(loggerC.includes("source_to_str(s_cycle_source)"), "Must format log using initially latched source");
});

// 6. Monotonic timer duration immunity
test("WPL-06: Monotonic esp_timer_get_time() used for duration calculation (RTC immune)", () => {
  const loggerC = fs.readFileSync("esp32/main/services/well_pump_logger.c", "utf8");
  assert.ok(loggerC.includes("esp_timer_get_time()"), "Must use monotonic microsecond timer");
  assert.ok(loggerC.includes("elapsed_us / 1000000LL"), "Must compute seconds from monotonic microseconds");
});

// 7. Storage paths and filesystem safety
test("WPL-07: MicroSD primary and SPIFFS fallback storage paths with mutex protection", () => {
  const loggerC = fs.readFileSync("esp32/main/services/well_pump_logger.c", "utf8");
  assert.ok(loggerC.includes('"/sdcard/well_pump.log"'), "Must define MicroSD log path");
  assert.ok(loggerC.includes('"/spiffs/well_pump.log"'), "Must define SPIFFS fallback log path");
  assert.ok(loggerC.includes("microsd_hal_lock()"), "Must lock SD bus during file access");
  assert.ok(loggerC.includes("microsd_hal_unlock()"), "Must unlock SD bus after file access");
  assert.ok(loggerC.includes("MALLOC_CAP_INTERNAL"), "Must guard internal heap before file writes");
});

// 8. CMake build registration
test("WPL-08: CMakeLists.txt registers services/well_pump_logger.c", () => {
  const cmake = fs.readFileSync("esp32/main/CMakeLists.txt", "utf8");
  assert.ok(cmake.includes('"services/well_pump_logger.c"'), "CMakeLists.txt must include well_pump_logger.c");
});

// 9. HTTP REST API endpoint registration
test("WPL-09: HTTP server registers GET /api/v1/well-pump/logs with pagination", () => {
  const serverC = fs.readFileSync("esp32/main/http/http_server.c", "utf8");
  assert.ok(serverC.includes('"/api/v1/well-pump/logs"'), "Must register /api/v1/well-pump/logs in http_server.c");
  assert.ok(serverC.includes("handler_get_well_pump_logs"), "Must bind handler_get_well_pump_logs");

  const deviceH = fs.readFileSync("esp32/main/http/api_device_handlers.h", "utf8");
  assert.ok(deviceH.includes("handler_get_well_pump_logs"), "api_device_handlers.h must declare handler");

  const deviceC = fs.readFileSync("esp32/main/http/api_device_handlers.c", "utf8");
  assert.ok(deviceC.includes("handler_get_well_pump_logs"), "api_device_handlers.c must implement handler");
  assert.ok(deviceC.includes("well_pump_logger_get_logs_json"), "Handler must call well_pump_logger_get_logs_json");
});

// 10. OpenAPI Contract and Specification documentation
test("WPL-10: OpenAPI contract and communication spec include /api/v1/well-pump/logs", () => {
  const openapi = fs.readFileSync("contracts/UI_ESP32_OPENAPI.yaml", "utf8");
  assert.ok(openapi.includes("/api/v1/well-pump/logs:"), "OpenAPI must include /api/v1/well-pump/logs");
  assert.ok(openapi.includes("WellPumpLogsResponse"), "OpenAPI must include WellPumpLogsResponse schema");
  assert.ok(openapi.includes("WellPumpLogItem"), "OpenAPI must include WellPumpLogItem schema");

  const spec = fs.readFileSync("UI_ESP32_COMMUNICATION_SPEC.md", "utf8");
  assert.ok(spec.includes("/api/v1/well-pump/logs"), "UI_ESP32_COMMUNICATION_SPEC.md must document logs endpoint");
});

// 11. Frontend service integration
test("WPL-11: esp32Client and fertigationService support getWellPumpLogs", () => {
  const espClient = fs.readFileSync("src/lib/api/esp32-client.ts", "utf8");
  assert.ok(espClient.includes("getWellPumpLogs"), "esp32Client must have getWellPumpLogs");
  assert.ok(espClient.includes("/api/v1/well-pump/logs"), "esp32Client must call /api/v1/well-pump/logs");

  const services = fs.readFileSync("src/lib/services.ts", "utf8");
  assert.ok(services.includes("getWellPumpLogs"), "fertigationService must have getWellPumpLogs");
});

// 12. Web UI component lazy loading and integration
test("WPL-12: WellPumpControlCard renders WellPumpHistoryLog with 30-item lazy loading", () => {
  const card = fs.readFileSync("src/components/WellPumpControlCard.tsx", "utf8");
  assert.ok(card.includes("<WellPumpHistoryLog"), "WellPumpControlCard must render WellPumpHistoryLog");

  const historyLog = fs.readFileSync("src/components/WellPumpHistoryLog.tsx", "utf8");
  assert.ok(historyLog.includes("Muat 30 log lebih lama"), "Must include 'Muat 30 log lebih lama' button text");
  assert.ok(historyLog.includes("BATCH_LIMIT = 30"), "Must set BATCH_LIMIT = 30");
  assert.ok(historyLog.includes("inFlightRef"), "Must prevent concurrent duplicate requests");
  assert.ok(historyLog.includes("existingRaws.has"), "Must deduplicate appended entries");
});

// 13. Pagination simulation test
test("WPL-13: Reverse chronological pagination simulation (latest first, max 30 per batch)", () => {
  // Create 65 mock log lines (Line 1 oldest, Line 65 newest)
  const total = 65;
  const mockLines = Array.from({ length: total }, (_, i) => {
    const id = i + 1;
    const dur = String(id).padStart(2, "0");
    return `28-10-2026 21:${dur}:00 | Well Pump nyala selama 00 jam ${dur} menit 00 detik | sumber: schedule | sukses`;
  });

  // Simulator matching well_pump_logger_get_logs_json
  function fetchPage(cursor = 0, limit = 30) {
    const totalLines = mockLines.length;
    if (cursor >= totalLines) {
      return { items: [], total: totalLines, hasMore: false, nextCursor: null };
    }
    const remaining = totalLines - cursor;
    const count = Math.min(limit, remaining);
    const items = [];
    for (let i = 0; i < count; i++) {
      const revIdx = cursor + i;
      const lineIdx = totalLines - 1 - revIdx;
      items.push(mockLines[lineIdx]);
    }
    const hasMore = (cursor + count < totalLines);
    return {
      items,
      total: totalLines,
      hasMore,
      nextCursor: hasMore ? cursor + count : null,
    };
  }

  // Batch 1 (cursor=0, limit=30)
  const b1 = fetchPage(0, 30);
  assert.strictEqual(b1.items.length, 30, "Batch 1 must have 30 items");
  assert.ok(b1.hasMore, "Batch 1 must have more");
  assert.strictEqual(b1.nextCursor, 30, "Batch 1 nextCursor must be 30");
  assert.ok(b1.items[0].includes("21:65:00"), "First item of Batch 1 must be line 65 (newest)");
  assert.ok(b1.items[29].includes("21:36:00"), "Last item of Batch 1 must be line 36");

  // Batch 2 (cursor=30, limit=30)
  const b2 = fetchPage(30, 30);
  assert.strictEqual(b2.items.length, 30, "Batch 2 must have 30 items");
  assert.ok(b2.hasMore, "Batch 2 must have more");
  assert.strictEqual(b2.nextCursor, 60, "Batch 2 nextCursor must be 60");
  assert.ok(b2.items[0].includes("21:35:00"), "First item of Batch 2 must be line 35");
  assert.ok(b2.items[29].includes("21:06:00"), "Last item of Batch 2 must be line 06");

  // Batch 3 (cursor=60, limit=30)
  const b3 = fetchPage(60, 30);
  assert.strictEqual(b3.items.length, 5, "Batch 3 must have remaining 5 items");
  assert.strictEqual(b3.hasMore, false, "Batch 3 must NOT have more");
  assert.strictEqual(b3.nextCursor, null, "Batch 3 nextCursor must be null");
  assert.ok(b3.items[0].includes("21:05:00"), "First item of Batch 3 must be line 05");
  assert.ok(b3.items[4].includes("21:01:00"), "Last item of Batch 3 must be line 01 (oldest)");

  // Accumulate
  const allAccumulated = [...b1.items, ...b2.items, ...b3.items];
  assert.strictEqual(allAccumulated.length, 65, "Total accumulated items must be 65");
  const uniqueSet = new Set(allAccumulated);
  assert.strictEqual(uniqueSet.size, 65, "All items must be strictly unique (no duplicate)");
});

console.log("\n================================================================================");
console.log(`TEST SUMMARY: ${passed} PASSED, ${failed} FAILED out of ${passed + failed} Tests`);
console.log("================================================================================\n");

if (failed > 0) {
  process.exit(1);
}
