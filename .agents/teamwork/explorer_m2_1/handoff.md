# Handoff Report: SVG Multi-Series Overlay Curves, Secondary Y-Axis Coordinate Scaling & Gap Preservation

**Agent**: `explorer_m2_1`  
**Milestone**: Milestone 2 — Chart Visualization Engine  
**Target File**: `src/components/ui/charts.tsx`  
**Date**: 2026-10-29  

---

## 1. Observation

### 1.1 Existing Layout & Coordinate Mapping Architecture
- In `src/components/ui/charts.tsx:73-82`, the coordinate system constants for `AreaChart` are defined as:
  ```typescript
  const isCompact = compact || height <= 60;
  const W = 1000;
  const H = 260;
  const padL = isCompact ? 2 : 46;
  const padR = isCompact ? 2 : 14;
  const padT = isCompact ? 2 : 16;
  const padB = isCompact ? 2 : 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  ```
- In `src/components/ui/charts.tsx:129-146`, the horizontal coordinate mapping is defined as:
  ```typescript
  const x = useCallback(
    (slotIdx: number) => {
      const denom = Math.max(1, visibleEnd - visibleStart);
      const ratio = (slotIdx - visibleStart) / denom;
      return padL + ratio * plotW;
    },
    [visibleStart, visibleEnd, padL, plotW]
  );

  const slotFromSvgX = useCallback(
    (svgX: number) => {
      const clamped = Math.max(padL, Math.min(W - padR, svgX));
      const ratio = (clamped - padL) / plotW;
      const denom = Math.max(1, visibleEnd - visibleStart);
      return Math.round(visibleStart + ratio * denom);
    },
    [padL, padR, plotW, visibleStart, visibleEnd]
  );
  ```
- In `src/components/ui/charts.tsx:149-169`, primary Y-domain and mapping are defined as:
  ```typescript
  const effectivePointsForY = visibleValidPoints.length > 0 ? visibleValidPoints : allValidPoints;
  const { min, max } = useMemo(() => {
    if (effectivePointsForY.length === 0) return { min: 0, max: 10 };
    const values = effectivePointsForY.map((p) => p.value);
    let vMin = Math.min(...values);
    let vMax = Math.max(...values);
    if (vMax === vMin) {
      vMax += 1;
      vMin -= 1;
    }
    const pad = (vMax - vMin) * 0.12;
    return {
      min: Math.floor(vMin - pad),
      max: Math.ceil(vMax + pad),
    };
  }, [effectivePointsForY]);

  const y = useCallback(
    (v: number) => padT + (1 - (v - min) / Math.max(1, max - min)) * plotH,
    [padT, plotH, min, max]
  );
  ```

### 1.2 Limitation: MultiSeries is Currently Only Present in the Hover Tooltip
- In `src/components/ui/charts.tsx:39`, `multiSeries?: MultiSeriesSpec[]` is declared on `AreaChartProps`.
- In `src/components/ui/charts.tsx:768-797`, `multiSeries` is consumed strictly within the floating tooltip (`<div>Synchronized Telemetry</div>`).
- There are currently **zero physical SVG `<path>` curves** rendered on the canvas for secondary series.
- In `src/components/ui/charts.tsx:824-889`, a separate component `DualLineChart` exists with dual axes (`padL = 42, padR = 46`), but `AreaChart` has neither a secondary Y-axis nor secondary curve drawing.

### 1.3 Outage Gap Preservation Mechanism in Existing Code
- In `src/components/ui/charts.tsx:171-202`, continuous data segments are extracted using a gap threshold (`maxGap = 2`):
  ```typescript
  const segmentPaths = useMemo(() => {
    const maxGap = isDaily288 ? 2 : 2;
    const segments: Array<Array<typeof allValidPoints[0]>> = [];
    let curSeg: Array<typeof allValidPoints[0]> = [];

    for (let i = 0; i < visibleValidPoints.length; i++) {
      const pt = visibleValidPoints[i];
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
      const linePath = seg.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.origIdx).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
      const firstX = x(seg[0].origIdx).toFixed(1);
      const lastX = x(seg[seg.length - 1].origIdx).toFixed(1);
      const areaPath = `${linePath} L${lastX},${(H - padB).toFixed(1)} L${firstX},${(H - padB).toFixed(1)} Z`;
      return { linePath, areaPath, isSingle: seg.length === 1, singlePt: seg[0] };
    });
  }, [visibleValidPoints, isDaily288, x, y, H, padB]);
  ```
- This ensures:
  1. Gaps exceeding 2 slots (e.g. sensor offline for >10 mins) are visually empty without false interpolation.
  2. Single isolated points render as `<circle>` markers instead of disappearing.
  3. Future slots (`value: null`) do not draw zero lines.

### 1.4 Architectural Contract Requirements
- `.agents/teamwork/orchestrator_1/PROJECT.md:116-123` defines the authoritative contract for overlays:
  ```typescript
  export interface ActiveOverlaySpec {
    metricId: string;
    label: string;
    color: string;
    points: SeriesPoint[];
    unit: string;
    useSecondaryAxis?: boolean;
    strokeDasharray?: string;
  }
  ```
- `scripts/test_agritech_analytics_math.mjs:407-456` (Tier 1.3) defines the required dual-axis coordinate mapping and normalization:
  ```javascript
  const mapYPrimary = (v) => padT + (1 - (v - min) / (max - min)) * plotH;
  const mapYSecondary = (v) => padT + (1 - (v - secMin) / (secMax - secMin)) * plotH;
  ```

---

## 2. Logic Chain

### 2.1 Dynamic Right-Padding (`padR`) for Secondary Y-Axis
1. Under single-metric mode (`activeOverlays` empty or none with `useSecondaryAxis: true`), right padding is `padR = 14`. This maximizes horizontal plotting space (`plotW = 940`).
2. When secondary axis is enabled (`hasSecondaryAxis = !isCompact && Boolean(activeOverlays?.some(o => o.useSecondaryAxis && o.points?.length))`), right-aligned labels (e.g. `"100%"`, `"1.50"`, `"30°C"`) need horizontal margin.
3. Increasing `padR` to `48` reserves `[952, 1000]` for secondary labels:
   - Axis boundary sits at `W - padR = 1000 - 48 = 952`.
   - Tick label text is placed at `x = W - padR + 8 = 960` with `textAnchor="start"`, taking ~32px of width. `960 + 32 = 992 < 1000`, completely avoiding canvas overflow.
   - Secondary unit indicator sits at `x = W - padR + 8, y = padT - 2` with `textAnchor="start"`.
4. Because `plotW = W - padL - padR` is used uniformly by the `x(slotIdx)` mapper, all series (primary and secondary) share the identical horizontal pixel scale `[padL, W - padR]`.

### 2.2 Secondary Y-Domain Normalization (`[secMin, secMax]`)
1. Filter all points from secondary overlays within the active visible window (`[visibleStart, visibleEnd]`):
   - Fall back to all valid points of the secondary series if the visible window currently contains only nulls.
   - If no valid points exist, default safely to `[secMin: 0, secMax: 100]`.
2. Compute `secMin` and `secMax` with 12% headroom padding:
   ```typescript
   let vMin = Math.min(...values);
   let vMax = Math.max(...values);
   if (vMax === vMin) { vMax += 1; vMin -= 1; }
   const pad = (vMax - vMin) * 0.12 || 1;
   const secMin = Math.floor(vMin - pad);
   const secMax = Math.ceil(vMax + pad);
   ```
3. Mapping function:
   $$ySec(v) = padT + \left(1 - \frac{v - secMin}{\max(1, secMax - secMin)}\right) \times plotH$$
4. **Shared Gridline Harmony**:
   For tick index $i \in [0, yTicks]$, the secondary tick value is:
   $$v_{sec,i} = secMin + \frac{secMax - secMin}{yTicks} \times i$$
   Plugging $v_{sec,i}$ into $ySec$ gives:
   $$ySec(v_{sec,i}) = padT + \left(1 - \frac{i}{yTicks}\right) \times plotH$$
   This is **identically equal** to the vertical pixel position of the primary Y-tick $y(v_{pri,i})$.
   Therefore, the horizontal dashed lines (`strokeDasharray="3 3"`) naturally serve **both left and right axes simultaneously** without creating a cluttered second set of gridlines.

### 2.3 Generalizing `buildSegmentPaths` for Strict Gap Preservation
1. To avoid duplicate logic and ensure exact gap preservation across primary and all secondary curves, extract a reusable helper:
   ```typescript
   function buildSegmentPaths(
     points: SeriesPoint[],
     visibleStart: number,
     visibleEnd: number,
     mapX: (slotIdx: number) => number,
     mapY: (val: number) => number,
     baselineY: number,
     maxGap = 2
   )
   ```
2. When iterating over valid data points, any jump $\Delta slot > maxGap$ causes the previous segment to finish and start a new segment.
3. In SVG output, each segment is rendered as a standalone `<path d={seg.linePath} />`.
4. Result:
   - When a sensor disconnects for $\ge 3$ slots (15 mins), the gap between the two points is left unpainted (no bridge).
   - When a single isolated reading arrives, it renders as a `<circle cx={...} cy={...} r="3" />`.
   - When data ceases at `currentSlot` (future slots are null), the curve stops cleanly at `currentSlot`.

### 2.4 Synchronized Crosshair and Hover Markers
1. When `hoverSlot !== null`:
   - A single vertical guide line runs from $padT$ to $H - padB$ at $x(hoverSlot)$.
   - For the primary series: circle rendered at $(x(hoverSlot), y(activePt.value))$.
   - For each active overlay: circle rendered at $(x(hoverSlot), ov.useSecondaryAxis ? ySec(ovPt.value) : y(ovPt.value))$.
2. This produces a unified multi-metric inspection point matching Grafana/TradingView standard.

### 2.5 Strict Compact Mode Isolation (Zero Regression)
1. In compact sparklines (`isCompact = compact || height <= 60`):
   - `padR = 2`, `padL = 2`, `padT = 2`, `padB = 2`.
   - `hasSecondaryAxis` is forced to `false`.
   - `activeOverlays` are skipped.
   - SVG output contains only `<path d={sp.areaPath} />` and `<path d={sp.linePath} />`.
   - Zero performance impact, zero layout shifts on dashboard carousel cards.

---

## 3. Caveats

- **Multiple Secondary Overlays with Different Units**: If a user enables two secondary overlays with radically different physical scales simultaneously (e.g. Humidity in % [0–100] and VPD in kPa [0–2]), sharing a single secondary axis requires them to fit in the joint secondary domain $[secMin, secMax]$. For optimum legibility, the UI in Milestone 3 should recommend pairing metrics that share domain compatibility or toggling one overlay at a time.
- **Secondary Axis Color Theming**: When a single secondary overlay is active, the right Y-axis tick labels and unit string should adopt the overlay's accent color (e.g. `#0ea5e9` for humidity or `#8b5cf6` for VPD) to visually link the right scale to the curve. If multiple overlays are active on the secondary axis, ticks should fall back to a neutral `#94a3b8` slate.

---

## 4. Conclusion

### 4.1 Recommended Interface Additions in `src/components/ui/charts.tsx`

```typescript
export interface ActiveOverlaySpec {
  metricId: string;
  label: string;
  color: string;
  points: SeriesPoint[];
  unit: string;
  useSecondaryAxis?: boolean;
  strokeDasharray?: string;
  strokeWidth?: number;
}

export interface AreaChartProps {
  points: SeriesPoint[];
  color?: string;
  height?: number;
  yTicks?: number;
  xLabelEvery?: number;
  unit?: string;
  compact?: boolean;
  metricId?: string;
  metricLabel?: string;
  sensorName?: string;
  multiSeries?: MultiSeriesSpec[];
  activeOverlays?: ActiveOverlaySpec[]; // NEW: SVG canvas physical overlay curves
  events?: ChartEventMarker[];
  enableZoom?: boolean;
  enableTooltip?: boolean;
  selectedDate?: string;
  onInteractionChange?: (active: boolean) => void;
  className?: string;
}
```

### 4.2 Exact Coordinate Mapping & Secondary Axis Implementation Proposal

#### A. Layout & Secondary Detection
```typescript
const isCompact = compact || height <= 60;
const hasSecondaryAxis = !isCompact && Boolean(
  activeOverlays?.some((o) => o.useSecondaryAxis && o.points && o.points.length > 0)
);

const W = 1000;
const H = 260;
const padL = isCompact ? 2 : 46;
const padR = isCompact ? 2 : (hasSecondaryAxis ? 48 : 14);
const padT = isCompact ? 2 : 16;
const padB = isCompact ? 2 : 28;
const plotW = W - padL - padR;
const plotH = H - padT - padB;
```

#### B. Secondary Y-Domain Calculation
```typescript
const secondaryValidPoints = useMemo(() => {
  if (!hasSecondaryAxis || !activeOverlays) return [];
  const pts: { origIdx: number; value: number }[] = [];
  for (const ov of activeOverlays) {
    if (ov.useSecondaryAxis && ov.points) {
      ov.points.forEach((p, i) => {
        const idx = p.slot ?? i;
        if (typeof p.value === "number" && Number.isFinite(p.value)) {
          pts.push({ origIdx: idx, value: p.value });
        }
      });
    }
  }
  return pts;
}, [hasSecondaryAxis, activeOverlays]);

const visibleSecondaryPoints = useMemo(() => {
  return secondaryValidPoints.filter((p) => p.origIdx >= visibleStart && p.origIdx <= visibleEnd);
}, [secondaryValidPoints, visibleStart, visibleEnd]);

const effectiveSecondaryPoints = visibleSecondaryPoints.length > 0
  ? visibleSecondaryPoints
  : secondaryValidPoints;

const { secMin, secMax } = useMemo(() => {
  if (!hasSecondaryAxis || effectiveSecondaryPoints.length === 0) {
    return { secMin: 0, secMax: 100 };
  }
  const vals = effectiveSecondaryPoints.map((p) => p.value);
  let vMin = Math.min(...vals);
  let vMax = Math.max(...vals);
  if (vMax === vMin) {
    vMax += 1;
    vMin -= 1;
  }
  const pad = (vMax - vMin) * 0.12 || 1;
  return {
    secMin: Math.floor(vMin - pad),
    secMax: Math.ceil(vMax + pad),
  };
}, [hasSecondaryAxis, effectiveSecondaryPoints]);

const ySec = useCallback(
  (v: number) => padT + (1 - (v - secMin) / Math.max(1, secMax - secMin)) * plotH,
  [padT, plotH, secMin, secMax]
);

const fmtSecY = useCallback(
  (v: number) => {
    if (Math.abs(v) >= 1000) return `${Math.round(v / 100) / 10}k`;
    if (secMax - secMin < 3) return v.toFixed(2);
    return `${Math.round(v * 10) / 10}`;
  },
  [secMin, secMax]
);
```

#### C. Generalized Reusable Segment Path Builder
```typescript
interface SegmentResult {
  linePath: string;
  areaPath: string;
  isSingle: boolean;
  singlePt: { origIdx: number; value: number };
}

function computeSegmentPaths(
  points: SeriesPoint[],
  visibleStart: number,
  visibleEnd: number,
  mapX: (slotIdx: number) => number,
  mapY: (val: number) => number,
  baselineY: number,
  maxGap = 2
): SegmentResult[] {
  const validPts: { origIdx: number; value: number }[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const idx = p.slot ?? i;
    if (idx >= visibleStart && idx <= visibleEnd && typeof p.value === "number" && Number.isFinite(p.value)) {
      validPts.push({ origIdx: idx, value: p.value });
    }
  }

  const segments: Array<Array<{ origIdx: number; value: number }>> = [];
  let curSeg: Array<{ origIdx: number; value: number }> = [];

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
      .map((p, i) => `${i === 0 ? "M" : "L"}${mapX(p.origIdx).toFixed(1)},${mapY(p.value).toFixed(1)}`)
      .join(" ");
    const firstX = mapX(seg[0].origIdx).toFixed(1);
    const lastX = mapX(seg[seg.length - 1].origIdx).toFixed(1);
    const areaPath = `${linePath} L${lastX},${baselineY.toFixed(1)} L${firstX},${baselineY.toFixed(1)} Z`;
    return {
      linePath,
      areaPath,
      isSingle: seg.length === 1,
      singlePt: seg[0],
    };
  });
}
```

#### D. Overlay Curve SVG Rendering
```tsx
{/* Secondary Multi-Series Overlay Curves */}
{!isCompact &&
  activeOverlays?.map((ov) => {
    const ovSegments = computeSegmentPaths(
      ov.points,
      visibleStart,
      visibleEnd,
      x,
      ov.useSecondaryAxis ? ySec : y,
      H - padB,
      isDaily288 ? 2 : 2
    );

    return (
      <g key={`overlay-${ov.metricId}`}>
        {ovSegments.map((sp, idx) =>
          sp.isSingle ? (
            <circle
              key={`ov-dot-${ov.metricId}-${idx}`}
              cx={x(sp.singlePt.origIdx)}
              cy={ov.useSecondaryAxis ? ySec(sp.singlePt.value) : y(sp.singlePt.value)}
              r="3.2"
              fill={ov.color}
            />
          ) : (
            <path
              key={`ov-line-${ov.metricId}-${idx}`}
              d={sp.linePath}
              fill="none"
              stroke={ov.color}
              strokeWidth={ov.strokeWidth ?? 2.0}
              strokeDasharray={ov.strokeDasharray}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              opacity="0.95"
            />
          )
        )}
      </g>
    );
  })}
```

#### E. Secondary Y-Axis Ticks & Unit Rendering
```tsx
{/* Right-Aligned Secondary Y-Axis Ticks */}
{hasSecondaryAxis &&
  Array.from({ length: yTicks + 1 }, (_, i) => {
    const secVal = secMin + ((secMax - secMin) / yTicks) * i;
    const yPos = padT + (1 - i / yTicks) * plotH;
    const firstSecOverlay = activeOverlays?.find((o) => o.useSecondaryAxis);
    const tickColor = firstSecOverlay?.color || "#94a3b8";

    return (
      <text
        key={`sec-y-tick-${i}`}
        x={W - padR + 8}
        y={yPos + 4}
        textAnchor="start"
        fontSize="11"
        fill={tickColor}
        fontWeight="500"
      >
        {fmtSecY(secVal)}
      </text>
    );
  })}

{/* Secondary Metric Unit Indicator in Top-Right */}
{hasSecondaryAxis && (
  <text
    x={W - padR + 8}
    y={padT - 2}
    textAnchor="start"
    fontSize="11"
    fontWeight="600"
    fill={activeOverlays?.find((o) => o.useSecondaryAxis)?.color || "#cbd5e1"}
  >
    {activeOverlays?.find((o) => o.useSecondaryAxis)?.unit || ""}
  </text>
)}
```

---

## 5. Verification Method

### 5.1 Verification Commands
1. **Mathematical Engine Verification**:
   ```powershell
   node scripts/test_agritech_analytics_math.mjs
   ```
   *Expected Result*: PASS (100% of Tiers 1–4 tests pass, total assertion cases $\ge 90$).
2. **TypeScript Compilation Check**:
   ```powershell
   npx tsc --noEmit
   ```
   *Expected Result*: Clean build with 0 type errors.
3. **E2E Contract Verification**:
   ```powershell
   node scripts/verify_e2e_contracts.mjs --mock
   ```
   *Expected Result*: All 28 endpoints verified pass.
4. **Vite Production Build**:
   ```powershell
   npm run build
   ```
   *Expected Result*: Successful singlefile build generation.

### 5.2 Independent Verification Checklist for Implementer
- [ ] Passing an overlay with `useSecondaryAxis: true` automatically expands `padR` to 48.
- [ ] Passing empty or no `activeOverlays` preserves `padR = 14`.
- [ ] Compact mode (`compact={true}` or `height={44}`) strictly uses `padR = 2` and ignores overlays.
- [ ] Disconnected outage gap (e.g. slots 50 and 55 present, slots 51-54 null) produces two distinct `<path>` elements without bridging.
- [ ] Moving hover crosshair renders indicator circles on both primary and overlay curves at identical X position.
