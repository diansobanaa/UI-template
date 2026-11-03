# Handoff Report: Milestone 3 — Dashboard & Detail Views Integration Architecture & Implementation Plan

**Agent:** `explorer_m3_1` (Explorer, Analyst, Architect)  
**Recipient:** Orchestrator (`e28bbe32-c243-478c-b950-dbd09a5d1e54`), Milestone 3 Implementer / Worker (`worker_m3`)  
**Timestamp:** 2026-10-29T15:00:00Z  
**Target Files for M3:**  
- `src/app/page.tsx`  
- `src/app/greenhouse/[ghId]/page.tsx`  
- `docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md`  
- `docs/ROUTE_UX_MAP.md`  

---

## 1. Observation

### 1.1 Existing Chart Architecture in `src/app/page.tsx` & `src/app/greenhouse/[ghId]/page.tsx`
Direct inspection of `src/app/page.tsx` (lines 1110–1970) and `src/app/greenhouse/[ghId]/page.tsx` (lines 1100–2375) reveals the baseline state:

1. **Environmental Metric Construction**:
   - Line 1255 in `src/app/page.tsx`:
     ```typescript
     const metrics = useMemo(
       () => environmentMetrics(gh, telemetrySnapshot, telemetryHistory),
       [gh, bucketSlotKey, telemetryHistory, telemetrySnapshot?.source]
     );
     ```
   - Returns 6 base environmental metrics (`temperature`, `waterTemperature`, `humidity`, `light`, `tank`, `fertigation`), each containing `.ranges["24H" | "7D" | "30D"]`.
   - The top dashboard grid renders 6 sparkline cards in an `xl:grid-cols-6` layout.

2. **Matrix Grid View (`chartViewMode === "matrix"`)**:
   - Lines 1814–1910 in `src/app/page.tsx`:
     - Renders 6 metric cards in `grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3`.
     - In each card, `<AreaChart>` is rendered with `height={155}`.
     - **Deficiency**: Neither `sharedHoverSlot` nor `onHoverSlotChange` is passed. Hovering over one card operates in local isolation; crosshair lines and tooltips are not synchronized across cards.

3. **Single Focus View (`chartViewMode === "single"`)**:
   - Lines 1912–1965 in `src/app/page.tsx`:
     - Renders a 2-column layout: left column for the main chart, right column for the "Live Profile" card.
     - Main chart renders:
       ```tsx
       <AreaChart
         key={`${gh.id}-${metric}-${range}-${selectedDate}`}
         points={activePoints}
         color="#22d3a1"
         height={245}
         unit={active.unit}
         metricId={active.id}
         metricLabel={active.label}
         sensorName={...}
         multiSeries={metrics.map((m) => ({ ... }))}
         events={chartEvents}
         selectedDate={selectedDate}
         enableTooltip={true}
         enableZoom={true}
         onInteractionChange={(activeInter) => {
           if (activeInter) setMetricCarouselLocked(true);
         }}
       />
       ```
     - **Deficiencies**:
       1. `multiSeries` only injects rows into the tooltip table; it does **not** draw physical overlay curves on the SVG canvas.
       2. `activeOverlays` (implemented in Milestone 2) is not supplied.
       3. `targetBand` is not supplied (the agronomic target corridor is not rendered).
       4. `showEnvelope` is not supplied (the rolling statistical confidence ribbon is not rendered).
       5. There are no UI controls to toggle overlays, target bands, or confidence ribbons.

4. **Live Profile Card**:
   - Lines 1973–2015 in `src/app/page.tsx`:
     - Displays `Live Profile`, `Current Reading`, `{formatMetricValue(activeCurrent, active.id)} {active.unit}`, and `Feels stable`.
     - **Deficiency**: Does not include the Microclimate / VPD Diagnostic Widget (Feature #14), leaving the grower without real-time transpiration or growth zone indicators.

### 1.2 Available Primitives from Milestone 1 & Milestone 2
- **`src/lib/telemetry-presentation.ts` (Milestone 1)**:
  - `calculateVpd(tempAirC, humidityPct, leafOffsetC = -2.0): VpdResult | null`
  - `calculateDewPoint(tempAirC, humidityPct): number | null`
  - `deriveVpdSeries(airTempPoints, humidityPoints, leafOffsetC = -2.0): SeriesPoint[]`
  - `deriveVpdEnvironmentMetric(airTempMetric, humidityMetric, leafOffsetC = -2.0)`
  - `getTargetBand(metricId: string): TargetBand | undefined`
  - `AGRONOMIC_TARGET_BANDS: Record<string, TargetBand>`
  - `VPD_ZONE_CONFIG: Record<VpdResult['zone'], ...>`
- **`src/components/ui/charts.tsx` (Milestone 2)**:
  - `export interface ActiveOverlaySpec { metricId; label; color; points; unit; useSecondaryAxis?; strokeDasharray?; strokeWidth?; }`
  - `AreaChartProps` accepts `activeOverlays`, `targetBand`, `showEnvelope`, `sharedHoverSlot`, `onHoverSlotChange`.
  - Automatically manages secondary right Y-axis (`padR = 48`), domain scaling (`secMin`, `secMax`), closed-polygon confidence ribbons, shaded corridors with dashed lines, and tooltip multi-series integration.

---

## 2. Logic Chain

### 2.1 State Model Architecture for Milestone 3
To integrate interactive multi-series overlays, guidance bands, and synchronized scrubbing without breaking existing behavior, the parent page component requires the following reactive state variables:

```typescript
// 1. Overlay Selection: IDs of active overlay metrics
const [selectedOverlays, setSelectedOverlays] = useState<string[]>([]);

// 2. Agronomic Guidance & Analysis Toggles
const [showTargetBand, setShowTargetBand] = useState<boolean>(true);
const [showConfidenceRibbon, setShowConfidenceRibbon] = useState<boolean>(false);

// 3. Matrix Grid Synchronized Crosshair Slot
const [matrixHoverSlot, setMatrixHoverSlot] = useState<number | null>(null);
```

#### State Transition Invariant:
When the user switches the primary metric (`setMetric(newMetric)`), if `newMetric` is currently present in `selectedOverlays`, it must be immediately filtered out:
```typescript
const selectMetric = (id: (typeof METRIC_TABS)[number]["id"]) => {
  setMetric(id);
  setSelectedOverlays((prev) => prev.filter((oId) => oId !== id));
  setMetricCarouselLocked(true);
};
```
This guarantees that a metric is never configured to overlay on top of itself.

---

### 2.2 Microclimate Candidate Overlays & Secondary Axis Assignment Logic

The 4 core agritech microclimate metrics are:
```typescript
interface OverlayCandidate {
  id: "temperature" | "waterTemperature" | "humidity" | "vpd";
  label: string;
  unit: string;
  color: string;
}

const OVERLAY_CANDIDATES: OverlayCandidate[] = [
  { id: "temperature", label: "Air Temp", unit: "°C", color: "#16a34a" },
  { id: "humidity", label: "Humidity", unit: "%", color: "#0ea5e9" },
  { id: "vpd", label: "Leaf VPD", unit: "kPa", color: "#8b5cf6" },
  { id: "waterTemperature", label: "Water Temp", unit: "°C", color: "#06b6d4" },
];
```

#### Dynamic Overlay Filter:
At any moment, the available overlay candidate pills displayed to the user are:
```typescript
const availableOverlays = OVERLAY_CANDIDATES.filter((c) => c.id !== metric);
```

#### Deterministic Secondary Axis Rule:
An overlay uses the secondary right Y-axis if and only if its physical measurement unit differs from the active primary metric's unit:
$$\text{useSecondaryAxis} \iff \text{overlay.unit} \neq \text{active.unit}$$

- **Case 1: Primary is Air Temp (`°C`)**:
  - `Water Temp` (`°C`): `useSecondaryAxis = false`. Directly plots onto the primary left Y-axis. The grower can visually compare canopy temperature vs root-zone water temperature on the same physical scale.
  - `Humidity` (`%`): `useSecondaryAxis = true`. Maps to right Y-axis $[0, 100\%]$.
  - `Leaf VPD` (`kPa`): `useSecondaryAxis = true`. Maps to right Y-axis $[0, 2.5\text{ kPa}]$.
- **Case 2: Primary is Humidity (`%`)**:
  - `Air Temp` (`°C`), `Leaf VPD` (`kPa`), `Water Temp` (`°C`): all have `unit !== "%"`, hence `useSecondaryAxis = true`.
- **Case 3: Primary is Water Temp (`°C`)**:
  - `Air Temp` (`°C`): `useSecondaryAxis = false` (shares left axis).
  - `Humidity` (`%`) & `Leaf VPD` (`kPa`): `useSecondaryAxis = true`.
- **Case 4: Primary is Light (`klux`), Tank (`%`), or Fertigation (`L`)**:
  - All 4 microclimate overlays have `useSecondaryAxis = true`.

#### Visual Distinction:
To prevent visual confusion between intersecting lines on the SVG canvas:
- Primary Series: Solid line (`strokeWidth="2.4"`), with liquid area gradient fill.
- Secondary Overlays: Dashed curves (`strokeWidth="2.0"`, `strokeDasharray="4 3"` for humidity, `"3 3"` for VPD, `"5 3"` for water temp), with zero area fill.

---

### 2.3 Assembly of `ActiveOverlaySpec[]` from Greenhouse Telemetry

`ActiveOverlaySpec[]` is assembled dynamically via `useMemo` from `metrics` and `deriveVpdSeries`:

```typescript
const tempMetric = metrics.find((m) => m.id === "temperature");
const waterTempMetric = metrics.find((m) => m.id === "waterTemperature");
const humMetric = metrics.find((m) => m.id === "humidity");

const activeOverlays = useMemo<ActiveOverlaySpec[]>(() => {
  if (chartViewMode !== "single" || !active) return [];

  const specs: ActiveOverlaySpec[] = [];
  const primaryUnit = active.unit;

  for (const oId of selectedOverlays) {
    if (oId === "temperature" && tempMetric) {
      specs.push({
        metricId: "temperature",
        label: "Air Temp",
        color: "#16a34a",
        unit: "°C",
        useSecondaryAxis: primaryUnit !== "°C",
        strokeDasharray: "5 3",
        strokeWidth: 2.0,
        points: (tempMetric as any).ranges[range] ?? [],
      });
    } else if (oId === "humidity" && humMetric) {
      specs.push({
        metricId: "humidity",
        label: "Humidity",
        color: "#0ea5e9",
        unit: "%",
        useSecondaryAxis: primaryUnit !== "%",
        strokeDasharray: "4 3",
        strokeWidth: 2.0,
        points: (humMetric as any).ranges[range] ?? [],
      });
    } else if (oId === "waterTemperature" && waterTempMetric) {
      specs.push({
        metricId: "waterTemperature",
        label: "Water Temp",
        color: "#06b6d4",
        unit: "°C",
        useSecondaryAxis: primaryUnit !== "°C",
        strokeDasharray: "5 3",
        strokeWidth: 2.0,
        points: (waterTempMetric as any).ranges[range] ?? [],
      });
    } else if (oId === "vpd" && tempMetric && humMetric) {
      const tempPts = (tempMetric as any).ranges[range] ?? [];
      const humPts = (humMetric as any).ranges[range] ?? [];
      const vpdPts = deriveVpdSeries(tempPts, humPts);
      specs.push({
        metricId: "vpd",
        label: "Leaf VPD",
        color: "#8b5cf6",
        unit: "kPa",
        useSecondaryAxis: primaryUnit !== "kPa",
        strokeDasharray: "3 3",
        strokeWidth: 2.0,
        points: vpdPts,
      });
    }
  }

  return specs;
}, [chartViewMode, selectedOverlays, active, tempMetric, humMetric, waterTempMetric, range]);
```

---

### 2.4 Analytics Control Bar & Toggle Pills Component UI

Directly above the single focus chart container, insert the **Analytics Control Bar**:

```tsx
<div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-white/5 bg-[#030e14]/60 px-3 py-2">
  {/* Left: Multi-Series Overlay Selector Pills */}
  <div className="flex flex-wrap items-center gap-1.5">
    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
      Overlays:
    </span>
    {availableOverlays.map((candidate) => {
      const isSelected = selectedOverlays.includes(candidate.id);
      return (
        <button
          key={`overlay-pill-${candidate.id}`}
          type="button"
          onClick={() => {
            setSelectedOverlays((prev) =>
              prev.includes(candidate.id)
                ? prev.filter((id) => id !== candidate.id)
                : [...prev, candidate.id]
            );
          }}
          className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold transition cursor-pointer ${
            isSelected
              ? "shadow-sm ring-1"
              : "border border-white/10 bg-white/5 text-slate-400 hover:border-white/20 hover:text-white"
          }`}
          style={
            isSelected
              ? {
                  backgroundColor: `${candidate.color}22`,
                  borderColor: `${candidate.color}66`,
                  color: "#ffffff",
                  boxShadow: `0 0 10px ${candidate.color}22`,
                }
              : undefined
          }
        >
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: candidate.color }}
          />
          <span>{candidate.label}</span>
          <span className="text-[9px] opacity-70">({candidate.unit})</span>
        </button>
      );
    })}
    {selectedOverlays.length > 0 && (
      <button
        type="button"
        onClick={() => setSelectedOverlays([])}
        className="ml-1 text-[9px] font-medium text-slate-400 hover:text-white underline cursor-pointer"
      >
        Clear
      </button>
    )}
  </div>

  {/* Right: Guidance & Analysis Toggles (Target Band & Confidence Ribbon) */}
  <div className="flex items-center gap-1.5">
    {/* Target Band Toggle */}
    {getTargetBand(active.id) && (
      <button
        type="button"
        onClick={() => setShowTargetBand((v) => !v)}
        className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-semibold transition cursor-pointer ${
          showTargetBand
            ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 shadow-sm"
            : "border border-white/10 bg-white/5 text-slate-400 hover:text-white"
        }`}
        title="Toggle Agronomic Target Corridor"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
        <span>Target Band</span>
      </button>
    )}

    {/* Statistical Confidence Ribbon Toggle */}
    <button
      type="button"
      onClick={() => setShowConfidenceRibbon((v) => !v)}
      className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-semibold transition cursor-pointer ${
        showConfidenceRibbon
          ? "border border-teal-500/40 bg-teal-500/15 text-teal-300 shadow-sm"
          : "border border-white/10 bg-white/5 text-slate-400 hover:text-white"
      }`}
      title="Toggle Statistical Min/Avg/Max Confidence Ribbon"
    >
      <span className="h-1.5 w-1.5 rounded-full bg-teal-400" />
      <span>Confidence Ribbon</span>
    </button>
  </div>
</div>
```

---

### 2.5 Wiring AreaChart in Single Focus Mode
The Single Focus `<AreaChart>` call in both pages becomes:

```tsx
<AreaChart
  key={`${gh.id}-${metric}-${range}-${selectedDate}`}
  points={activePoints}
  color={active.color || "#22d3a1"}
  height={245}
  unit={active.unit}
  metricId={active.id}
  metricLabel={active.label}
  sensorName={sensorForMetric(active.id)}
  activeOverlays={activeOverlays}
  targetBand={showTargetBand ? getTargetBand(active.id) : undefined}
  showEnvelope={showConfidenceRibbon}
  multiSeries={metrics.map((m) => ({
    id: m.id,
    label: m.label,
    unit: m.unit,
    color: m.color,
    points: (m as unknown as { ranges: Record<RangeId, typeof m.points> }).ranges[range],
    sensorName: sensorForMetric(m.id),
  }))}
  events={chartEvents}
  selectedDate={selectedDate}
  enableTooltip={true}
  enableZoom={true}
  onInteractionChange={(activeInter) => {
    if (activeInter) setMetricCarouselLocked(true);
  }}
/>
```

---

### 2.6 Wiring Matrix Grid Crosshair Synchronization
In the Matrix Grid mapping loop (lines 1854–1880 in `page.tsx` and 2256–2282 in `[ghId]/page.tsx`), wire the shared hover state:

```tsx
<AreaChart
  points={itemPoints}
  color={item.color}
  height={155}
  unit={item.unit}
  metricId={item.id}
  metricLabel={item.label}
  sensorName={sensorForMetric(item.id)}
  selectedDate={selectedDate}
  enableTooltip={true}
  enableZoom={true}
  sharedHoverSlot={matrixHoverSlot}
  onHoverSlotChange={setMatrixHoverSlot}
  onInteractionChange={(activeInter) => {
    if (activeInter) setMetricCarouselLocked(true);
  }}
/>
```

---

### 2.7 Microclimate / VPD Live Profile Diagnostic Widget (Feature #14)
In the Live Profile panel (lines 1973–2015 in `page.tsx`), derive the live VPD calculation and render the diagnostic widget:

```typescript
const liveVpd = useMemo(() => {
  const tempVal =
    currentForMetric(telemetrySnapshot?.samples ?? [], "temperature", telemetrySnapshot) ??
    tempMetric?.current ??
    null;
  const humVal =
    currentForMetric(telemetrySnapshot?.samples ?? [], "humidity", telemetrySnapshot) ??
    humMetric?.current ??
    null;
  if (tempVal === null || humVal === null) return null;
  return calculateVpd(tempVal, humVal);
}, [telemetrySnapshot, tempMetric?.current, humMetric?.current]);

const liveDewPoint = useMemo(() => {
  const tempVal =
    currentForMetric(telemetrySnapshot?.samples ?? [], "temperature", telemetrySnapshot) ??
    tempMetric?.current ??
    null;
  const humVal =
    currentForMetric(telemetrySnapshot?.samples ?? [], "humidity", telemetrySnapshot) ??
    humMetric?.current ??
    null;
  if (tempVal === null || humVal === null) return null;
  return calculateDewPoint(tempVal, humVal);
}, [telemetrySnapshot, tempMetric?.current, humMetric?.current]);
```

#### JSX Component in Live Profile:
```tsx
{/* Microclimate / VPD Diagnostic Enclosure */}
<div className="mt-5 rounded-xl border border-white/10 bg-[#05131a]/80 p-3.5 shadow-inner">
  <div className="flex items-center justify-between">
    <div className="flex items-center gap-2">
      <Leaf className="h-4 w-4 text-purple-400" />
      <span className="text-xs font-bold text-white">Microclimate / VPD</span>
    </div>
    {liveVpd && (
      <span
        className="rounded-full px-2 py-0.5 text-[9px] font-bold tracking-tight uppercase"
        style={{
          backgroundColor: `${liveVpd.zoneColor}22`,
          color: liveVpd.zoneColor,
          border: `1px solid ${liveVpd.zoneColor}55`,
        }}
      >
        {liveVpd.zoneLabel}
      </span>
    )}
  </div>

  <div className="mt-2.5 flex items-baseline justify-between">
    <div className="flex items-baseline gap-1.5">
      <span className="text-2xl font-black text-white">
        {liveVpd?.vpdLeafKpa !== null && liveVpd?.vpdLeafKpa !== undefined
          ? liveVpd.vpdLeafKpa.toFixed(2)
          : "–"}
      </span>
      <span className="text-xs font-semibold text-purple-300">kPa</span>
    </div>
    <div className="text-right text-[10px] text-slate-400">
      <div>
        Dew Point:{" "}
        <span className="font-semibold text-slate-200">
          {liveDewPoint !== null ? `${liveDewPoint.toFixed(1)}°C` : "–"}
        </span>
      </div>
    </div>
  </div>

  {liveVpd?.recommendation && (
    <p className="mt-2 border-t border-white/5 pt-2 text-[10px] leading-relaxed text-slate-300">
      {liveVpd.recommendation}
    </p>
  )}
</div>
```

---

### 2.8 Double-Bezel Luxury Glassmorphism Styling (Feature #13)
To elevate the visual aesthetic of the dashboard cards per `PROJECT.md` and `high-end-visual-design`:
1. **Outer Shell**:
   `rounded-2xl border border-white/10 bg-slate-900/60 p-4 shadow-xl backdrop-blur-md transition hover:border-white/20 hover:shadow-2xl`
2. **Inner Core Enclosure** (wrapping chart canvas):
   `rounded-xl border border-white/5 bg-[#051119]/80 p-1 shadow-[inset_0_1px_1px_rgba(255,255,255,0.06)]`

---

## 3. Caveats

1. **Multiple Secondary Overlays Sharing Secondary Domain**:
   - If a user simultaneously enables both `Humidity` (`%`, $0\dots 100$) and `Leaf VPD` (`kPa`, $0\dots 2.5$) while viewing `Air Temp` (`°C`), both overlays share the single right secondary axis. Because the secondary domain scales to the union $[0, 100]$, the VPD curve will be displayed along the lower edge of the chart.
   - The UI toggle pills make it effortless to toggle overlays independently (e.g. comparing Air Temp + Humidity, then toggling to Air Temp + VPD).
2. **Strict Firmware & Contract Invariance**:
   - All VPD derivations, overlay coordination, target corridor mapping, and crosshair synchronization are executed entirely on the client side.
   - Zero files under `esp32/` are touched.
   - Zero changes to `contracts/UI_ESP32_OPENAPI.yaml`.
3. **Canonical Documentation Update Mandate**:
   - Per `GEMINI.md`, the Milestone 3 worker must document these new UI telemetry presentation features in `docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md` (add Chapter 40) and update `docs/ROUTE_UX_MAP.md`.

---

## 4. Conclusion

- The investigation of `src/app/page.tsx` and `src/app/greenhouse/[ghId]/page.tsx` is complete.
- The state model, candidate overlay selection, dual Y-axis mapping rule, and `ActiveOverlaySpec[]` assembly are fully designed with zero breaking changes.
- Drop-in TypeScript implementation plans are ready for the Milestone 3 worker.
- Both Matrix Grid synchronized scrubbing and Single Focus multi-series overlays directly leverage the verified primitives created in Milestone 1 and Milestone 2.

---

## 5. Verification Method

To verify the Milestone 3 implementation independently:

1. **Verify Mathematical & Analytics Primitives**:
   ```powershell
   node scripts/test_agritech_analytics_math.mjs
   ```
   *Expected:* All 18 gates passed (91 assertions).

2. **Verify Interactive Telemetry Chart Engine**:
   ```powershell
   node scripts/test_advanced_telemetry_chart.mjs
   ```
   *Expected:* All 8 test gates passed (100%).

3. **Verify REST OpenAPI Contracts & C Firmware Handlers**:
   ```powershell
   npm run test
   ```
   *Expected:* All 28 endpoints verified, exit code 0.

4. **Verify TypeScript Compilation & Single-File Production Build**:
   ```powershell
   npm run build
   ```
   *Expected:* Exit code 0, `tsc -b` passes with 0 errors, single-file bundle emitted to `dist/index.html`.

5. **Verify Zero Firmware & Contract Modifications**:
   ```powershell
   git status --porcelain esp32/ contracts/
   ```
   *Expected:* Empty output (zero modifications).

**Invalidation Conditions:**
- Any modification to `esp32/` or `contracts/UI_ESP32_OPENAPI.yaml`.
- Overlaying a metric on itself (e.g. Air Temp overlay on Air Temp).
- Broken secondary axis scaling when secondary unit does not match primary unit.
- TypeScript compiler errors or Vite build failures.
