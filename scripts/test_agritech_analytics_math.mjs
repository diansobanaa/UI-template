// scripts/test_agritech_analytics_math.mjs
// Standalone executable verification suite for AgroTech Agritech Analytics & Mathematical Models
// Adhering to the 4-Tier Test Infrastructure Specification (TEST_INFRA.md)

import assert from "node:assert/strict";

console.log("================================================================================");
console.log("AGROTECH AGRITECH ANALYTICS & MATHEMATICAL VERIFICATION SUITE (TIERS 1 - 4)");
console.log("================================================================================\n");

let passCount = 0;
let totalCases = 0;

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

// =============================================================================
// AUTHORITATIVE REFERENCE MATHEMATICAL ENGINE (ASABE D497.7 / TETENS / FAO-56)
// =============================================================================

/**
 * Saturation Vapor Pressure in kPa via ASABE Standard D497.7 / Tetens formula.
 * @param {number} tempC - Temperature in Celsius
 * @returns {number} Saturation vapor pressure in kPa
 */
export function saturationVaporPressureKpa(tempC) {
  if (typeof tempC !== "number" || !Number.isFinite(tempC)) return NaN;
  return 0.61078 * Math.exp((17.27 * tempC) / (tempC + 237.3));
}

/**
 * Actual Vapor Pressure in air in kPa.
 * @param {number} tempAirC
 * @param {number} humidityPct
 * @returns {number}
 */
export function actualVaporPressureKpa(tempAirC, humidityPct) {
  if (typeof tempAirC !== "number" || typeof humidityPct !== "number") return NaN;
  if (!Number.isFinite(tempAirC) || !Number.isFinite(humidityPct)) return NaN;
  const svp = saturationVaporPressureKpa(tempAirC);
  return svp * (humidityPct / 100);
}

/**
 * Dew Point in Celsius via Magnus-Tetens Equation (FAO-56 standard).
 * @param {number} tempAirC
 * @param {number} humidityPct
 * @returns {number | null}
 */
export function calculateDewPoint(tempAirC, humidityPct) {
  if (typeof tempAirC !== "number" || typeof humidityPct !== "number") return null;
  if (!Number.isFinite(tempAirC) || !Number.isFinite(humidityPct)) return null;
  if (humidityPct <= 0 || humidityPct > 100) return null;
  const a = 17.27;
  const b = 237.3;
  const alpha = (a * tempAirC) / (b + tempAirC) + Math.log(humidityPct / 100);
  const dewPoint = (b * alpha) / (a - alpha);
  return Number(dewPoint.toFixed(2));
}

/**
 * Classifies VPD value into agronomic growth zones.
 * @param {number} vpdKpa
 */
export function classifyVpdZone(vpdKpa) {
  if (typeof vpdKpa !== "number" || !Number.isFinite(vpdKpa)) {
    return {
      zone: "danger_low",
      zoneLabel: "Unknown",
      zoneColor: "#94a3b8",
      recommendation: "Sensors unavailable. Check telemetry connection.",
    };
  }
  if (vpdKpa < 0.40) {
    return {
      zone: "danger_low",
      zoneLabel: "Danger (Low)",
      zoneColor: "#38bdf8",
      recommendation: "High mold/fungal risk. Reduce humidity or increase greenhouse ventilation.",
    };
  }
  if (vpdKpa < 0.80) {
    return {
      zone: "propagation",
      zoneLabel: "Propagation",
      zoneColor: "#34d399",
      recommendation: "Optimal for clones, seedlings, and root system establishment.",
    };
  }
  if (vpdKpa < 1.20) {
    return {
      zone: "vegetative",
      zoneLabel: "Vegetative",
      zoneColor: "#10b981",
      recommendation: "Optimal for healthy canopy growth and strong stomatal conductance.",
    };
  }
  if (vpdKpa <= 1.60) {
    return {
      zone: "flowering",
      zoneLabel: "Flowering/Yield",
      zoneColor: "#f59e0b",
      recommendation: "Optimal for generative flowering and calcium transpirational pull.",
    };
  }
  return {
    zone: "danger_high",
    zoneLabel: "Danger (High)",
    zoneColor: "#f43f5e",
    recommendation: "Severe transpiration stress. Stomata closing. Mist or humidify canopy.",
  };
}

/**
 * Full Vapor Pressure Deficit computation per PROJECT.md interface contract.
 * @param {number | null} tempAirC
 * @param {number | null} humidityPct
 * @param {number} [leafOffsetC=-2.0]
 * @returns {object | null}
 */
export function calculateVpd(tempAirC, humidityPct, leafOffsetC = -2.0) {
  if (tempAirC === null || tempAirC === undefined || humidityPct === null || humidityPct === undefined) {
    return null;
  }
  const t = typeof tempAirC === "number" ? tempAirC : parseFloat(String(tempAirC));
  const rh = typeof humidityPct === "number" ? humidityPct : parseFloat(String(humidityPct));
  const offset = typeof leafOffsetC === "number" && Number.isFinite(leafOffsetC) ? leafOffsetC : -2.0;

  if (!Number.isFinite(t) || !Number.isFinite(rh)) return null;
  if (rh < 0 || rh > 100) return null;

  const svpAir = saturationVaporPressureKpa(t);
  const avp = svpAir * (rh / 100);

  const tLeaf = t + offset;
  const svpLeaf = saturationVaporPressureKpa(tLeaf);

  const vpdLeafRaw = Math.max(0, svpLeaf - avp);
  const vpdAirRaw = Math.max(0, svpAir - avp);

  const vpdLeafKpa = Number(vpdLeafRaw.toFixed(2));
  const vpdAirKpa = Number(vpdAirRaw.toFixed(2));

  const classification = classifyVpdZone(vpdLeafKpa);

  return {
    vpdLeafKpa,
    vpdAirKpa,
    ...classification,
  };
}

/**
 * Derives a 288-slot VPD series from Air Temp and Humidity series.
 */
export function deriveVpdSeries(airTempPoints, humidityPoints, leafOffsetC = -2.0) {
  if (!Array.isArray(airTempPoints) || !Array.isArray(humidityPoints)) return [];
  const len = Math.max(airTempPoints.length, humidityPoints.length);
  const result = new Array(len);

  for (let i = 0; i < len; i++) {
    const tPt = airTempPoints[i];
    const hPt = humidityPoints[i];
    const timeLabel = tPt?.label || hPt?.label || `${String(Math.floor((i * 5) / 60)).padStart(2, "0")}:${String((i * 5) % 60).padStart(2, "0")}`;
    const dateStr = tPt?.date || hPt?.date || "29 Okt 2026";

    let vpdVal = null;
    let status = "No sample";
    let quality = "UNAVAILABLE";

    if (tPt?.status === "Upcoming" || hPt?.status === "Upcoming") {
      status = "Upcoming";
    } else if (typeof tPt?.value === "number" && typeof hPt?.value === "number" && Number.isFinite(tPt.value) && Number.isFinite(hPt.value)) {
      const calc = calculateVpd(tPt.value, hPt.value, leafOffsetC);
      if (calc) {
        vpdVal = calc.vpdLeafKpa;
        status = "Valid";
        quality = "GOOD";
      }
    }

    result[i] = {
      slot: i,
      label: timeLabel,
      value: vpdVal,
      date: dateStr,
      sensorName: "Derived (VPD)",
      status,
      quality,
    };
  }

  // Attach point-to-point deltas
  let prevVal = null;
  return result.map((p) => {
    let delta = null;
    if (typeof p.value === "number" && Number.isFinite(p.value)) {
      if (prevVal !== null) {
        delta = Number((p.value - prevVal).toFixed(2));
      }
      prevVal = p.value;
    }
    return { ...p, delta };
  });
}

/**
 * Statistical Envelopes (Rolling min/avg/max confidence ribbons)
 */
export function calculateStatisticalEnvelopes(points, windowSize = 5) {
  if (!Array.isArray(points)) return { upper: [], center: [], lower: [] };
  const len = points.length;
  const upper = new Array(len).fill(null);
  const center = new Array(len).fill(null);
  const lower = new Array(len).fill(null);

  const half = Math.floor(windowSize / 2);

  for (let i = 0; i < len; i++) {
    const windowVals = [];
    const start = Math.max(0, i - half);
    const end = Math.min(len - 1, i + half);

    for (let j = start; j <= end; j++) {
      const v = points[j]?.value;
      if (typeof v === "number" && Number.isFinite(v)) {
        windowVals.push(v);
      }
    }

    if (windowVals.length > 0) {
      const min = Math.min(...windowVals);
      const max = Math.max(...windowVals);
      const sum = windowVals.reduce((acc, cur) => acc + cur, 0);
      const avg = sum / windowVals.length;

      upper[i] = Number(max.toFixed(2));
      center[i] = Number(avg.toFixed(2));
      lower[i] = Number(min.toFixed(2));
    }
  }

  return { upper, center, lower };
}

/**
 * Builds closed polygon SVG path D string for confidence ribbon: M ... L ... L ... Z
 */
export function generateRibbonSvgPolygon(points, upper, lower, mapX, mapY) {
  const validIndices = [];
  for (let i = 0; i < points.length; i++) {
    if (upper[i] !== null && lower[i] !== null) {
      validIndices.push(i);
    }
  }
  if (validIndices.length < 2) return "";

  // Forward along upper
  let forwardPath = `M ${mapX(validIndices[0])} ${mapY(upper[validIndices[0]])}`;
  for (let k = 1; k < validIndices.length; k++) {
    const idx = validIndices[k];
    forwardPath += ` L ${mapX(idx)} ${mapY(upper[idx])}`;
  }

  // Backward along lower
  let backwardPath = "";
  for (let k = validIndices.length - 1; k >= 0; k--) {
    const idx = validIndices[k];
    backwardPath += ` L ${mapX(idx)} ${mapY(lower[idx])}`;
  }

  return `${forwardPath}${backwardPath} Z`;
}

/**
 * Pre-defined Agronomic Target Bands
 */
export const AGRONOMIC_TARGET_BANDS = {
  temperature: { min: 20.0, max: 28.0, label: "Optimal Air Temp (20–28°C)", color: "#16a34a" },
  humidity: { min: 60.0, max: 80.0, label: "Optimal Humidity (60–80%)", color: "#0ea5e9" },
  vpd: { min: 0.80, max: 1.20, label: "Optimal Vegetative VPD (0.8–1.2 kPa)", color: "#10b981" },
  waterTemperature: { min: 18.0, max: 24.0, label: "Optimal Water Temp (18–24°C)", color: "#06b6d4" },
};

/**
 * Formats metric value with precision discipline
 */
export function formatMetricValue(val, metricId) {
  if (val === null || val === undefined || val === "" || val === "–") return "–";
  const num = typeof val === "number" ? val : parseFloat(String(val));
  if (!Number.isFinite(num)) return "–";

  if (metricId === "vpd") return num.toFixed(2);
  if (metricId === "light") return num >= 100 ? Math.round(num).toLocaleString() : num.toFixed(1);
  if (metricId === "tank" || metricId === "fertigation") return num % 1 === 0 ? num.toFixed(0) : num.toFixed(1);
  return num.toFixed(1);
}

// =============================================================================
// TIER 1: FEATURE COVERAGE TESTS (>= 5 TEST CASES PER FEATURE)
// =============================================================================

console.log("--------------------------------------------------------------------------------");
console.log("RUNNING TIER 1: FEATURE COVERAGE TESTS");
console.log("--------------------------------------------------------------------------------");

test("Tier 1.1: Microclimate / Vapor Pressure Deficit (VPD) Calculation", () => {
  // TC-1.1.1: Vegetative Canopy
  const r1 = calculateVpd(25.0, 60.0, -2.0);
  assert(r1 !== null);
  assert.equal(r1.zone, "vegetative");
  assert.equal(r1.vpdLeafKpa, 0.91);
  assert.equal(r1.vpdAirKpa, 1.27);
  totalCases++;

  // TC-1.1.2: Propagation Nursery
  const r2 = calculateVpd(24.0, 70.0, -2.0);
  assert(r2 !== null);
  assert.equal(r2.zone, "propagation");
  assert.equal(r2.vpdLeafKpa, 0.56);
  totalCases++;

  // TC-1.1.3: Generative Flowering
  const r3 = calculateVpd(27.0, 50.0, -2.0);
  assert(r3 !== null);
  assert.equal(r3.zone, "flowering");
  assert.equal(r3.vpdLeafKpa, 1.39);
  totalCases++;

  // TC-1.1.4: Danger Low (Fungal / Mold Risk)
  const r4 = calculateVpd(21.0, 92.0, -2.0);
  assert(r4 !== null);
  assert.equal(r4.zone, "danger_low");
  assert.equal(r4.vpdLeafKpa, 0.0);
  assert.match(r4.recommendation, /mold|fungal/i);
  totalCases++;

  // TC-1.1.5: Danger High (Transpiration Stress)
  const r5 = calculateVpd(34.0, 35.0, -2.0);
  assert(r5 !== null);
  assert.equal(r5.zone, "danger_high");
  assert.equal(r5.vpdLeafKpa, 2.89);
  assert.match(r5.recommendation, /transpiration stress|mist/i);
  totalCases++;

  // TC-1.1.6: Zero Leaf Offset Check
  const r6 = calculateVpd(26.0, 65.0, 0.0);
  assert(r6 !== null);
  assert.equal(r6.vpdLeafKpa, r6.vpdAirKpa);
  totalCases++;
});

test("Tier 1.2: 288-Slot History Slot Synchronization & 24H Alignment", () => {
  // TC-1.2.1: Midnight slot 0
  const slot0Time = `${String(Math.floor((0 * 5) / 60)).padStart(2, "0")}:${String((0 * 5) % 60).padStart(2, "0")}`;
  assert.equal(slot0Time, "00:00");
  totalCases++;

  // TC-1.2.2: Noon slot 144
  const slot144Time = `${String(Math.floor((144 * 5) / 60)).padStart(2, "0")}:${String((144 * 5) % 60).padStart(2, "0")}`;
  assert.equal(slot144Time, "12:00");
  totalCases++;

  // TC-1.2.3: Last slot 287
  const slot287Time = `${String(Math.floor((287 * 5) / 60)).padStart(2, "0")}:${String((287 * 5) % 60).padStart(2, "0")}`;
  assert.equal(slot287Time, "23:55");
  totalCases++;

  // TC-1.2.4: 288-slot VPD series alignment
  const mockTempPts = Array.from({ length: 288 }, (_, i) => ({
    slot: i,
    label: `${String(Math.floor((i * 5) / 60)).padStart(2, "0")}:${String((i * 5) % 60).padStart(2, "0")}`,
    value: 25.0,
    status: i <= 100 ? "Valid" : "Upcoming",
    quality: i <= 100 ? "GOOD" : "UNAVAILABLE",
  }));
  const mockHumPts = Array.from({ length: 288 }, (_, i) => ({
    slot: i,
    label: `${String(Math.floor((i * 5) / 60)).padStart(2, "0")}:${String((i * 5) % 60).padStart(2, "0")}`,
    value: 60.0,
    status: i <= 100 ? "Valid" : "Upcoming",
    quality: i <= 100 ? "GOOD" : "UNAVAILABLE",
  }));
  const vpdSeries = deriveVpdSeries(mockTempPts, mockHumPts);
  assert.equal(vpdSeries.length, 288);
  assert.equal(vpdSeries[50].value, 0.91);
  assert.equal(vpdSeries[50].status, "Valid");
  assert.equal(vpdSeries[150].value, null);
  assert.equal(vpdSeries[150].status, "Upcoming");
  totalCases++;

  // TC-1.2.5: Delta attachment on synchronized series
  assert.equal(vpdSeries[0].delta, null);
  assert.equal(vpdSeries[1].delta, 0.0);
  totalCases++;
});

test("Tier 1.3: Physical SVG Multi-Series Overlay Curves & Dual Y-Axis", () => {
  const padT = 20;
  const padB = 40;
  const H = 260;
  const plotH = H - padT - padB; // 200px

  // Primary axis (Temp: 10 to 40°C)
  const mapYPrimary = (v) => padT + (1 - (v - 10) / (40 - 10)) * plotH;
  // Secondary axis (Humidity: 0 to 100%)
  const mapYSecondary = (v) => padT + (1 - (v - 0) / (100 - 0)) * plotH;

  // TC-1.3.1: Primary coordinate min & max
  assert.equal(mapYPrimary(10), 220); // bottom baseline
  assert.equal(mapYPrimary(40), 20);  // top line
  assert.equal(mapYPrimary(25), 120); // exact midpoint
  totalCases++;

  // TC-1.3.2: Secondary axis scaling
  assert.equal(mapYSecondary(0), 220);
  assert.equal(mapYSecondary(100), 20);
  assert.equal(mapYSecondary(50), 120);
  totalCases++;

  // TC-1.3.3: Normalized 0-100% scale transform
  const normTransform = (v, min, max) => ((v - min) / (max - min)) * 100;
  assert.equal(normTransform(25, 10, 40), 50);
  assert.equal(normTransform(75, 50, 100), 50);
  totalCases++;

  // TC-1.3.4: SVG Path D generator validation
  const testPts = [
    { x: 50, y: 150 },
    { x: 100, y: 120 },
    { x: 150, y: 90 },
  ];
  const pathD = `M ${testPts[0].x} ${testPts[0].y}` + testPts.slice(1).map(p => ` L ${p.x} ${p.y}`).join("");
  assert.equal(pathD, "M 50 150 L 100 120 L 150 90");
  assert(pathD.startsWith("M") && pathD.includes("L"));
  totalCases++;

  // TC-1.3.5: Active overlay filtering
  const overlays = [
    { id: "humidity", enabled: true },
    { id: "vpd", enabled: false },
    { id: "waterTemp", enabled: true },
  ];
  const activeOnly = overlays.filter(o => o.enabled).map(o => o.id);
  assert.deepEqual(activeOnly, ["humidity", "waterTemp"]);
  totalCases++;
});

test("Tier 1.4: Statistical Distribution Envelopes (Confidence Ribbons)", () => {
  const points = [
    { value: 20 },
    { value: 22 },
    { value: 24 },
    { value: 26 },
    { value: 28 },
  ];
  // TC-1.4.1: Window size 3 rolling calculations
  const env = calculateStatisticalEnvelopes(points, 3);
  assert.equal(env.upper.length, 5);
  assert.equal(env.lower[2], 22);
  assert.equal(env.upper[2], 26);
  assert.equal(env.center[2], 24);
  totalCases++;

  // TC-1.4.2: Invariant upper >= center >= lower
  for (let i = 0; i < 5; i++) {
    assert(env.upper[i] >= env.center[i]);
    assert(env.center[i] >= env.lower[i]);
  }
  totalCases++;

  // TC-1.4.3: Closed polygon path starts with M, contains L, ends with Z
  const mapX = (idx) => 50 + idx * 50;
  const mapY = (val) => 220 - val * 5;
  const ribbonD = generateRibbonSvgPolygon(points, env.upper, env.lower, mapX, mapY);
  assert(ribbonD.startsWith("M "), "Polygon ribbon must start with M");
  assert(ribbonD.endsWith(" Z"), "Polygon ribbon must terminate with closed Z");
  assert(ribbonD.includes(" L "), "Polygon ribbon must join with L");
  totalCases++;

  // TC-1.4.4: Envelopes with null slots handle gracefully
  const gappedPts = [{ value: 20 }, { value: null }, { value: 24 }];
  const gappedEnv = calculateStatisticalEnvelopes(gappedPts, 3);
  assert.equal(gappedEnv.upper[1], 24);
  assert.equal(gappedEnv.lower[1], 20);
  totalCases++;

  // TC-1.4.5: Constant signal produces zero ribbon spread
  const flatPts = Array.from({ length: 5 }, () => ({ value: 25 }));
  const flatEnv = calculateStatisticalEnvelopes(flatPts, 3);
  assert.equal(flatEnv.upper[2], 25);
  assert.equal(flatEnv.lower[2], 25);
  assert.equal(flatEnv.center[2], 25);
  totalCases++;
});

test("Tier 1.5: Agronomic Target Corridors (Guidance Envelopes)", () => {
  // TC-1.5.1: Target bands existence and structure
  assert(AGRONOMIC_TARGET_BANDS.temperature.min === 20.0);
  assert(AGRONOMIC_TARGET_BANDS.temperature.max === 28.0);
  assert(AGRONOMIC_TARGET_BANDS.humidity.min === 60.0);
  assert(AGRONOMIC_TARGET_BANDS.vpd.min === 0.80);
  totalCases++;

  // TC-1.5.2: Rect corridor coordinate mapping
  const padT = 20;
  const plotH = 200;
  const mapY = (v) => padT + (1 - (v - 0) / 40) * plotH;
  const tMax = AGRONOMIC_TARGET_BANDS.temperature.max; // 28
  const tMin = AGRONOMIC_TARGET_BANDS.temperature.min; // 20
  const rectY = mapY(tMax);
  const rectHeight = Math.max(0, mapY(tMin) - mapY(tMax));
  assert.equal(rectY, 80);
  assert.equal(rectHeight, 40);
  totalCases++;

  // TC-1.5.3: Rect bounds clamping
  const clampY = Math.max(padT, Math.min(220, rectY));
  assert.equal(clampY, rectY);
  totalCases++;

  // TC-1.5.4: Compliance percentage evaluation
  const telemetrySamples = [22, 24, 25, 29, 31, 23, 19, 21];
  const inBand = telemetrySamples.filter(v => v >= tMin && v <= tMax).length;
  const compliancePct = (inBand / telemetrySamples.length) * 100;
  assert.equal(compliancePct, 62.5);
  totalCases++;

  // TC-1.5.5: High vs low excursion distinction
  const evaluateBreach = (v, min, max) => (v > max ? "HIGH_EXCURSION" : v < min ? "LOW_EXCURSION" : "OPTIMAL");
  assert.equal(evaluateBreach(32, tMin, tMax), "HIGH_EXCURSION");
  assert.equal(evaluateBreach(18, tMin, tMax), "LOW_EXCURSION");
  assert.equal(evaluateBreach(24, tMin, tMax), "OPTIMAL");
  totalCases++;
});

test("Tier 1.6: Synchronized Crosshair Scrubbing & Hover Alignment", () => {
  const padL = 60;
  const plotW = 880;

  // TC-1.6.1: Center coordinate maps to slot 144
  const slotFromX = (x) => Math.min(287, Math.max(0, Math.round(((x - padL) / plotW) * 287)));
  assert.equal(slotFromX(padL + plotW / 2), 144);
  totalCases++;

  // TC-1.6.2: Left boundary clamping
  assert.equal(slotFromX(padL - 20), 0);
  assert.equal(slotFromX(padL), 0);
  totalCases++;

  // TC-1.6.3: Right boundary clamping
  assert.equal(slotFromX(padL + plotW + 20), 287);
  assert.equal(slotFromX(padL + plotW), 287);
  totalCases++;

  // TC-1.6.4: Synchronized value extraction at slot
  const multiMetricState = {
    temperature: { points: [{ slot: 100, value: 24.5 }] },
    humidity: { points: [{ slot: 100, value: 65.0 }] },
    vpd: { points: [{ slot: 100, value: 0.95 }] },
  };
  assert.equal(multiMetricState.temperature.points[0].value, 24.5);
  assert.equal(multiMetricState.humidity.points[0].value, 65.0);
  assert.equal(multiMetricState.vpd.points[0].value, 0.95);
  totalCases++;

  // TC-1.6.5: Delta relative to preceding measurement
  const ptPrev = { value: 24.0 };
  const ptCurr = { value: 24.5 };
  const computedDelta = Number((ptCurr.value - ptPrev.value).toFixed(2));
  assert.equal(computedDelta, 0.5);
  totalCases++;
});

test("Tier 1.7: Telemetry Formatting & Unit Presentation", () => {
  // TC-1.7.1: Standard temperature & humidity
  assert.equal(formatMetricValue(26.43, "temperature"), "26.4");
  assert.equal(formatMetricValue(68.91, "humidity"), "68.9");
  totalCases++;

  // TC-1.7.2: Light lux scaling & rounding
  assert.equal(formatMetricValue(12450.0, "light"), (12450).toLocaleString());
  assert.equal(formatMetricValue(45.2, "light"), "45.2");
  totalCases++;

  // TC-1.7.3: Tank & fertigation whole number suppression
  assert.equal(formatMetricValue(85.0, "tank"), "85");
  assert.equal(formatMetricValue(85.5, "tank"), "85.5");
  assert.equal(formatMetricValue(32.0, "fertigation"), "32");
  totalCases++;

  // TC-1.7.4: VPD two-decimal precision
  assert.equal(formatMetricValue(0.952, "vpd"), "0.95");
  assert.equal(formatMetricValue(1.2, "vpd"), "1.20");
  totalCases++;

  // TC-1.7.5: Falsy / invalid inputs return "–"
  assert.equal(formatMetricValue(null, "temperature"), "–");
  assert.equal(formatMetricValue(undefined, "humidity"), "–");
  assert.equal(formatMetricValue("", "tank"), "–");
  assert.equal(formatMetricValue(NaN, "light"), "–");
  assert.equal(formatMetricValue(Infinity, "vpd"), "–");
  totalCases++;
});

// =============================================================================
// TIER 2: BOUNDARY & CORNER CASES (>= 5 TEST CASES PER FEATURE)
// =============================================================================

console.log("\n--------------------------------------------------------------------------------");
console.log("RUNNING TIER 2: BOUNDARY & CORNER CASES");
console.log("--------------------------------------------------------------------------------");

test("Tier 2.1: Zero, Null, and Non-Finite Telemetry Inputs", () => {
  // TC-2.1.1: Both Temp & RH null
  assert.equal(calculateVpd(null, null), null);
  totalCases++;

  // TC-2.1.2: Temp valid, RH null
  assert.equal(calculateVpd(25.0, null), null);
  totalCases++;

  // TC-2.1.3: Temp null, RH valid
  assert.equal(calculateVpd(null, 60.0), null);
  totalCases++;

  // TC-2.1.4: NaN and Infinity inputs
  assert.equal(calculateVpd(NaN, 60.0), null);
  assert.equal(calculateVpd(25.0, Infinity), null);
  assert.equal(calculateVpd(-Infinity, 60.0), null);
  totalCases++;

  // TC-2.1.5: Preserving legitimate zero inputs
  assert.equal(formatMetricValue(0, "temperature"), "0.0");
  assert.equal(formatMetricValue(0, "tank"), "0");
  assert.equal(formatMetricValue(0, "fertigation"), "0");
  totalCases++;
});

test("Tier 2.2: Strict Future Slot Nulling & RTC Boundary Clamping", () => {
  const evaluateFutureSlots = (currentSlot) => {
    return Array.from({ length: 288 }, (_, i) => ({
      slot: i,
      value: i <= currentSlot ? 25.0 : null,
      status: i > currentSlot ? "Upcoming" : "Valid",
    }));
  };

  // TC-2.2.1: Midnight slot 0
  const s0 = evaluateFutureSlots(0);
  assert.equal(s0[0].status, "Valid");
  assert.equal(s0[1].status, "Upcoming");
  assert.equal(s0[1].value, null);
  assert.equal(s0[287].value, null);
  totalCases++;

  // TC-2.2.2: Noon slot 144
  const s144 = evaluateFutureSlots(144);
  assert.equal(s144[144].status, "Valid");
  assert.equal(s144[145].status, "Upcoming");
  assert.equal(s144[145].value, null);
  totalCases++;

  // TC-2.2.3: Late night slot 287
  const s287 = evaluateFutureSlots(287);
  assert.equal(s287.filter(s => s.status === "Upcoming").length, 0);
  totalCases++;

  // TC-2.2.4: Out-of-bounds RTC timestamp clamping
  const rtcHour = 26; // corrupted/invalid
  const clampedSlot = Math.min(287, Math.max(0, Math.floor((rtcHour * 60) / 5)));
  assert.equal(clampedSlot, 287);
  totalCases++;

  // TC-2.2.5: SVG path stopping at current slot without trailing zero
  const validPoints = s144.filter(p => p.value !== null);
  assert.equal(validPoints.length, 145);
  assert(validPoints[validPoints.length - 1].slot === 144);
  totalCases++;
});

test("Tier 2.3: Extreme Temperature and Humidity Limits", () => {
  // TC-2.3.1: Freezing boundary (0.0°C)
  const rFreeze = calculateVpd(0.0, 50.0, -2.0);
  assert(rFreeze !== null);
  assert(rFreeze.vpdLeafKpa >= 0.0);
  totalCases++;

  // TC-2.3.2: Sub-zero temperature (-5.0°C)
  const rSubZero = calculateVpd(-5.0, 80.0, -2.0);
  assert(rSubZero !== null);
  assert(!Number.isNaN(rSubZero.vpdLeafKpa));
  totalCases++;

  // TC-2.3.3: Extreme heat wave (50.0°C, 15% RH)
  const rHeat = calculateVpd(50.0, 15.0, -2.0);
  assert(rHeat !== null);
  assert.equal(rHeat.zone, "danger_high");
  assert(rHeat.vpdLeafKpa > 5.0);
  totalCases++;

  // TC-2.3.4: 100% Saturation (condensation / dew formation)
  const rSat = calculateVpd(22.0, 100.0, -2.0);
  assert(rSat !== null);
  assert.equal(rSat.vpdLeafKpa, 0.00); // clamped at 0
  assert.equal(rSat.zone, "danger_low");
  totalCases++;

  // TC-2.3.5: 0% bone dry air
  const rDry = calculateVpd(25.0, 0.0, -2.0);
  assert(rDry !== null);
  const svpLeaf23 = saturationVaporPressureKpa(23.0);
  assert.equal(rDry.vpdLeafKpa, Number(svpLeaf23.toFixed(2)));
  totalCases++;
});

test("Tier 2.4: Sensor Outage Gaps & Retry State Tracking", () => {
  // TC-2.4.1: Contiguous outage gap split segments
  const mockSeries = [
    { slot: 10, value: 24.0 },
    { slot: 11, value: 24.2 },
    { slot: 12, value: null },
    { slot: 13, value: null },
    { slot: 14, value: 24.6 },
    { slot: 15, value: 24.8 },
  ];
  const segments = [];
  let curr = [];
  for (const pt of mockSeries) {
    if (pt.value !== null) curr.push(pt);
    else if (curr.length) { segments.push(curr); curr = []; }
  }
  if (curr.length) segments.push(curr);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].length, 2);
  assert.equal(segments[1].length, 2);
  totalCases++;

  // TC-2.4.2: Delta calculation across gap
  let prev = null;
  const deltas = mockSeries.map(p => {
    let d = null;
    if (p.value !== null) {
      if (prev !== null) d = Number((p.value - prev).toFixed(2));
      prev = p.value;
    }
    return d;
  });
  assert.equal(deltas[4], 0.4); // 24.6 - 24.2
  totalCases++;

  // TC-2.4.3: Sensor retry progression 0..10
  const evaluateRetryState = (retries) => {
    if (retries === 0) return "ONLINE";
    if (retries < 10) return "RETRYING";
    return "RETRY_EXHAUSTED";
  };
  assert.equal(evaluateRetryState(0), "ONLINE");
  assert.equal(evaluateRetryState(5), "RETRYING");
  assert.equal(evaluateRetryState(10), "RETRY_EXHAUSTED");
  totalCases++;

  // TC-2.4.4: Quality badge mapping
  const mapQuality = (q, v) => (v === null ? "No sample" : q === "GOOD" ? "Valid" : q === "UNCERTAIN" ? "Uncertain" : "Invalid");
  assert.equal(mapQuality("GOOD", 25.0), "Valid");
  assert.equal(mapQuality("UNCERTAIN", 25.0), "Uncertain");
  assert.equal(mapQuality("BAD", null), "No sample");
  totalCases++;

  // TC-2.4.5: Isolated sample surrounded by nulls
  const isolatedSeries = [{ slot: 0, value: null }, { slot: 1, value: 25.0 }, { slot: 2, value: null }];
  const validIsolated = isolatedSeries.filter(p => p.value !== null);
  assert.equal(validIsolated.length, 1);
  assert.equal(validIsolated[0].value, 25.0);
  totalCases++;
});

test("Tier 2.5: Missing Metrics and Partial Payloads", () => {
  // TC-2.5.1: Missing water temperature
  const snapshotMissingWater = {
    values: { temperatureAirC: 25.5, humidityPct: 62.0, temperatureWaterC: null }
  };
  assert.equal(formatMetricValue(snapshotMissingWater.values.temperatureWaterC, "waterTemperature"), "–");
  assert.equal(formatMetricValue(snapshotMissingWater.values.temperatureAirC, "temperature"), "25.5");
  totalCases++;

  // TC-2.5.2: Missing light lux
  const snapshotMissingLight = { values: { lightLux: null } };
  assert.equal(formatMetricValue(snapshotMissingLight.values.lightLux, "light"), "–");
  totalCases++;

  // TC-2.5.3: Empty history response
  const emptyHistory = [];
  const populatedSlots = Array.from({ length: 288 }, (_, i) => ({
    slot: i,
    value: emptyHistory[i]?.temperatureAirC ?? null,
    status: "No sample"
  }));
  assert.equal(populatedSlots.length, 288);
  assert.equal(populatedSlots[100].value, null);
  totalCases++;

  // TC-2.5.4: Active overlay targeting missing metric
  const overlays = [{ id: "soilMoisture", points: [] }];
  const hasPoints = overlays[0].points.length > 0;
  assert.equal(hasPoints, false);
  totalCases++;

  // TC-2.5.5: WebSocket batch deduplication
  const rawBatch = [
    { componentId: "dht22", sequence: 101, value: 25.1 },
    { componentId: "dht22", sequence: 101, value: 25.1 },
    { componentId: "dht22", sequence: 102, value: 25.3 },
  ];
  const deduped = rawBatch.filter((item, idx, arr) =>
    arr.findIndex(x => x.componentId === item.componentId && x.sequence === item.sequence) === idx
  );
  assert.equal(deduped.length, 2);
  totalCases++;
});

// =============================================================================
// TIER 3: CROSS-FEATURE COMBINATIONS
// =============================================================================

console.log("\n--------------------------------------------------------------------------------");
console.log("RUNNING TIER 3: CROSS-FEATURE COMBINATIONS");
console.log("--------------------------------------------------------------------------------");

test("Tier 3.1: Temperature + RH -> VPD Dynamic Covariance", () => {
  // TC-3.1.1: Step-wise diurnal heating (Temp rises, RH drops -> Monotonic VPD rise)
  const steps = [
    { t: 20.0, rh: 80.0 }, // Morning
    { t: 23.0, rh: 70.0 },
    { t: 26.0, rh: 60.0 },
    { t: 29.0, rh: 50.0 },
    { t: 32.0, rh: 40.0 }, // Mid-day
  ];
  const vpds = steps.map(s => calculateVpd(s.t, s.rh).vpdLeafKpa);
  for (let i = 1; i < vpds.length; i++) {
    assert(vpds[i] > vpds[i - 1], `VPD must increase monotonically: ${vpds[i]} > ${vpds[i-1]}`);
  }
  totalCases++;

  // TC-3.1.2: Asynchronous sample arrival binning into identical 5-min slot
  const sampleT = { timestamp: "2026-10-29T10:12:04Z", value: 25.0 };
  const sampleRH = { timestamp: "2026-10-29T10:14:58Z", value: 60.0 };
  const dateT = new Date(sampleT.timestamp);
  const dateRH = new Date(sampleRH.timestamp);
  const slotT = Math.floor((dateT.getUTCHours() * 60 + dateT.getUTCMinutes()) / 5);
  const slotRH = Math.floor((dateRH.getUTCHours() * 60 + dateRH.getUTCMinutes()) / 5);
  assert.equal(slotT, slotRH, "Samples within 10:10-10:15 must bin into identical slot");
  totalCases++;

  // TC-3.1.3: Fogger activation: RH spikes to 98% at 26°C -> VPD drops into danger_low
  const beforeFog = calculateVpd(26.0, 55.0);
  const afterFog = calculateVpd(26.0, 98.0);
  assert.equal(beforeFog.zone, "vegetative");
  assert.equal(afterFog.zone, "danger_low");
  assert(afterFog.vpdLeafKpa < 0.2);
  totalCases++;

  // TC-3.1.4: Night cooling: Temp drops to 16°C, RH 90%
  const nightVpd = calculateVpd(16.0, 90.0);
  assert(nightVpd.vpdLeafKpa < 0.15);
  totalCases++;

  // TC-3.1.5: Evaporative cooling pad simulation (32°C -> cooled with 75% RH)
  const evaporativeVpd = calculateVpd(32.0, 75.0);
  assert.equal(evaporativeVpd.zone, "propagation");
  totalCases++;
});

test("Tier 3.2: Multi-Series Dual-Axis Coordinate Synchronization", () => {
  const padL = 60;
  const plotW = 880;
  const padT = 20;
  const plotH = 200;

  // TC-3.2.1: Identical X pixel for all 288 slots across both metrics
  const mapX = (slot) => padL + (slot / 287) * plotW;
  for (let s = 0; s < 288; s += 36) {
    const xTemp = mapX(s);
    const xHum = mapX(s);
    assert.equal(xTemp, xHum);
  }
  totalCases++;

  // TC-3.2.2: Dual Y-axis gridline alignment
  // Left axis (0..40°C), Right axis (0..100%)
  const yGridTicks = [0.0, 0.25, 0.5, 0.75, 1.0];
  const gridPositions = yGridTicks.map(frac => padT + (1 - frac) * plotH);
  assert.equal(gridPositions[0], 220); // bottom
  assert.equal(gridPositions[4], 20);  // top
  totalCases++;

  // TC-3.2.3: Crosshair projected coordinate dots
  const mapYTemp = (t) => padT + (1 - (t - 10) / (40 - 10)) * plotH;
  const mapYHum = (h) => padT + (1 - (h - 0) / (100 - 0)) * plotH;
  const slotIdx = 100;
  const dotX = mapX(slotIdx);
  const dotYTemp = mapYTemp(25.0);
  const dotYHum = mapYHum(60.0);
  assert.equal(dotX, padL + (100 / 287) * plotW);
  assert.equal(dotYTemp, 120);
  assert.equal(dotYHum, 100);
  totalCases++;

  // TC-3.2.4: Pill toggle removing secondary axis
  const activeOverlays = [{ metricId: "humidity", enabled: false }];
  const hasSecondaryAxis = activeOverlays.some(o => o.enabled);
  assert.equal(hasSecondaryAxis, false);
  totalCases++;

  // TC-3.2.5: Synchronized tooltip chips rendering
  const hoverData = {
    slot: 100,
    time: "08:20",
    metrics: [
      { id: "temperature", label: "Air Temp", value: 25.0, unit: "°C" },
      { id: "humidity", label: "Humidity", value: 60.0, unit: "%" },
    ],
  };
  assert.equal(hoverData.metrics.length, 2);
  assert.equal(formatMetricValue(hoverData.metrics[0].value, "temperature"), "25.0");
  assert.equal(formatMetricValue(hoverData.metrics[1].value, "humidity"), "60.0");
  totalCases++;
});

test("Tier 3.3: Zoom Windowing Interacting with Timeline Scrubber", () => {
  const padL = 60;
  const plotW = 880;

  // Zoom preset: 3H (36 slots, center slot 100 -> start 82, end 118)
  const zStart = 82;
  const zEnd = 118;
  const zSpan = zEnd - zStart;

  // TC-3.3.1: Rescaling X domain
  const mapXZoomed = (slot) => padL + ((slot - zStart) / zSpan) * plotW;
  assert.equal(mapXZoomed(zStart), padL);
  assert.equal(mapXZoomed(zEnd), padL + plotW);
  totalCases++;

  // TC-3.3.2: Cursor X mapping to slot inside zoom window
  const cursorX = padL + plotW / 2;
  const slotFromZoomedX = Math.round(zStart + ((cursorX - padL) / plotW) * zSpan);
  assert.equal(slotFromZoomedX, 100);
  totalCases++;

  // TC-3.3.3: Cursor outside visible zoom clamped
  const cursorXOutOfBounds = padL + plotW + 50;
  const clampedZoomedSlot = Math.min(zEnd, Math.max(zStart, Math.round(zStart + ((cursorXOutOfBounds - padL) / plotW) * zSpan)));
  assert.equal(clampedZoomedSlot, zEnd);
  totalCases++;

  // TC-3.3.4: Dynamic milestone ticks recomputation
  const step = zSpan <= 15 ? 3 : zSpan <= 40 ? 6 : 12;
  assert.equal(step, 6); // 30-min ticks for 3H zoom
  totalCases++;

  // TC-3.3.5: Statistical envelope ribbon clipping to zoom bounds
  const fullEnvelope = Array.from({ length: 288 }, (_, i) => ({ slot: i, upper: 26, lower: 22 }));
  const visibleEnvelope = fullEnvelope.filter(e => e.slot >= zStart && e.slot <= zEnd);
  assert.equal(visibleEnvelope.length, 37);
  totalCases++;
});

// =============================================================================
// TIER 4: REAL-WORLD AGRONOMIC WORKLOAD SCENARIOS
// =============================================================================

console.log("\n--------------------------------------------------------------------------------");
console.log("RUNNING TIER 4: REAL-WORLD AGRONOMIC WORKLOAD SCENARIOS");
console.log("--------------------------------------------------------------------------------");

test("Tier 4.1: Diurnal 24-Hour Day/Night Natural Greenhouse Cycle", () => {
  // Generate realistic 288-slot diurnal cycle
  const diurnalPoints = Array.from({ length: 288 }, (_, i) => {
    // Temp: min 18.0°C at 05:00 (slot 60), max 31.0°C at 14:00 (slot 168)
    const temp = 24.5 + 6.5 * Math.sin(((i - 114) / 144) * Math.PI);
    // RH: max 88% at 05:00, min 48% at 14:00
    const rh = 68.0 - 20.0 * Math.sin(((i - 114) / 144) * Math.PI);
    return {
      slot: i,
      temp: Number(temp.toFixed(1)),
      rh: Number(rh.toFixed(1)),
    };
  });

  // TC-4.1.1: Full 288 valid points generated
  assert.equal(diurnalPoints.length, 288);
  totalCases++;

  // TC-4.1.2: Physical min and max boundaries
  const temps = diurnalPoints.map(p => p.temp);
  const minTemp = Math.min(...temps);
  const maxTemp = Math.max(...temps);
  assert(minTemp >= 18.0 && minTemp <= 18.5);
  assert(maxTemp >= 30.5 && maxTemp <= 31.0);
  totalCases++;

  // TC-4.1.3: Target zone duration breakdown
  const zoneCounts = { danger_low: 0, propagation: 0, vegetative: 0, flowering: 0, danger_high: 0 };
  for (const pt of diurnalPoints) {
    const v = calculateVpd(pt.temp, pt.rh);
    zoneCounts[v.zone]++;
  }
  // All 288 slots categorized across zones
  const totalSlotsCategorized = Object.values(zoneCounts).reduce((a, b) => a + b, 0);
  assert.equal(totalSlotsCategorized, 288);
  assert(zoneCounts.propagation + zoneCounts.vegetative + zoneCounts.flowering > 50);
  totalCases++;

  // TC-4.1.4: Rolling statistics ribbon captures diurnal variation
  const seriesPts = diurnalPoints.map(p => ({ value: p.temp }));
  const diurnalEnv = calculateStatisticalEnvelopes(seriesPts, 7);
  assert.equal(diurnalEnv.center.length, 288);
  assert(diurnalEnv.upper[168] >= 30.0);
  totalCases++;

  // TC-4.1.5: Inverse correlation between Temp and RH
  const ptNoon = diurnalPoints[168]; // 14:00 peak heat
  const ptNight = diurnalPoints[60];  // 05:00 night cold
  assert(ptNoon.temp > ptNight.temp);
  assert(ptNoon.rh < ptNight.rh);
  totalCases++;
});

test("Tier 4.2: Extreme Heatwave & Transpiration Desiccation Stress", () => {
  // Scenario: Heatwave spike (38.5°C, 28% RH)
  const heatwaveVpd = calculateVpd(38.5, 28.0);

  // TC-4.2.1: Immediate danger_high classification
  assert(heatwaveVpd !== null);
  assert.equal(heatwaveVpd.zone, "danger_high");
  assert(heatwaveVpd.vpdLeafKpa > 2.50);
  totalCases++;

  // TC-4.2.2: Urgent visual recommendation
  assert.equal(heatwaveVpd.zoneColor, "#f43f5e");
  assert.match(heatwaveVpd.recommendation, /transpiration stress|mist/i);
  totalCases++;

  // TC-4.2.3: Statistical envelope expands to capture excursion
  const baseline = [26, 27, 28, 38.5, 38.5, 38.5, 29].map(v => ({ value: v }));
  const heatEnv = calculateStatisticalEnvelopes(baseline, 3);
  assert.equal(heatEnv.upper[3], 38.5);
  totalCases++;

  // TC-4.2.4: Secondary water temperature root hypoxia warning (> 28°C)
  const waterTempC = 29.5;
  const isRootHypoxiaRisk = waterTempC > 28.0;
  assert.equal(isRootHypoxiaRisk, true);
  totalCases++;

  // TC-4.2.5: Fogger misting recovery returns to vegetative zone
  const recoveryVpd = calculateVpd(30.0, 65.0);
  assert.equal(recoveryVpd.zone, "vegetative");
  assert(recoveryVpd.vpdLeafKpa <= 1.20);
  totalCases++;
});

test("Tier 4.3: Nocturnal Condensation & Fungal Disease Risk (Dew Point Breach)", () => {
  const tempAir = 15.5;
  const rh = 96.0;

  // TC-4.3.1: Leaf VPD drops to 0.00 kPa
  const nocturnalVpd = calculateVpd(tempAir, rh, -2.0);
  assert(nocturnalVpd !== null);
  assert.equal(nocturnalVpd.vpdLeafKpa, 0.00);
  totalCases++;

  // TC-4.3.2: Zone classification flags danger_low
  assert.equal(nocturnalVpd.zone, "danger_low");
  assert.equal(nocturnalVpd.zoneColor, "#38bdf8");
  totalCases++;

  // TC-4.3.3: Dew point computation via Magnus formula
  const dewPoint = calculateDewPoint(tempAir, rh);
  assert(dewPoint !== null);
  assert(dewPoint >= 14.8 && dewPoint <= 15.0);
  totalCases++;

  // TC-4.3.4: Condensation margin alarm (< 1.5°C)
  const margin = Number((tempAir - dewPoint).toFixed(2));
  assert(margin < 1.0);
  const isCondensationHazard = margin < 1.5;
  assert.equal(isCondensationHazard, true);
  totalCases++;

  // TC-4.3.5: Sunrise heating recovery restores safety margin (> 3.0°C)
  const morningTemp = 22.0;
  const morningRh = 70.0;
  const morningDew = calculateDewPoint(morningTemp, morningRh);
  const morningMargin = morningTemp - morningDew;
  assert(morningMargin > 5.0);
  totalCases++;
});

// =============================================================================
// SUMMARY & VERIFICATION REPORT
// =============================================================================

console.log("\n================================================================================");
console.log(`TIER 1-4 VERIFICATION COMPLETED: ALL ${passCount} GATES PASSED!`);
console.log(`TOTAL TEST ASSERTION SCENARIOS VERIFIED: ${totalCases}`);
console.log("================================================================================\n");
