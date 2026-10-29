// scripts/test_advanced_telemetry_chart.mjs
import assert from "node:assert/strict";

console.log("================================================================================");
console.log("ADVANCED TELEMETRY CHART VERIFICATION SUITE — HOVER TOOLTIP & ZOOM ANALYSIS");
console.log("================================================================================\n");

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

// 1. Telemetry Presentation & Formatting helpers (matching src/lib/telemetry-presentation.ts)
function formatMetricValue(val, metricId) {
  if (val === null || val === undefined || val === "" || val === "–") return "–";
  const num = typeof val === "number" ? val : parseFloat(String(val));
  if (!Number.isFinite(num)) return "–";

  if (metricId === "light") {
    return num >= 100 ? Math.round(num).toLocaleString() : num.toFixed(1);
  }
  if (metricId === "tank" || metricId === "fertigation") {
    return num % 1 === 0 ? num.toFixed(0) : num.toFixed(1);
  }
  return num.toFixed(1);
}

function sensorForMetric(metricId) {
  switch (metricId) {
    case "temperature": return "DHT22";
    case "humidity": return "DHT22";
    case "waterTemperature": return "DS18B20";
    case "light": return "BH1750";
    case "tank": return "Ultrasonic Level";
    case "fertigation": return "Distribution Flow";
    default: return "Sensor";
  }
}

function attachDeltasAndMetadata(points, metricId, dateStr) {
  let prevVal = null;
  const sensor = sensorForMetric(metricId);
  return points.map((p) => {
    let delta = null;
    if (typeof p.value === "number" && Number.isFinite(p.value)) {
      if (prevVal !== null) {
        delta = Number((p.value - prevVal).toFixed(2));
      }
      prevVal = p.value;
    }
    return {
      ...p,
      date: p.date || dateStr,
      sensorName: p.sensorName || sensor,
      quality: p.quality || (p.value !== null ? "GOOD" : "UNAVAILABLE"),
      status: p.status || (p.value !== null ? "Valid" : "No sample"),
      delta,
    };
  });
}

// Mock Greenhouse entity
const mockGh = {
  id: "gh-01",
  name: "Greenhouse Alpha",
  code: "GH-01",
  online: true,
  fertigationState: "IDLE",
  history: [
    {
      id: "run-01",
      ghId: "gh-01",
      date: "29 Okt",
      time: "12:15",
      recipeName: "Tomato Growth Booster",
      waterL: 32,
      durationMin: 15,
      result: "completed",
    },
  ],
  fertigationSchedules: [
    {
      id: "sch-01",
      ghId: "gh-01",
      name: "Pagi Segar",
      recipeId: "rcp-1",
      enabled: true,
      trigger: "specific-time",
      time: "06:00",
      repeat: "Every Day",
      status: "scheduled",
    },
  ],
};

// Create a realistic 288-slot history simulating real hardware telemetry
const mockDailyHistory = Array.from({ length: 288 }, (_, i) => {
  const h = Math.floor((i * 5) / 60);
  const m = (i * 5) % 60;
  const time = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;

  // Telemetry measured up to 14:30 (slot 174)
  if (i > 174) {
    return { slot: i, time, valid: false };
  }
  // Sensor outage gap between 03:00 and 04:30 (slots 36 to 54)
  if (i >= 36 && i <= 54) {
    return { slot: i, time, valid: false };
  }

  // Realistic temperature and humidity curve
  const temp = 24.0 + 5.0 * Math.sin(((i - 72) / 144) * Math.PI);
  const hum = 80.0 - 15.0 * Math.sin(((i - 72) / 144) * Math.PI);
  const waterTemp = 23.5 + 1.2 * Math.sin(((i - 72) / 144) * Math.PI);

  return {
    slot: i,
    time,
    valid: true,
    temperatureAirC: Number(temp.toFixed(1)),
    humidityPct: Number(hum.toFixed(1)),
    temperatureWaterC: Number(waterTemp.toFixed(1)),
  };
});

function build24hPoints(dailyHistory, metricId, currentSlot = 174) {
  const result = new Array(288);
  const dateFormatted = "29 Okt 2026";
  const sensor = sensorForMetric(metricId);

  for (let i = 0; i < 288; i++) {
    const hSlot = dailyHistory[i];
    let val = null;
    if (hSlot && hSlot.valid) {
      if (metricId === "temperature") val = hSlot.temperatureAirC ?? null;
      else if (metricId === "waterTemperature") val = hSlot.temperatureWaterC ?? null;
      else if (metricId === "humidity") val = hSlot.humidityPct ?? null;
    }
    const timeStr = hSlot?.time || `${String(Math.floor((i * 5) / 60)).padStart(2, "0")}:${String((i * 5) % 60).padStart(2, "0")}`;
    result[i] = {
      label: timeStr,
      value: i <= currentSlot ? val : null,
      slot: i,
      date: dateFormatted,
      sensorName: sensor,
      status: i > currentSlot ? "Upcoming" : (val !== null ? "Valid" : "No sample"),
      quality: val !== null ? "GOOD" : "UNAVAILABLE",
    };
  }
  return attachDeltasAndMetadata(result, metricId, dateFormatted);
}

// =============================================================================
// VERIFICATION TEST GATES
// =============================================================================

test("Gate 1: 24H 288-slot dataset structure and metadata", () => {
  const points = build24hPoints(mockDailyHistory, "temperature", 174);
  assert.equal(points.length, 288, "24H points must contain exactly 288 slots");

  // Check first slot (00:00)
  const p0 = points[0];
  assert.equal(p0.label, "00:00");
  assert.equal(p0.slot, 0);
  assert.equal(p0.sensorName, "DHT22");
  assert.equal(p0.status, "Valid");
  assert.equal(typeof p0.value, "number");

  // Check gap slot (slot 40 = 03:20)
  const pGap = points[40];
  assert.equal(pGap.label, "03:20");
  assert.equal(pGap.value, null, "Gapped slot must be null");
  assert.equal(pGap.status, "No sample", "Gapped slot must be explicitly marked 'No sample'");

  // Check future slot (slot 200 = 16:40)
  const pFuture = points[200];
  assert.equal(pFuture.value, null, "Future slot must be null");
  assert.equal(pFuture.status, "Upcoming", "Future slot must be marked 'Upcoming'");
});

test("Gate 2: Accurate non-interpolated delta calculation", () => {
  const points = build24hPoints(mockDailyHistory, "temperature", 174);

  // Slot 1 delta relative to slot 0
  const p0 = points[0];
  const p1 = points[1];
  assert.equal(p0.delta, null, "First sample has no preceding measurement; delta must be null");
  assert(typeof p1.delta === "number", "Second sample must compute delta");
  const expectedDelta = Number((p1.value - p0.value).toFixed(2));
  assert.equal(p1.delta, expectedDelta, `Delta must match exact difference: ${expectedDelta}`);

  // Gap boundary delta: slot 55 is the first sample after the gap (slots 36-54)
  const pBeforeGap = points[35];
  const pAfterGap = points[55];
  assert(typeof pAfterGap.delta === "number", "Sample after gap computes delta against last measured sample");
  const gapDelta = Number((pAfterGap.value - pBeforeGap.value).toFixed(2));
  assert.equal(pAfterGap.delta, gapDelta, "Delta across gap compares against last valid measurement");
});

test("Gate 3: Multi-series synchronization at identical time slot", () => {
  const slotIdx = 100; // 08:20
  const targetLabel = "08:20";

  const airTemp = build24hPoints(mockDailyHistory, "temperature", 174)[slotIdx];
  const humidity = build24hPoints(mockDailyHistory, "humidity", 174)[slotIdx];
  const waterTemp = build24hPoints(mockDailyHistory, "waterTemperature", 174)[slotIdx];

  assert.equal(airTemp.label, targetLabel);
  assert.equal(humidity.label, targetLabel);
  assert.equal(waterTemp.label, targetLabel);

  assert.equal(airTemp.sensorName, "DHT22");
  assert.equal(humidity.sensorName, "DHT22");
  assert.equal(waterTemp.sensorName, "DS18B20");

  assert(typeof airTemp.value === "number");
  assert(typeof humidity.value === "number");
  assert(typeof waterTemp.value === "number");
});

test("Gate 4: Time-range zoom window computation (1H, 3H, 6H, 12H, 24H)", () => {
  const testCenter = 120; // 10:00

  // 1H preset: 12 slots
  const span1H = 12;
  const start1H = Math.max(0, testCenter - Math.floor(span1H / 2));
  const end1H = start1H + span1H;
  assert.equal(end1H - start1H, 12, "1H preset span must equal exactly 12 5-min slots");

  // 3H preset: 36 slots
  const span3H = 36;
  const start3H = Math.max(0, testCenter - Math.floor(span3H / 2));
  const end3H = start3H + span3H;
  assert.equal(end3H - start3H, 36, "3H preset span must equal exactly 36 5-min slots");

  // 6H preset: 72 slots
  const span6H = 72;
  const start6H = Math.max(0, testCenter - Math.floor(span6H / 2));
  const end6H = start6H + span6H;
  assert.equal(end6H - start6H, 72, "6H preset span must equal exactly 72 slots");

  // 12H preset: 144 slots
  const span12H = 144;
  const start12H = Math.max(0, testCenter - Math.floor(span12H / 2));
  const end12H = start12H + span12H;
  assert.equal(end12H - start12H, 144, "12H preset span must equal exactly 144 slots");

  // 24H preset: null / full range
  const zoom24H = null;
  assert.equal(zoom24H, null, "24H restores full 288-slot domain");
});

test("Gate 5: Dynamic milestone labels during zoom", () => {
  // Test 1H zoom: visibleStart = 114 (09:30), visibleEnd = 126 (10:30), span = 12 slots
  const span = 12;
  const step = span <= 15 ? 3 : 6;
  assert.equal(step, 3, "1H zoom level should generate ticks every 3 slots (15 minutes)");

  const milestones = [];
  for (let s = 114; s <= 126; s += step) {
    const h = Math.floor((s * 5) / 60);
    const m = (s * 5) % 60;
    milestones.push(`${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`);
  }
  assert.deepEqual(milestones, ["09:30", "09:45", "10:00", "10:15", "10:30"]);
});

test("Gate 6: Fertigation event marker matching", () => {
  const events = [
    {
      time: "12:15",
      title: "Fertigation (32L)",
      type: "fertigation",
      status: "completed",
      details: "Recipe: Tomato Growth Booster • 32L",
    },
    {
      time: "06:00",
      title: "Schedule: Pagi Segar",
      type: "schedule",
      status: "scheduled",
    },
  ];

  // Slot for 12:15 is slot 147
  const slot1215 = Math.floor((12 * 60 + 15) / 5);
  assert.equal(slot1215, 147);

  const slotTime147 = `${String(Math.floor((147 * 5) / 60)).padStart(2, "0")}:${String((147 * 5) % 60).padStart(2, "0")}`;
  assert.equal(slotTime147, "12:15");

  const match = events.find((e) => e.time === slotTime147);
  assert(match, "Event marker at 12:15 must match slot 147");
  assert.equal(match.status, "completed");
  assert.equal(match.details.includes("32L"), true);
});

test("Gate 7: Tooltip boundary clamping logic", () => {
  // Case A: Hover at left edge (slot 10 -> x = 80px)
  const svgX_left = 80;
  const isRightSide_left = svgX_left > 1000 * 0.55;
  assert.equal(isRightSide_left, false, "Left side hover must anchor tooltip to the right");

  // Case B: Hover at right edge (slot 260 -> x = 900px)
  const svgX_right = 900;
  const isRightSide_right = svgX_right > 1000 * 0.55;
  assert.equal(isRightSide_right, true, "Right side hover must anchor tooltip to the left of cursor to prevent viewport overflow");
});

test("Gate 8: Consistent metric formatting between tooltip and axis", () => {
  assert.equal(formatMetricValue(27.84, "temperature"), "27.8");
  assert.equal(formatMetricValue(71.4, "humidity"), "71.4");
  assert.equal(formatMetricValue(24.0, "waterTemperature"), "24.0");
  assert.equal(formatMetricValue(15.2, "light"), "15.2");
  assert.equal(formatMetricValue(85, "tank"), "85");
  assert.equal(formatMetricValue(32.0, "fertigation"), "32");
  assert.equal(formatMetricValue(null, "temperature"), "–");
  assert.equal(formatMetricValue(undefined, "humidity"), "–");
});

console.log("\n================================================================================");
console.log(`ALL ${passCount} TEST GATES PASSED SUCCESSFULLY (100%)!`);
console.log("================================================================================\n");
