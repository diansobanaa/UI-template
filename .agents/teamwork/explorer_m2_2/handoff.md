# Handoff Report: Statistical Confidence Ribbons, Agronomic Target Corridors & Synchronized Scrubbing

## 1. Observation

### 1.1 Existing Chart Canvas & Coordinate Engine (`src/components/ui/charts.tsx`)
- `src/components/ui/charts.tsx:28-46` defines `AreaChartProps`:
  ```typescript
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
    events?: ChartEventMarker[];
    enableZoom?: boolean;
    enableTooltip?: boolean;
    selectedDate?: string;
    onInteractionChange?: (active: boolean) => void;
    className?: string;
  }
  ```
- `src/components/ui/charts.tsx:73-82` establishes the fixed coordinate system:
  - Width: `W = 1000`, Height: `H = 260`.
  - Normal padding: `padL = 46, padR = 14, padT = 16, padB = 28`.
  - Plot dimensions: `plotW = W - padL - padR = 940`, `plotH = H - padT - padB = 216`.
  - Compact sparkline mode: `padL = 2, padR = 2, padT = 2, padB = 2` when `compact === true` or `height <= 60`.
- `src/components/ui/charts.tsx:129-169` coordinate projection functions:
  ```typescript
  const x = useCallback(
    (slotIdx: number) => {
      const denom = Math.max(1, visibleEnd - visibleStart);
      const ratio = (slotIdx - visibleStart) / denom;
      return padL + ratio * plotW;
    },
    [visibleStart, visibleEnd, padL, plotW]
  );

  const y = useCallback(
    (v: number) => padT + (1 - (v - min) / Math.max(1, max - min)) * plotH,
    [padT, plotH, min, max]
  );
  ```
- `src/components/ui/charts.tsx:91-92, 333-337, 645-664` local hover & tooltip:
  - Hover state is purely local: `const [hoverSlot, setHoverSlot] = useState<number | null>(null);`.
  - Pointer movement updates: `setHoverSlot(slot); setPointerPx(...);`.
  - Crosshair line: `<line x1={x(hoverSlot)} x2={x(hoverSlot)} y1={padT} y2={H - padB} stroke="#38bdf8" strokeWidth="1.5" strokeDasharray="3 3" opacity="0.9" />`.
  - Tooltip position: `tooltipLeft = (x(hoverSlot) / W) * containerW`.

### 1.2 Telemetry Presentation Analytics Engine (`src/lib/telemetry-presentation.ts`)
- `src/lib/telemetry-presentation.ts:680-730` defines target bands:
  ```typescript
  export interface TargetBand {
    min: number;
    max: number;
    label: string;
    color?: string;
  }

  export const AGRONOMIC_TARGET_BANDS: Record<string, TargetBand> = {
    temperature: { min: 20.0, max: 28.0, label: "Optimal Air Temp (20–28°C)", color: "#16a34a" },
    waterTemperature: { min: 18.0, max: 24.0, label: "Optimal Water Temp (18–24°C)", color: "#06b6d4" },
    humidity: { min: 60.0, max: 80.0, label: "Optimal Humidity (60–80%)", color: "#0ea5e9" },
    vpd: { min: 0.80, max: 1.20, label: "Optimal Vegetative VPD (0.8–1.2 kPa)", color: "#10b981" },
    light: { min: 10.0, max: 45.0, label: "Active Photosynthesis (10–45 klux)", color: "#f59e0b" },
    tank: { min: 40.0, max: 90.0, label: "Safe Operating Buffer (40–90%)", color: "#6366f1" },
  };
  ```
- `src/lib/telemetry-presentation.ts:739-788` defines moving statistical envelopes:
  ```typescript
  export interface StatEnvelope {
    upper: (number | null)[];
    center: (number | null)[];
    lower: (number | null)[];
  }

  export function calculateStatisticalEnvelopes(
    points: SeriesPoint[],
    windowSize = 12
  ): StatEnvelope
  ```
  - Calculates rolling min, average, max over a centered sliding window `[i - half, i + half]`.
  - Slots with `status === "Upcoming"` or non-numeric values yield strictly `null` for `upper`, `center`, and `lower`.

### 1.3 Testing Track Specifications (`scripts/test_agritech_analytics_math.mjs`)
- `scripts/test_agritech_analytics_math.mjs:258-282`:
  - `generateRibbonSvgPolygon`: Traces forward along `upper`, then reverse along `lower`, terminating with `Z` (`M ... L ... L ... Z`).
- `scripts/test_agritech_analytics_math.mjs:506-545` (Tier 1.5):
  - Validates corridor coordinate conversion: `rectY = mapY(targetBand.max)`, `rectHeight = mapY(targetBand.min) - mapY(targetBand.max)`.
- `scripts/test_agritech_analytics_math.mjs:546-580` (Tier 1.6):
  - Validates synchronized slot alignment: `slotFromX` maps within `[0, 287]`.

---

## 2. Logic Chain

### 2.1 Statistical Confidence Ribbons: Closed Polygon SVG Geometry ($M \dots L \dots Z$)
1. **Mathematical Requirement**: A confidence ribbon represents a two-dimensional envelope bounded between $Y_{upper}(x)$ and $Y_{lower}(x)$.
2. **SVG Path Geometry**:
   - To render a continuous filled 2D polygon in native SVG without artifacts:
     1. Begin at the start of the upper contour: `M x(s_0), y(upper[s_0])`.
     2. Line-to each subsequent slot along the upper contour: `L x(s_k), y(upper[s_k])`.
     3. Transition directly to the bottom boundary at the last slot: `L x(s_n), y(lower[s_n])`.
     4. Line-to in reverse along the lower contour: `L x(s_{n-1}), y(lower[s_{n-1}]) ... L x(s_0), y(lower[s_0])`.
     5. Close the path back to the origin: `Z`.
3. **Outage Gaps & Upcoming Slot Invariance**:
   - Environmental telemetry series may contain gaps (sensor offline, dropped packets) and future slots (`status: "Upcoming"` with `value: null`).
   - If a single polygon spanned across a null slot, it would draw an erroneous visual bridge across missing data.
   - **Formulation**: The builder must chunk visible indices into contiguous valid runs where both `upper[i]` and `lower[i]` are finite numbers.
   - For each contiguous run where `run.length >= 2`, an independent `M ... L ... Z` sub-path is generated.
   - Disjoint sub-paths are concatenated into a single compound path string (`M ... Z M ... Z`), executed efficiently in a single `<path>` element.
4. **Z-Order Placement**:
   - The ribbon `<path>` must render behind the main series shaded area and trendline, but above the background gridlines and target corridor.
   - `fillOpacity="0.10"` provides an ethereal, frosted confidence corridor that does not obscure the primary metric line.

### 2.2 Agronomic Target Corridors: Guidance Rectangles & Boundary Guides
1. **Mathematical Projection**:
   - Standard commercial greenhouse recipes have optimal target ranges $[V_{min}, V_{max}]$ (e.g. 20.0–28.0 °C for air temperature).
   - In the SVG Cartesian plane with inverted Y (top = 0, bottom = $H$):
     - $y(V_{max})$ has a *smaller* Y coordinate (higher elevation on screen).
     - $y(V_{min})$ has a *larger* Y coordinate (lower elevation on screen).
     - Raw top: $y_{topRaw} = y(V_{max})$.
     - Raw bottom: $y_{bottomRaw} = y(V_{min})$.
2. **Defensive Clamping & Viewport Interlocking**:
   - When zooming into a sub-range (e.g. 24–26 °C) or during an environmental spike (e.g. 35 °C heatwave), $V_{min}$ or $V_{max}$ may fall outside the current visible Y-domain `[min, max]`.
   - Drawing an unclamped rectangle would cause the corridor to spill outside the plot boundaries into the top toolbar or bottom axis text.
   - **Formulation**:
     - Clamped top: $bandTop = \max(padT, \min(H - padB, y_{topRaw}))$.
     - Clamped bottom: $bandBottom = \max(padT, \min(H - padB, y_{bottomRaw}))$.
     - Clamped height: $bandHeight = \max(0, bandBottom - bandTop)$.
     - If $bandHeight === 0$, the target band is completely out-of-frame; the rectangle is not drawn.
3. **Guidance Boundary Lines**:
   - Dashed horizontal boundaries (`strokeDasharray="4 4"`, `strokeWidth="1.2"`) are rendered at $y_{topRaw}$ and $y_{bottomRaw}$.
   - Each line is conditionally rendered only if its raw coordinate lies strictly inside the visible canvas: $y_{raw} \ge padT \land y_{raw} \le H - padB$.
4. **Legibility Badge**:
   - When the corridor height is sufficient ($\ge 16\text{px}$), a right-aligned label badge `<text>` renders at the upper-right corner of the corridor displaying the target label (e.g. "Optimal Air Temp (20–28°C)").

### 2.3 Synchronized Crosshair Scrubbing (`sharedHoverSlot` & `onHoverSlotChange`)
1. **Dual-Mode Architectural Pattern (Controlled & Uncontrolled)**:
   - Standalone chart (e.g. Single Focus view): Operates in uncontrolled mode where `hoverSlot` internal state tracks pointer coordinates.
   - Multi-metric grid (e.g. 6-card Matrix mode): Operates in controlled mode where the parent view holds `sharedHoverSlot` state.
   - **Formulation**:
     ```typescript
     const [localHoverSlot, setLocalHoverSlot] = useState<number | null>(null);
     const effectiveHoverSlot = sharedHoverSlot !== undefined ? sharedHoverSlot : localHoverSlot;
     ```
2. **Sub-Pixel Event Throttling & 60 FPS Smooth Scrubbing**:
   - On a 1000px canvas with 288 slots, each slot occupies ~3.26px.
   - Firing parent callbacks on every micro-pointer movement triggers dozens of redundant re-renders per second across all 6 sibling cards.
   - **Formulation**: Introduce a ref `lastEmittedSlotRef = useRef<number | null>(null)`.
   - In `handlePointerMove`: Calculate `slot = slotFromSvgX(svgX)`. Only if `slot !== lastEmittedSlotRef.current`, update `lastEmittedSlotRef.current = slot`, set `localHoverSlot`, and call `onHoverSlotChange?.(slot)`.
   - On `handlePointerLeave`: Reset `lastEmittedSlotRef.current = null`, set `localHoverSlot = null`, and call `onHoverSlotChange?.(null)`.
3. **Synchronized Visual Elements**:
   - Vertical crosshair line `<line x1={x(effectiveHoverSlot)} ...>` renders in all charts.
   - Main metric pulse dot `<circle cx={x(effectiveHoverSlot)} cy={y(activePt.value)} ...>` locks to the value at `effectiveHoverSlot`.
   - Tooltip positions horizontally at `tooltipLeft = (x(effectiveHoverSlot) / W) * containerW` without requiring mouse coordinates in sibling charts.
   - Tooltip dynamically shows the synchronized readings of all metrics at that exact timestamp.

---

## 3. Caveats

1. **Compact Mode Exemption**: In compact sparkline cards (`compact={true}` or `height <= 60`), statistical envelopes and target corridors must NOT render to prevent visual crowding in a 44px thumbnail.
2. **Zoom Range Decoupling**: When one chart in a matrix is zoomed into a 1H window while siblings remain in full 24H view, a `sharedHoverSlot` that falls outside the zoomed window (`slot < visibleStart || slot > visibleEnd`) must cleanly hide the crosshair in the zoomed chart without error.
3. **Y-Domain Auto-Padding**: When `showEnvelope` is enabled, the statistical envelope's rolling max and min are bounded by the underlying point values. The existing 12% vertical padding in `charts.tsx` (`pad = (vMax - vMin) * 0.12`) provides ample clearance, preventing envelope clipping.

---

## 4. Conclusion

### 4.1 Interface Contracts to Add to `src/components/ui/charts.tsx`

```typescript
import type { TargetBand, StatEnvelope } from "@/lib/telemetry-presentation";
import { calculateStatisticalEnvelopes } from "@/lib/telemetry-presentation";

export interface AreaChartProps {
  // Existing props (preserved 100% for backward compatibility)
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
  events?: ChartEventMarker[];
  enableZoom?: boolean;
  enableTooltip?: boolean;
  selectedDate?: string;
  onInteractionChange?: (active: boolean) => void;
  className?: string;

  // Milestone 2 Additive Extensions:
  /** Renders moving statistics confidence ribbon behind main curve */
  showEnvelope?: boolean;
  /** Renders horizontal shaded agronomic target corridor with dashed guide lines */
  targetBand?: TargetBand;
  /** Synchronized hover slot controlled across multi-metric grid cards */
  sharedHoverSlot?: number | null;
  /** Callback fired when user scrubs to a new slot */
  onHoverSlotChange?: (slot: number | null) => void;
}
```

### 4.2 Closed Polygon Path Builder Implementation

```typescript
/**
 * Constructs an SVG closed polygon path (M ... L ... L ... Z) for confidence ribbons.
 * Handles sensor outage gaps and upcoming slots by generating disjoint sub-polygons.
 */
export function buildEnvelopeRibbonPath(
  envelope: StatEnvelope | null | undefined,
  points: SeriesPoint[],
  visibleStart: number,
  visibleEnd: number,
  x: (slot: number) => number,
  y: (val: number) => number
): string {
  if (!envelope || !envelope.upper || !envelope.lower) return "";
  const n = points.length;
  if (n === 0) return "";

  const segments: string[] = [];
  let curSlots: number[] = [];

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
        segments.push(renderRibbonSegment(curSlots, envelope, x, y));
      }
      curSlots = [];
    }
  }

  if (curSlots.length >= 2) {
    segments.push(renderRibbonSegment(curSlots, envelope, x, y));
  }

  return segments.join(" ");
}

function renderRibbonSegment(
  slots: number[],
  envelope: StatEnvelope,
  x: (slot: number) => number,
  y: (val: number) => number
): string {
  // Trace upper boundary from left to right: M x0,y_u0 L x1,y_u1 ... L xk,y_uk
  const upperCoords = slots.map(
    (s, idx) => `${idx === 0 ? "M" : "L"}${x(s).toFixed(1)},${y(envelope.upper[s] as number).toFixed(1)}`
  );
  // Trace lower boundary in reverse from right to left: L xk,y_lk ... L x0,y_l0
  const lowerCoords = [...slots]
    .reverse()
    .map(
      (s) => `L${x(s).toFixed(1)},${y(envelope.lower[s] as number).toFixed(1)}`
    );
  // Close polygon
  return `${upperCoords.join(" ")} ${lowerCoords.join(" ")} Z`;
}
```

### 4.3 Target Corridor Coordinate Geometry Computation

```typescript
// Inside AreaChart component:
const targetCorridor = useMemo(() => {
  if (!targetBand || isCompact) return null;
  const bMin = Math.min(targetBand.min, targetBand.max);
  const bMax = Math.max(targetBand.min, targetBand.max);

  const yTopRaw = y(bMax);
  const yBottomRaw = y(bMin);

  // Clamp within plot bounding box [padT, H - padB]
  const bandTop = Math.max(padT, Math.min(H - padB, yTopRaw));
  const bandBottom = Math.max(padT, Math.min(H - padB, yBottomRaw));
  const bandHeight = Math.max(0, bandBottom - bandTop);

  const isVisible = bandHeight > 0;
  const showTopLine = yTopRaw >= padT && yTopRaw <= H - padB;
  const showBottomLine = yBottomRaw >= padT && yBottomRaw <= H - padB;
  const bandColor = targetBand.color || "#10b981";

  return {
    bandTop,
    bandBottom,
    bandHeight,
    isVisible,
    showTopLine,
    showBottomLine,
    yTopRaw,
    yBottomRaw,
    bandColor,
    label: targetBand.label,
  };
}, [targetBand, isCompact, y, padT, H, padB]);
```

### 4.4 Synchronized Scrubbing State & Event Handlers

```typescript
// Inside AreaChart component:
const [localHoverSlot, setLocalHoverSlot] = useState<number | null>(null);
const effectiveHoverSlot = sharedHoverSlot !== undefined ? sharedHoverSlot : localHoverSlot;

const lastEmittedSlotRef = useRef<number | null>(null);

const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
  if (isCompact) return;
  const rect = svgRef.current?.getBoundingClientRect();
  if (!rect) return;

  const svgX = ((e.clientX - rect.left) / rect.width) * W;
  const slot = slotFromSvgX(svgX);

  if (dragStartSlot !== null) {
    setDragCurrentSlot(slot);
  }

  if (enableTooltip) {
    setLocalHoverSlot(slot);
    setPointerPx({ x: e.clientX - rect.left, y: e.clientY - rect.top });

    // Deduplicate slot emissions to maintain 60 FPS
    if (slot !== lastEmittedSlotRef.current) {
      lastEmittedSlotRef.current = slot;
      onHoverSlotChange?.(slot);
    }
  }
};

const handlePointerLeave = () => {
  if (!isDragging) {
    setLocalHoverSlot(null);
    setPointerPx(null);
    if (lastEmittedSlotRef.current !== null) {
      lastEmittedSlotRef.current = null;
      onHoverSlotChange?.(null);
    }
    handleInteractionEnd();
  }
};
```

### 4.5 Exact SVG Layering Stack in `AreaChart`

```tsx
<svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="w-full h-full cursor-crosshair touch-none" ...>
  <defs>...</defs>

  {/* 1. Horizontal Y-Gridlines & Labels */}
  {...}

  {/* 2. Vertical Milestone Guide Lines */}
  {...}

  {/* 3. Agronomic Target Corridor (Guidance Shaded Band & Dashed Boundaries) */}
  {targetCorridor && targetCorridor.isVisible && (
    <g className="agronomic-target-corridor pointer-events-none">
      <rect
        x={padL}
        y={targetCorridor.bandTop}
        width={plotW}
        height={targetCorridor.bandHeight}
        fill={targetCorridor.bandColor}
        fillOpacity="0.06"
        rx="2"
      />
      {targetCorridor.showTopLine && (
        <line
          x1={padL}
          x2={W - padR}
          y1={targetCorridor.yTopRaw}
          y2={targetCorridor.yTopRaw}
          stroke={targetCorridor.bandColor}
          strokeWidth="1.2"
          strokeDasharray="4 4"
          strokeOpacity="0.60"
        />
      )}
      {targetCorridor.showBottomLine && (
        <line
          x1={padL}
          x2={W - padR}
          y1={targetCorridor.yBottomRaw}
          y2={targetCorridor.yBottomRaw}
          stroke={targetCorridor.bandColor}
          strokeWidth="1.2"
          strokeDasharray="4 4"
          strokeOpacity="0.60"
        />
      )}
      {targetCorridor.bandHeight > 16 && (
        <text
          x={W - padR - 8}
          y={Math.min(H - padB - 6, Math.max(padT + 12, targetCorridor.yTopRaw + 12))}
          textAnchor="end"
          fontSize="9"
          fontWeight="600"
          fill={targetCorridor.bandColor}
          opacity="0.75"
          className="font-mono tracking-tight"
        >
          {targetCorridor.label}
        </text>
      )}
    </g>
  )}

  {/* 4. Statistical Confidence Ribbon (Closed Polygon Path) */}
  {showEnvelope && envelopeRibbonPath && (
    <path
      d={envelopeRibbonPath}
      fill={color}
      fillOpacity="0.10"
      stroke="none"
      vectorEffect="non-scaling-stroke"
    />
  )}

  {/* 5. Main Series Shaded Area Fill */}
  {segmentPaths.map((sp, idx) => (
    <path key={`area-${idx}`} d={sp.areaPath} fill={`url(#grad-${gradId})`} />
  ))}

  {/* 6. Main Series Trendline Curves */}
  {segmentPaths.map((sp, idx) =>
    sp.isSingle ? (
      <circle key={`dot-${idx}`} cx={x(sp.singlePt.origIdx)} cy={y(sp.singlePt.value)} r="3" fill={color} />
    ) : (
      <path
        key={`line-${idx}`}
        d={sp.linePath}
        fill="none"
        stroke={color}
        strokeWidth="2.4"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    )
  )}

  {/* 7. Secondary Multi-Series Overlays (from Explorer M2-1) */}
  {...}

  {/* 8. Event Markers (Fertigation, Alerts) */}
  {...}

  {/* 9. Drag-to-Select Selection Box */}
  {...}

  {/* 10. Synchronized Active Hover Crosshair Line & Dot Markers */}
  {enableTooltip && effectiveHoverSlot !== null && effectiveHoverSlot >= visibleStart && effectiveHoverSlot <= visibleEnd && (
    <g pointerEvents="none">
      <line
        x1={x(effectiveHoverSlot)}
        x2={x(effectiveHoverSlot)}
        y1={padT}
        y2={H - padB}
        stroke="#38bdf8"
        strokeWidth="1.5"
        strokeDasharray="3 3"
        opacity="0.9"
      />
      {activePt && typeof activePt.value === "number" && (
        <g>
          <circle cx={x(effectiveHoverSlot)} cy={y(activePt.value)} r="7" fill={color} fillOpacity="0.3" />
          <circle cx={x(effectiveHoverSlot)} cy={y(activePt.value)} r="4" fill={color} stroke="#ffffff" strokeWidth="2" />
        </g>
      )}
    </g>
  )}

  {/* 11. Latest Measured Sample Indicator (Pulse Dot) */}
  {...}

  {/* 12. X-Axis Milestone Labels */}
  {...}

  {/* 13. Metric Unit Indicator */}
  {...}
</svg>
```

---

## 5. Verification Method

### 5.1 Automated Script Verification
1. Run the authoritative agritech analytics verification suite:
   ```powershell
   node scripts/test_agritech_analytics_math.mjs
   ```
   **Pass Condition**: 100% pass across all 18 test gates, specifically:
   - Tier 1.4: Statistical Distribution Envelopes (`generateRibbonSvgPolygon`)
   - Tier 1.5: Agronomic Target Corridors (`rectHeight`, `rectY`, boundary clamping)
   - Tier 1.6: Synchronized Crosshair Scrubbing (`slotFromX`, boundary clamping)
2. Run the interactive telemetry chart zoom and tooltip test suite:
   ```powershell
   node scripts/test_advanced_telemetry_chart.mjs
   ```
   **Pass Condition**: All 8 test gates pass with 100% success.

### 5.2 TypeScript Build & Invariance Verification
1. Run type check:
   ```powershell
   npm run build
   ```
   **Pass Condition**: 0 compilation errors across `src/components/ui/charts.tsx`, `src/lib/telemetry-presentation.ts`, and consumer views.
2. Verify zero firmware or contract modifications:
   ```powershell
   git status esp32/ contracts/
   ```
   **Pass Condition**: No modified files in `esp32/` or `contracts/`.

### 5.3 Invalidation Conditions
- Any polygon path with unclosed contours (missing `Z` terminator).
- Any polygon bridging across sensor outage gaps or future upcoming null slots.
- Any target corridor `<rect>` rendering beyond `padT` or `H - padB`.
- Crosshair jitter or infinite update loops caused by un-throttled slot emission.
- Visual regressions in `compact` sparklines.
