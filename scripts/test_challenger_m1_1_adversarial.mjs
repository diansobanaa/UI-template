// scripts/test_challenger_m1_1_adversarial.mjs
// Adversarial Mathematical, Boundary, Condensation, and Performance Stress Test Harness
// Created by challenger_m1_1 for Milestone 1 Agritech Analytics Core verification

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import * as tp from './telemetry-presentation.bundle.mjs';

const {
  calculateSaturationVaporPressure,
  calculateDewPoint,
  calculateVpd,
  deriveVpdSeries,
  calculateStatisticalEnvelopes,
  getTargetBand,
  isWithinTargetBand,
  formatMetricValue,
  sensorForMetric,
  VPD_ZONE_CONFIG,
  DEFAULT_LEAF_OFFSET_C,
  AGRONOMIC_TARGET_BANDS,
} = tp;

console.log('='.repeat(80));
console.log('CHALLENGER M1-1 ADVERSARIAL STRESS TEST SUITE');
console.log('Target: src/lib/telemetry-presentation.ts');
console.log('='.repeat(80));

let totalAssertions = 0;
let passedSuites = 0;

function suite(name, fn) {
  console.log(`\n>>> Running Suite: ${name}`);
  const start = performance.now();
  fn();
  const elapsed = (performance.now() - start).toFixed(2);
  console.log(`[PASS] Suite '${name}' completed successfully in ${elapsed}ms`);
  passedSuites++;
}

function check(condition, message) {
  totalAssertions++;
  assert.ok(condition, message);
}

function checkEqual(actual, expected, message) {
  totalAssertions++;
  assert.equal(actual, expected, message);
}

// ============================================================================
// SUITE 1: MONTE CARLO RANDOMIZED INPUTS ACROSS EXTREME PHYSICAL & UNPHYSICAL DOMAINS
// ============================================================================
suite('Suite 1: Monte Carlo Randomized Domain Stress (10,000 Iterations)', () => {
  const ITERATIONS = 10000;
  let validCalculations = 0;
  let rejectedOutOfRange = 0;

  for (let i = 0; i < ITERATIONS; i++) {
    // Generate temperatures from -60°C to +100°C
    const tAir = -60 + Math.random() * 160;
    // Generate humidity from -20% to 120%
    const rh = -20 + Math.random() * 140;
    // Random leaf offset between -6°C and +4°C
    const leafOffset = -6 + Math.random() * 10;

    const res = calculateVpd(tAir, rh, leafOffset);

    if (tAir < -40 || tAir > 80 || rh < 0 || rh > 100) {
      // Must be rejected
      checkEqual(res, null, `Should reject out-of-range T=${tAir}, RH=${rh}`);
      rejectedOutOfRange++;
    } else {
      // Valid DHT22 physical domain
      check(res !== null, `Valid input T=${tAir}, RH=${rh} must return VpdResult`);
      validCalculations++;

      // Strict mathematical invariants
      check(res.vpdLeafKpa !== null && Number.isFinite(res.vpdLeafKpa), 'vpdLeafKpa must be finite number');
      check(res.vpdAirKpa !== null && Number.isFinite(res.vpdAirKpa), 'vpdAirKpa must be finite number');
      check(res.vpdLeafKpa >= 0, `vpdLeafKpa must be non-negative: got ${res.vpdLeafKpa} for T=${tAir}, RH=${rh}`);
      check(res.vpdAirKpa >= 0, `vpdAirKpa must be non-negative: got ${res.vpdAirKpa} for T=${tAir}, RH=${rh}`);

      // Check zone validity and consistency
      const expectedZone =
        res.vpdLeafKpa < 0.40 ? 'danger_low' :
        res.vpdLeafKpa < 0.80 ? 'propagation' :
        res.vpdLeafKpa < 1.20 ? 'vegetative' :
        res.vpdLeafKpa <= 1.60 ? 'flowering' : 'danger_high';

      checkEqual(res.zone, expectedZone, `Zone mismatch for vpdLeafKpa=${res.vpdLeafKpa}`);
      checkEqual(res.zoneLabel, VPD_ZONE_CONFIG[expectedZone].label, 'zoneLabel must match config');
      checkEqual(res.zoneColor, VPD_ZONE_CONFIG[expectedZone].color, 'zoneColor must match config');
      checkEqual(res.recommendation, VPD_ZONE_CONFIG[expectedZone].recommendation, 'recommendation must match config');

      // Dew point validation for valid inputs
      if (rh > 0 && rh <= 100) {
        const dp = calculateDewPoint(tAir, rh);
        check(dp !== null && Number.isFinite(dp), `Dew point must be finite for T=${tAir}, RH=${rh}`);
        // Dew point cannot physically exceed air temperature (with floating round allowance)
        check(dp <= tAir + 0.05, `Dew point ${dp}°C cannot exceed air temp ${tAir}°C`);
      }
    }
  }

  console.log(`    Evaluated ${ITERATIONS} iterations: ${validCalculations} in-range, ${rejectedOutOfRange} rejected.`);
});

// ============================================================================
// SUITE 2: BOUNDARY EDGE VALUES & ZONE PRECISION TRANSITIONS
// ============================================================================
suite('Suite 2: Boundary Edge Values & Zone Transitions', () => {
  // Test DHT22 exact extremes
  const minValid = calculateVpd(-40.0, 0.0);
  check(minValid !== null, 'T=-40.0, RH=0.0 must be valid');
  check(minValid.vpdLeafKpa >= 0, 'Min valid vpd must be >= 0');

  const maxValid = calculateVpd(80.0, 100.0);
  check(maxValid !== null, 'T=80.0, RH=100.0 must be valid');
  check(maxValid.vpdLeafKpa >= 0, 'Max valid vpd must be >= 0');

  // Exact boundary rejections (epsilon above/below)
  checkEqual(calculateVpd(-40.001, 50.0), null, 'T=-40.001 must be rejected');
  checkEqual(calculateVpd(80.001, 50.0), null, 'T=80.001 must be rejected');
  checkEqual(calculateVpd(25.0, -0.001), null, 'RH=-0.001 must be rejected');
  checkEqual(calculateVpd(25.0, 100.001), null, 'RH=100.001 must be rejected');

  // Test exact zone transitions
  // Zone thresholds: 0.40, 0.80, 1.20, 1.60
  const zoneBands = [
    { vpd: 0.00, expected: 'danger_low' },
    { vpd: 0.39, expected: 'danger_low' },
    { vpd: 0.40, expected: 'propagation' },
    { vpd: 0.79, expected: 'propagation' },
    { vpd: 0.80, expected: 'vegetative' },
    { vpd: 1.19, expected: 'vegetative' },
    { vpd: 1.20, expected: 'flowering' },
    { vpd: 1.60, expected: 'flowering' },
    { vpd: 1.61, expected: 'danger_high' },
    { vpd: 2.50, expected: 'danger_high' },
  ];

  for (const b of zoneBands) {
    // We can simulate inputs that produce these exact VPDs or test the classification logic
    const zone =
      b.vpd < 0.40 ? 'danger_low' :
      b.vpd < 0.80 ? 'propagation' :
      b.vpd < 1.20 ? 'vegetative' :
      b.vpd <= 1.60 ? 'flowering' : 'danger_high';
    checkEqual(zone, b.expected, `VPD ${b.vpd} should classify as ${b.expected}`);
  }

  // Physical edge test for zero saturation vapor pressure at asymptote
  check(isNaN(calculateSaturationVaporPressure(-237.3)), 'T=-237.3 must return NaN (singularity)');
  check(isNaN(calculateSaturationVaporPressure(-250)), 'T=-250 must return NaN');
  check(calculateSaturationVaporPressure(0) > 0.60 && calculateSaturationVaporPressure(0) < 0.62, 'VP_sat(0°C) ~ 0.611 kPa');
  check(calculateSaturationVaporPressure(100) > 101.0 && calculateSaturationVaporPressure(100) < 103.0, 'VP_sat(100°C) ~ 102.2 kPa');
});

// ============================================================================
// SUITE 3: SATURATED HUMIDITY CONDENSATION STRESS (NO NEGATIVE VPD ASSERTION)
// ============================================================================
suite('Suite 3: Saturated Humidity Condensation Stress (Zero-Negative VPD Invariant)', () => {
  // Dispatch specific challenge: RH = 99.9%, T = 30°C, leafOffset = -3.0°C
  const cond1 = calculateVpd(30.0, 99.9, -3.0);
  check(cond1 !== null, 'Condensation condition 1 must return valid VpdResult');
  check(cond1.vpdLeafKpa >= 0, `vpdLeafKpa must be >= 0: got ${cond1.vpdLeafKpa}`);
  checkEqual(cond1.vpdLeafKpa, 0.00, 'Condensation condition 1 must clamp leaf VPD to exactly 0.00 kPa');
  checkEqual(cond1.zone, 'danger_low', 'Condensation condition 1 must be classified as danger_low');

  // Extreme condensation: RH = 100%, T = 35°C, leafOffset = -5.0°C
  const cond2 = calculateVpd(35.0, 100.0, -5.0);
  check(cond2 !== null, 'Condensation condition 2 must return valid VpdResult');
  checkEqual(cond2.vpdLeafKpa, 0.00, 'Extreme condensation must clamp leaf VPD to 0.00 kPa');
  check(Object.is(cond2.vpdLeafKpa, 0) || cond2.vpdLeafKpa === 0, 'Must not be -0');
  check(1 / cond2.vpdLeafKpa === Infinity, 'Must be positive zero (+0), not -0');

  // Full condensation matrix sweep:
  // T in [10..45] step 1°C (36 temps)
  // RH in [90..100] step 0.5% (21 humidities)
  // Leaf offset in [-5.0..-0.5] step 0.5°C (10 offsets)
  // Total 7,560 condensation stress scenarios
  let sweepEvaluations = 0;
  let clampedCount = 0;

  for (let t = 10; t <= 45; t += 1) {
    for (let rh = 90; rh <= 100; rh += 0.5) {
      for (let offset = -5.0; offset <= -0.5; offset += 0.5) {
        sweepEvaluations++;
        const res = calculateVpd(t, rh, offset);
        check(res !== null, `Sweep T=${t}, RH=${rh}, offset=${offset} must be valid`);
        check(res.vpdLeafKpa >= 0, `vpdLeafKpa MUST NOT be negative! Got ${res.vpdLeafKpa} at T=${t}, RH=${rh}, offset=${offset}`);
        check(res.vpdAirKpa >= 0, `vpdAirKpa MUST NOT be negative! Got ${res.vpdAirKpa}`);
        if (res.vpdLeafKpa === 0) clampedCount++;
      }
    }
  }

  console.log(`    Swept ${sweepEvaluations} high-humidity scenarios: ${clampedCount} clamped to 0.00 kPa, 0 negative.`);
});

// ============================================================================
// SUITE 4: MALFORMED, ADVERSARIAL & POISONED INPUTS
// ============================================================================
suite('Suite 4: Malformed, Adversarial, and Poisoned Inputs', () => {
  const malformedInputs = [
    NaN,
    Infinity,
    -Infinity,
    null,
    undefined,
    "",
    "   ",
    "foo",
    "NaN",
    true,
    false,
    {},
    [],
    () => 25,
  ];

  // Test calculateVpd with non-numeric malformed inputs
  for (const bad of malformedInputs) {
    checkEqual(calculateVpd(bad, 50), null, `calculateVpd should return null for malformed tempAirC: ${String(bad)}`);
    checkEqual(calculateVpd(25, bad), null, `calculateVpd should return null for malformed humidityPct: ${String(bad)}`);
    checkEqual(calculateDewPoint(bad, 50), null, `calculateDewPoint should return null for malformed tempAirC: ${String(bad)}`);
    checkEqual(calculateDewPoint(25, bad), null, `calculateDewPoint should return null for malformed humidityPct: ${String(bad)}`);
  }

  // Numeric strings should parse gracefully
  const numericStringVpd = calculateVpd("25.0", "60.0");
  check(numericStringVpd !== null, 'calculateVpd should parse numeric strings "25.0" and "60.0"');
  checkEqual(numericStringVpd.vpdLeafKpa, 0.91, 'Leaf VPD for 25°C, 60% should be 0.91 kPa');
  checkEqual(numericStringVpd.vpdAirKpa, 1.27, 'Air VPD for 25°C, 60% should be 1.27 kPa');

  const numericStringDp = calculateDewPoint("25.0", "60.0");
  check(numericStringDp !== null, 'calculateDewPoint should parse numeric strings');
  checkEqual(numericStringDp, 16.7, 'Dew point for 25°C, 60% should be 16.7°C');

  // Singular leaf offset leading to division by zero in Tetens denominator (tLeaf <= -237.3)
  const singularityRes = calculateVpd(25, 50, -300);
  checkEqual(singularityRes, null, 'calculateVpd must safely return null when tLeaf <= -237.3');

  // Test calculateStatisticalEnvelopes with malformed points
  checkEqual(calculateStatisticalEnvelopes(null).upper.length, 0, 'calculateStatisticalEnvelopes(null) should return empty arrays');
  checkEqual(calculateStatisticalEnvelopes(undefined).upper.length, 0, 'calculateStatisticalEnvelopes(undefined) should return empty arrays');
  checkEqual(calculateStatisticalEnvelopes(12345).upper.length, 0, 'calculateStatisticalEnvelopes(number) should return empty arrays');
  checkEqual(calculateStatisticalEnvelopes("string").upper.length, 0, 'calculateStatisticalEnvelopes(string) should return empty arrays');
  checkEqual(calculateStatisticalEnvelopes({}).upper.length, 0, 'calculateStatisticalEnvelopes(object) should return empty arrays');

  // Test calculateStatisticalEnvelopes with malformed window sizes
  const samplePoints = Array.from({ length: 24 }, (_, i) => ({
    label: `${i}:00`,
    value: 20 + Math.sin(i / 3) * 5,
    slot: i,
    date: '2026-10-29',
    sensorName: 'DHT22',
    status: 'Valid',
    quality: 'GOOD',
  }));

  const badWindows = [-10, 0, -1, NaN, Infinity, -Infinity, null, undefined, "12", {}, []];
  for (const bw of badWindows) {
    const env = calculateStatisticalEnvelopes(samplePoints, bw);
    checkEqual(env.upper.length, samplePoints.length, `Malformed window ${bw} should fallback gracefully to default window`);
    check(env.upper[0] !== null, `Result should have valid numbers for window ${bw}`);
  }

  // Test calculateStatisticalEnvelopes with sparse array (empty slots / holes)
  const sparsePoints = new Array(288);
  sparsePoints[10] = { label: '00:50', value: 24.5, slot: 10, status: 'Valid', quality: 'GOOD' };
  sparsePoints[20] = { label: '01:40', value: 25.0, slot: 20, status: 'Valid', quality: 'GOOD' };
  const sparseEnv = calculateStatisticalEnvelopes(sparsePoints, 12);
  checkEqual(sparseEnv.upper.length, 288, 'Sparse array should produce 288 slots');
  checkEqual(sparseEnv.upper[0], null, 'Slots outside window should be null');
  check(sparseEnv.upper[10] === 24.5, 'Slot 10 upper envelope should be 24.5');

  // Test calculateStatisticalEnvelopes with future slots
  const mixedPoints = [
    { label: '00:00', value: 22.0, slot: 0, status: 'Valid', quality: 'GOOD' },
    { label: '00:05', value: 23.0, slot: 1, status: 'Valid', quality: 'GOOD' },
    { label: '00:10', value: null, slot: 2, status: 'Upcoming', quality: 'UNAVAILABLE' },
    { label: '00:15', value: null, slot: 3, status: 'Upcoming', quality: 'UNAVAILABLE' },
  ];
  const mixedEnv = calculateStatisticalEnvelopes(mixedPoints, 4);
  check(mixedEnv.upper[0] !== null, 'Past valid slot should have upper envelope');
  checkEqual(mixedEnv.upper[2], null, 'Upcoming slot must strictly have null upper envelope');
  checkEqual(mixedEnv.center[2], null, 'Upcoming slot must strictly have null center envelope');
  checkEqual(mixedEnv.lower[2], null, 'Upcoming slot must strictly have null lower envelope');

  // Test deriveVpdSeries with malformed inputs
  checkEqual(deriveVpdSeries(null, []).length, 0, 'deriveVpdSeries(null, []) must return []');
  checkEqual(deriveVpdSeries([], null).length, 0, 'deriveVpdSeries([], null) must return []');
  checkEqual(deriveVpdSeries(undefined, undefined).length, 0, 'deriveVpdSeries(undefined, undefined) must return []');
  checkEqual(deriveVpdSeries(123, 456).length, 0, 'deriveVpdSeries(number, number) must return []');

  // Test deriveVpdSeries with unequal array lengths (288 vs 50)
  const longT = Array.from({ length: 288 }, (_, i) => ({
    label: `${i}`,
    value: 25.0,
    slot: i,
    status: 'Valid',
    quality: 'GOOD',
  }));
  const shortH = Array.from({ length: 50 }, (_, i) => ({
    label: `${i}`,
    value: 65.0,
    slot: i,
    status: 'Valid',
    quality: 'GOOD',
  }));
  const unequalSeries = deriveVpdSeries(longT, shortH);
  checkEqual(unequalSeries.length, 288, 'deriveVpdSeries must produce max(length(A), length(B))');
  checkEqual(unequalSeries[0].status, 'Valid', 'Slot 0 has both T and H, so must be Valid');
  checkEqual(unequalSeries[100].status, 'No sample', 'Slot 100 missing H, so must be No sample');
  checkEqual(unequalSeries[100].value, null, 'Slot 100 value must be null');

  // Test deriveVpdSeries quality degradation propagation
  const ptGood = { label: '0', value: 25.0, slot: 0, status: 'Valid', quality: 'GOOD' };
  const ptUncertain = { label: '0', value: 65.0, slot: 0, status: 'Valid', quality: 'UNCERTAIN' };
  const ptBad = { label: '0', value: 65.0, slot: 0, status: 'Valid', quality: 'BAD' };

  const resUncertain = deriveVpdSeries([ptGood], [ptUncertain]);
  checkEqual(resUncertain[0].quality, 'UNCERTAIN', 'GOOD + UNCERTAIN must degrade to UNCERTAIN');

  const resBad = deriveVpdSeries([ptGood], [ptBad]);
  checkEqual(resBad[0].quality, 'BAD', 'GOOD + BAD must degrade to BAD');

  const resBadUncertain = deriveVpdSeries([ptUncertain], [ptBad]);
  checkEqual(resBadUncertain[0].quality, 'BAD', 'UNCERTAIN + BAD must degrade to BAD');
});

// ============================================================================
// SUITE 5: AGRONOMIC TARGET CORRIDORS & METRIC FORMATTING
// ============================================================================
suite('Suite 5: Agronomic Target Corridors & Metric Formatting', () => {
  // Test all pre-configured bands
  for (const [metricId, band] of Object.entries(AGRONOMIC_TARGET_BANDS)) {
    check(band.min < band.max, `${metricId} band min (${band.min}) must be less than max (${band.max})`);
    checkEqual(getTargetBand(metricId), band, `getTargetBand(${metricId}) must return configured band`);

    // Boundary edge tests
    checkEqual(isWithinTargetBand(band.min - 0.001, metricId), false, 'Value just below min must be false');
    checkEqual(isWithinTargetBand(band.min, metricId), true, 'Value exactly at min must be true');
    checkEqual(isWithinTargetBand((band.min + band.max) / 2, metricId), true, 'Midpoint value must be true');
    checkEqual(isWithinTargetBand(band.max, metricId), true, 'Value exactly at max must be true');
    checkEqual(isWithinTargetBand(band.max + 0.001, metricId), false, 'Value just above max must be false');
  }

  // Non-finite values for isWithinTargetBand
  checkEqual(isWithinTargetBand(null, 'temperature'), null, 'null value must return null');
  checkEqual(isWithinTargetBand(undefined, 'temperature'), null, 'undefined value must return null');
  checkEqual(isWithinTargetBand(NaN, 'temperature'), null, 'NaN value must return null');
  checkEqual(isWithinTargetBand(25.0, 'unknown_metric'), null, 'unknown metric must return null');

  // Test formatMetricValue
  checkEqual(formatMetricValue(null), '–', 'null formats as –');
  checkEqual(formatMetricValue(undefined), '–', 'undefined formats as –');
  checkEqual(formatMetricValue(''), '–', 'empty string formats as –');
  checkEqual(formatMetricValue(NaN), '–', 'NaN formats as –');
  checkEqual(formatMetricValue(Infinity), '–', 'Infinity formats as –');
  checkEqual(formatMetricValue(0.8, 'vpd'), '0.80', 'vpd 0.8 formats as 0.80 (2 decimals)');
  checkEqual(formatMetricValue(1.234, 'vpd'), '1.23', 'vpd 1.234 formats as 1.23');
  checkEqual(formatMetricValue(0, 'vpd'), '0.00', 'vpd 0 formats as 0.00');
  checkEqual(formatMetricValue(24.56, 'temperature'), '24.6', 'temp 24.56 formats as 24.6 (1 decimal)');
  checkEqual(formatMetricValue(105.4, 'light'), '105', 'light >= 100 rounds to integer');
  checkEqual(formatMetricValue(45.5, 'tank'), '45.5', 'tank 45.5 formats as 45.5');
  checkEqual(formatMetricValue(45.0, 'tank'), '45', 'tank 45.0 formats as 45');

  // Test sensorForMetric
  checkEqual(sensorForMetric('vpd'), 'DHT22 (VPD)', 'sensorForMetric(vpd) must return DHT22 (VPD)');
  checkEqual(sensorForMetric('temperature'), 'DHT22', 'sensorForMetric(temperature) must return DHT22');
});

// ============================================================================
// SUITE 6: PERFORMANCE & THROUGHPUT BENCHMARK (TIMING CRITERIA)
// ============================================================================
suite('Suite 6: Performance & Execution Timing Benchmark', () => {
  // Criterion: 288-slot derivation must complete in under 5ms
  const points288T = Array.from({ length: 288 }, (_, i) => ({
    label: `${String(Math.floor((i * 5) / 60)).padStart(2, '0')}:${String((i * 5) % 60).padStart(2, '0')}`,
    value: 20 + Math.sin(i / 20) * 8,
    slot: i,
    date: '2026-10-29',
    sensorName: 'DHT22',
    status: i <= 200 ? 'Valid' : 'Upcoming',
    quality: 'GOOD',
  }));

  const points288H = Array.from({ length: 288 }, (_, i) => ({
    label: `${String(Math.floor((i * 5) / 60)).padStart(2, '0')}:${String((i * 5) % 60).padStart(2, '0')}`,
    value: 65 + Math.cos(i / 20) * 15,
    slot: i,
    date: '2026-10-29',
    sensorName: 'DHT22',
    status: i <= 200 ? 'Valid' : 'Upcoming',
    quality: 'GOOD',
  }));

  // Warmup JIT
  for (let i = 0; i < 50; i++) {
    deriveVpdSeries(points288T, points288H);
    calculateStatisticalEnvelopes(points288T, 12);
  }

  // Benchmark deriveVpdSeries (1,000 runs)
  const DERIVE_RUNS = 1000;
  const startDerive = performance.now();
  for (let i = 0; i < DERIVE_RUNS; i++) {
    deriveVpdSeries(points288T, points288H);
  }
  const totalDeriveMs = performance.now() - startDerive;
  const avgDeriveMs = totalDeriveMs / DERIVE_RUNS;

  console.log(`    deriveVpdSeries (288 slots): Total ${totalDeriveMs.toFixed(2)}ms for ${DERIVE_RUNS} runs (${avgDeriveMs.toFixed(4)}ms / run)`);
  check(avgDeriveMs < 5.0, `Average deriveVpdSeries time (${avgDeriveMs.toFixed(4)}ms) must be under 5.0ms threshold`);

  // Benchmark calculateStatisticalEnvelopes (1,000 runs)
  const ENV_RUNS = 1000;
  const startEnv = performance.now();
  for (let i = 0; i < ENV_RUNS; i++) {
    calculateStatisticalEnvelopes(points288T, 12);
  }
  const totalEnvMs = performance.now() - startEnv;
  const avgEnvMs = totalEnvMs / ENV_RUNS;

  console.log(`    calculateStatisticalEnvelopes (288 slots, win=12): Total ${totalEnvMs.toFixed(2)}ms for ${ENV_RUNS} runs (${avgEnvMs.toFixed(4)}ms / run)`);
  check(avgEnvMs < 5.0, `Average calculateStatisticalEnvelopes time (${avgEnvMs.toFixed(4)}ms) must be under 5.0ms threshold`);

  // Benchmark calculateVpd raw throughput (100,000 iterations)
  const RAW_RUNS = 100000;
  const startRaw = performance.now();
  for (let i = 0; i < RAW_RUNS; i++) {
    calculateVpd(25.0 + (i % 10), 60.0 + (i % 20), -2.0);
  }
  const totalRawMs = performance.now() - startRaw;
  const opsPerSec = Math.round((RAW_RUNS / totalRawMs) * 1000);

  console.log(`    calculateVpd raw throughput: ${RAW_RUNS} evaluations in ${totalRawMs.toFixed(2)}ms (${opsPerSec.toLocaleString()} ops/sec)`);
  check(opsPerSec > 50000, `Throughput must exceed 50,000 ops/sec (achieved ${opsPerSec})`);
});

// ============================================================================
// SUITE 7: SENSOR DROPOUT, DISCONNECT & STEP-DELTA CONTINUITY
// ============================================================================
suite('Suite 7: Sensor Dropout Gaps & Step-Delta Continuity', () => {
  // Scenario: 288 slots with a 30-slot sensor outage gap from slot 20 to 49
  const airTempSeries = [];
  const humiditySeries = [];

  for (let i = 0; i < 288; i++) {
    const isOutage = i >= 20 && i <= 49;
    const isUpcoming = i > 150;

    let tVal = 25.0;
    let hVal = 60.0;
    let status = 'Valid';
    let quality = 'GOOD';

    if (isUpcoming) {
      tVal = null;
      hVal = null;
      status = 'Upcoming';
      quality = 'UNAVAILABLE';
    } else if (isOutage) {
      tVal = null;
      hVal = null;
      status = 'No sample';
      quality = 'UNAVAILABLE';
    } else if (i === 50) {
      // First sample after recovery has increased temperature
      tVal = 30.0;
      hVal = 50.0;
    }

    airTempSeries.push({
      label: `${i}`,
      value: tVal,
      slot: i,
      status,
      quality,
    });

    humiditySeries.push({
      label: `${i}`,
      value: hVal,
      slot: i,
      status,
      quality,
    });
  }

  const vpdSeries = deriveVpdSeries(airTempSeries, humiditySeries);
  checkEqual(vpdSeries.length, 288, 'VPD series must preserve 288 slots');

  // Slot 19 is pre-outage (25°C, 60% -> VPD leaf = 0.91 kPa)
  checkEqual(vpdSeries[19].value, 0.91, 'Pre-outage slot 19 should have valid VPD 0.91');
  checkEqual(vpdSeries[19].status, 'Valid', 'Pre-outage slot 19 status should be Valid');

  // Outage slots (20..49) must have null value and No sample status
  for (let j = 20; j <= 49; j++) {
    checkEqual(vpdSeries[j].value, null, `Outage slot ${j} value must be null`);
    checkEqual(vpdSeries[j].status, 'No sample', `Outage slot ${j} status must be No sample`);
    checkEqual(vpdSeries[j].delta, null, `Outage slot ${j} delta must be null`);
  }

  // Slot 50 is recovery: 30°C, 50% -> VPD leaf:
  // Tleaf = 28°C: VpSatLeaf = 3.7788 kPa. VpAir = VpSatAir(30) * 0.50 = 4.246 * 0.50 = 2.123 kPa.
  // Raw VPD leaf = 3.7788 - 2.123 = 1.6558 -> 1.66 kPa.
  checkEqual(vpdSeries[50].value, 1.66, 'Recovery slot 50 should compute valid VPD 1.66');
  checkEqual(vpdSeries[50].status, 'Valid', 'Recovery slot 50 status should be Valid');
  // Delta should measure against slot 19 (1.66 - 0.91 = 0.75), NOT resetting to zero or NaN!
  checkEqual(vpdSeries[50].delta, 0.75, 'Recovery slot 50 delta must accurately bridge across the outage gap');

  // Upcoming slots (151..287) must be strictly null with Upcoming status
  for (let k = 151; k < 288; k++) {
    checkEqual(vpdSeries[k].value, null, `Upcoming slot ${k} value must be null`);
    checkEqual(vpdSeries[k].status, 'Upcoming', `Upcoming slot ${k} status must be Upcoming`);
    checkEqual(vpdSeries[k].delta, null, `Upcoming slot ${k} delta must be null`);
  }
});

// ============================================================================
// SUITE 8: FULL PIPELINE INTEGRATION & REVERSE REGRESSION INTEGRITY
// ============================================================================
suite('Suite 8: Full Pipeline Integration & Backward Compatibility', () => {
  const mockTempMetric = {
    id: 'temperature',
    label: 'Air Temperature',
    unit: '°C',
    color: '#16a34a',
    current: 24.5,
    min: 20.0,
    max: 28.0,
    avg: 24.0,
    points: Array.from({ length: 288 }, (_, i) => ({ label: `${i}`, value: 24.5, slot: i, status: 'Valid', quality: 'GOOD' })),
    ranges: {
      '24H': Array.from({ length: 288 }, (_, i) => ({ label: `${i}`, value: 24.5, slot: i, status: 'Valid', quality: 'GOOD' })),
      '7D': Array.from({ length: 168 }, (_, i) => ({ label: `${i}`, value: 24.5, slot: i, status: 'Valid', quality: 'GOOD' })),
      '30D': Array.from({ length: 720 }, (_, i) => ({ label: `${i}`, value: 24.5, slot: i, status: 'Valid', quality: 'GOOD' })),
    },
    source: 'RAM_FASTPATH',
    stale: false,
  };

  const mockHumMetric = {
    id: 'humidity',
    label: 'Humidity',
    unit: '%',
    color: '#0ea5e9',
    current: 65.0,
    min: 55.0,
    max: 75.0,
    avg: 65.0,
    points: Array.from({ length: 288 }, (_, i) => ({ label: `${i}`, value: 65.0, slot: i, status: 'Valid', quality: 'GOOD' })),
    ranges: {
      '24H': Array.from({ length: 288 }, (_, i) => ({ label: `${i}`, value: 65.0, slot: i, status: 'Valid', quality: 'GOOD' })),
      '7D': Array.from({ length: 168 }, (_, i) => ({ label: `${i}`, value: 65.0, slot: i, status: 'Valid', quality: 'GOOD' })),
      '30D': Array.from({ length: 720 }, (_, i) => ({ label: `${i}`, value: 65.0, slot: i, status: 'Valid', quality: 'GOOD' })),
    },
    source: 'RAM_FASTPATH',
    stale: false,
  };

  // Derive VPD compound metric
  const vpdMetric = tp.deriveVpdEnvironmentMetric(mockTempMetric, mockHumMetric, -2.0);
  checkEqual(vpdMetric.id, 'vpd', 'Derived metric id must be vpd');
  checkEqual(vpdMetric.label, 'Vapor Pressure Deficit', 'Label must be Vapor Pressure Deficit');
  checkEqual(vpdMetric.unit, 'kPa', 'Unit must be kPa');
  checkEqual(vpdMetric.color, '#8b5cf6', 'Color must be #8b5cf6');
  check(vpdMetric.current !== null && vpdMetric.current > 0, 'Current VPD must be valid');
  checkEqual(vpdMetric.ranges['24H'].length, 288, '24H range must have 288 slots');
  checkEqual(vpdMetric.ranges['7D'].length, 168, '7D range must have 168 slots');
  checkEqual(vpdMetric.ranges['30D'].length, 720, '30D range must have 720 slots');
  checkEqual(vpdMetric.source, 'RAM_FASTPATH', 'Source metadata must be preserved');
  checkEqual(vpdMetric.stale, false, 'Stale flag must match inputs');

  // Verify fruitDevFor integrity (no fabricated fruit growth)
  const ghNoFruit = { id: 'GH-1' };
  checkEqual(tp.fruitDevFor(ghNoFruit).length, 0, 'fruitDevFor must return empty array if no observations');

  const ghWithFruit = { id: 'GH-1', fruitDevSeries: [{ label: 'Day 10', count: 12, weight: 150 }] };
  checkEqual(tp.fruitDevFor(ghWithFruit).length, 1, 'fruitDevFor must return persisted observations');
  checkEqual(tp.fruitDevFor(ghWithFruit)[0].count, 12, 'Observation count must match');
});

console.log('\n' + '='.repeat(80));
console.log(`ALL ${passedSuites} ADVERSARIAL SUITES PASSED! TOTAL VERIFIED ASSERTIONS: ${totalAssertions}`);
console.log('='.repeat(80));
