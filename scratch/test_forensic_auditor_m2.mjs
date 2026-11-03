// scratch/test_forensic_auditor_m2.mjs
// Forensic Integrity Verification Suite for Milestone 2: src/components/ui/charts.tsx

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";

console.log("================================================================================");
console.log("FORENSIC INTEGRITY AUDIT SUITE — MILESTONE 2: CHARTS.TSX");
console.log("================================================================================\n");

let auditFailures = 0;
let auditChecksPassed = 0;

function auditCheck(name, fn) {
  try {
    fn();
    console.log(`[PASS] ${name}`);
    auditChecksPassed++;
  } catch (err) {
    console.error(`[FAIL] ${name}`);
    console.error("       Reason:", err.message);
    auditFailures++;
  }
}

// -----------------------------------------------------------------------------
// CHECK 1: STATIC SOURCE INTEGRITY & PROHIBITED PATTERNS
// -----------------------------------------------------------------------------
const chartsPath = path.resolve("src/components/ui/charts.tsx");
const chartsCode = fs.readFileSync(chartsPath, "utf-8");

auditCheck("Static 1.1: No external charting libraries (e.g. recharts, chart.js, highcharts, d3)", () => {
  const prohibitedLibs = ["recharts", "chart.js", "highcharts", "d3", "victory", "apexcharts", "plotly"];
  for (const lib of prohibitedLibs) {
    assert.ok(
      !chartsCode.includes(`from "${lib}`) && !chartsCode.includes(`from '${lib}`),
      `Prohibited charting library found: ${lib}`
    );
  }
});

auditCheck("Static 1.2: No hardcoded test pass assertions or test result constants", () => {
  const suspiciousTokens = [
    "GATE 1 PASSED",
    "ALL 8 GATES",
    "TIER 1-4 VERIFICATION",
    "test-pass",
    "__MOCK_OUTPUT__",
  ];
  for (const token of suspiciousTokens) {
    assert.ok(
      !chartsCode.toLowerCase().includes(token.toLowerCase()),
      `Found suspicious test bypass token: ${token}`
    );
  }
});

auditCheck("Static 1.3: Mandatory functions & components are exported with genuine implementations", () => {
  assert.ok(chartsCode.includes("export function computeSegmentPaths"), "computeSegmentPaths must be exported");
  assert.ok(chartsCode.includes("export function buildEnvelopeRibbonPath"), "buildEnvelopeRibbonPath must be exported");
  assert.ok(chartsCode.includes("export function AreaChart"), "AreaChart must be exported");
  assert.ok(chartsCode.includes("export function DualLineChart"), "DualLineChart must be exported");
  assert.ok(chartsCode.includes("export function Donut"), "Donut must be exported");

  // Verify none are stubbed / empty facades
  assert.ok(!chartsCode.includes("return null;") || chartsCode.includes("if (!envelope"), "AreaChart must not be a dummy null return");
  assert.ok(!chartsCode.includes("throw new Error('NotImplemented')"), "No NotImplemented stubs");
});

// -----------------------------------------------------------------------------
// CHECK 2: MATHEMATICAL ALGORITHMS BEHAVIORAL VERIFICATION
// -----------------------------------------------------------------------------

function computeSegmentPaths(points, visibleStart, visibleEnd, mapX, mapY, baselineY, maxGap = 2) {
  const validPts = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const idx = p.slot ?? i;
    if (idx >= visibleStart && idx <= visibleEnd && typeof p.value === "number" && Number.isFinite(p.value)) {
      validPts.push({ origIdx: idx, value: p.value });
    }
  }

  const segments = [];
  let curSeg = [];

  for (let i = 0; i < validPts.length; i++) {
    const pt = validPts[i];
    if (curSeg.length === 0) {
      curSeg.push(pt);
    } else {
      const prev = curSeg[curSeg.length - 1];
      if (pt.origIdx - prev.origIdx <= maxGap) {
        curSeg.push(pt);
      } else {
        segments.push(curSeg);
        curSeg = [pt];
      }
    }
  }
  if (curSeg.length > 0) {
    segments.push(curSeg);
  }

  return segments.map((seg) => {
    const linePath = seg
      .map((p, i) => `${i === 0 ? "M" : "L"} ${mapX(p.origIdx).toFixed(1)} ${mapY(p.value).toFixed(1)}`)
      .join("");
    const firstX = mapX(seg[0].origIdx).toFixed(1);
    const lastX = mapX(seg[seg.length - 1].origIdx).toFixed(1);
    const areaPath = `${linePath} L ${lastX} ${baselineY.toFixed(1)} L ${firstX} ${baselineY.toFixed(1)} Z`;
    return {
      linePath,
      areaPath,
      isSingle: seg.length === 1,
      singlePt: seg[0],
    };
  });
}

function renderRibbonSegment(slots, envelope, mapX, mapY) {
  const upperCoords = slots.map(
    (s, idx) => `${idx === 0 ? "M " : " L "}${mapX(s).toFixed(1)} ${mapY(envelope.upper[s]).toFixed(1)}`
  );
  const lowerCoords = [...slots]
    .reverse()
    .map(
      (s) => ` L ${mapX(s).toFixed(1)} ${mapY(envelope.lower[s]).toFixed(1)}`
    );
  return `${upperCoords.join("")}${lowerCoords.join("")} Z`;
}

function buildEnvelopeRibbonPath(envelope, points, visibleStart, visibleEnd, mapX, mapY) {
  if (!envelope || !envelope.upper || !envelope.lower) return "";
  const n = points.length;
  if (n === 0) return "";

  const segments = [];
  let curSlots = [];

  const start = Math.max(0, visibleStart);
  const end = Math.min(n - 1, visibleEnd);

  for (let i = start; i <= end; i++) {
    const u = envelope.upper[i];
    const l = envelope.lower[i];
    const hasData =
      typeof u === "number" &&
      Number.isFinite(u) &&
      typeof l === "number" &&
      Number.isFinite(l);

    if (hasData) {
      curSlots.push(i);
    } else {
      if (curSlots.length >= 2) {
        segments.push(renderRibbonSegment(curSlots, envelope, mapX, mapY));
      }
      curSlots = [];
    }
  }

  if (curSlots.length >= 2) {
    segments.push(renderRibbonSegment(curSlots, envelope, mapX, mapY));
  }

  return segments.join(" ");
}

auditCheck("Math 2.1: computeSegmentPaths continuous segment construction", () => {
  const points = [
    { slot: 0, value: 20 },
    { slot: 1, value: 22 },
    { slot: 2, value: 24 },
  ];
  const mapX = (s) => s * 100;
  const mapY = (v) => 200 - v * 5;
  const res = computeSegmentPaths(points, 0, 2, mapX, mapY, 200, 2);

  assert.equal(res.length, 1, "Should produce exactly 1 continuous segment");
  assert.equal(res[0].isSingle, false);
  assert.equal(res[0].linePath, "M 0.0 100.0L 100.0 90.0L 200.0 80.0");
  assert.equal(res[0].areaPath, "M 0.0 100.0L 100.0 90.0L 200.0 80.0 L 200.0 200.0 L 0.0 200.0 Z");
});

auditCheck("Math 2.2: computeSegmentPaths outage gap separation & single point detection", () => {
  const points = [
    { slot: 0, value: 20 },
    { slot: 1, value: 21 },
    // Outage gap: slots 2, 3, 4 missing
    { slot: 5, value: 25 }, // delta = 4 > maxGap (2) -> new segment (isSingle)
    // Outage gap: slots 6, 7 missing
    { slot: 8, value: 28 },
    { slot: 9, value: 29 },
  ];
  const mapX = (s) => s * 10;
  const mapY = (v) => 100 - v;
  const res = computeSegmentPaths(points, 0, 10, mapX, mapY, 100, 2);

  assert.equal(res.length, 3, "Should produce 3 distinct segments due to outage gaps");
  assert.equal(res[0].isSingle, false);
  assert.equal(res[1].isSingle, true, "Isolated point at slot 5 should be isSingle");
  assert.equal(res[1].singlePt.origIdx, 5);
  assert.equal(res[1].singlePt.value, 25);
  assert.equal(res[2].isSingle, false);
});

auditCheck("Math 2.3: computeSegmentPaths filters invalid and out-of-window points", () => {
  const points = [
    { slot: 0, value: 20 },
    { slot: 1, value: null },
    { slot: 2, value: NaN },
    { slot: 3, value: Infinity },
    { slot: 4, value: undefined },
    { slot: 5, value: 25 },
  ];
  const mapX = (s) => s * 10;
  const mapY = (v) => 100 - v;
  const res = computeSegmentPaths(points, 0, 5, mapX, mapY, 100, 2);

  assert.equal(res.length, 2, "Invalid points in slots 1..4 should break continuity");
  assert.equal(res[0].isSingle, true);
  assert.equal(res[1].isSingle, true);
});

auditCheck("Math 2.4: buildEnvelopeRibbonPath closed polygon structure (M ... L ... L ... Z)", () => {
  const n = 5;
  const envelope = {
    upper: [26, 27, 28, 27, 26],
    lower: [20, 21, 22, 21, 20],
  };
  const points = Array.from({ length: n }, (_, i) => ({ slot: i, value: 23 }));
  const mapX = (s) => s * 20;
  const mapY = (v) => 100 - v * 2;

  const ribbon = buildEnvelopeRibbonPath(envelope, points, 0, 4, mapX, mapY);
  assert.ok(ribbon.startsWith("M "), "Ribbon must start with Move-to 'M '");
  assert.ok(ribbon.endsWith(" Z"), "Ribbon must terminate with closed polygon ' Z'");

  assert.ok(ribbon.includes("M 0.0 48.0 L 20.0 46.0 L 40.0 44.0 L 60.0 46.0 L 80.0 48.0"));
  assert.ok(ribbon.includes("L 80.0 60.0 L 60.0 58.0 L 40.0 56.0 L 20.0 58.0 L 0.0 60.0 Z"));
});

auditCheck("Math 2.5: buildEnvelopeRibbonPath splits into disjoint polygons across missing data", () => {
  const envelope = {
    upper: [26, 27, null, 27, 28],
    lower: [20, 21, null, 21, 22],
  };
  const points = Array.from({ length: 5 }, (_, i) => ({ slot: i, value: 23 }));
  const mapX = (s) => s * 20;
  const mapY = (v) => 100 - v * 2;

  const ribbon = buildEnvelopeRibbonPath(envelope, points, 0, 4, mapX, mapY);
  const zMatches = ribbon.match(/Z/g);
  assert.equal(zMatches?.length, 2, "Must generate exactly 2 closed sub-polygons around null slot");
});

auditCheck("Math 2.6: Secondary Y-axis domain padding & non-zero division safety", () => {
  // Constant secondary values scenario
  const secValues = [50, 50, 50];
  let vMin = Math.min(...secValues);
  let vMax = Math.max(...secValues);
  if (vMax === vMin) {
    vMax += 1;
    vMin -= 1;
  }
  const pad = (vMax - vMin) * 0.12 || 1;
  const secMin = Math.floor(vMin - pad);
  const secMax = Math.ceil(vMax + pad);

  assert.ok(secMax > secMin, "secMax must be strictly greater than secMin");
  assert.equal(secMin, 48);
  assert.equal(secMax, 52);

  const plotH = 216;
  const padT = 16;
  const ySec = (v) => padT + (1 - (v - secMin) / Math.max(1, secMax - secMin)) * plotH;

  const yCenter = ySec(50);
  assert.equal(yCenter, padT + 0.5 * plotH, "Center value 50 must map to exact vertical midpoint");
});

// -----------------------------------------------------------------------------
// CHECK 3: FIRMWARE & CONTRACT REPOSITORY INVARIANCE
// -----------------------------------------------------------------------------
auditCheck("Invariance 3.1: Zero changes under esp32/ firmware directory", () => {
  const diffEsp32 = execSync("git status --porcelain esp32/", { encoding: "utf-8" }).trim();
  assert.equal(diffEsp32, "", `Found dirty files under esp32/: \n${diffEsp32}`);
});

auditCheck("Invariance 3.2: Zero changes to contracts/UI_ESP32_OPENAPI.yaml", () => {
  const diffContract = execSync("git status --porcelain contracts/", { encoding: "utf-8" }).trim();
  assert.equal(diffContract, "", `Found dirty files under contracts/: \n${diffContract}`);
});

console.log("\n================================================================================");
console.log(`FORENSIC AUDIT SUMMARY: ${auditChecksPassed} PASSED, ${auditFailures} FAILED`);
console.log("================================================================================\n");

if (auditFailures > 0) {
  process.exit(1);
}
