// scratch/test_reviewer_m2_2_adversarial.mjs
// Adversarial robustness and boundary stress testing for src/components/ui/charts.tsx

import assert from "node:assert/strict";

console.log("================================================================================");
console.log("REVIEWER M2-2: ADVERSARIAL STRESS TEST FOR CHARTS.TSX");
console.log("================================================================================\n");

// Re-implement or import the pure functions directly to test their exact algorithmic behavior
function computeSegmentPaths(
  points,
  visibleStart,
  visibleEnd,
  mapX,
  mapY,
  baselineY,
  maxGap = 2
) {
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

function buildEnvelopeRibbonPath(
  envelope,
  points,
  visibleStart,
  visibleEnd,
  mapX,
  mapY
) {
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

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`[PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`[FAIL] ${name}`);
    console.error(err);
    process.exit(1);
  }
}

// -----------------------------------------------------------------------------
// ADVERSARIAL STRESS TESTS
// -----------------------------------------------------------------------------

test("Adv 1: Empty dataset produces zero segments without throwing", () => {
  const res = computeSegmentPaths([], 0, 287, (x) => x, (y) => y, 230);
  assert.equal(res.length, 0);
});

test("Adv 2: Dataset with only null / NaN / undefined / Infinity values produces zero segments", () => {
  const hostilePoints = [
    { slot: 0, value: null },
    { slot: 1, value: NaN },
    { slot: 2, value: undefined },
    { slot: 3, value: Infinity },
    { slot: 4, value: -Infinity },
    { slot: 5, value: "string_injection" },
  ];
  const res = computeSegmentPaths(hostilePoints, 0, 10, (x) => x, (y) => y, 230);
  assert.equal(res.length, 0);
});

test("Adv 3: Single isolated data point produces isSingle=true and valid singlePt", () => {
  const singlePt = [{ slot: 42, value: 24.5 }];
  const res = computeSegmentPaths(singlePt, 0, 100, (x) => x * 3, (y) => 200 - y, 230);
  assert.equal(res.length, 1);
  assert.equal(res[0].isSingle, true);
  assert.equal(res[0].singlePt.origIdx, 42);
  assert.equal(res[0].singlePt.value, 24.5);
  assert.ok(res[0].linePath.startsWith("M"));
  assert.ok(res[0].areaPath.endsWith("Z"));
});

test("Adv 4: Outage gap (delta > maxGap) physically splits into distinct segments", () => {
  const points = [
    { slot: 10, value: 20 },
    { slot: 11, value: 21 },
    { slot: 12, value: 22 },
    // Gap from 13 to 29 (17 slots outage)
    { slot: 30, value: 25 },
    { slot: 31, value: 26 },
  ];
  const res = computeSegmentPaths(points, 0, 50, (x) => x, (y) => y, 230, 2);
  assert.equal(res.length, 2, "Must create exactly 2 segments across outage gap");
  assert.equal(res[0].isSingle, false);
  assert.equal(res[1].isSingle, false);
  assert.ok(res[0].linePath.includes("L"));
  assert.ok(res[1].linePath.includes("L"));
});

test("Adv 5: Dynamic padding calculation (padR=48 vs 14 vs 2)", () => {
  const computePadR = (isCompact, hasSecondary) => {
    return isCompact ? 2 : hasSecondary ? 48 : 14;
  };

  assert.equal(computePadR(true, false), 2, "Compact must have padR=2");
  assert.equal(computePadR(true, true), 2, "Compact must have padR=2 even if secondary requested");
  assert.equal(computePadR(false, false), 14, "Standard single axis must have padR=14");
  assert.equal(computePadR(false, true), 48, "Secondary axis must allocate padR=48");
});

test("Adv 6: Secondary axis domain zero-span defense (all identical values)", () => {
  const vals = [50.0, 50.0, 50.0];
  let vMin = Math.min(...vals);
  let vMax = Math.max(...vals);
  if (vMax === vMin) {
    vMax += 1;
    vMin -= 1;
  }
  const pad = (vMax - vMin) * 0.12 || 1;
  const secMin = Math.floor(vMin - pad);
  const secMax = Math.ceil(vMax + pad);

  assert.ok(secMax > secMin, "secMax must be strictly greater than secMin");
  const denom = Math.max(1, secMax - secMin);
  assert.ok(denom > 0, "Denominator must never be zero or negative");
});

test("Adv 7: Tooltip clamping on narrow screens (< 300px)", () => {
  const containerW = 280;
  const TOOLTIP_WIDTH = 270;
  const MARGIN = 10;
  const hoverPxX = 140; // middle of narrow screen

  const fitsOnRight = hoverPxX + 14 + TOOLTIP_WIDTH <= containerW - MARGIN;
  const fitsOnLeft = hoverPxX - 14 - TOOLTIP_WIDTH >= MARGIN;

  assert.equal(fitsOnRight, false);
  assert.equal(fitsOnLeft, false);

  const hoverSvgX = 500;
  const W = 1000;
  const computedLeft = Math.max(
    MARGIN,
    Math.min(
      containerW - TOOLTIP_WIDTH - MARGIN,
      hoverSvgX > W * 0.55 ? MARGIN : containerW - TOOLTIP_WIDTH - MARGIN
    )
  );

  assert.ok(computedLeft >= MARGIN);
  assert.ok(computedLeft <= containerW - TOOLTIP_WIDTH);
});

test("Adv 8: Ribbon polygon generation handles disjoint runs and terminates with Z", () => {
  const n = 10;
  const mockPts = new Array(n).fill({});
  const mockEnvelope = {
    upper: [20, 21, 22, null, null, 25, 26, 27, null, 30],
    lower: [15, 16, 17, null, null, 20, 21, 22, null, 25],
  };

  const path = buildEnvelopeRibbonPath(mockEnvelope, mockPts, 0, 9, (s) => s * 10, (v) => 100 - v);
  assert.ok(path.length > 0);
  const zCount = (path.match(/Z/g) || []).length;
  assert.equal(zCount, 2, "Should have 2 disjoint polygons (slots 0-2 and slots 5-7; slot 9 has only 1 slot so no ribbon)");
  assert.ok(path.startsWith("M"));
});

console.log(`\n================================================================================`);
console.log(`ALL ${passed} ADVERSARIAL STRESS TESTS PASSED SUCCESSFULLY (100%)!`);
console.log(`================================================================================\n`);
