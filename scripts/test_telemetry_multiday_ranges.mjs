// scripts/test_telemetry_multiday_ranges.mjs
import assert from "node:assert/strict";
import { localStoreClient } from "../src/lib/api/local-store-client.ts";
import { environmentMetrics } from "../src/lib/telemetry-presentation.ts";

async function testTelemetryRanges() {
  console.log("=== VERIFYING TELEMETRY MULTI-DAY RANGES & COMPRESSION ===");

  // 1. Test 30D (exactly 90 points)
  console.log("\n[1] Testing 30D range resolution (target: 90 points)...");
  const history30D = await localStoreClient.getTelemetryHistory("c-1", "gh-1", { range: "30D" });
  assert.equal(history30D.range, "30D", "Response range should be 30D");
  assert.equal(history30D.rangeSlots, 90, "rangeSlots should be 90");
  assert.equal(history30D.dailyHistory?.length, 90, "dailyHistory should have exactly 90 slots for 30D");
  console.log(`PASS: 30D history returned ${history30D.dailyHistory.length} slots (3 points/day * 30 days = 90 points).`);

  // Verify first and last slot labels
  console.log(`  -> First slot: [${history30D.dailyHistory[0].slot}] ${history30D.dailyHistory[0].time} (${history30D.dailyHistory[0].temperatureAirC}°C)`);
  console.log(`  -> Last slot:  [${history30D.dailyHistory[89].slot}] ${history30D.dailyHistory[89].time} (${history30D.dailyHistory[89].temperatureAirC}°C)`);

  // 2. Test 7D (168 points: 24 points/day * 7 days)
  console.log("\n[2] Testing 7D range resolution (target: 168 points)...");
  const history7D = await localStoreClient.getTelemetryHistory("c-1", "gh-1", { range: "7D" });
  assert.equal(history7D.range, "7D", "Response range should be 7D");
  assert.equal(history7D.rangeSlots, 168, "rangeSlots should be 168");
  assert.equal(history7D.dailyHistory?.length, 168, "dailyHistory should have exactly 168 slots for 7D");
  console.log(`PASS: 7D history returned ${history7D.dailyHistory.length} slots (1 point/hour * 24 hours * 7 days = 168 points).`);

  // 3. Test 24H (288 points: 1 point every 5 min)
  console.log("\n[3] Testing 24H default resolution (target: 288 points)...");
  const history24H = await localStoreClient.getTelemetryHistory("c-1", "gh-1", { range: "24H" });
  assert.equal(history24H.range, "24H", "Response range should be 24H");
  assert.equal(history24H.dailyHistory?.length, 288, "dailyHistory should have exactly 288 slots for 24H");
  console.log(`PASS: 24H history returned ${history24H.dailyHistory.length} slots.`);

  // 4. Test environmentMetrics presentation mapping
  console.log("\n[4] Testing environmentMetrics mapping with 30D history...");
  const mockGh = {
    id: "gh-1",
    name: "Greenhouse Alpha",
    code: "GH-01",
    telemetry: {},
  };
  const metrics30D = environmentMetrics(mockGh, null, history30D);
  const tempMetric = metrics30D.find((m) => m.id === "temperature");
  assert(tempMetric, "Temperature metric spec must exist");
  assert.equal(tempMetric.ranges["30D"].length, 90, "ranges['30D'] must contain 90 points");
  assert.equal(tempMetric.points.length, 90, "Active points must contain 90 points when history is 30D");
  assert(typeof tempMetric.min === "number", "Min stat must be computed");
  assert(typeof tempMetric.max === "number", "Max stat must be computed");
  assert(typeof tempMetric.avg === "number", "Avg stat must be computed");
  console.log(`PASS: Temperature metric mapped 90 points with min=${tempMetric.min.toFixed(1)}°C, avg=${tempMetric.avg.toFixed(1)}°C, max=${tempMetric.max.toFixed(1)}°C.`);

  console.log("\n=== ALL TELEMETRY RANGE & 90-POINT CHECKS PASSED ===");
}

testTelemetryRanges().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
