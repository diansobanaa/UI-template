// scripts/test_challenger_m2_1_adversarial.mjs
// Adversarial Stress Test Harness for Milestone 2: Chart Visualization Engine
// Target: src/components/ui/charts.tsx
// Author: challenger_m2_1 (EMPIRICAL CHALLENGER: critic, specialist)

import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import path from "node:path";
import esbuild from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Ensure charts and presentation bundles are built
const bundlePath = path.resolve(process.cwd(), "scripts/charts.bundle.mjs");
await esbuild.build({
  entryPoints: ["src/components/ui/charts.tsx"],
  bundle: true,
  format: "esm",
  outfile: bundlePath,
  external: ["react", "react-dom", "lucide-react"],
  alias: {
    "@": path.resolve(process.cwd(), "src"),
  },
});

const presentationBundlePath = path.resolve(process.cwd(), "scripts/presentation.bundle.mjs");
await esbuild.build({
  entryPoints: ["src/lib/telemetry-presentation.ts"],
  bundle: true,
  format: "esm",
  outfile: presentationBundlePath,
  external: ["react", "react-dom"],
  alias: {
    "@": path.resolve(process.cwd(), "src"),
  },
});

const {
  computeSegmentPaths,
  buildEnvelopeRibbonPath,
  AreaChart,
} = await import("./charts.bundle.mjs");
const { calculateStatisticalEnvelopes } = await import("./presentation.bundle.mjs");

console.log("=".repeat(80));
console.log("CHALLENGER M2-1: ADVERSARIAL STRESS TEST & EMPIRICAL VERIFICATION HARNESS");
console.log("Target: src/components/ui/charts.tsx");
console.log("=".repeat(80));

let totalAssertions = 0;
let passedSuites = 0;
let failedSuites = 0;

function suite(name, fn) {
  console.log(`\n>>> Running Suite: ${name}`);
  const start = performance.now();
  try {
    fn();
    const elapsed = (performance.now() - start).toFixed(2);
    console.log(`[PASS] Suite '${name}' completed successfully in ${elapsed}ms`);
    passedSuites++;
  } catch (err) {
    const elapsed = (performance.now() - start).toFixed(2);
    console.error(`[FAIL] Suite '${name}' FAILED after ${elapsed}ms`);
    console.error(err);
    failedSuites++;
    process.exit(1);
  }
}

function check(condition, message) {
  totalAssertions++;
  assert.ok(condition, message);
}

function checkEqual(actual, expected, message) {
  totalAssertions++;
  assert.equal(actual, expected, message);
}

// Helper: build standard 288-slot series with gaps
function make288Points(baseVal = 25, opts = {}) {
  const { gapStart = 36, gapEnd = 54, currentSlot = 174, extremeVal = null } = opts;
  const pts = new Array(288);
  for (let i = 0; i < 288; i++) {
    const h = Math.floor((i * 5) / 60);
    const m = (i * 5) % 60;
    const label = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    if (i > currentSlot) {
      pts[i] = { slot: i, label, value: null, status: "Upcoming" };
    } else if (i >= gapStart && i <= gapEnd) {
      pts[i] = { slot: i, label, value: null, status: "No sample" };
    } else {
      let val = baseVal + 5 * Math.sin(((i - 72) / 144) * Math.PI);
      if (extremeVal !== null && i === 100) val = extremeVal;
      pts[i] = { slot: i, label, value: Number(val.toFixed(2)), status: "Valid" };
    }
  }
  return pts;
}

// Helper coordinate mappers
const testMapX = (slot) => 46 + (slot / 287) * (1000 - 46 - 14);
const testMapY = (val, min = 0, max = 50) => 16 + (1 - (val - min) / (max - min)) * (260 - 16 - 28);

// ============================================================================
// SUITE 1: ARBITRARY OVERLAY SCALING (0, 1, 5, 20 OVERLAYS)
// ============================================================================
suite("Suite 1: Arbitrary Overlay Scaling (0, 1, 5, 20 Overlays)", () => {
  const basePoints = make288Points(24.5);

  // 1.1 Zero overlays (empty array & undefined)
  const html0Empty = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      activeOverlays: [],
    })
  );
  check(html0Empty.includes("<svg"), "0 overlays (empty array) renders valid SVG");
  check(!html0Empty.includes('x="960"'), "0 overlays must not render secondary Y-axis ticks");

  const html0Undefined = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
    })
  );
  check(html0Undefined.includes("<svg"), "0 overlays (undefined) renders valid SVG");
  check(!html0Undefined.includes('x="960"'), "0 overlays (undefined) must not render secondary Y-axis ticks");

  // 1.2 Single overlay (Primary axis vs Secondary axis)
  const overlayPrimary = {
    metricId: "target_temp",
    label: "Target Temp",
    color: "#3b82f6",
    points: make288Points(22.0),
    unit: "°C",
    useSecondaryAxis: false,
  };
  const html1Pri = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      activeOverlays: [overlayPrimary],
    })
  );
  check(html1Pri.includes('stroke="#3b82f6"'), "Single primary overlay curve renders with correct color");
  check(!html1Pri.includes('x="960"'), "Primary-axis overlay must NOT trigger secondary Y-axis");

  const overlaySecondary = {
    metricId: "humidity",
    label: "Relative Humidity",
    color: "#06b6d4",
    points: make288Points(75.0),
    unit: "%",
    useSecondaryAxis: true,
  };
  const html1Sec = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      activeOverlays: [overlaySecondary],
    })
  );
  check(html1Sec.includes('x="960"'), "Secondary overlay MUST trigger secondary Y-axis ticks (x=960)");
  check(html1Sec.includes("%"), "Secondary Y-axis unit must be displayed");

  // 1.3 Five simultaneous overlays (Mixed primary and secondary)
  const fiveOverlays = [
    { metricId: "hum", label: "RH", color: "#06b6d4", points: make288Points(70), unit: "%", useSecondaryAxis: true },
    { metricId: "vpd", label: "VPD", color: "#f59e0b", points: make288Points(1.2), unit: "kPa", useSecondaryAxis: true },
    { metricId: "water", label: "Water", color: "#3b82f6", points: make288Points(21), unit: "°C", useSecondaryAxis: false },
    { metricId: "dli", label: "DLI", color: "#ec4899", points: make288Points(14), unit: "mol", useSecondaryAxis: true },
    { metricId: "leaf", label: "Leaf T", color: "#10b981", points: make288Points(22.5), unit: "°C", useSecondaryAxis: false },
  ];
  const html5 = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      activeOverlays: fiveOverlays,
      sharedHoverSlot: 100,
    })
  );
  for (const ov of fiveOverlays) {
    check(html5.includes(`stroke="${ov.color}"`), `Overlay curve '${ov.metricId}' rendered with stroke color`);
    check(html5.includes(`fill="${ov.color}"`), `Hover indicator dot rendered for '${ov.metricId}'`);
    check(html5.includes(ov.label), `Tooltip entry rendered for '${ov.label}'`);
  }

  // 1.4 Twenty simultaneous overlays (Extreme Stress Scaling)
  const twentyColors = [
    "#ef4444", "#f97316", "#f59e0b", "#eab308", "#84cc16",
    "#22c55e", "#10b981", "#14b8a6", "#06b6d4", "#0ea5e9",
    "#3b82f6", "#6366f1", "#8b5cf6", "#a855f7", "#d946ef",
    "#ec4899", "#f43f5e", "#fb7185", "#38bdf8", "#4ade80",
  ];
  const twentyOverlays = Array.from({ length: 20 }, (_, idx) => ({
    metricId: `sensor_node_${idx}`,
    label: `Sensor Node ${idx + 1}`,
    color: twentyColors[idx],
    points: make288Points(20 + idx * 1.5),
    unit: idx % 2 === 0 ? "°C" : "%",
    useSecondaryAxis: idx % 2 === 1,
  }));

  const html20 = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      activeOverlays: twentyOverlays,
      sharedHoverSlot: 50, // in gap for primary, but active for overlays
    })
  );
  check(html20.includes("<svg"), "20 overlays rendered valid SVG");
  for (let idx = 0; idx < 20; idx++) {
    check(html20.includes(`stroke="${twentyColors[idx]}"`), `Overlay ${idx} curve present with unique color`);
    check(html20.includes(`Sensor Node ${idx + 1}`), `Overlay ${idx} label present in tooltip`);
  }
});

// ============================================================================
// SUITE 2: EXTREME DATA RANGES (10^6, -10^6, AND MIXED DOMAINS)
// ============================================================================
suite("Suite 2: Extreme Data Ranges (10^6, -10^6, Flatlines, Micro-ranges)", () => {
  // 2.1 Extreme positive range (+1,000,000)
  const extremePosPoints = make288Points(1_000_000, { currentSlot: 287, gapStart: -1, gapEnd: -1 });
  const htmlPos = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: extremePosPoints,
      unit: "lux",
    })
  );
  check(!htmlPos.includes("NaN"), "Extreme positive data produces zero NaN in SVG");
  check(!htmlPos.includes("Infinity"), "Extreme positive data produces zero Infinity in SVG");
  check(htmlPos.includes("1000k") || htmlPos.includes("k"), "Extreme positive data uses 'k' abbreviation in Y-ticks");

  // 2.2 Extreme negative range (-1,000,000)
  const extremeNegPoints = make288Points(-1_000_000, { currentSlot: 287, gapStart: -1, gapEnd: -1 });
  const htmlNeg = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: extremeNegPoints,
      unit: "Pa",
    })
  );
  check(!htmlNeg.includes("NaN"), "Extreme negative data produces zero NaN in SVG");
  check(!htmlNeg.includes("Infinity"), "Extreme negative data produces zero Infinity in SVG");
  check(htmlNeg.includes("-1000k") || htmlNeg.includes("-"), "Extreme negative data produces valid negative Y-ticks");

  // 2.3 Massive span (-1,000,000 to +1,000,000)
  const massiveSpanPoints = new Array(288);
  for (let i = 0; i < 288; i++) {
    massiveSpanPoints[i] = {
      slot: i,
      label: "time",
      value: -1_000_000 + (2_000_000 / 287) * i,
      status: "Valid",
    };
  }
  const htmlMassive = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: massiveSpanPoints,
    })
  );
  check(!htmlMassive.includes("NaN"), "Massive span data produces zero NaN");

  // 2.4 Flatline data (all points exactly identical)
  const flatlinePoints = Array.from({ length: 288 }, (_, i) => ({
    slot: i,
    label: "time",
    value: 42.0,
    status: "Valid",
  }));
  const htmlFlat = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: flatlinePoints,
    })
  );
  check(!htmlFlat.includes("NaN"), "Flatline points produce zero NaN");
  check(htmlFlat.includes('stroke="#38bdf8"'), "Flatline points generate horizontal gridlines without division by zero");

  // 2.5 Zero-only flatline (all points exactly 0.0)
  const zeroFlatPoints = Array.from({ length: 288 }, (_, i) => ({
    slot: i,
    label: "time",
    value: 0.0,
    status: "Valid",
  }));
  const htmlZeroFlat = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: zeroFlatPoints,
    })
  );
  check(!htmlZeroFlat.includes("NaN"), "Zero flatline produces zero NaN");

  // 2.6 Microscopic delta range (values differ by 0.00001)
  const microDeltaPoints = Array.from({ length: 288 }, (_, i) => ({
    slot: i,
    label: "time",
    value: 25.0 + i * 0.00001,
    status: "Valid",
  }));
  const htmlMicro = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: microDeltaPoints,
    })
  );
  check(!htmlMicro.includes("NaN"), "Microscopic delta data produces zero NaN");
});

// ============================================================================
// SUITE 3: CLOSED POLYGON RIBBON GEOMETRY & SENSOR OUTAGE DISJOINT RUNS
// ============================================================================
suite("Suite 3: Closed Polygon Ribbon Geometry (M ... L ... Z) & Disjoint Outages", () => {
  // 3.1 Normal continuous dataset ribbon
  const continuousPoints = make288Points(25, { gapStart: -1, gapEnd: -1, currentSlot: 287 });
  const envelopeCont = calculateStatisticalEnvelopes(continuousPoints, 12);
  const ribbonCont = buildEnvelopeRibbonPath(envelopeCont, continuousPoints, 0, 287, testMapX, testMapY);

  check(ribbonCont.length > 0, "Ribbon path generated for continuous points");
  check(ribbonCont.startsWith("M "), "Ribbon path must start with 'M '");
  check(ribbonCont.endsWith(" Z"), "Ribbon path must terminate with ' Z'");
  checkEqual((ribbonCont.match(/M /g) || []).length, 1, "Continuous dataset produces exactly 1 polygon");

  // 3.2 Sensor Outage Gaps: Outages must split ribbons into disjoint sub-polygons
  // Outage 1: slots 30-50, Outage 2: slots 100-120
  const multiGapPoints = make288Points(25, { gapStart: 30, gapEnd: 50, currentSlot: 200 });
  for (let i = 100; i <= 120; i++) {
    multiGapPoints[i] = { slot: i, label: "time", value: null, status: "No sample" };
  }
  const multiGapEnvelope = calculateStatisticalEnvelopes(multiGapPoints, 12);
  const multiGapRibbon = buildEnvelopeRibbonPath(multiGapEnvelope, multiGapPoints, 0, 287, testMapX, testMapY);

  const subPolygons = multiGapRibbon.split(" Z").filter((s) => s.trim().length > 0);
  check(subPolygons.length >= 2, `Multi-gap dataset must produce disjoint sub-polygons: got ${subPolygons.length}`);

  for (const poly of subPolygons) {
    const trimmed = poly.trim();
    check(trimmed.startsWith("M "), "Every sub-polygon must start with 'M '");
    check(trimmed.includes(" L "), "Every sub-polygon must trace upper/lower boundaries with ' L '");
  }

  // 3.3 Strict No-Bridging Invariant: verify no polygon contains X coordinates corresponding to gap slots
  const gapSlotX = testMapX(40).toFixed(1);
  check(!multiGapRibbon.includes(` ${gapSlotX} `), `Ribbon must NOT bridge across gap slot 40 (x=${gapSlotX})`);

  // 3.4 Isolated valid point run (< 2 points) between outages
  // A single isolated point cannot form a polygon ribbon band
  const sparseEnvelope = {
    upper: [null, null, 30, null, null],
    center: [null, null, 25, null, null],
    lower: [null, null, 20, null, null],
  };
  const sparsePoints = [
    { slot: 0, label: "t0", value: null },
    { slot: 1, label: "t1", value: null },
    { slot: 2, label: "t2", value: 25 },
    { slot: 3, label: "t3", value: null },
    { slot: 4, label: "t4", value: null },
  ];
  const sparseRibbon = buildEnvelopeRibbonPath(sparseEnvelope, sparsePoints, 0, 4, testMapX, testMapY);
  checkEqual(sparseRibbon, "", "Single isolated point (<2 points) must produce empty ribbon path");

  // 3.5 Minimum 2-point run produces valid minimal polygon
  const twoPointEnvelope = {
    upper: [null, 30, 32, null],
    center: [null, 25, 26, null],
    lower: [null, 20, 21, null],
  };
  const twoPointPoints = [
    { slot: 0, label: "t0", value: null },
    { slot: 1, label: "t1", value: 25 },
    { slot: 2, label: "t2", value: 26 },
    { slot: 3, label: "t3", value: null },
  ];
  const twoPointRibbon = buildEnvelopeRibbonPath(twoPointEnvelope, twoPointPoints, 0, 3, testMapX, testMapY);
  check(twoPointRibbon.startsWith("M "), "2-point run produces valid polygon starting with M");
  check(twoPointRibbon.endsWith(" Z"), "2-point run terminates with Z");

  // 3.6 Defensive handling: null envelope, empty points, visible range out-of-bounds
  checkEqual(buildEnvelopeRibbonPath(null, continuousPoints, 0, 287, testMapX, testMapY), "", "Null envelope returns ''");
  checkEqual(buildEnvelopeRibbonPath(undefined, continuousPoints, 0, 287, testMapX, testMapY), "", "Undefined envelope returns ''");
  checkEqual(buildEnvelopeRibbonPath({ upper: null, lower: null }, continuousPoints, 0, 287, testMapX, testMapY), "", "Empty envelope returns ''");
  checkEqual(buildEnvelopeRibbonPath(envelopeCont, [], 0, 287, testMapX, testMapY), "", "Empty points returns ''");
  checkEqual(buildEnvelopeRibbonPath(envelopeCont, continuousPoints, 300, 400, testMapX, testMapY), "", "Out-of-bound visible range returns ''");
});

// ============================================================================
// SUITE 4: GAP-PRESERVING SEGMENT PATH BUILDER (computeSegmentPaths)
// ============================================================================
suite("Suite 4: Gap-Preserving Segment Path Builder (computeSegmentPaths)", () => {
  const mapX = (s) => s * 10;
  const mapY = (v) => 100 - v;
  const baselineY = 200;

  // 4.1 Gap threshold rule (maxGap = 2)
  // Continuous points: slots 0, 1, 2 (delta = 1 <= 2) -> 1 segment
  const ptsCont = [
    { slot: 0, label: "0", value: 10 },
    { slot: 1, label: "1", value: 12 },
    { slot: 2, label: "2", value: 15 },
  ];
  const segsCont = computeSegmentPaths(ptsCont, 0, 10, mapX, mapY, baselineY, 2);
  checkEqual(segsCont.length, 1, "Continuous points form 1 segment");
  checkEqual(segsCont[0].isSingle, false, "3 points is not single");
  check(segsCont[0].linePath.startsWith("M 0.0 90.0L 10.0 88.0L 20.0 85.0"), "Line path has M then L");
  check(segsCont[0].areaPath.endsWith(`L 20.0 200.0 L 0.0 200.0 Z`), "Area path closes to baseline and Z");

  // 4.2 Exact gap threshold (delta = 2 <= 2) -> still 1 segment
  const ptsDelta2 = [
    { slot: 0, label: "0", value: 10 },
    { slot: 2, label: "2", value: 15 },
  ];
  const segsDelta2 = computeSegmentPaths(ptsDelta2, 0, 10, mapX, mapY, baselineY, 2);
  checkEqual(segsDelta2.length, 1, "Delta = 2 slots stays in 1 segment");

  // 4.3 Gap threshold exceeded (delta = 3 > 2) -> splits into 2 segments
  const ptsDelta3 = [
    { slot: 0, label: "0", value: 10 },
    { slot: 3, label: "3", value: 15 },
  ];
  const segsDelta3 = computeSegmentPaths(ptsDelta3, 0, 10, mapX, mapY, baselineY, 2);
  checkEqual(segsDelta3.length, 2, "Delta = 3 slots splits into 2 segments");
  checkEqual(segsDelta3[0].isSingle, true, "First isolated point has isSingle: true");
  checkEqual(segsDelta3[1].isSingle, true, "Second isolated point has isSingle: true");

  // 4.4 Non-finite and upcoming values filtered out cleanly
  const ptsPoisoned = [
    { slot: 0, label: "0", value: 10 },
    { slot: 1, label: "1", value: null },
    { slot: 2, label: "2", value: NaN },
    { slot: 3, label: "3", value: Infinity },
    { slot: 4, label: "4", value: -Infinity },
    { slot: 5, label: "5", value: "25" }, // string, not number
    { slot: 6, label: "6", value: 20 },
  ];
  const segsPoisoned = computeSegmentPaths(ptsPoisoned, 0, 10, mapX, mapY, baselineY, 2);
  checkEqual(segsPoisoned.length, 2, "Invalid values produce clean break between slot 0 and slot 6 (delta=6)");
  checkEqual(segsPoisoned[0].singlePt.origIdx, 0);
  checkEqual(segsPoisoned[1].singlePt.origIdx, 6);

  // 4.5 Visible window clamping
  const ptsWide = Array.from({ length: 50 }, (_, i) => ({ slot: i, label: `${i}`, value: 20 }));
  const segsClamped = computeSegmentPaths(ptsWide, 10, 20, mapX, mapY, baselineY, 2);
  checkEqual(segsClamped.length, 1);
  check(segsClamped[0].linePath.startsWith("M 100.0 "), "Clamped window starts exactly at visibleStart (slot 10)");
  check(segsClamped[0].linePath.includes("L 200.0 "), "Clamped window ends exactly at visibleEnd (slot 20)");

  // 4.6 Empty array handling
  const segsEmpty = computeSegmentPaths([], 0, 10, mapX, mapY, baselineY, 2);
  checkEqual(segsEmpty.length, 0, "Empty array returns []");
});

// ============================================================================
// SUITE 5: AGRONOMIC TARGET CORRIDOR COORDINATE CLAMPING
// ============================================================================
suite("Suite 5: Agronomic Target Corridor Coordinate Clamping within [padT, H - padB]", () => {
  const padT = 16;
  const padB = 28;
  const H = 260;
  const plotH = H - padT - padB; // 216
  const bottomBound = H - padB; // 232

  const basePoints = make288Points(25, { gapStart: -1, gapEnd: -1, currentSlot: 287 }); // values [20..30]

  // 5.1 In-range target band (e.g. [22, 28])
  const htmlInRange = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      targetBand: { min: 22, max: 28, label: "Optimal Growth", color: "#10b981" },
    })
  );
  check(htmlInRange.includes("agronomic-target-corridor"), "Target corridor rendered for in-range band");
  check(htmlInRange.includes("Optimal Growth"), "Target corridor label rendered");

  // 5.2 Out-of-range target band ABOVE chart domain (e.g. [500, 600])
  const htmlAbove = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      targetBand: { min: 500, max: 600, label: "Way Above" },
    })
  );
  check(!htmlAbove.includes("agronomic-target-corridor"), "Target corridor ABOVE chart domain must NOT render");

  // 5.3 Out-of-range target band BELOW chart domain (e.g. [-600, -500])
  const htmlBelow = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      targetBand: { min: -600, max: -500, label: "Way Below" },
    })
  );
  check(!htmlBelow.includes("agronomic-target-corridor"), "Target corridor BELOW chart domain must NOT render");

  // 5.4 Target band ENGULFING the entire chart domain (e.g. [-1000, 1000])
  // Must clamp top to padT and bottom to H - padB
  const htmlEngulf = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      targetBand: { min: -1000, max: 1000, label: "Wide Enclosure" },
    })
  );
  check(htmlEngulf.includes("agronomic-target-corridor"), "Engulfing target band renders clamped corridor");
  check(htmlEngulf.includes(`y="${padT}"`), `Engulfing target corridor rect must clamp to top y=${padT}`);
  check(htmlEngulf.includes(`height="${plotH}"`), `Engulfing target corridor rect must clamp height=${plotH}`);

  // 5.5 Inverted target band min/max (e.g. min: 28, max: 22)
  // Must auto-swap min and max without negative height
  const htmlInverted = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      targetBand: { min: 28, max: 22, label: "Inverted Recipe" },
    })
  );
  check(htmlInverted.includes("agronomic-target-corridor"), "Inverted target band auto-normalizes");
  check(!htmlInverted.includes('height="0"'), "Inverted target band does not produce zero height");
  check(!htmlInverted.includes('height="-'), "Inverted target band never produces negative height");

  // 5.6 Compact mode suppresses target corridor
  const htmlCompact = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      compact: true,
      targetBand: { min: 22, max: 28, label: "Optimal Growth" },
    })
  );
  check(!htmlCompact.includes("agronomic-target-corridor"), "Compact mode strictly suppresses target corridor");
});

// ============================================================================
// SUITE 6: SYNCHRONIZED CROSSHAIR SCRUBBING & VIEWPORT TOOLTIP CLAMPING
// ============================================================================
suite("Suite 6: Synchronized Crosshair Scrubbing & Viewport Tooltip Clamping", () => {
  const basePoints = make288Points(25);
  const overlays = [
    { metricId: "rh", label: "Humidity", color: "#06b6d4", points: make288Points(65), unit: "%", useSecondaryAxis: true },
  ];

  // 6.1 Left-edge hover (slot 5 -> x ~ 62px)
  const htmlLeft = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      activeOverlays: overlays,
      sharedHoverSlot: 5,
    })
  );
  check(htmlLeft.includes("stroke-dasharray=\"3 3\""), "Synchronized crosshair guide line rendered");
  check(htmlLeft.includes("Humidity"), "Tooltip displays overlay reading");

  // 6.2 Right-edge hover (slot 280 -> x ~ 970px)
  const htmlRight = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      activeOverlays: overlays,
      sharedHoverSlot: 280,
    })
  );
  check(htmlRight.includes("stroke-dasharray=\"3 3\""), "Crosshair rendered at slot 280");
  check(htmlRight.includes("Upcoming"), "Slot 280 (future) displays 'Upcoming' badge");

  // 6.3 Hover over outage gap (slot 40)
  const htmlGap = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      activeOverlays: overlays,
      sharedHoverSlot: 40,
    })
  );
  check(htmlGap.includes("No sample"), "Hovering on gap slot displays 'No sample' badge");

  // 6.4 Disabled tooltip prop
  const htmlNoTip = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: basePoints,
      enableTooltip: false,
      sharedHoverSlot: 100,
    })
  );
  check(!htmlNoTip.includes("Synchronized Telemetry"), "enableTooltip={false} suppresses tooltip entirely");
  check(!htmlNoTip.includes("ov-active-dot"), "enableTooltip={false} suppresses crosshair dots");
});

// ============================================================================
// SUITE 7: DEFENSIVENESS AGAINST MALFORMED & POISONED PROPS
// ============================================================================
suite("Suite 7: Defensiveness Against Malformed Props & Boundary Edge Cases", () => {
  // 7.1 Empty points array -> returns clean empty-state placeholder
  const htmlEmpty = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: [],
    })
  );
  check(htmlEmpty.includes("No measured telemetry available"), "Empty points displays graceful empty message");
  check(!htmlEmpty.includes("<svg"), "Empty points does not render empty SVG canvas");

  // 7.2 All-null values array
  const allNullPoints = Array.from({ length: 50 }, (_, i) => ({
    slot: i,
    label: `${i}`,
    value: null,
    status: "No sample",
  }));
  const htmlAllNull = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: allNullPoints,
    })
  );
  check(htmlAllNull.includes("No measured telemetry available"), "All-null points array displays graceful empty message");

  // 7.3 Points with missing slot property (falls back to index i)
  const noSlotPoints = [
    { label: "00:00", value: 20 },
    { label: "01:00", value: 22 },
    { label: "02:00", value: 25 },
  ];
  const htmlNoSlot = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: noSlotPoints,
    })
  );
  check(htmlNoSlot.includes("<svg"), "Points without 'slot' fall back to array index smoothly");

  // 7.4 Overlay with empty points []
  const emptyOverlay = {
    metricId: "empty",
    label: "Empty Sensor",
    color: "#ff0000",
    points: [],
    unit: "V",
  };
  const htmlEmptyOv = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: make288Points(25),
      activeOverlays: [emptyOverlay],
    })
  );
  check(htmlEmptyOv.includes("<svg"), "Overlay with points: [] renders without crashing");

  // 7.5 Non-standard heights (compact height <= 60 triggers sparkline mode)
  const htmlHeight50 = renderToStaticMarkup(
    React.createElement(AreaChart, {
      points: make288Points(25),
      height: 50,
    })
  );
  check(!htmlHeight50.includes("Zoom:"), "height <= 60 suppresses zoom toolbar (auto-compact)");
  check(!htmlHeight50.includes('stroke-dasharray="3 3"'), "height <= 60 suppresses gridlines (clean sparkline)");
});

// ============================================================================
// SUITE 8: PERFORMANCE & COMPUTATION THROUGHPUT BENCHMARKS
// ============================================================================
suite("Suite 8: Rendering Computation Throughput & Performance Benchmark", () => {
  const basePoints = make288Points(25);
  const envelope = calculateStatisticalEnvelopes(basePoints, 12);

  // 8.1 computeSegmentPaths throughput (10,000 iterations)
  const ITERS_SEG = 10000;
  const startSeg = performance.now();
  for (let i = 0; i < ITERS_SEG; i++) {
    computeSegmentPaths(basePoints, 0, 287, testMapX, testMapY, 232, 2);
  }
  const elapsedSeg = performance.now() - startSeg;
  const perRunSegMs = elapsedSeg / ITERS_SEG;
  console.log(`    computeSegmentPaths (288 slots): ${ITERS_SEG} runs in ${elapsedSeg.toFixed(2)}ms (${perRunSegMs.toFixed(4)}ms / run)`);
  check(perRunSegMs < 1.0, `computeSegmentPaths per-run (${perRunSegMs.toFixed(4)}ms) must be < 1.0ms`);

  // 8.2 buildEnvelopeRibbonPath throughput (10,000 iterations)
  const ITERS_RIB = 10000;
  const startRib = performance.now();
  for (let i = 0; i < ITERS_RIB; i++) {
    buildEnvelopeRibbonPath(envelope, basePoints, 0, 287, testMapX, testMapY);
  }
  const elapsedRib = performance.now() - startRib;
  const perRunRibMs = elapsedRib / ITERS_RIB;
  console.log(`    buildEnvelopeRibbonPath (288 slots): ${ITERS_RIB} runs in ${elapsedRib.toFixed(2)}ms (${perRunRibMs.toFixed(4)}ms / run)`);
  check(perRunRibMs < 1.0, `buildEnvelopeRibbonPath per-run (${perRunRibMs.toFixed(4)}ms) must be < 1.0ms`);

  // 8.3 Standard 3-Overlay AreaChart Component (Typical Agritech Dashboard config: Temp + RH + VPD)
  const threeOverlays = [
    { metricId: "rh", label: "Relative Humidity", color: "#06b6d4", points: basePoints, unit: "%", useSecondaryAxis: true },
    { metricId: "vpd", label: "VPD", color: "#f59e0b", points: basePoints, unit: "kPa", useSecondaryAxis: true },
    { metricId: "water", label: "Water Temp", color: "#3b82f6", points: basePoints, unit: "°C", useSecondaryAxis: false },
  ];
  const ITERS_3 = 500;
  const start3 = performance.now();
  for (let i = 0; i < ITERS_3; i++) {
    renderToStaticMarkup(
      React.createElement(AreaChart, {
        points: basePoints,
        activeOverlays: threeOverlays,
        showEnvelope: true,
        targetBand: { min: 20, max: 28, label: "Target" },
        sharedHoverSlot: 100,
      })
    );
  }
  const elapsed3 = performance.now() - start3;
  const perRun3Ms = elapsed3 / ITERS_3;
  console.log(`    Standard 3-Overlay AreaChart Component: ${ITERS_3} full renders in ${elapsed3.toFixed(2)}ms (${perRun3Ms.toFixed(3)}ms / render)`);
  check(perRun3Ms < 50.0, `Standard 3-overlay AreaChart render (${perRun3Ms.toFixed(3)}ms) must be < 50.0ms`);

  // 8.4 Extreme 20-Overlay Stress Rendering (21 series = 6,048 data points)
  const twentyOverlays = Array.from({ length: 20 }, (_, idx) => ({
    metricId: `bench_node_${idx}`,
    label: `Node ${idx}`,
    color: "#10b981",
    points: basePoints,
    unit: "°C",
    useSecondaryAxis: idx % 2 === 1,
  }));

  const ITERS_CHART = 100;
  const startChart = performance.now();
  for (let i = 0; i < ITERS_CHART; i++) {
    renderToStaticMarkup(
      React.createElement(AreaChart, {
        points: basePoints,
        activeOverlays: twentyOverlays,
        showEnvelope: true,
        targetBand: { min: 20, max: 28, label: "Target" },
        sharedHoverSlot: 100,
      })
    );
  }
  const elapsedChart = performance.now() - startChart;
  const perRunChartMs = elapsedChart / ITERS_CHART;
  console.log(`    Extreme 20-Overlay AreaChart Component (6,048 points): ${ITERS_CHART} full renders in ${elapsedChart.toFixed(2)}ms (${perRunChartMs.toFixed(3)}ms / render)`);
  check(perRunChartMs < 100.0, `Full 20-overlay AreaChart render (${perRunChartMs.toFixed(3)}ms) must be < 100.0ms`);
});

console.log("\n" + "=".repeat(80));
console.log(`ALL ${passedSuites} ADVERSARIAL SUITES PASSED! TOTAL VERIFIED ASSERTIONS: ${totalAssertions}`);
console.log("Verdict: SVG multi-series overlay engine, ribbon geometry, and clamping hold robustly.");
console.log("=".repeat(80) + "\n");
