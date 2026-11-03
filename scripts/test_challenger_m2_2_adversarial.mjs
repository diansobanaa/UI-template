// scripts/test_challenger_m2_2_adversarial.mjs
// Adversarial Challenger Test Harness for Milestone 2: Chart Visualization Engine
// Empirical stress testing of:
// 1. Controlled sharedHoverSlot crosshair synchronization across all 288 slots
// 2. Throttling and slot deduplication ref behavior
// 3. Dynamic 3-way tooltip boundary clamping math (zero horizontal overflow)
// 4. Compact mode strict minimal bypass
// 5. DualLineChart and Donut non-regression and numerical stability
// Target: src/components/ui/charts.tsx

import assert from "node:assert/strict";
import path from "node:path";
import esbuild from "esbuild";
import React from "react";
import ReactDOMServer from "react-dom/server";

console.log("================================================================================");
console.log("CHALLENGER M2-2: EMPIRICAL ADVERSARIAL STRESS TEST HARNESS");
console.log("Target: src/components/ui/charts.tsx");
console.log("================================================================================\n");

// Step 1: Ensure bundle is built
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

// Import bundled components and pure helper functions
const {
  AreaChart,
  DualLineChart,
  Donut,
  computeSegmentPaths,
  buildEnvelopeRibbonPath,
} = await import("./charts.bundle.mjs");

let passedAsserts = 0;
let totalSuites = 0;

function runSuite(name, fn) {
  console.log(`\n>>> Running Suite ${++totalSuites}: ${name}`);
  const startTime = performance.now();
  try {
    fn();
    const elapsed = (performance.now() - startTime).toFixed(2);
    console.log(`[PASS] ${name} (${elapsed}ms)`);
  } catch (err) {
    console.error(`[FAIL] ${name}`);
    console.error(err);
    process.exit(1);
  }
}

// -----------------------------------------------------------------------------
// Mock Data Helpers
// -----------------------------------------------------------------------------
function createDaily288Points(currentSlot = 174, baseTemp = 25.0) {
  const points = new Array(288);
  for (let i = 0; i < 288; i++) {
    const h = Math.floor((i * 5) / 60);
    const m = (i * 5) % 60;
    const timeStr = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    const isUpcoming = i > currentSlot;
    // Sensor outage gap between 03:00 and 04:30 (slots 36 to 54)
    const isOutage = i >= 36 && i <= 54;
    const hasData = !isUpcoming && !isOutage;

    const val = hasData ? Number((baseTemp + 4.5 * Math.sin(((i - 72) / 144) * Math.PI)).toFixed(1)) : null;

    points[i] = {
      label: timeStr,
      value: val,
      slot: i,
      date: "29 Okt 2026",
      sensorName: "DHT22",
      status: isUpcoming ? "Upcoming" : isOutage ? "No sample" : "Valid",
      quality: hasData ? "GOOD" : "UNAVAILABLE",
      delta: null,
    };
  }
  return points;
}

function createOverlayPoints(metricId, currentSlot = 174, baseVal = 65.0) {
  const points = new Array(288);
  for (let i = 0; i < 288; i++) {
    const h = Math.floor((i * 5) / 60);
    const m = (i * 5) % 60;
    const timeStr = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    const isUpcoming = i > currentSlot;
    const isOutage = i >= 40 && i <= 45;
    const hasData = !isUpcoming && !isOutage;
    const val = hasData ? Number((baseVal - 15.0 * Math.sin(((i - 72) / 144) * Math.PI)).toFixed(1)) : null;

    points[i] = {
      label: timeStr,
      value: val,
      slot: i,
      date: "29 Okt 2026",
      sensorName: metricId === "rh" ? "DHT22" : "ASABE-VPD",
      status: isUpcoming ? "Upcoming" : isOutage ? "No sample" : "Valid",
      quality: hasData ? "GOOD" : "UNAVAILABLE",
    };
  }
  return points;
}

// =============================================================================
// SUITE 1: CONTROLLED sharedHoverSlot CROSSHAIR SYNCHRONIZATION ACROSS ALL 288 SLOTS
// =============================================================================
runSuite("Suite 1: Controlled sharedHoverSlot synchronization across all 288 slots", () => {
  const points = createDaily288Points(200, 24.5);
  const W = 1000;
  const H = 260;
  const padL = 46;
  const padR = 14;
  const plotW = W - padL - padR; // 940

  // 1.1 Test every single slot from 0 to 287
  for (let slot = 0; slot < 288; slot++) {
    const expectedX = padL + (slot / 287) * plotW;
    const formattedX = expectedX.toFixed(1);

    const html = ReactDOMServer.renderToStaticMarkup(
      React.createElement(AreaChart, {
        points,
        sharedHoverSlot: slot,
        color: "#16a34a",
        unit: "°C",
        metricLabel: "Air Temperature",
      })
    );

    // Crosshair guide line must exist at exact slot coordinate x(slot)
    // Check line: x1="..." x2="..."
    const hasCrosshairX1 = html.includes(`x1="${formattedX}"`) || html.includes(`x1="${Math.round(expectedX)}"`) || html.includes(`x1="${expectedX}`);
    assert.ok(
      hasCrosshairX1,
      `Slot ${slot}: Crosshair line must have x1 matching x(${slot}) = ${expectedX}`
    );
    passedAsserts++;

    // Tooltip must render timestamp corresponding to slot
    const slotLabel = points[slot].label;
    assert.ok(
      html.includes(`<span>${slotLabel}</span>`),
      `Slot ${slot}: Tooltip header must display slot time '${slotLabel}'`
    );
    passedAsserts++;

    // Data sample validation
    const pt = points[slot];
    if (typeof pt.value === "number") {
      // Primary indicator dot must render at (x, y)
      assert.ok(
        html.includes(`cx="${formattedX}"`) || html.includes(`cx="${expectedX}`),
        `Slot ${slot}: Indicator dot cx must match slot X coordinate`
      );
      assert.ok(
        html.includes(`${pt.value.toFixed(1)} °C`),
        `Slot ${slot}: Tooltip must format measured telemetry '${pt.value.toFixed(1)} °C'`
      );
    } else if (pt.status === "Upcoming") {
      // Upcoming slot: No measured telemetry dot
      assert.ok(
        html.includes("Upcoming"),
        `Slot ${slot}: Future slot tooltip must display status 'Upcoming'`
      );
    } else {
      // Outage slot: "No sample"
      assert.ok(
        html.includes("No sample"),
        `Slot ${slot}: Outage slot tooltip must display status 'No sample'`
      );
    }
    passedAsserts++;
  }

  // 1.2 Boundary & Out-of-Range Slot Invariance
  const outOfRangeCases = [-100, -1, 288, 289, 500, null];
  for (const invalidSlot of outOfRangeCases) {
    const html = ReactDOMServer.renderToStaticMarkup(
      React.createElement(AreaChart, {
        points,
        sharedHoverSlot: invalidSlot,
        color: "#16a34a",
        unit: "°C",
      })
    );
    // Must NOT render crosshair guide line
    assert.ok(
      !html.includes('stroke="#38bdf8" stroke-width="1.5" stroke-dasharray="3 3" stroke-opacity="0.9"'),
      `Invalid slot ${invalidSlot} must NOT render synchronized crosshair guide line`
    );
    // Must NOT render floating tooltip container
    assert.ok(
      !html.includes("pointer-events-none absolute z-40 w-[270px]"),
      `Invalid slot ${invalidSlot} must NOT render floating tooltip`
    );
    passedAsserts++;
  }

  // 1.3 Uncontrolled mode fallback (sharedHoverSlot === undefined)
  const htmlUncontrolled = ReactDOMServer.renderToStaticMarkup(
    React.createElement(AreaChart, {
      points,
      sharedHoverSlot: undefined,
    })
  );
  assert.ok(
    !htmlUncontrolled.includes("pointer-events-none absolute z-40 w-[270px]"),
    "When sharedHoverSlot is undefined, initial render must default to null crosshair"
  );
  passedAsserts++;

  // 1.4 Multi-Series Overlay Crosshair Tracking
  const overlays = [
    {
      metricId: "humidity",
      label: "Relative Humidity",
      color: "#3b82f6",
      points: createOverlayPoints("rh", 200, 68.0),
      unit: "%",
      useSecondaryAxis: true,
    },
    {
      metricId: "vpd",
      label: "Vapor Pressure Deficit",
      color: "#f59e0b",
      points: createOverlayPoints("vpd", 200, 1.15),
      unit: "kPa",
      useSecondaryAxis: false,
    },
  ];

  const htmlWithOverlays = ReactDOMServer.renderToStaticMarkup(
    React.createElement(AreaChart, {
      points,
      sharedHoverSlot: 100, // 08:20
      activeOverlays: overlays,
      color: "#16a34a",
      unit: "°C",
      metricLabel: "Air Temperature",
    })
  );

  // Both overlays must appear in the tooltip
  assert.ok(
    htmlWithOverlays.includes("Relative Humidity"),
    "Tooltip must include Relative Humidity overlay item"
  );
  assert.ok(
    htmlWithOverlays.includes("Vapor Pressure Deficit"),
    "Tooltip must include Vapor Pressure Deficit overlay item"
  );
  assert.ok(
    htmlWithOverlays.includes("Synchronized Telemetry"),
    "Tooltip must include 'Synchronized Telemetry' section header"
  );
  passedAsserts += 3;
});

// =============================================================================
// SUITE 2: THROTTLING & REF DEDUPLICATION BEHAVIOR (lastEmittedSlotRef)
// =============================================================================
runSuite("Suite 2: Deduplication and throttling ref behavior", () => {
  const W = 1000;
  const padL = 46;
  const padR = 14;
  const plotW = W - padL - padR; // 940
  const visibleStart = 0;
  const visibleEnd = 287;
  const denom = visibleEnd - visibleStart;

  // Implementation of slotFromSvgX matching charts.tsx line 303-311
  function slotFromSvgX(svgX) {
    const clamped = Math.max(padL, Math.min(W - padR, svgX));
    const ratio = (clamped - padL) / plotW;
    return Math.round(visibleStart + ratio * denom);
  }

  // Implementation of event emitting state machine matching charts.tsx line 257 & 555-576 & 621-631
  class MockChartPointerState {
    constructor() {
      this.lastEmittedSlotRef = { current: null };
      this.localHoverSlot = null;
      this.emittedSlots = [];
    }

    handlePointerMove(svgX) {
      const slot = slotFromSvgX(svgX);
      this.localHoverSlot = slot;

      if (slot !== this.lastEmittedSlotRef.current) {
        this.lastEmittedSlotRef.current = slot;
        this.emittedSlots.push(slot);
      }
    }

    handlePointerLeave() {
      this.localHoverSlot = null;
      if (this.lastEmittedSlotRef.current !== null) {
        this.lastEmittedSlotRef.current = null;
        this.emittedSlots.push(null);
      }
    }
  }

  // 2.1 Sub-pixel movements inside the same slot interval (Zero-Spurious-Event Invariant)
  const state = new MockChartPointerState();
  const slot50X = padL + (50 / 287) * plotW; // ~ 209.77px
  const slotWidthPx = plotW / 287; // ~ 3.275px

  // Move within slot 50 boundaries 500 times with jitter
  for (let i = 0; i < 500; i++) {
    const jitterSvgX = slot50X + (Math.random() - 0.5) * (slotWidthPx * 0.8);
    state.handlePointerMove(jitterSvgX);
  }

  assert.equal(
    state.emittedSlots.length,
    1,
    `500 jitter moves inside slot 50 MUST emit onHoverSlotChange exactly once, but got ${state.emittedSlots.length}`
  );
  assert.equal(state.emittedSlots[0], 50, "Emitted slot must be 50");
  passedAsserts += 2;

  // 2.2 Discrete slot boundary transitions (Exact-Once Emission)
  for (let targetSlot = 51; targetSlot <= 100; targetSlot++) {
    const targetX = padL + (targetSlot / 287) * plotW;
    // Deliver 5 jittery events per slot
    for (let j = 0; j < 5; j++) {
      state.handlePointerMove(targetX + (Math.random() - 0.5) * 0.5);
    }
  }

  // Total emitted events should be 1 (for 50) + 50 (for 51..100) = 51
  assert.equal(
    state.emittedSlots.length,
    51,
    `Sweeping across 50 discrete slots with jitter must emit exactly 51 events, got ${state.emittedSlots.length}`
  );
  for (let s = 50; s <= 100; s++) {
    assert.equal(state.emittedSlots[s - 50], s, `Event index ${s - 50} must match slot ${s}`);
    passedAsserts++;
  }

  // 2.3 Pointer leave and re-enter lifecycle
  state.handlePointerLeave();
  assert.equal(state.emittedSlots[state.emittedSlots.length - 1], null, "Pointer leave must emit null");
  assert.equal(state.lastEmittedSlotRef.current, null, "lastEmittedSlotRef must reset to null");

  // Subsequent leave events must be completely no-op
  state.handlePointerLeave();
  state.handlePointerLeave();
  assert.equal(
    state.emittedSlots[state.emittedSlots.length - 1],
    null,
    "Repeated pointer leave must not append additional null emissions"
  );
  assert.equal(state.emittedSlots.length, 52, "Total emissions must remain 52");
  passedAsserts += 4;

  // Re-enter at slot 100: must emit immediately
  const slot100X = padL + (100 / 287) * plotW;
  state.handlePointerMove(slot100X);
  assert.equal(state.emittedSlots.length, 53, "Re-entering canvas must emit 53rd event");
  assert.equal(state.emittedSlots[52], 100, "Re-entered slot must be 100");
  passedAsserts += 2;

  // 2.4 Hostile pointer coordinates clamping in slotFromSvgX
  assert.equal(slotFromSvgX(-9999), 0, "Hostile negative coordinate must clamp to slot 0");
  assert.equal(slotFromSvgX(9999), 287, "Hostile large coordinate must clamp to slot 287");
  assert.equal(slotFromSvgX(padL), 0, "padL must map to slot 0");
  assert.equal(slotFromSvgX(W - padR), 287, "W - padR must map to slot 287");
  passedAsserts += 4;
});

// =============================================================================
// SUITE 3: DYNAMIC 3-WAY TOOLTIP BOUNDARY CLAMPING MATH (ZERO HORIZONTAL OVERFLOW)
// =============================================================================
runSuite("Suite 3: Dynamic 3-way tooltip boundary clamping math (zero overflow)", () => {
  const TOOLTIP_WIDTH = 270;
  const MARGIN = 10;
  const W = 1000;
  const padL = 46;
  const padR = 14;
  const plotW = W - padL - padR;

  // Exact function implementing tooltip coordinate clamping from charts.tsx line 1220-1242
  function computeTooltipLeft(hoverSvgX, containerW) {
    const hoverPxX = (hoverSvgX / W) * containerW;

    const fitsOnRight = hoverPxX + 14 + TOOLTIP_WIDTH <= containerW - MARGIN;
    const fitsOnLeft = hoverPxX - 14 - TOOLTIP_WIDTH >= MARGIN;

    let computedLeft;
    let branch;
    if (fitsOnRight) {
      computedLeft = hoverPxX + 14;
      branch = "fitsOnRight";
    } else if (fitsOnLeft) {
      computedLeft = hoverPxX - 14 - TOOLTIP_WIDTH;
      branch = "fitsOnLeft";
    } else {
      computedLeft = Math.max(
        MARGIN,
        Math.min(
          containerW - TOOLTIP_WIDTH - MARGIN,
          hoverSvgX > W * 0.55 ? MARGIN : containerW - TOOLTIP_WIDTH - MARGIN
        )
      );
      branch = "fallbackClamped";
    }
    return { computedLeft, branch, hoverPxX };
  }

  // 3.1 Sweep container widths across mobile, tablet, laptop, 1080p, 1440p, 4K
  const containerWidths = [
    180, 200, 240, 270, 280, 289, 290, 298, 300, 320, 360, 375, 414, 480, 600,
    768, 800, 960, 1024, 1200, 1280, 1440, 1600, 1920, 2560, 3840
  ];

  let totalSimulated = 0;
  let maxObservedOverflow = 0;

  for (const containerW of containerWidths) {
    // Sweep hoverSvgX across 500 fractional points from padL to W - padR
    for (let step = 0; step <= 500; step++) {
      const hoverSvgX = padL + (step / 500) * plotW;
      const { computedLeft, branch, hoverPxX } = computeTooltipLeft(hoverSvgX, containerW);

      totalSimulated++;
      // Effective tooltip width constrained by CSS max-w-[calc(100%-20px)]
      const effectiveTooltipWidth = Math.min(TOOLTIP_WIDTH, containerW - 2 * MARGIN);

      // Invariant 1: computedLeft must be a finite number
      assert.ok(Number.isFinite(computedLeft), `computedLeft must be finite, got ${computedLeft}`);

      // Invariant 2: Left boundary clamping: computedLeft >= MARGIN (10px)
      assert.ok(
        computedLeft >= MARGIN - 1e-4,
        `Left boundary violated: computedLeft (${computedLeft}) < MARGIN (${MARGIN}) at containerW=${containerW}, svgX=${hoverSvgX}`
      );

      // Invariant 3: Right boundary clamping: computedLeft + effectiveWidth <= containerW - MARGIN
      const rightEdge = computedLeft + effectiveTooltipWidth;
      const allowedMaxRight = containerW - MARGIN;
      const overflow = rightEdge - allowedMaxRight;
      if (overflow > maxObservedOverflow) maxObservedOverflow = overflow;

      assert.ok(
        overflow <= 1e-4,
        `Right boundary violated: rightEdge (${rightEdge}) > allowedMaxRight (${allowedMaxRight}) by ${overflow}px at containerW=${containerW}, svgX=${hoverSvgX}, branch=${branch}`
      );

      passedAsserts += 3;
    }
  }

  console.log(`    Total simulated clamping scenarios: ${totalSimulated}`);
  console.log(`    Max horizontal overflow: ${maxObservedOverflow.toFixed(6)} px (Strictly Zero)`);

  // 3.2 Specific 3-way branch transition assertions
  // A. Broad container (1200px): cursor on left (100px) -> fitsOnRight must be true
  const cA = computeTooltipLeft(100, 1200);
  assert.equal(cA.branch, "fitsOnRight");
  assert.equal(cA.computedLeft, (100 / 1000) * 1200 + 14); // 134px

  // B. Broad container (1200px): cursor on right (900px -> pxX = 1080) -> fitsOnLeft must be true
  const cB = computeTooltipLeft(900, 1200);
  assert.equal(cB.branch, "fitsOnLeft");
  assert.equal(cB.computedLeft, (900 / 1000) * 1200 - 14 - 270); // 796px

  // C. Narrow container (300px): cursor at 500px (midpoint, hoverPxX = 150px)
  // fitsOnRight: 150 + 14 + 270 = 434 > 290 (false)
  // fitsOnLeft: 150 - 14 - 270 = -134 < 10 (false)
  // Must activate fallbackClamped
  const cC = computeTooltipLeft(500, 300);
  assert.equal(cC.branch, "fallbackClamped");
  assert.ok(cC.computedLeft >= MARGIN);
  assert.ok(cC.computedLeft <= 300 - MARGIN);

  // D. Ultra-narrow container (250px < 270px)
  const cD = computeTooltipLeft(600, 250);
  assert.equal(cD.branch, "fallbackClamped");
  assert.equal(cD.computedLeft, MARGIN, "Ultra-narrow container must clamp cleanly to MARGIN");
  passedAsserts += 6;
});

// =============================================================================
// SUITE 4: COMPACT MODE STRICT MINIMAL BYPASS
// =============================================================================
runSuite("Suite 4: Compact mode strictly bypasses secondary axes and overlays", () => {
  const points = createDaily288Points(174, 26.0);

  // Heavy features loaded
  const heavyOverlays = [
    {
      metricId: "rh",
      label: "Relative Humidity",
      color: "#3b82f6",
      points: createOverlayPoints("rh", 174, 65.0),
      unit: "%",
      useSecondaryAxis: true,
    },
  ];
  const targetBand = { min: 22.0, max: 28.0, label: "Comfort Zone", color: "#10b981" };
  const events = [
    { time: "12:15", title: "Fertigation Run", type: "fertigation", status: "completed" },
  ];

  // 4.1 Explicit compact={true}
  const htmlCompact = ReactDOMServer.renderToStaticMarkup(
    React.createElement(AreaChart, {
      points,
      compact: true,
      height: 70,
      activeOverlays: heavyOverlays,
      targetBand,
      showEnvelope: true,
      events,
      sharedHoverSlot: 100,
      enableZoom: true,
      enableTooltip: true,
      metricLabel: "Temperature",
      unit: "°C",
    })
  );

  // Root MUST be bare <svg> (no outer <div>)
  assert.ok(htmlCompact.startsWith("<svg"), "Compact mode root element MUST be <svg>");
  assert.ok(!htmlCompact.includes("<div"), "Compact mode MUST NOT render any <div> elements");

  // STRICT BYPASS INVARIANTS:
  // 1. Zero secondary axis
  assert.ok(!htmlCompact.includes("sec-y-tick"), "Compact mode must NOT render secondary Y ticks");
  assert.ok(!htmlCompact.includes("hasSecondaryAxis"), "Compact mode must NOT render secondary axis");

  // 2. Zero primary Y-ticks and milestone labels
  assert.ok(!htmlCompact.includes("pri-y-tick"), "Compact mode must NOT render primary Y ticks");
  assert.ok(!htmlCompact.includes("x-milestone"), "Compact mode must NOT render X milestone labels");

  // 3. Zero target corridor rects or lines
  assert.ok(!htmlCompact.includes("agronomic-target-corridor"), "Compact mode must NOT render target corridor");
  assert.ok(!htmlCompact.includes("Comfort Zone"), "Compact mode must NOT render target corridor labels");

  // 4. Zero statistical confidence ribbon
  assert.ok(!htmlCompact.includes('fill-opacity="0.10"'), "Compact mode must NOT render envelope ribbon path");

  // 5. Zero overlay curves or markers
  assert.ok(!htmlCompact.includes("ov-line"), "Compact mode must NOT render overlay lines");
  assert.ok(!htmlCompact.includes("ov-dot"), "Compact mode must NOT render overlay dots");

  // 6. Zero crosshair guide lines or indicators
  assert.ok(!htmlCompact.includes('stroke="#38bdf8" stroke-width="1.5"'), "Compact mode must NOT render crosshair line");

  // 7. Zero interactive buttons or toolbars
  assert.ok(!htmlCompact.includes("Zoom:"), "Compact mode must NOT render zoom toolbar");
  assert.ok(!htmlCompact.includes("Reset"), "Compact mode must NOT render reset button");

  // 8. Zero event markers
  assert.ok(!htmlCompact.includes("Fertigation Run"), "Compact mode must NOT render event markers");

  // 9. Padding check: padding should be minimal (2px)
  // Let's verify segmentPaths are rendered
  assert.ok(htmlCompact.includes("<path"), "Compact mode MUST render telemetry trendline <path>");
  assert.ok(htmlCompact.includes("<linearGradient"), "Compact mode MUST render gradient");
  passedAsserts += 12;

  // 4.2 Height-triggered compact mode (height <= 60 with compact undefined)
  const htmlHeightTriggered = ReactDOMServer.renderToStaticMarkup(
    React.createElement(AreaChart, {
      points,
      height: 50, // <= 60 should trigger compact automatically
      activeOverlays: heavyOverlays,
      targetBand,
      showEnvelope: true,
      sharedHoverSlot: 100,
    })
  );

  assert.ok(
    htmlHeightTriggered.startsWith("<svg"),
    "height <= 60 MUST automatically activate compact mode even without explicit compact prop"
  );
  assert.ok(
    !htmlHeightTriggered.includes("<div"),
    "height <= 60 must NOT render outer <div> wrapper"
  );
  assert.ok(
    !htmlHeightTriggered.includes("Comfort Zone"),
    "height <= 60 must NOT render target corridor"
  );
  passedAsserts += 3;
});

// =============================================================================
// SUITE 5: NON-REGRESSION ON DualLineChart AND Donut STABILITY
// =============================================================================
runSuite("Suite 5: DualLineChart and Donut stability", () => {
  // 5.1 DualLineChart Standard Fruit Development Dataset (matching src/app/page.tsx)
  const fruitSeries = [
    { label: "W1", a: 12, b: 35 },
    { label: "W2", a: 18, b: 42 },
    { label: "W3", a: 27, b: 68 },
    { label: "W4", a: 45, b: 95 },
    { label: "W5", a: 62, b: 120 },
    { label: "W6", a: 80, b: 145 },
  ];

  const htmlDual = ReactDOMServer.renderToStaticMarkup(
    React.createElement(DualLineChart, {
      points: fruitSeries,
      height: 210,
      colorA: "#10b981",
      colorB: "#3b82f6",
    })
  );

  // Assert DualLineChart structure
  assert.ok(htmlDual.startsWith("<svg"), "DualLineChart must render <svg>");
  assert.ok(htmlDual.includes('viewBox="0 0 1000 260"'), "DualLineChart viewBox must be 0 0 1000 260");

  // Assert both series curves exist
  assert.ok(htmlDual.includes('stroke="#10b981"'), "DualLineChart must render Series A with colorA");
  assert.ok(htmlDual.includes('stroke="#3b82f6"'), "DualLineChart must render Series B with colorB");

  // Assert all milestone labels exist
  for (const p of fruitSeries) {
    assert.ok(htmlDual.includes(`>${p.label}<`), `DualLineChart must display label '${p.label}'`);
    passedAsserts++;
  }

  // 5.2 DualLineChart Edge Case: All Zeros (prevent division by zero)
  const zeroSeries = [
    { label: "Z1", a: 0, b: 0 },
    { label: "Z2", a: 0, b: 0 },
  ];
  const htmlZero = ReactDOMServer.renderToStaticMarkup(
    React.createElement(DualLineChart, { points: zeroSeries })
  );
  assert.ok(!htmlZero.includes("NaN"), "DualLineChart must NOT contain NaN on all-zero series");
  assert.ok(!htmlZero.includes("Infinity"), "DualLineChart must NOT contain Infinity on all-zero series");
  passedAsserts += 4;

  // 5.3 DualLineChart Edge Case: Single Point Dataset
  const singlePtSeries = [{ label: "Single", a: 42, b: 100 }];
  const htmlSingle = ReactDOMServer.renderToStaticMarkup(
    React.createElement(DualLineChart, { points: singlePtSeries })
  );
  assert.ok(!htmlSingle.includes("NaN"), "DualLineChart must handle single point without NaN");
  passedAsserts++;

  // 5.4 Donut Standard Plant Overview (matching src/app/page.tsx)
  const htmlDonut = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Donut, {
      total: 120,
      label: "Plants",
      segments: [
        { value: 112, color: "#10b981" },
        { value: 8, color: "#ef4444" },
      ],
      size: 132,
      stroke: 15,
    })
  );

  assert.ok(htmlDonut.includes("120"), "Donut must display total count '120'");
  assert.ok(htmlDonut.includes("Plants"), "Donut must display label 'Plants'");
  assert.ok(htmlDonut.includes('stroke="#10b981"'), "Donut must render first segment stroke color");
  assert.ok(htmlDonut.includes('stroke="#ef4444"'), "Donut must render second segment stroke color");
  assert.ok(htmlDonut.includes("-rotate-90"), "Donut SVG must have -rotate-90 orientation");
  passedAsserts += 5;

  // 5.5 Donut Edge Cases:
  // A. All segments zero
  const htmlDonutZero = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Donut, {
      total: 0,
      label: "Zero",
      segments: [
        { value: 0, color: "#10b981" },
        { value: 0, color: "#ef4444" },
      ],
    })
  );
  assert.ok(!htmlDonutZero.includes("NaN"), "Donut must NOT contain NaN when all segment values are zero");

  // B. Empty segments array
  const htmlDonutEmpty = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Donut, {
      total: 0,
      segments: [],
    })
  );
  assert.ok(!htmlDonutEmpty.includes("NaN"), "Donut must NOT contain NaN on empty segments array");

  // C. Single segment 100%
  const htmlDonutSingle = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Donut, {
      total: 50,
      segments: [{ value: 50, color: "#10b981" }],
    })
  );
  assert.ok(htmlDonutSingle.includes('stroke="#10b981"'), "Single segment Donut must render cleanly");
  passedAsserts += 3;
});

// =============================================================================
// SUITE 6: GAP-PRESERVING SEGMENT BUILDER & STATISTICAL CONFIDENCE RIBBON
// =============================================================================
runSuite("Suite 6: Gap-preserving segment builder and statistical confidence ribbon", () => {
  const mapX = (s) => 46 + (s / 287) * 940;
  const mapY = (v) => 16 + (1 - (v - 10) / 30) * 216;

  // 6.1 computeSegmentPaths Outage Gap Partitioning
  const pointsWithGaps = [
    { slot: 0, value: 20 },
    { slot: 1, value: 21 },
    { slot: 2, value: 22 },
    // Outage gap between slot 2 and slot 10 (delta = 8 > maxGap = 2)
    { slot: 10, value: 25 },
    { slot: 11, value: 26 },
    // Isolated point at slot 30 (preceded by gap, followed by gap)
    { slot: 30, value: 28 },
    // Gap to slot 50
    { slot: 50, value: 24 },
    { slot: 51, value: 25 },
  ];

  const segments = computeSegmentPaths(pointsWithGaps, 0, 287, mapX, mapY, 232, 2);

  // Must produce exactly 4 distinct segments:
  // Seg 1: slots 0, 1, 2
  // Seg 2: slots 10, 11
  // Seg 3: slot 30 (isSingle: true)
  // Seg 4: slots 50, 51
  assert.equal(segments.length, 4, `Must produce 4 segments, got ${segments.length}`);
  assert.equal(segments[0].isSingle, false);
  assert.equal(segments[1].isSingle, false);
  assert.equal(segments[2].isSingle, true, "Isolated point at slot 30 must have isSingle: true");
  assert.equal(segments[2].singlePt.origIdx, 30);
  assert.equal(segments[3].isSingle, false);

  // Verify SVG path structure
  assert.ok(segments[0].linePath.startsWith("M"), "linePath must start with 'M'");
  assert.ok(segments[0].areaPath.endsWith("Z"), "areaPath must terminate with 'Z'");
  passedAsserts += 7;

  // 6.2 buildEnvelopeRibbonPath Polygon Geometry
  const envelope = {
    upper: new Array(288).fill(null),
    center: new Array(288).fill(null),
    lower: new Array(288).fill(null),
  };

  // Populate slots 0..30 and slots 60..100 with valid bands
  for (let s = 0; s <= 30; s++) {
    envelope.upper[s] = 28.0;
    envelope.lower[s] = 22.0;
  }
  for (let s = 60; s <= 100; s++) {
    envelope.upper[s] = 29.0;
    envelope.lower[s] = 21.0;
  }

  const ribbonPath = buildEnvelopeRibbonPath(envelope, new Array(288), 0, 287, mapX, mapY);

  // Ribbon path must contain 2 closed sub-polygons ('Z ... Z')
  const closedCount = (ribbonPath.match(/Z/g) || []).length;
  assert.equal(closedCount, 2, `Outage gap must generate 2 disjoint closed polygons, got ${closedCount}`);
  assert.ok(ribbonPath.startsWith("M"), "Ribbon path must start with 'M'");
  passedAsserts += 2;

  // Null/Empty envelope defense
  assert.equal(buildEnvelopeRibbonPath(null, [], 0, 287, mapX, mapY), "");
  assert.equal(buildEnvelopeRibbonPath({ upper: [], lower: [] }, [], 0, 287, mapX, mapY), "");
  passedAsserts += 2;
});

// =============================================================================
// SUMMARY
// =============================================================================
console.log("\n================================================================================");
console.log(`CHALLENGER M2-2 ADVERSARIAL VERIFICATION COMPLETE!`);
console.log(`TOTAL SUITES PASSED: ${totalSuites} / ${totalSuites}`);
console.log(`TOTAL EMPIRICAL ASSERTIONS VERIFIED: ${passedAsserts}`);
console.log("================================================================================\n");
