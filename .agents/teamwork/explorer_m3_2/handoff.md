# Handoff Report: Milestone 3 — Dashboard & Detail Views Integration Architecture

**Agent:** `explorer_m3_2` (explorer, analyst)  
**Recipient:** Orchestrator (`e28bbe32-c243-478c-b950-dbd09a5d1e54`), Worker Milestone 3 (`worker_m3`), QA Track  
**Timestamp:** 2026-10-29T15:00:00Z  
**Scope:** Dashboard (`src/app/page.tsx`), Detail Views (`src/app/greenhouse/[ghId]/page.tsx`), Chart Coordination (`src/components/ui/charts.tsx`), Agritech Analytics Integration (`src/lib/telemetry-presentation.ts`), Canonical Documentation (`docs/`)  

---

## 1. Observation

### 1.1 Baseline System State & Code Inspections
Direct code inspections of `src/app/page.tsx` and `src/app/greenhouse/[ghId]/page.tsx` revealed the current baseline:

1. **Matrix Grid Rendering Baseline**:
   - In `src/app/page.tsx` (lines 1813–1910) and `src/app/greenhouse/[ghId]/page.tsx` (lines 2215–2312), the Matrix Grid view is rendered when `chartViewMode === "matrix"`.
   - Grid layout uses Tailwind:
     ```tsx
     <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
     ```
   - Renders exactly 6 environmental metric cards iterating over `metrics.map((item) => ...)`:
     1. Air Temperature (`temperature`, DHT22)
     2. Water Temperature (`waterTemperature`, DS18B20)
     3. Humidity (`humidity`, DHT22)
     4. Light (`light`, BH1750)
     5. Water/Tank Level (`tank`, Ultrasonic)
     6. Fertigation Flow (`fertigation`, Flow Meter)
   - In both files, each card renders `<AreaChart>`:
     ```tsx
     <AreaChart
       points={itemPoints}
       color={item.color}
       height={155}
       unit={item.unit}
       metricId={item.id}
       metricLabel={item.label}
       sensorName={...}
       selectedDate={selectedDate}
       enableTooltip={true}
       enableZoom={true}
       onInteractionChange={(activeInter) => {
         if (activeInter) setMetricCarouselLocked(true);
       }}
     />
     ```
   - **Absence of Synchronized Crosshairs**: Neither `sharedHoverSlot` nor `onHoverSlotChange` is passed to `<AreaChart>`. Each card maintains isolated `localHoverSlot` state. Moving the pointer over one chart leaves the other 5 cards unscrubbed.
   - **Absence of Statistical Envelopes & Target Corridors**: Neither `targetBand` nor `showEnvelope` is passed to the matrix cards, leaving M1's `AGRONOMIC_TARGET_BANDS` and M2's confidence ribbons unutilized in the grid view.
   - **Single-Bezel Enclosure**: Cards use simple `border border-white/8 bg-[#06171f] p-3.5` without luxury double-bezel styling or specular highlights.

2. **Single Focus View & Overlay Status Baseline**:
   - In `src/app/page.tsx` (lines 1912–1971) and `src/app/greenhouse/[ghId]/page.tsx` (lines 2314–2373):
     ```tsx
     <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
     ```
   - Renders a single `<AreaChart>` with `multiSeries={metrics.map(...)}`.
   - In Milestone 2 (`charts.tsx`), `worker_m2` implemented `activeOverlays?: ActiveOverlaySpec[]` which draws physical secondary curves directly on the SVG canvas and scales to a secondary Y-axis when `useSecondaryAxis: true`.
   - However, neither page currently passes `activeOverlays` or provides interactive selector pills (`[● Air Temp]`, `[● Humidity]`, `[● VPD]`, `[● Water Temp]`) to toggle overlay curves dynamically.

3. **Live Profile Panel Baseline**:
   - In `src/app/page.tsx` (lines 1973–2028) and `src/app/greenhouse/[ghId]/page.tsx` (lines 2375–2430), the Live Profile panel on the right of the Single Focus chart renders:
     - `activeCurrent`: current numeric readout of the selected metric.
     - `activePosition`: percentage through today's observed min/max range.
     - `activeVsAverage`: difference compared to the 24H average.
     - Stale / Live source indicator.
   - **Complete Absence of Microclimate / Leaf VPD Diagnostics**:
     - No calculation or display of Vapor Pressure Deficit (VPD in kPa).
     - No growth zone badge (`danger_low`, `propagation`, `vegetative`, `flowering`, `danger_high`).
     - No transpirational health status assessment or stomatal conductance indicator.
     - No dew point condensation warning.

4. **Available Milestone 1 & 2 Capabilities in Codebase**:
   - `src/lib/telemetry-presentation.ts`:
     - `calculateVpd(tempAirC, humidityPct, leafOffsetC = -2.0): VpdResult | null`
     - `calculateDewPoint(tempAirC, humidityPct): number | null`
     - `deriveVpdSeries(airTempPoints, humidityPoints, leafOffsetC): SeriesPoint[]`
     - `deriveVpdEnvironmentMetric(airTempMetric, humidityMetric, leafOffsetC)`
     - `calculateStatisticalEnvelopes(points, windowSize = 12): StatEnvelope`
     - `getTargetBand(metricId: string): TargetBand | undefined`
     - `VPD_ZONE_CONFIG`: 5 zones with labels, colors (`#38bdf8`, `#34d399`, `#10b981`, `#f59e0b`, `#f43f5e`), and recommendations.
   - `src/components/ui/charts.tsx`:
     - `AreaChartProps` supports: `activeOverlays?: ActiveOverlaySpec[]`, `targetBand?: TargetBand`, `showEnvelope?: boolean`, `sharedHoverSlot?: number | null`, `onHoverSlotChange?: (slot: number | null) => void`.
     - `AreaChart` handles dual Y-axis mapping, gap preservation, confidence ribbons, and dynamic boundary-clamped tooltips.

### 1.2 Verbatim Baseline Verification Results
Execution of the test and build pipeline confirmed 100% clean baseline health:
- `node scripts/test_agritech_analytics_math.mjs`: `TIER 1-4 VERIFICATION COMPLETED: ALL 18 GATES PASSED! TOTAL TEST ASSERTION SCENARIOS VERIFIED: 91` (Exit code: 0)
- `node scripts/test_advanced_telemetry_chart.mjs`: `ALL 8 TEST GATES PASSED SUCCESSFULLY (100%)!` (Exit code: 0)
- `npm run test`: `All 28 endpoints defined in OpenAPI contract. All 26 HTTP handlers registered. ALL END-TO-END CHECKS PASSED.` (Exit code: 0)
- `npm run build`: `✓ 1784 modules transformed. dist/index.html 1,767.59 kB │ gzip: 415.16 kB ✓ built in 12.11s` (Exit code: 0)
- `git status --porcelain`: Confirms 0 modifications under `esp32/` and `contracts/UI_ESP32_OPENAPI.yaml`.

---

## 2. Logic Chain

### 2.1 Coordination of `sharedHoverSlot` Across All 6 Cards
1. **Scrubber Synchronization Mechanism**:
   - In `charts.tsx`, line 255 defines: `effectiveHoverSlot = sharedHoverSlot !== undefined ? sharedHoverSlot : localHoverSlot`.
   - When `effectiveHoverSlot` is non-null, lines 1056–1120 render the vertical crosshair dashed line at SVG coordinate $x(effectiveHoverSlot)$, along with glowing circle markers on the curve.
   - Therefore, passing the same integer slot ($0 \le \text{slot} \le 287$) to all 6 cards forces every card's crosshair to align to the identical 5-minute time window simultaneously.

2. **Preventing Re-render Cascades (Re-render Hygiene)**:
   - If `const [sharedHoverSlot, setSharedHoverSlot] = useState<number | null>(null)` is declared at the top-level of `page.tsx` (a 2700-line component managing WebSocket streams, crop modals, camera, and fertigation), every hover movement would re-evaluate the entire page tree.
   - **Solution**: Encapsulate the matrix grid into a dedicated subcomponent:
     `EnvironmentalMatrixGrid` (in both `src/app/page.tsx` and `src/app/greenhouse/[ghId]/page.tsx`).
   - State `sharedHoverSlot` is localized inside `EnvironmentalMatrixGrid`. When the pointer moves across any card, ONLY `EnvironmentalMatrixGrid` and its 6 child cards re-render. The outer page is completely decoupled.
   - Furthermore, `charts.tsx` already features internal slot deduplication (`lastEmittedSlotRef`), emitting `onHoverSlotChange` only when crossing into a new 5-minute bucket slot (~3.5px horizontal movement), not on raw subpixel mousemove events.

3. **Jitter-Free Card Gutter Transitions**:
   - When the user sweeps the cursor from Card 1 across the grid gutter into Card 2, Card 1 fires `handlePointerLeave` (emitting `null`), and Card 2 immediately fires `handlePointerMove` (emitting the slot).
   - Unbuffered state updates would cause a 1-frame flicker where the crosshair disappears and reappears.
   - **Solution**: Wrap `onHoverSlotChange` with a `requestAnimationFrame` cancellation buffer:
     ```typescript
     const hoverTimeoutRef = useRef<number | null>(null);
     const handleHoverSlotChange = useCallback((slot: number | null) => {
       if (hoverTimeoutRef.current !== null) {
         cancelAnimationFrame(hoverTimeoutRef.current);
         hoverTimeoutRef.current = null;
       }
       if (slot === null) {
         hoverTimeoutRef.current = requestAnimationFrame(() => {
           setSharedHoverSlot(null);
           hoverTimeoutRef.current = null;
         });
       } else {
         setSharedHoverSlot(slot);
       }
     }, []);
     ```
   - This provides fluid, jitter-free cursor tracking across all 6 cards.

### 2.2 Microclimate / Leaf VPD Live Diagnostic Integration in Live Profile
1. **Telemetry Feed Resolution**:
   - Live Air Temperature is retrieved via `currentForMetric(telemetrySnapshot.samples, "temperature") ?? gh.telemetry.temperatureC`.
   - Live Relative Humidity is retrieved via `currentForMetric(telemetrySnapshot.samples, "humidity") ?? gh.telemetry.humidityPct`.
   - Both values update decoupled at ~1 Hz from WebSocket / RAM cache.
2. **VPD Derivation**:
   - Execute `calculateVpd(airTemp, humidity, -2.0)`.
   - Leaf VPD accounts for $-2.0^\circ\text{C}$ canopy transpirational cooling (ASABE D497.7 / Tetens formula).
   - Evaluate `calculateDewPoint(airTemp, humidity)` for nocturnal condensation risk.
3. **Agronomic Classification & Diagnostic Widget Structure**:
   - **Growth Zone Badge**: Display `vpd.zoneLabel` with `vpd.zoneColor` (`danger_low`, `propagation`, `vegetative`, `flowering`, `danger_high`).
   - **Transpirational Health Status**:
     - `danger_low` (< 0.40 kPa): Condensation Hazard / Guttation Risk (Stomata open but no evaporative gradient).
     - `propagation` (0.40–0.80 kPa): Low Transpiration (Optimal for clones & seedlings).
     - `vegetative` (0.80–1.20 kPa): Healthy Canopy Conductance & Balanced Sap Flow.
     - `flowering` (1.20–1.60 kPa): High Calcium Pull & Generative Fruit Development.
     - `danger_high` (> 1.60 kPa): Severe Desiccation Stress (Stomata closing to prevent wilting).
   - **Agronomic Target Gauge**:
     A 5-segment horizontal bar from 0.0 to 2.0 kPa with an indicator pin at `(vpd.vpdLeafKpa / 2.0) * 100%`.
   - **Dew Point Margin**:
     Display ambient dew point and canopy safety margin: $\Delta T = T_{air} - T_{dew}$. If $\Delta T < 2.0^\circ\text{C}$, warn of imminent condensation risk.

### 2.3 Single Focus Multi-Series Overlay Pills (Feature 11)
1. **User Interaction & State**:
   - Maintain `activeOverlayIds: string[]` in Single Focus mode.
   - Display a row of toggleable glassmorphic pill buttons above the chart for candidate metrics (`[● Air Temp]`, `[● Humidity]`, `[● VPD]`, `[● Water Temp]`, `[● Light]`).
2. **Dynamic Axis Selection**:
   - When constructing `ActiveOverlaySpec[]`:
     - Compare overlay unit against active primary unit (`ovMetric.unit !== active.unit`).
     - If units differ (e.g., Primary Air Temp is `°C` and Overlay Humidity is `%`), set `useSecondaryAxis: true`.
     - `AreaChart` automatically allocates `padR = 48`, plots secondary ticks on the right, and maps secondary curve coordinates via $ySec(v)$.
     - If units match (e.g., Air Temp `°C` and Water Temp `°C`), set `useSecondaryAxis: false` to share the primary axis.
   - Assign distinctive stroke styling: `strokeDasharray: "4 2"` and `strokeWidth: 2.0`.

### 2.4 Double-Bezel Luxury Glassmorphic Design (Feature 13)
- Adhere to `high-end-visual-design` principles:
  - **Outer Enclosure**: `rounded-2xl border border-white/10 bg-slate-900/60 p-1.5 shadow-2xl backdrop-blur-md transition-all duration-300 hover:border-white/20`
  - **Inner Core**: `rounded-xl border border-white/5 bg-[#05131b]/95 p-3.5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.06)]`
  - **Specular Top Highlight**: Hairline reflection `bg-gradient-to-r from-transparent via-white/15 to-transparent h-[1px]`
  - **Haptic Glow Accent**: Metric-specific radial glow when hovered.

### 2.5 Responsive Screen Layout
- **Mobile (< 640px)**: Single column stack (`grid-cols-1`). Carousel mini-cards wrap. Overlay pills scroll horizontally (`overflow-x-auto scrollbar-none`). Single Focus chart and Live Profile stack vertically.
- **Tablet (640px – 1024px)**: 2-column grid (`md:grid-cols-2`). Live Profile panel wraps smoothly below or sits side-by-side depending on orientation.
- **Desktop & Ultra-wide (1024px – 1920px+)**: 3-column grid (`xl:grid-cols-3` for 6 cards in 2 rows). Single Focus view uses asymmetric grid `lg:grid-cols-[minmax(0,1fr)_320px]`. SVG `viewBox="0 0 1000 260"` scales natively without pixelation or clipping.

---

## 3. Caveats

- **Firmware & Contract Immutability**: No code in `esp32/` may be altered, and zero schema changes to `contracts/UI_ESP32_OPENAPI.yaml` are permitted. All VPD analytics, statistical envelopes, and crosshair sync must execute purely on the client side.
- **No Heavy Third-Party Libraries**: All visual components must use native React 19 primitives, SVG paths, and Tailwind CSS classes, preserving zero-dependency single-file bundling.
- **Carousel Lock During Interaction**: When hovering or scrubbing matrix grid charts, the auto-rotating metric carousel (`metricCarouselLocked`) must be paused so the active metric does not flip unexpectedly.

---

## 4. Conclusion & Concrete Recommendations

Milestone 3 should be executed by implementing two modular components that drop directly into both `src/app/page.tsx` and `src/app/greenhouse/[ghId]/page.tsx`:

1. **`EnvironmentalMatrixGrid`**: Replaces the inline matrix grid in both pages. Manages `sharedHoverSlot` with `requestAnimationFrame` debouncing, renders double-bezel cards with `targetBand` and `showEnvelope`, and guarantees synchronized scrubbing across all 6 metrics.
2. **`MicroclimateVpdLiveCard`**: Integrated into the Live Profile panel on the greenhouse detail view (and optionally on the dashboard). Computes real-time Leaf VPD, Air VPD, Dew Point, growth zone badge, 5-zone range gauge, and transpirational health status.
3. **Single Focus Overlay Pills**: Drop-in overlay pill toggle bar above `<AreaChart>` in Single Focus mode that maps to `activeOverlays` with automated secondary Y-axis determination.
4. **Canonical Documentation**: Update `docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md` and `docs/ROUTE_UX_MAP.md` to document the new telemetry presentation architecture, synchronized scrubber coordination, and microclimate VPD analytics.

---

## 5. Verification Method

### 5.1 Independent Verification Commands
To independently verify Milestone 3 implementation:

```powershell
# 1. Authoritative Agritech Analytics & Math Suite (18 gates, 91 assertions)
node scripts/test_agritech_analytics_math.mjs

# 2. Interactive Telemetry Chart Verification Suite (8 gates)
node scripts/test_advanced_telemetry_chart.mjs

# 3. OpenAPI Contract & ESP32 C Handler Verification (28 endpoints)
npm run test

# 4. TypeScript & Vite Single-File Production Build
npm run build

# 5. Git Invariance Check
git status --porcelain
```

### 5.2 Verification Checklist & Invalidation Conditions
- [ ] `npm run build` exits with code 0 with 0 TypeScript compilation errors.
- [ ] Hovering over any card in Matrix Grid view displays the vertical crosshair line and active point dot at the exact same time slot across all 6 cards simultaneously.
- [ ] Live Profile panel on `greenhouse/[ghId]/page.tsx` displays live Leaf VPD (in kPa), growth zone badge (`danger_low`, `propagation`, `vegetative`, `flowering`, `danger_high`), and transpirational health assessment.
- [ ] Toggling an overlay pill in Single Focus view renders the secondary curve on the SVG canvas with the secondary Y-axis and unit displayed on the right edge.
- [ ] `git status` verifies 0 modifications under `esp32/` and `contracts/UI_ESP32_OPENAPI.yaml`.
- [ ] Canonical documentation in `docs/` is updated per GEMINI.md.

**Invalidation Conditions:**
- Modifying any ESP32 C firmware code or REST OpenAPI contract schemas.
- Re-rendering the full page tree on every mouse move in Matrix Grid view (causing frame drops below 60 FPS).
- Rendering negative VPD values or forward-projecting future slots ($i > currentSlot$).

---

## Appendix: Drop-In TypeScript Implementations for `worker_m3`

### Component 1: `EnvironmentalMatrixGrid`
Drop into `src/app/page.tsx` and `src/app/greenhouse/[ghId]/page.tsx`:

```tsx
interface EnvironmentalMatrixGridProps {
  metrics: (EnvironmentMetric & { ranges: Record<RangeId, SeriesPoint[]>; source?: string; stale?: boolean })[];
  range: RangeId;
  telemetrySnapshot?: TelemetrySnapshot | null;
  selectedDate: string;
  complexId: string;
  ghId: string;
  telemetryRetries?: any;
  onInteractionChange?: (active: boolean) => void;
}

export function EnvironmentalMatrixGrid({
  metrics,
  range,
  telemetrySnapshot,
  selectedDate,
  complexId,
  ghId,
  telemetryRetries,
  onInteractionChange,
}: EnvironmentalMatrixGridProps) {
  const [sharedHoverSlot, setSharedHoverSlot] = useState<number | null>(null);
  const hoverTimeoutRef = useRef<number | null>(null);

  const handleHoverSlotChange = useCallback((slot: number | null) => {
    if (hoverTimeoutRef.current !== null) {
      cancelAnimationFrame(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    if (slot === null) {
      hoverTimeoutRef.current = requestAnimationFrame(() => {
        setSharedHoverSlot(null);
        hoverTimeoutRef.current = null;
      });
    } else {
      setSharedHoverSlot(slot);
    }
  }, []);

  return (
    <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
      {metrics.map((item) => {
        const itemPoints = (item as unknown as { ranges: Record<RangeId, typeof item.points> }).ranges[range];
        const itemCurrent = currentForMetric(telemetrySnapshot?.samples ?? [], item.id, telemetrySnapshot) ?? item.current ?? null;
        const displayVal = formatMetricValue(itemCurrent, item.id);
        const Icon =
          item.id === "temperature" || item.id === "waterTemperature"
            ? Thermometer
            : item.id === "humidity"
            ? Droplets
            : item.id === "light"
            ? Sun
            : item.id === "tank"
            ? Waves
            : Wind;

        const sensorName = sensorForMetric(item.id);
        const targetBand = getTargetBand(item.id);

        return (
          <div
            key={`matrix-${item.id}`}
            className="group/card relative rounded-2xl border border-white/10 bg-slate-900/60 p-1.5 shadow-2xl backdrop-blur-md transition-all duration-300 hover:border-white/20 hover:shadow-[0_0_20px_rgba(255,255,255,0.05)]"
          >
            {/* Specular Top Hairline Reflection */}
            <div className="absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-white/15 to-transparent" />

            {/* Inner Core Enclosure */}
            <div className="flex flex-col justify-between rounded-xl border border-white/5 bg-[#05131b]/95 p-3.5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.06)]">
              {/* Card Header: Icon, Label, Current Reading & Sensor Badge */}
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span
                    className={`grid h-8 w-8 place-items-center rounded-lg ring-1 shadow-sm ${
                      item.id === "temperature"
                        ? "bg-red-500/15 text-red-300 ring-red-400/20"
                        : item.id === "waterTemperature"
                        ? "bg-cyan-500/15 text-cyan-300 ring-cyan-400/20"
                        : item.id === "humidity"
                        ? "bg-blue-500/15 text-blue-300 ring-blue-400/20"
                        : item.id === "light"
                        ? "bg-amber-500/15 text-amber-300 ring-amber-400/20"
                        : item.id === "tank"
                        ? "bg-violet-500/15 text-violet-300 ring-violet-400/20"
                        : "bg-emerald-500/15 text-emerald-300 ring-emerald-400/20"
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                  <div>
                    <div className="text-xs font-bold text-white tracking-tight">{item.label}</div>
                    <div className="text-[10px] text-slate-400 font-mono">Sensor: {sensorName}</div>
                  </div>
                </div>

                <div className="text-right">
                  <div className="text-lg font-black text-white tracking-tight font-mono">
                    {displayVal} <span className="text-xs font-medium text-slate-400 font-sans">{item.unit}</span>
                  </div>
                  <div className="text-[9px] text-slate-400">
                    {item.min !== null && item.max !== null
                      ? `${formatMetricValue(item.min, item.id)} – ${formatMetricValue(item.max, item.id)}`
                      : "–"}
                  </div>
                </div>
              </div>

              {/* Synchronized Environmental Area Chart */}
              <div className="mt-2.5 h-[155px]">
                <AreaChart
                  points={itemPoints}
                  color={item.color}
                  height={155}
                  unit={item.unit}
                  metricId={item.id}
                  metricLabel={item.label}
                  sensorName={sensorName}
                  targetBand={targetBand}
                  showEnvelope={true}
                  sharedHoverSlot={sharedHoverSlot}
                  onHoverSlotChange={handleHoverSlotChange}
                  selectedDate={selectedDate}
                  enableTooltip={true}
                  enableZoom={true}
                  onInteractionChange={onInteractionChange}
                />
              </div>

              {/* Card Footer: Timeline Milestone Range */}
              <div className="mt-1 flex items-center justify-between border-t border-white/5 pt-1.5 text-[9px] text-slate-500 font-mono">
                {range === "30D" ? (
                  <>
                    <span>-30d</span>
                    <span>-20d</span>
                    <span>-10d</span>
                    <span>Today</span>
                  </>
                ) : range === "7D" ? (
                  <>
                    <span>-6d</span>
                    <span>-4d</span>
                    <span>-2d</span>
                    <span>Today</span>
                  </>
                ) : (
                  <>
                    <span>00:00</span>
                    <span>06:00</span>
                    <span>12:00</span>
                    <span>18:00</span>
                    <span>23:59</span>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
```

---

### Component 2: `MicroclimateVpdLiveCard`
Drop into the Live Profile panel in `src/app/greenhouse/[ghId]/page.tsx` and `src/app/page.tsx`:

```tsx
interface MicroclimateVpdLiveCardProps {
  tempAirC: number | null;
  humidityPct: number | null;
  waterTempC?: number | null;
  source?: string;
  stale?: boolean;
}

export function MicroclimateVpdLiveCard({
  tempAirC,
  humidityPct,
  waterTempC,
  source = "UNAVAILABLE",
  stale = true,
}: MicroclimateVpdLiveCardProps) {
  const vpd = useMemo(() => calculateVpd(tempAirC, humidityPct, -2.0), [tempAirC, humidityPct]);
  const dewPoint = useMemo(() => calculateDewPoint(tempAirC, humidityPct), [tempAirC, humidityPct]);

  // Transpirational health assessment based on growth zone
  const transpirationalHealth = useMemo(() => {
    if (!vpd) return null;
    switch (vpd.zone) {
      case "danger_low":
        return {
          title: "Condensation Risk",
          subtitle: "Transpiration suppressed. Mold & guttation hazard.",
          tone: "text-sky-300",
          badgeBg: "bg-sky-500/20 text-sky-300 ring-sky-400/30",
        };
      case "propagation":
        return {
          title: "Gentle Transpiration",
          subtitle: "Minimal canopy stress. Optimal for clones/seedlings.",
          tone: "text-emerald-300",
          badgeBg: "bg-emerald-500/20 text-emerald-300 ring-emerald-400/30",
        };
      case "vegetative":
        return {
          title: "Optimal Stomatal Pull",
          subtitle: "Balanced sap flow, robust biomass accumulation.",
          tone: "text-emerald-400",
          badgeBg: "bg-emerald-500/25 text-emerald-300 ring-emerald-400/40",
        };
      case "flowering":
        return {
          title: "High Generative Transpiration",
          subtitle: "Strong transpirational pull for calcium & yield.",
          tone: "text-amber-300",
          badgeBg: "bg-amber-500/20 text-amber-300 ring-amber-400/30",
        };
      case "danger_high":
        return {
          title: "Desiccation Stress",
          subtitle: "Severe water deficit. Stomata closing to prevent wilt.",
          tone: "text-rose-400",
          badgeBg: "bg-rose-500/20 text-rose-300 ring-rose-400/30",
        };
    }
  }, [vpd]);

  // 0.0 to 2.0 kPa visual position calculation
  const gaugePercent = vpd?.vpdLeafKpa !== null && vpd?.vpdLeafKpa !== undefined
    ? Math.max(0, Math.min(100, (vpd.vpdLeafKpa / 2.0) * 100))
    : null;

  return (
    <div className="mt-4 rounded-xl border border-white/10 bg-[#061822]/90 p-3.5 shadow-lg backdrop-blur-md">
      {/* Header: Title and Microclimate Zone Badge */}
      <div className="flex items-center justify-between border-b border-white/5 pb-2.5">
        <div className="flex items-center gap-2">
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-400/20">
            <Leaf className="h-4 w-4" />
          </span>
          <div>
            <div className="text-xs font-bold text-white tracking-tight">Microclimate / Leaf VPD</div>
            <div className="text-[9px] text-slate-400">ASABE D497.7 • -2.0°C Offset</div>
          </div>
        </div>

        {vpd && (
          <span
            className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ring-1 shadow-sm ${
              transpirationalHealth?.badgeBg || "bg-emerald-500/20 text-emerald-400 ring-emerald-400/30"
            }`}
          >
            ● {vpd.zoneLabel}
          </span>
        )}
      </div>

      {/* Main Numeric Readouts */}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <div className="rounded-lg bg-white/[0.03] p-2.5 border border-white/5">
          <div className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Leaf VPD</div>
          <div className="mt-0.5 flex items-baseline gap-1">
            <span className="text-2xl font-black text-white font-mono">
              {vpd?.vpdLeafKpa !== null && vpd?.vpdLeafKpa !== undefined ? vpd.vpdLeafKpa.toFixed(2) : "–"}
            </span>
            <span className="text-[11px] font-medium text-slate-400">kPa</span>
          </div>
        </div>

        <div className="rounded-lg bg-white/[0.03] p-2.5 border border-white/5">
          <div className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Air VPD / Dew Pt</div>
          <div className="mt-0.5 flex items-baseline gap-1">
            <span className="text-2xl font-black text-slate-200 font-mono">
              {vpd?.vpdAirKpa !== null && vpd?.vpdAirKpa !== undefined ? vpd.vpdAirKpa.toFixed(2) : "–"}
            </span>
            <span className="text-[11px] font-medium text-slate-400">kPa</span>
          </div>
          <div className="text-[9px] text-slate-400 mt-0.5 font-mono">
            Dew: {dewPoint !== null ? `${dewPoint.toFixed(1)}°C` : "–"}
          </div>
        </div>
      </div>

      {/* Agronomic 5-Zone Visual Range Gauge */}
      <div className="mt-3">
        <div className="flex items-center justify-between text-[9px] font-medium text-slate-400 mb-1">
          <span>0.0 kPa</span>
          <span className="text-emerald-400 font-bold">Optimal: 0.8 – 1.2</span>
          <span>2.0+ kPa</span>
        </div>
        <div className="relative h-2 w-full overflow-hidden rounded-full bg-slate-800">
          {/* Multi-Zone Colored Track */}
          <div className="flex h-full w-full">
            <div className="w-[20%] bg-sky-500/70" title="Danger Low (0.0 - 0.4)" />
            <div className="w-[20%] bg-emerald-400/70" title="Propagation (0.4 - 0.8)" />
            <div className="w-[20%] bg-green-500" title="Vegetative (0.8 - 1.2)" />
            <div className="w-[20%] bg-amber-500/80" title="Flowering (1.2 - 1.6)" />
            <div className="w-[20%] bg-rose-500/80" title="Danger High (> 1.6)" />
          </div>
          {/* Needle Indicator */}
          {gaugePercent !== null && (
            <span
              className="absolute top-1/2 h-3.5 w-1.5 -translate-y-1/2 rounded-full border border-white bg-white shadow-[0_0_8px_rgba(255,255,255,0.9)] transition-all duration-300"
              style={{ left: `calc(${gaugePercent}% - 3px)` }}
            />
          )}
        </div>
      </div>

      {/* Transpirational Status & Guidance */}
      {transpirationalHealth && (
        <div className="mt-3 rounded-lg border border-white/5 bg-white/[0.02] p-2 text-[10px]">
          <div className={`font-bold ${transpirationalHealth.tone}`}>
            {transpirationalHealth.title}
          </div>
          <div className="mt-0.5 text-slate-300 leading-relaxed">
            {vpd?.recommendation || transpirationalHealth.subtitle}
          </div>
        </div>
      )}
    </div>
  );
}
```
