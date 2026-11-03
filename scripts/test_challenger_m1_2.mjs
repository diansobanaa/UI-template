// scripts/test_challenger_m1_2.mjs
// Adversarial Challenger Test Harness for Milestone 1: Agritech Analytics Core
// Verifies series synchronization, delta math, regression invariants, and edge cases
// Target: src/lib/telemetry-presentation.ts

import assert from "node:assert/strict";
import {
  AGRONOMIC_TARGET_BANDS,
  DEFAULT_LEAF_OFFSET_C,
  VPD_ZONE_CONFIG,
  calculateDewPoint,
  calculateSaturationVaporPressure,
  calculateStatisticalEnvelopes,
  calculateVpd,
  currentForMetric,
  deriveVpdEnvironmentMetric,
  deriveVpdSeries,
  environmentMetrics,
  formatMetricValue,
  getTargetBand,
  isWithinTargetBand,
  sensorForMetric,
} from "./telemetry-presentation.bundle.mjs";

console.log("================================================================================");
console.log("CHALLENGER M1-2: EMPIRICAL ADVERSARIAL STRESS TEST HARNESS");
console.log("Target: src/lib/telemetry-presentation.ts");
console.log("================================================================================\n");

let passedAsserts = 0;
let failedAsserts = 0;

function runGate(name, fn) {
  try {
    fn();
    console.log(`[PASS] ${name}`);
  } catch (err) {
    console.error(`[FAIL] ${name}`);
    console.error(err);
    failedAsserts++;
    throw err;
  }
}

// Helper to mock 288-slot daily points
function createMock288Points(currentSlot, defaultVal = 25.0) {
  const points = new Array(288);
  for (let i = 0; i < 288; i++) {
    const timeStr = `${String(Math.floor((i * 5) / 60)).padStart(2, "0")}:${String((i * 5) % 60).padStart(2, "0")}`;
    const isUpcoming = i > currentSlot;
    points[i] = {
      label: timeStr,
      value: isUpcoming ? null : defaultVal,
      slot: i,
      date: "29 Okt 2026",
      sensorName: "DHT22",
      status: isUpcoming ? "Upcoming" : "Valid",
      quality: isUpcoming ? "UNAVAILABLE" : "GOOD",
      delta: null,
    };
  }
  return points;
}

// =============================================================================
// GATE 1: 288-SLOT FUTURE SLOTS STRICT NULLING ACROSS ALL 288 RTC SLOTS
// =============================================================================
runGate("Gate 1.1: Future slots (i > currentSlot) in deriveVpdSeries are strictly null across all 288 device slots", () => {
  for (let currentSlot = 0; currentSlot < 288; currentSlot++) {
    const tempPoints = createMock288Points(currentSlot, 26.5);
    const humPoints = createMock288Points(currentSlot, 65.0);

    const vpdPoints = deriveVpdSeries(tempPoints, humPoints);
    assert.equal(vpdPoints.length, 288, `Length must be 288 at currentSlot=${currentSlot}`);

    for (let i = 0; i < 288; i++) {
      const pt = vpdPoints[i];
      if (i > currentSlot) {
        assert.strictEqual(pt.value, null, `Slot ${i} (i > ${currentSlot}) value MUST be null`);
        assert.strictEqual(pt.status, "Upcoming", `Slot ${i} (i > ${currentSlot}) status MUST be 'Upcoming'`);
        assert.strictEqual(pt.delta, null, `Slot ${i} (i > ${currentSlot}) delta MUST be null`);
        passedAsserts++;
      } else {
        assert.notStrictEqual(pt.status, "Upcoming", `Slot ${i} (i <= ${currentSlot}) status must NOT be 'Upcoming'`);
        assert.strictEqual(typeof pt.value, "number", `Slot ${i} (i <= ${currentSlot}) value must be a number`);
        passedAsserts++;
      }
    }
  }
});

runGate("Gate 1.2: Hostile injection: future slots with malicious non-null values and 'Upcoming' status are neutralized", () => {
  const currentSlot = 144; // 12:00
  const hostileTemp = createMock288Points(currentSlot, 25.0);
  const hostileHum = createMock288Points(currentSlot, 60.0);

  // Adversarially inject non-null values into future slots
  for (let i = currentSlot + 1; i < 288; i++) {
    hostileTemp[i].value = 35.0; // Adversarial attempt to force VPD calculation on future slot
    hostileHum[i].value = 75.0;
  }

  const result = deriveVpdSeries(hostileTemp, hostileHum);

  for (let i = currentSlot + 1; i < 288; i++) {
    assert.strictEqual(result[i].value, null, `Hostile slot ${i} value must remain null`);
    assert.strictEqual(result[i].status, "Upcoming", `Hostile slot ${i} status must remain 'Upcoming'`);
    assert.strictEqual(result[i].delta, null, `Hostile slot ${i} delta must remain null`);
    passedAsserts++;
  }
});

runGate("Gate 1.3: Asymmetric Upcoming status: one series Upcoming, other Valid", () => {
  const n = 10;
  const tPts = new Array(n);
  const hPts = new Array(n);

  for (let i = 0; i < n; i++) {
    tPts[i] = { slot: i, label: `00:0${i}`, value: 25.0, status: i >= 5 ? "Upcoming" : "Valid" };
    hPts[i] = { slot: i, label: `00:0${i}`, value: 60.0, status: "Valid" }; // Humidity is Valid even after slot 5
  }

  const res = deriveVpdSeries(tPts, hPts);
  for (let i = 5; i < n; i++) {
    assert.strictEqual(res[i].value, null, `Slot ${i} must be null when one input is Upcoming`);
    assert.strictEqual(res[i].status, "Upcoming", `Slot ${i} must be Upcoming when one input is Upcoming`);
    assert.strictEqual(res[i].delta, null);
    passedAsserts++;
  }
});

// =============================================================================
// GATE 2: STEP-DELTA CALCULATION PERSISTENCE ACROSS MULTI-SLOT SENSOR OUTAGES
// =============================================================================
runGate("Gate 2.1: Sensor dropout intervals of arbitrary length (1, 10, 50, 100, 286 slots) preserve accurate deltas", () => {
  const gapLengths = [1, 2, 5, 10, 25, 50, 100, 200, 286];

  for (const gap of gapLengths) {
    const totalSlots = gap + 2;
    const tPts = new Array(totalSlots);
    const hPts = new Array(totalSlots);

    // Initial valid reading at slot 0
    tPts[0] = { slot: 0, label: "00:00", value: 25.0, status: "Valid", quality: "GOOD" };
    hPts[0] = { slot: 0, label: "00:00", value: 60.0, status: "Valid", quality: "GOOD" };

    // Outage gap where sensors fail (null / No sample)
    for (let i = 1; i <= gap; i++) {
      tPts[i] = { slot: i, label: `gap-${i}`, value: null, status: "No sample", quality: "UNAVAILABLE" };
      hPts[i] = { slot: i, label: `gap-${i}`, value: null, status: "No sample", quality: "UNAVAILABLE" };
    }

    // Recovery slot after gap
    tPts[gap + 1] = { slot: gap + 1, label: "recov", value: 27.0, status: "Valid", quality: "GOOD" };
    hPts[gap + 1] = { slot: gap + 1, label: "recov", value: 55.0, status: "Valid", quality: "GOOD" };

    const vpdRes = deriveVpdSeries(tPts, hPts);
    assert.equal(vpdRes.length, totalSlots);

    const initialVpd = vpdRes[0].value;
    assert.strictEqual(typeof initialVpd, "number");
    assert.strictEqual(vpdRes[0].delta, null, "First slot delta must be null");

    // All gap slots must have null value and null delta (no NaN)
    for (let i = 1; i <= gap; i++) {
      assert.strictEqual(vpdRes[i].value, null, `Gap slot ${i} must have null value`);
      assert.strictEqual(vpdRes[i].delta, null, `Gap slot ${i} must have null delta`);
      assert.strictEqual(vpdRes[i].status, "No sample");
      passedAsserts++;
    }

    // Recovery slot must compute delta against initial slot without baseline drop
    const recoveryVpd = vpdRes[gap + 1].value;
    const expectedDelta = Number((recoveryVpd - initialVpd).toFixed(2));

    assert.strictEqual(typeof vpdRes[gap + 1].delta, "number", `Delta after ${gap}-slot gap must be a number`);
    assert.ok(Number.isFinite(vpdRes[gap + 1].delta), `Delta after ${gap}-slot gap must be finite`);
    assert.strictEqual(vpdRes[gap + 1].delta, expectedDelta, `Delta after ${gap}-slot gap must equal ${expectedDelta}`);
    passedAsserts++;
  }
});

runGate("Gate 2.2: Initial outage gap from slot 0 does not produce NaN or false baseline delta", () => {
  const n = 20;
  const tPts = new Array(n);
  const hPts = new Array(n);

  // Slots 0 to 9 are an initial outage
  for (let i = 0; i < 10; i++) {
    tPts[i] = { slot: i, label: `00:${i}`, value: null, status: "No sample" };
    hPts[i] = { slot: i, label: `00:${i}`, value: null, status: "No sample" };
  }
  // First ever reading arrives at slot 10
  tPts[10] = { slot: 10, label: "00:10", value: 24.0, status: "Valid" };
  hPts[10] = { slot: 10, label: "00:10", value: 65.0, status: "Valid" };

  // Subsequent reading at slot 11
  tPts[11] = { slot: 11, label: "00:11", value: 24.5, status: "Valid" };
  hPts[11] = { slot: 11, label: "00:11", value: 63.0, status: "Valid" };

  const res = deriveVpdSeries(tPts, hPts);

  // For slots 0 to 9: deltas are null
  for (let i = 0; i < 10; i++) {
    assert.strictEqual(res[i].delta, null, `Slot ${i} delta must be null`);
  }

  // At slot 10 (first reading): delta MUST BE null (no prior baseline)
  assert.strictEqual(res[10].delta, null, "First physical reading delta must be null (no false baseline 0 jump)");

  // At slot 11: delta must be properly calculated
  const expectedDelta = Number((res[11].value - res[10].value).toFixed(2));
  assert.strictEqual(res[11].delta, expectedDelta);
  passedAsserts++;
});

runGate("Gate 2.3: Intermittent staggered sensor dropouts (one sensor drops, then the other, then both recover)", () => {
  const tPts = [
    { slot: 0, label: "00:00", value: 25.0, status: "Valid" }, // slot 0: both good
    { slot: 1, label: "00:05", value: 25.0, status: "Valid" }, // slot 1: temp good, hum null
    { slot: 2, label: "00:10", value: null, status: "No sample" }, // slot 2: temp null, hum good
    { slot: 3, label: "00:15", value: null, status: "No sample" }, // slot 3: both null
    { slot: 4, label: "00:20", value: 28.0, status: "Valid" }, // slot 4: both recover
  ];
  const hPts = [
    { slot: 0, label: "00:00", value: 60.0, status: "Valid" },
    { slot: 1, label: "00:05", value: null, status: "No sample" },
    { slot: 2, label: "00:10", value: 60.0, status: "Valid" },
    { slot: 3, label: "00:15", value: null, status: "No sample" },
    { slot: 4, label: "00:20", value: 50.0, status: "Valid" },
  ];

  const res = deriveVpdSeries(tPts, hPts);

  assert.strictEqual(res[0].delta, null);
  assert.strictEqual(res[1].value, null);
  assert.strictEqual(res[1].delta, null);
  assert.strictEqual(res[2].value, null);
  assert.strictEqual(res[2].delta, null);
  assert.strictEqual(res[3].value, null);
  assert.strictEqual(res[3].delta, null);

  // Slot 4 recovers: delta must compare slot 4 against slot 0
  assert.strictEqual(typeof res[4].value, "number");
  const expectedDelta = Number((res[4].value - res[0].value).toFixed(2));
  assert.strictEqual(res[4].delta, expectedDelta);
  passedAsserts++;
});

runGate("Gate 2.4: Malformed inputs (NaN, Infinity, undefined, string) do not leak into deltas", () => {
  const tPts = [
    { slot: 0, label: "00:00", value: 25.0, status: "Valid" },
    { slot: 1, label: "00:05", value: NaN, status: "Valid" },
    { slot: 2, label: "00:10", value: Infinity, status: "Valid" },
    { slot: 3, label: "00:15", value: -Infinity, status: "Valid" },
    { slot: 4, label: "00:20", value: "25.0", status: "Valid" }, // string
    { slot: 5, label: "00:25", value: 27.0, status: "Valid" },
  ];
  const hPts = [
    { slot: 0, label: "00:00", value: 60.0, status: "Valid" },
    { slot: 1, label: "00:05", value: 60.0, status: "Valid" },
    { slot: 2, label: "00:10", value: 60.0, status: "Valid" },
    { slot: 3, label: "00:15", value: 60.0, status: "Valid" },
    { slot: 4, label: "00:20", value: 60.0, status: "Valid" },
    { slot: 5, label: "00:25", value: 60.0, status: "Valid" },
  ];

  const res = deriveVpdSeries(tPts, hPts);

  // Slots 1-4 should not produce valid VPD or corrupt prevVpdVal
  for (let i = 1; i <= 4; i++) {
    assert.strictEqual(res[i].value, null, `Slot ${i} must have null value`);
    assert.strictEqual(res[i].delta, null, `Slot ${i} must have null delta`);
  }

  // Slot 5 should compute delta against slot 0
  const expectedDelta = Number((res[5].value - res[0].value).toFixed(2));
  assert.strictEqual(res[5].delta, expectedDelta);
  assert.ok(Number.isFinite(res[5].delta));
  passedAsserts++;
});

// =============================================================================
// GATE 3: ENVIRONMENTMETRICS CONTRACT & SCHEMA REGRESSION INVARIANCE
// =============================================================================
const mockGreenhouse = {
  id: "gh-test-1",
  name: "Greenhouse Alpha",
  status: "ACTIVE",
  crop: "Tomatoes",
};

const mockSnapshot = {
  source: "ESP32_RAM",
  stale: false,
  timestamp: "2026-10-29T12:00:00Z",
  values: {
    temperatureAirC: 25.4,
    temperatureWaterC: 21.2,
    humidityPct: 68.5,
    lightLux: 35000,
    waterLevelPct: 82.0,
    totalLiters: 1450,
  },
  samples: [],
};

const mockDailyHistory = new Array(288);
for (let i = 0; i < 288; i++) {
  mockDailyHistory[i] = {
    valid: i <= 144,
    time: `${String(Math.floor((i * 5) / 60)).padStart(2, "0")}:${String((i * 5) % 60).padStart(2, "0")}`,
    temperatureAirC: 24.0 + (i % 5) * 0.5,
    temperatureWaterC: 21.0,
    humidityPct: 65.0,
  };
}

const mockHistoryResponse = {
  source: "ESP32_FLASH",
  stale: false,
  range: "24H",
  dailyHistory: mockDailyHistory,
  samples: [],
};

runGate("Gate 3.1: environmentMetrics default call preserves exact 6-metric contract and schema", () => {
  const deviceTime = new Date();
  deviceTime.setHours(12, 0, 0, 0); // Local 12:00 -> Slot 144
  const expectedCurrentSlot = Math.floor((deviceTime.getHours() * 60 + deviceTime.getMinutes()) / 5);
  assert.strictEqual(expectedCurrentSlot, 144);

  const metrics = environmentMetrics(mockGreenhouse, mockSnapshot, mockHistoryResponse, deviceTime);

  // 1. Length must be exactly 6
  assert.strictEqual(metrics.length, 6, "Default call must return exactly 6 metrics");

  // 2. Exact expected metric IDs in invariant order
  const expectedIds = ["temperature", "waterTemperature", "humidity", "light", "tank", "fertigation"];
  const actualIds = metrics.map((m) => m.id);
  assert.deepStrictEqual(actualIds, expectedIds, "Metric IDs must strictly match pre-M1 order and schema");

  // 3. Schema properties on each metric
  for (const m of metrics) {
    assert.ok(m.id, "Metric must have id");
    assert.ok(m.label, "Metric must have label");
    assert.ok(m.unit, "Metric must have unit");
    assert.ok(m.color, "Metric must have color");
    assert.ok(m.ranges, "Metric must have ranges");
    assert.strictEqual(typeof m.ranges["24H"], "object");
    assert.strictEqual(m.ranges["24H"].length, 288, "24H range must have 288 slots");
    assert.strictEqual(typeof m.source, "string");
    assert.strictEqual(typeof m.stale, "boolean");

    // Check future slots in 24H points
    for (let i = expectedCurrentSlot + 1; i < 288; i++) {
      assert.strictEqual(m.ranges["24H"][i].value, null, `Future slot ${i} must be null in metric ${m.id}`);
      assert.strictEqual(m.ranges["24H"][i].status, "Upcoming", `Future slot ${i} must be Upcoming in metric ${m.id}`);
      assert.strictEqual(m.ranges["24H"][i].delta, null);
    }
    passedAsserts++;
  }
});

runGate("Gate 3.2: environmentMetrics handles missing, null, or undefined snapshot and history cleanly", () => {
  const deviceTime = new Date();
  deviceTime.setHours(12, 0, 0, 0);

  const testCases = [
    environmentMetrics(mockGreenhouse),
    environmentMetrics(mockGreenhouse, null, null),
    environmentMetrics(mockGreenhouse, undefined, undefined),
    environmentMetrics(mockGreenhouse, null, null, deviceTime, {}),
    environmentMetrics(mockGreenhouse, null, null, deviceTime, { includeVpd: false }),
  ];

  for (const metrics of testCases) {
    assert.strictEqual(metrics.length, 6, "Must always return exactly 6 metrics");
    assert.strictEqual(metrics[0].ranges["24H"].length, 288);
    passedAsserts++;
  }
});

runGate("Gate 3.3: environmentMetrics opt-in { includeVpd: true } appends 7th metric without altering base 6", () => {
  const deviceTime = new Date();
  deviceTime.setHours(12, 0, 0, 0);
  const base6 = environmentMetrics(mockGreenhouse, mockSnapshot, mockHistoryResponse, deviceTime);
  const with7 = environmentMetrics(mockGreenhouse, mockSnapshot, mockHistoryResponse, deviceTime, { includeVpd: true });

  assert.strictEqual(with7.length, 7, "Opt-in call must return 7 metrics");

  // Check base 6 remain identical
  for (let i = 0; i < 6; i++) {
    assert.strictEqual(with7[i].id, base6[i].id);
    assert.strictEqual(with7[i].label, base6[i].label);
    assert.strictEqual(with7[i].unit, base6[i].unit);
    assert.strictEqual(with7[i].current, base6[i].current);
    assert.strictEqual(with7[i].min, base6[i].min);
    assert.strictEqual(with7[i].max, base6[i].max);
    assert.strictEqual(with7[i].avg, base6[i].avg);
  }

  // Check 7th metric (VPD)
  const vpdMetric = with7[6];
  assert.strictEqual(vpdMetric.id, "vpd");
  assert.strictEqual(vpdMetric.label, "Vapor Pressure Deficit");
  assert.strictEqual(vpdMetric.unit, "kPa");
  assert.strictEqual(vpdMetric.ranges["24H"].length, 288);
  assert.strictEqual(vpdMetric.ranges["24H"][200].value, null);
  assert.strictEqual(vpdMetric.ranges["24H"][200].status, "Upcoming");
  passedAsserts++;
});

// =============================================================================
// GATE 4: ISWITHINTARGETBAND & GETTARGETBAND BOUNDARY VALUE ANALYSIS
// =============================================================================
runGate("Gate 4.1: getTargetBand returns correct configurations or undefined", () => {
  const metrics = ["temperature", "waterTemperature", "humidity", "vpd", "light", "tank"];
  for (const m of metrics) {
    const band = getTargetBand(m);
    assert.ok(band, `Band for ${m} must exist`);
    assert.strictEqual(typeof band.min, "number");
    assert.strictEqual(typeof band.max, "number");
    assert.ok(band.min < band.max, `min must be less than max for ${m}`);
    assert.strictEqual(typeof band.label, "string");
  }

  assert.strictEqual(getTargetBand("fertigation"), undefined, "Fertigation should not have target band");
  assert.strictEqual(getTargetBand("unknown_metric"), undefined, "Unknown metric should return undefined");
  passedAsserts++;
});

runGate("Gate 4.2: isWithinTargetBand exact boundary value testing across all target bands", () => {
  const testBands = [
    { metric: "temperature", min: 20.0, max: 28.0, center: 24.0 },
    { metric: "waterTemperature", min: 18.0, max: 24.0, center: 21.0 },
    { metric: "humidity", min: 60.0, max: 80.0, center: 70.0 },
    { metric: "vpd", min: 0.80, max: 1.20, center: 1.00 },
    { metric: "light", min: 10.0, max: 45.0, center: 25.0 },
    { metric: "tank", min: 40.0, max: 90.0, center: 65.0 },
  ];

  for (const { metric, min, max, center } of testBands) {
    const eps = 0.0001;

    // Exact min boundary -> TRUE
    assert.strictEqual(isWithinTargetBand(min, metric), true, `${metric} exact min (${min}) must be true`);

    // Just below min boundary -> FALSE
    assert.strictEqual(isWithinTargetBand(min - eps, metric), false, `${metric} below min (${min - eps}) must be false`);

    // Center of band -> TRUE
    assert.strictEqual(isWithinTargetBand(center, metric), true, `${metric} center (${center}) must be true`);

    // Exact max boundary -> TRUE
    assert.strictEqual(isWithinTargetBand(max, metric), true, `${metric} exact max (${max}) must be true`);

    // Just above max boundary -> FALSE
    assert.strictEqual(isWithinTargetBand(max + eps, metric), false, `${metric} above max (${max + eps}) must be false`);

    passedAsserts += 5;
  }
});

runGate("Gate 4.3: isWithinTargetBand invalid inputs return null", () => {
  assert.strictEqual(isWithinTargetBand(null, "temperature"), null);
  assert.strictEqual(isWithinTargetBand(undefined, "temperature"), null);
  assert.strictEqual(isWithinTargetBand(NaN, "temperature"), null);
  assert.strictEqual(isWithinTargetBand(Infinity, "temperature"), null);
  assert.strictEqual(isWithinTargetBand(-Infinity, "temperature"), null);

  // Non-existent metric or band without target
  assert.strictEqual(isWithinTargetBand(25.0, "unknown_metric"), null);
  assert.strictEqual(isWithinTargetBand(25.0, "fertigation"), null);

  passedAsserts += 7;
});

runGate("Gate 4.4: isWithinTargetBand with custom TargetBand object", () => {
  const customBand = { min: 12.5, max: 18.5, label: "Custom Cold Frame" };

  assert.strictEqual(isWithinTargetBand(12.5, customBand), true);
  assert.strictEqual(isWithinTargetBand(18.5, customBand), true);
  assert.strictEqual(isWithinTargetBand(15.0, customBand), true);
  assert.strictEqual(isWithinTargetBand(12.499, customBand), false);
  assert.strictEqual(isWithinTargetBand(18.501, customBand), false);
  assert.strictEqual(isWithinTargetBand(null, customBand), null);
  passedAsserts += 6;
});

// =============================================================================
// GATE 5: STATISTICAL ENVELOPES ADVERSARIAL STRESS
// =============================================================================
runGate("Gate 5.1: calculateStatisticalEnvelopes nulls upcoming slots and handles empty/corrupt data", () => {
  const currentSlot = 100;
  const mockPts = createMock288Points(currentSlot, 25.0);

  // Vary some values in past slots
  for (let i = 0; i <= currentSlot; i++) {
    mockPts[i].value = 20.0 + (i % 10);
  }

  const envelope = calculateStatisticalEnvelopes(mockPts, 12);
  assert.strictEqual(envelope.upper.length, 288);
  assert.strictEqual(envelope.center.length, 288);
  assert.strictEqual(envelope.lower.length, 288);

  // Past slots have min <= center <= max
  for (let i = 0; i <= currentSlot; i++) {
    assert.strictEqual(typeof envelope.upper[i], "number");
    assert.strictEqual(typeof envelope.center[i], "number");
    assert.strictEqual(typeof envelope.lower[i], "number");
    assert.ok(envelope.lower[i] <= envelope.center[i]);
    assert.ok(envelope.center[i] <= envelope.upper[i]);
  }

  // Future slots MUST be strictly null
  for (let i = currentSlot + 1; i < 288; i++) {
    assert.strictEqual(envelope.upper[i], null, `Slot ${i} upper must be null`);
    assert.strictEqual(envelope.center[i], null, `Slot ${i} center must be null`);
    assert.strictEqual(envelope.lower[i], null, `Slot ${i} lower must be null`);
  }

  // Edge cases: empty array, invalid window
  const emptyRes = calculateStatisticalEnvelopes([]);
  assert.deepStrictEqual(emptyRes, { upper: [], center: [], lower: [] });

  const invalidWin = calculateStatisticalEnvelopes(mockPts, -5);
  assert.strictEqual(invalidWin.upper.length, 288); // defaults to 12

  passedAsserts += 10;
});

// =============================================================================
// GATE 6: ASABE D497.7 / TETENS PHYSICAL SINGULARITY & CONDENSATION CLAMPING
// =============================================================================
runGate("Gate 6.1: Physical boundary limits and Tetens singularity protection", () => {
  // Tetens denominator singularity: T + 237.3 = 0 -> T = -237.3
  const svpSingularity = calculateSaturationVaporPressure(-237.3);
  assert.ok(Number.isNaN(svpSingularity), "SVP at -237.3 must be NaN");

  // VPD with singularity leaf temp
  const vpdSingularity = calculateVpd(-235.3, 50, -2.0); // tLeaf = -237.3
  assert.strictEqual(vpdSingularity, null, "VPD near singularity must be null");

  // Physical out of bounds limits (-40°C to 80°C, 0% to 100% RH)
  assert.strictEqual(calculateVpd(-40.1, 50), null, "T < -40 must return null");
  assert.strictEqual(calculateVpd(80.1, 50), null, "T > 80 must return null");
  assert.strictEqual(calculateVpd(25, -0.1), null, "RH < 0 must return null");
  assert.strictEqual(calculateVpd(25, 100.1), null, "RH > 100 must return null");

  // Valid extremes
  const minValid = calculateVpd(-40, 0);
  assert.ok(minValid !== null);
  const maxValid = calculateVpd(80, 100);
  assert.ok(maxValid !== null);

  // 100% RH condensation condition with -2°C leaf depression
  // Under condensing air, saturation pressure at leaf temp can be lower than air vapor pressure
  const condensing = calculateVpd(25.0, 100.0, -2.0);
  assert.ok(condensing !== null);
  assert.strictEqual(condensing.vpdLeafKpa, 0.00, "VPD under 100% RH must clamp to 0.00 kPa");
  assert.strictEqual(condensing.zone, "danger_low");

  passedAsserts += 8;
});

// =============================================================================
// GATE 7: DEW POINT (MAGNUS-TETENS) PHYSICAL EQUIVALENCE & LIMITS
// =============================================================================
runGate("Gate 7.1: calculateDewPoint thermodynamic physical invariants", () => {
  // At 100% RH, Dew Point MUST strictly equal Air Temperature (condensing threshold)
  const dp100 = calculateDewPoint(25.0, 100.0);
  assert.strictEqual(dp100, 25.00, "At 100% RH, Dew Point must equal Air Temperature");

  const dp100_cold = calculateDewPoint(10.0, 100.0);
  assert.strictEqual(dp100_cold, 10.00);

  const dp100_hot = calculateDewPoint(38.5, 100.0);
  assert.strictEqual(dp100_hot, 38.50);

  // At RH < 100%, Dew Point must be strictly less than Air Temperature
  const dp50 = calculateDewPoint(25.0, 50.0);
  assert.ok(dp50 !== null);
  assert.ok(dp50 < 25.0, `Dew point at 50% RH (${dp50}) must be less than Air Temp (25.0)`);
  assert.strictEqual(dp50, 13.86); // Exact FAO-56 Magnus-Tetens derivation: 13.86°C

  // Invalid / physical limits
  assert.strictEqual(calculateDewPoint(25.0, 0), null, "RH = 0% must return null");
  assert.strictEqual(calculateDewPoint(25.0, -10), null, "RH < 0% must return null");
  assert.strictEqual(calculateDewPoint(25.0, 105), null, "RH > 100% must return null");
  assert.strictEqual(calculateDewPoint(NaN, 50), null);
  assert.strictEqual(calculateDewPoint(25, NaN), null);
  assert.strictEqual(calculateDewPoint(null, 50), null);
  assert.strictEqual(calculateDewPoint(25, null), null);

  passedAsserts += 11;
});

// =============================================================================
// GATE 8: ARRAY LENGTH MISMATCH & NON-ARRAY ADVERSARIAL RESILIENCE
// =============================================================================
runGate("Gate 8.1: deriveVpdSeries handles length mismatch, empty arrays, and non-array inputs safely", () => {
  // Non-array inputs
  assert.deepStrictEqual(deriveVpdSeries(null, []), []);
  assert.deepStrictEqual(deriveVpdSeries([], null), []);
  assert.deepStrictEqual(deriveVpdSeries(undefined, undefined), []);
  assert.deepStrictEqual(deriveVpdSeries("invalid", {}), []);

  // Unequal length arrays: tPts has 10 points, hPts has 5 points
  const tPts10 = new Array(10).fill(null).map((_, i) => ({ slot: i, label: `00:0${i}`, value: 25.0, status: "Valid" }));
  const hPts5 = new Array(5).fill(null).map((_, i) => ({ slot: i, label: `00:0${i}`, value: 60.0, status: "Valid" }));

  const res10 = deriveVpdSeries(tPts10, hPts5);
  assert.strictEqual(res10.length, 10, "Result length must be max(10, 5) = 10");

  // First 5 slots have both t and h valid
  for (let i = 0; i < 5; i++) {
    assert.strictEqual(typeof res10[i].value, "number");
    assert.strictEqual(res10[i].status, "Valid");
  }
  // Slots 5 to 9 are missing h, must have null value and 'No sample' status
  for (let i = 5; i < 10; i++) {
    assert.strictEqual(res10[i].value, null);
    assert.strictEqual(res10[i].status, "No sample");
    assert.strictEqual(res10[i].delta, null);
  }

  // Reverse: tPts has 5 points, hPts has 10 points
  const res10rev = deriveVpdSeries(hPts5, tPts10);
  assert.strictEqual(res10rev.length, 10);
  for (let i = 5; i < 10; i++) {
    assert.strictEqual(res10rev[i].value, null);
    assert.strictEqual(res10rev[i].status, "No sample");
  }

  passedAsserts += 15;
});

// =============================================================================
// GATE 9: ZERO (0°C, 0% RH, 0 kPa) TRUTHINESS INTEGRITY
// =============================================================================
runGate("Gate 9.1: Zero values (0°C temp, 0% RH, 0.00 kPa VPD) are never treated as falsy or dropped", () => {
  // 0°C air temperature with 50% RH
  const vpdZeroC = calculateVpd(0.0, 50.0);
  assert.ok(vpdZeroC !== null, "0°C is valid temperature, must not return null");
  assert.strictEqual(typeof vpdZeroC.vpdLeafKpa, "number");

  // 0°C in series points
  const tPts = [
    { slot: 0, label: "00:00", value: 0.0, status: "Valid" },
    { slot: 1, label: "00:05", value: 1.0, status: "Valid" },
    { slot: 2, label: "00:10", value: 0.0, status: "Valid" },
  ];
  const hPts = [
    { slot: 0, label: "00:00", value: 70.0, status: "Valid" },
    { slot: 1, label: "00:05", value: 70.0, status: "Valid" },
    { slot: 2, label: "00:10", value: 70.0, status: "Valid" },
  ];

  const res = deriveVpdSeries(tPts, hPts);
  assert.strictEqual(typeof res[0].value, "number");
  assert.strictEqual(typeof res[1].value, "number");
  assert.strictEqual(typeof res[2].value, "number");
  assert.strictEqual(res[0].status, "Valid");
  assert.strictEqual(res[1].status, "Valid");
  assert.strictEqual(res[2].status, "Valid");

  // Zero delta
  const tPtsEqual = [
    { slot: 0, label: "00:00", value: 25.0, status: "Valid" },
    { slot: 1, label: "00:05", value: 25.0, status: "Valid" },
  ];
  const hPtsEqual = [
    { slot: 0, label: "00:00", value: 60.0, status: "Valid" },
    { slot: 1, label: "00:05", value: 60.0, status: "Valid" },
  ];
  const resEqual = deriveVpdSeries(tPtsEqual, hPtsEqual);
  assert.strictEqual(resEqual[1].delta, 0, "Equal successive readings must produce delta = 0");

  passedAsserts += 8;
});

// =============================================================================
// GATE 10: LEAF OFFSET CANOPY DEPRESSION PERMUTATIONS
// =============================================================================
runGate("Gate 10.1: leafOffsetC parameter handling (custom, zero, positive, fallback)", () => {
  // Default offset: -2.0°C
  const vpdDefault = calculateVpd(25.0, 60.0);
  const vpdExplicit = calculateVpd(25.0, 60.0, -2.0);
  assert.strictEqual(vpdDefault.vpdLeafKpa, vpdExplicit.vpdLeafKpa);

  // Zero offset: leaf temp = air temp -> vpdLeafKpa == vpdAirKpa
  const vpdZeroOffset = calculateVpd(25.0, 60.0, 0.0);
  assert.strictEqual(vpdZeroOffset.vpdLeafKpa, vpdZeroOffset.vpdAirKpa);

  // Positive offset: leaf warmer than air (+1.5°C) -> vpdLeaf > vpdAir
  const vpdWarmLeaf = calculateVpd(25.0, 60.0, 1.5);
  assert.ok(vpdWarmLeaf.vpdLeafKpa > vpdWarmLeaf.vpdAirKpa);

  // Invalid offset falls back to DEFAULT_LEAF_OFFSET_C
  const vpdNanOffset = calculateVpd(25.0, 60.0, NaN);
  assert.strictEqual(vpdNanOffset.vpdLeafKpa, vpdDefault.vpdLeafKpa);

  const vpdInfOffset = calculateVpd(25.0, 60.0, Infinity);
  assert.strictEqual(vpdInfOffset.vpdLeafKpa, vpdDefault.vpdLeafKpa);

  passedAsserts += 5;
});

// =============================================================================
// GATE 11: METRIC FORMATTING & SENSOR CATALOG RESOLUTION
// =============================================================================
runGate("Gate 11.1: formatMetricValue precision and edge cases", () => {
  // VPD formatting: exactly 2 decimal places
  assert.strictEqual(formatMetricValue(1.2, "vpd"), "1.20");
  assert.strictEqual(formatMetricValue(0, "vpd"), "0.00");
  assert.strictEqual(formatMetricValue(0.854, "vpd"), "0.85");
  assert.strictEqual(formatMetricValue("1.35", "vpd"), "1.35");

  // Light formatting: >= 100 uses toLocaleString, < 100 uses 1 decimal place
  assert.strictEqual(formatMetricValue(12345, "light"), (12345).toLocaleString());
  assert.strictEqual(formatMetricValue(45.56, "light"), "45.6");

  // Tank formatting: integer vs float
  assert.strictEqual(formatMetricValue(50, "tank"), "50");
  assert.strictEqual(formatMetricValue(50.5, "tank"), "50.5");

  // Nullish / non-finite values -> em-dash "–"
  assert.strictEqual(formatMetricValue(null, "vpd"), "–");
  assert.strictEqual(formatMetricValue(undefined, "vpd"), "–");
  assert.strictEqual(formatMetricValue(NaN, "vpd"), "–");
  assert.strictEqual(formatMetricValue(Infinity, "vpd"), "–");
  assert.strictEqual(formatMetricValue("", "vpd"), "–");
  assert.strictEqual(formatMetricValue("–", "vpd"), "–");

  passedAsserts += 14;
});

runGate("Gate 11.2: sensorForMetric resolution completeness", () => {
  assert.strictEqual(sensorForMetric("vpd"), "DHT22 (VPD)");
  assert.strictEqual(sensorForMetric("temperature"), "DHT22");
  assert.strictEqual(sensorForMetric("humidity"), "DHT22");
  assert.strictEqual(sensorForMetric("waterTemperature"), "DS18B20");
  assert.strictEqual(sensorForMetric("light"), "BH1750");
  assert.strictEqual(sensorForMetric("tank"), "Ultrasonic Level");
  assert.strictEqual(sensorForMetric("fertigation"), "Distribution Flow");
  assert.strictEqual(sensorForMetric("unknown"), "Sensor");

  passedAsserts += 8;
});

console.log("\n================================================================================");
console.log(`ALL ADVERSARIAL GATES PASSED! Total assertion checks: ${passedAsserts}`);
console.log("Verdict: All series synchronization, delta math, and regression invariants hold.");
console.log("================================================================================");
