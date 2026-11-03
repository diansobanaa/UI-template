# Milestone 3 Sub-Scope 3 Exploration Report: Canonical Documentation & High-End Visual Design

**Agent:** `explorer_m3_3`  
**Working Directory:** `d:\agrochatgpt\.agents\teamwork\explorer_m3_3/`  
**Milestone:** Milestone 3 — Dashboard & Detail Views Integration  
**Status:** Hard Handoff (Investigation & Synthesis Complete)

---

## 1. Observation

### 1.1 Canonical Documentation Assessment (`docs/`)
A forensic inspection of the canonical documentation directory `docs/` and root specifications was conducted:
1. `docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md`:
   - Primary canonical document governing telemetry data flow, ring buffers, sampling intervals, Web UI charting, and caching policies.
   - Section 36 documents: `Heterogeneous Matrix Line Chart & End-to-End Humidity Architecture` (lines 1860–1998).
   - Section 39 documents: `Interactive Telemetry Analysis Architecture: High-Precision Hover Tooltip, Multi-Series Synchronization, Drag-to-Select Zoom & Time-Range Navigation` (lines 2054–2117).
   - Section 38.6 documents: `Frontend Telemetry History Real-Time Synchronization & Cache Expiration (SP-069)` (lines 2118–2144).
   - **Gap Identified:** The document does not yet incorporate Milestone 3's advanced telemetry presentation architecture: pure client-side Vapor Pressure Deficit (VPD) derivation via ASABE D497.7 / Tetens formula, multi-series overlay comparisons with dual Y-axis scaling, statistical distribution confidence ribbons, agronomic target corridors, synchronized crosshair matrix scrubbing, and double-bezel glassmorphism styling.
2. `docs/ROUTE_UX_MAP.md`:
   - Canonical route inventory mapping routes `#/` (complex overview), `#/dashboard` (global overview), and `#/greenhouse/:ghId` (greenhouse detail view).
   - Table 2 (lines 20–34) details component bindings:
     - `#/dashboard` -> `src/app/dashboard/page.tsx`
     - `#/greenhouse/:ghId` -> `src/app/greenhouse/[ghId]/page.tsx`
   - **Gap Identified:** Table 2 and Section 3 describe baseline status and telemetry, but do not document the interactive multi-series overlay controls, synchronized matrix crosshair scrubbing, and live microclimate VPD diagnostic indicators.
3. `UI_ESP32_COMMUNICATION_SPEC.md` & `contracts/UI_ESP32_OPENAPI.yaml`:
   - Sections 2 and 3 establish architectural boundaries: ESP32 is runtime/physical authority; UI is presentation, user interaction, request initiator, and cache/renderer.
   - Client-side derivations (VPD, statistical envelopes, synchronized crosshairs) operate strictly in Layer 2/3 of the Web UI presentation engine, preserving 100% invariance of ESP32 firmware and REST schemas.

### 1.2 Target UI Codebase Inspection
Direct inspection of `src/app/page.tsx` and `src/app/greenhouse/[ghId]/page.tsx` revealed:
1. **Summary Metric Grid (Top Cards)**:
   - `src/app/page.tsx` lines 1636–1725: Renders 6 metric buttons (`temperature`, `waterTemperature`, `humidity`, `light`, `tank`, `fertigation`) using single-layer card styling:
     ```tsx
     <button className="group relative min-w-0 overflow-hidden rounded-xl border bg-[#0b222c] px-3.5 py-3 text-left transition ...">
     ```
   - Lacks nested double-bezel structure, specular inner highlights, and metric haptic glows.
2. **Environmental 24H Main Enclosure**:
   - `src/app/page.tsx` line 1729 & `src/app/greenhouse/[ghId]/page.tsx` line 2133:
     ```tsx
     <div className="mt-5 rounded-2xl border border-white/10 bg-[#081b24] p-4 sm:p-5">
     ```
   - Single-tier flat rounded border; lacks machined aluminum outer chassis and optical dark glass core.
3. **Single Focus View & Multi-Series Overlays**:
   - `src/app/page.tsx` lines 1797–1805 & 1912–1971: Uses a simple `<select>` dropdown to switch active metric.
   - Passes `multiSeries={metrics.map(...)}`, but lacks interactive multi-series toggle pills (`activeOverlays`), confidence ribbon toggle (`showEnvelope`), or target corridor toggle (`targetBand`).
4. **Matrix Grid View & Synchronized Crosshairs**:
   - `src/app/page.tsx` lines 1813–1910 & `src/app/greenhouse/[ghId]/page.tsx` lines 2215–2312:
   - Iterates through `metrics.map(item => ...)`. Each card renders an `<AreaChart height={155} ... />`.
   - **Critical Gap:** Neither `sharedHoverSlot` nor `onHoverSlotChange` is passed to `<AreaChart>`. Each card scrubs independently; crosshairs do not synchronize across the 6 panels.
5. **Live Profile Panel**:
   - `src/app/page.tsx` lines 1973–2028: Displays active reading and 24H average comparison.
   - **Critical Gap:** Lacks a dedicated Microclimate / VPD Diagnostic widget, growth zone badge (`Vegetative`, `Propagation`, etc.), transpiration status, or agronomic recommendations.

### 1.3 Baseline Verification Status
Commands executed in workspace:
- `npm run build`: Exit Code 0 (Singlefile bundle `dist/index.html` 1,766.92 kB built in 10.79s with 0 errors).
- `npm test`: Exit Code 0 (28/28 OpenAPI endpoints verified, 26 C handlers verified).
- `node scripts/test_agritech_analytics_math.mjs`: Exit Code 0 (18/18 gates passed, 91 scenarios).
- `node scripts/test_challenger_m2_2_adversarial.mjs`: Exit Code 0 (6/6 suites passed, 40,066 assertions).

---

## 2. Logic Chain

### 2.1 Canonical Documentation Policy Alignment (GEMINI.md)
1. **Rule:** GEMINI.md Section "Documentation Governance (Canonical Documentation Policy)" dictates that whenever ANY UI behavior change materially affects documented system behavior, the agent is strictly prohibited from finishing by only updating code.
2. **Scope of Milestone 3 Changes:**
   - Client-side ASABE D497.7 / Tetens VPD math with -2.0°C canopy depression and 5 growth zones.
   - 288-slot 24H synchronized VPD time series generation.
   - Single Focus interactive multi-series overlay pills with dual Y-axis coordinate scaling.
   - Statistical confidence ribbon distribution envelopes ($M \dots L \dots Z$) and agronomic target corridors.
   - Cross-card Matrix Grid synchronized crosshair scrubbing (`sharedHoverSlot`).
   - Machined double-bezel luxury glassmorphism styling.
3. **Designated Canonical Document:**
   - Add **Section 40** to `docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md`:
     `# 40. High-End Agritech Analytics & Client-Side Microclimate Presentation Architecture (Milestone 3 / SP-M3-001)`
   - Update `docs/ROUTE_UX_MAP.md` Table 2 (`Canonical Route Inventory`) rows `#/` and `#/greenhouse/:ghId`.

### 2.2 Luxury Dark Glassmorphism Styling Architecture
Derived from `skills/high-end-visual-design/SKILL.md` and `skills/design-taste-frontend/SKILL.md`:
1. **Texture Profile**: Ethereal Dark Glassmorphism (OLED black `#05090d` / `#071720` with pure white hairline borders, specular highlights, and radial mesh depth).
2. **Concentric Double-Bezel (Doppelrand / Nested Architecture)**:
   - **Outer Chassis (Shell)**:
     - Padding: `p-1` to `p-1.5`
     - Outer radius: `rounded-2xl` (16px) or `rounded-[1.75rem]` (28px)
     - Border: `border border-white/10` or `ring-1 ring-white/10`
     - Background: `bg-gradient-to-b from-white/[0.08] to-white/[0.02]` or `bg-white/[0.03]`
     - Ambient shadow: `shadow-[0_24px_48px_-12px_rgba(0,0,0,0.5)]`
   - **Inner Core (Glass Plate)**:
     - Radius: Mathematically concentric `rounded-xl` (12px = 16px - 4px) or `rounded-[calc(1.75rem-0.375rem)]`
     - Background: `bg-[#071720]/95` or `bg-[#06171f]/95` with `backdrop-blur-xl`
     - Border: `border border-white/5`
     - Specular highlight: `shadow-[inset_0_1px_1px_rgba(255,255,255,0.12)]`
3. **Anti-Pattern Prevention Matrix**:
   | Cheap / Generic AI Default | High-End Agency Standard |
   |---|---|
   | Flat 1px solid gray borders (`border-gray-700`) | Concentric double-bezel with specular inner highlight (`shadow-[inset_0_1px_1px_rgba(255,255,255,0.12)]`) |
   | Saturated AI purple/blue neon glows | Restrained chromatic tokens: Emerald (`#10b981`), Cyan (`#06b6d4`), Sky (`#0ea5e9`), Amber (`#f59e0b`), Violet (`#8b5cf6`) |
   | Cards-inside-cards-inside-cards soup | Clean 2-tier shell/core nesting with generous micro-whitespace |
   | Generic layout reflows during hover | GPU-accelerated transforms (`transform`, `opacity`) without layout shifts |

---

## 3. Implementation Plan & Concrete Specifications

### 3.1 Canonical Documentation Updates

#### A. Add Section 40 to `docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md`
Add the following markdown section at line 2145 of `docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md`:

```markdown
---

# 40. High-End Agritech Analytics & Client-Side Microclimate Presentation Architecture (Milestone 3 / SP-M3-001)

## 40.1 Background & Agronomic Rationale
The Web UI Environmental 24H telemetry presentation provides agronomists and operators with instant visibility into greenhouse microclimates. While ESP32 firmware remains the physical runtime authority, advanced agritech analytics—specifically Vapor Pressure Deficit (VPD), moving statistical confidence envelopes, target corridors, and multi-series comparisons—are derived entirely client-side. This guarantees 100% invariance of ESP32 firmware, NVS storage layouts, and REST API contracts (`contracts/UI_ESP32_OPENAPI.yaml`).

1. **Vapor Pressure Deficit (VPD) Formulation**:
   - Calculated using the ASABE Standard D497.7 / Tetens formula with transpirational leaf temperature offset:
     $$VP_{sat}(T) = 0.61078 \times \exp\left(\frac{17.27 \times T}{T + 237.3}\right)$$
     $$VP_{air} = VP_{sat}(T_{air}) \times \frac{RH}{100}$$
     $$VPD_{leaf} = \max\left(0, VP_{sat}(T_{air} + \Delta T_{leaf}) - VP_{air}\right)$$
   - Default leaf temperature depression: $\Delta T_{leaf} = -2.0^\circ\text{C}$ under active transpiration.
2. **Agronomic Growth Zone Classification**:
   - `danger_low` ($< 0.40$ kPa): High fungal and mold pathogen risk.
   - `propagation` ($0.40 - 0.80$ kPa): Optimal for seedlings and root formation.
   - `vegetative` ($0.80 - 1.20$ kPa): Optimal for vegetative growth and stomatal conductance.
   - `flowering` ($1.20 - 1.60$ kPa): Optimal for generative flowering and calcium uptake.
   - `danger_high` ($> 1.60$ kPa): Severe desiccation stress; stomatal closure.
3. **Synchronized 288-Slot Series**:
   - VPD time series points are generated synchronously across all 288 5-minute slots aligned with the 24H device RTC clock.
   - Unelapsed future slots strictly contain `null` without false interpolation or zero clamping.

## 40.2 Interactive Multi-Series Overlay Engine & Dual Y-Axis Normalization
1. **Single Focus Multi-Series Overlays**:
   - Operators can toggle secondary series pills (`[● Air Temp]`, `[● Humidity]`, `[● VPD]`, `[● Water Temp]`) directly onto the primary chart canvas.
   - Heterogeneous metrics with different physical dimensions (e.g. Temperature in °C vs Humidity in % vs VPD in kPa) automatically activate the secondary right Y-axis with normalized coordinate mapping ($[0, 1] \rightarrow [\text{floor}, \text{ceil}]$).
2. **Statistical Confidence Envelopes & Target Corridors**:
   - Rolling moving statistics envelopes (min, average, max over a 12-slot / 1-hour window) render as semi-transparent distribution ribbons via closed SVG polygon paths ($M \dots L \dots Z$).
   - Agronomic target corridors render as shaded guideline bands with dashed boundaries indicating recommended crop growth parameters.

## 40.3 Cross-Card Matrix Grid Synchronized Crosshair Scrubbing
1. **Shared Hover State Coordination**:
   - The Matrix Grid view synchronizes time scrubbing across all 6 environmental panels (`Air Temperature`, `Water Temperature`, `Humidity`, `Light`, `Water/Tank Level`, `Fertigation`).
   - Hovering or scrubbing across any chart updates `sharedHoverSlot` (0..287), locking vertical crosshairs and displaying synchronized tooltip markers across all panels simultaneously without state tearing or render cascades.

## 40.4 High-End Luxury Dark Glassmorphism Styling & Double-Bezel Architecture
1. **Machined Hardware Metaphor**:
   - All dashboard telemetry cards employ a concentric double-bezel (Doppelrand) nested enclosure:
     - **Outer Shell**: Subtle hairline border (`border border-white/10`), ambient shadow (`shadow-[0_24px_48px_-12px_rgba(0,0,0,0.5)]`), and outer radius (`rounded-2xl` or `rounded-[1.75rem]`).
     - **Inner Core**: Machined dark glass plate (`bg-[#071720]/95 backdrop-blur-xl`), concentric inner radius (`rounded-xl` or `rounded-[calc(1.75rem-0.375rem)]`), and specular inner highlight (`shadow-[inset_0_1px_1px_rgba(255,255,255,0.12)]`).
   - Banned anti-patterns: Flat 1px gray borders, overused saturated purple/cyan glows, and nested card soup.

## 40.5 Live Profile Microclimate / VPD Diagnostic Panel
1. **Real-Time Agronomic Diagnostic Station**:
   - The Live Profile panel embeds a dedicated Microclimate / VPD diagnostic widget displaying the live Leaf VPD reading, growth zone classification badge, transpiration status, and actionable actuator recommendations.
```

#### B. Update `docs/ROUTE_UX_MAP.md` Table 2
Update rows `#/` and `#/greenhouse/:ghId` in Table 2 of `docs/ROUTE_UX_MAP.md`:
- `#/` or `#/complex`: Add note: "Environmental 24H telemetry features luxury dark glassmorphism, multi-series overlay pills, and synchronized matrix scrubbing."
- `#/greenhouse/:ghId`: Update Primary Responsibility:
  "Dedicated greenhouse telemetry with luxury dark glassmorphism styling, synchronized matrix grid crosshairs, Single Focus multi-series overlay pills (Temp, RH, VPD, Water Temp), confidence ribbons, target corridors, live Microclimate / VPD diagnostic widget, hero status, sticky 'Akses Cepat' controls, camera feeds, and actuators."

---

### 3.2 UI Code Changes (`src/app/page.tsx` & `src/app/greenhouse/[ghId]/page.tsx`)

#### A. Metric Calculation with VPD Enablement
In both files, update `environmentMetrics` invocation:
```typescript
// Enable client-side VPD derivation as 7th metric:
const metrics = useMemo(
  () => environmentMetrics(gh, telemetrySnapshot, telemetryHistory, clock.date, { includeVpd: true }),
  [gh, bucketSlotKey, telemetryHistory, telemetrySnapshot?.source, clock.date]
);
```

#### B. Synchronized Hover Slot State & Overlay State
Add state variables to both components:
```typescript
// Synchronized crosshair scrubbing across matrix cards:
const [sharedHoverSlot, setSharedHoverSlot] = useState<number | null>(null);

// Single Focus Multi-Series Overlays and features:
const [activeOverlayIds, setActiveOverlayIds] = useState<string[]>([]);
const [showConfidenceEnvelope, setShowConfidenceEnvelope] = useState(false);
const [showTargetBand, setShowTargetBand] = useState(false);
```

#### C. Live VPD Diagnostic State in Live Profile
```typescript
const liveVpd = useMemo(() => {
  const airTemp = currentForMetric(telemetrySnapshot?.samples ?? [], "temperature", telemetrySnapshot) ?? gh?.telemetry?.temperatureC ?? null;
  const humidity = currentForMetric(telemetrySnapshot?.samples ?? [], "humidity", telemetrySnapshot) ?? gh?.telemetry?.humidityPct ?? null;
  return calculateVpd(airTemp, humidity, -2.0);
}, [telemetrySnapshot, gh?.telemetry?.temperatureC, gh?.telemetry?.humidityPct]);
```

#### D. Double-Bezel Card Enclosure Implementation
1. **Summary Metric Grid Buttons**:
```tsx
<button
  key={item.id}
  type="button"
  onClick={() => selectMetric(item.id as (typeof METRIC_TABS)[number]["id"])}
  className={`group relative min-w-0 rounded-2xl p-1 text-left transition-all duration-300 ${
    item.id === metric
      ? "border border-emerald-400/30 bg-emerald-500/[0.06] shadow-[0_8px_24px_rgba(0,0,0,0.35),0_0_12px_rgba(16,185,129,0.15)] ring-1 ring-emerald-400/20"
      : "border border-white/10 bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.04] shadow-[0_4px_16px_rgba(0,0,0,0.25)]"
  }`}
>
  <div className="flex flex-col justify-between h-full rounded-xl border border-white/5 bg-[#071822]/95 px-3.5 py-3 backdrop-blur-md shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]">
    {/* Inner content */}
  </div>
</button>
```

2. **Environmental 24H Main Enclosure**:
```tsx
<div className="mt-5 rounded-[1.75rem] p-1.5 border border-white/10 bg-gradient-to-b from-white/[0.08] to-white/[0.02] shadow-[0_24px_48px_-12px_rgba(0,0,0,0.5)]">
  <div className="rounded-[calc(1.75rem-0.375rem)] border border-white/5 bg-[#071720]/95 backdrop-blur-xl p-4 sm:p-6 shadow-[inset_0_1px_1px_rgba(255,255,255,0.12)]">
    {/* Chart Header, Controls, and Content */}
  </div>
</div>
```

3. **Matrix Grid Cards with Synchronized Scrubbing**:
```tsx
<div
  key={`matrix-${item.id}`}
  className="group relative flex flex-col justify-between rounded-2xl p-1 border border-white/10 bg-white/[0.02] shadow-[0_4px_20px_rgba(0,0,0,0.35)] transition-all duration-300 hover:border-white/20 hover:shadow-[0_8px_30px_rgba(0,0,0,0.5)]"
>
  <div className="flex flex-col justify-between h-full rounded-xl border border-white/5 bg-[#06171f]/95 p-3.5 backdrop-blur-md shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]">
    {/* Card Header & Values */}
    <div className="mt-2 h-[155px]">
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
        sharedHoverSlot={sharedHoverSlot}
        onHoverSlotChange={setSharedHoverSlot}
        onInteractionChange={(activeInter) => {
          if (activeInter) setMetricCarouselLocked(true);
        }}
      />
    </div>
    {/* Time Axis Milestones */}
  </div>
</div>
```

4. **Single Focus View with Overlay Toggle Pills**:
```tsx
{/* Multi-Series Overlay Pills */}
<div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/5">
  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Overlays:</span>
  {availableOverlays.map((ov) => {
    const isSelected = activeOverlayIds.includes(ov.id);
    return (
      <button
        key={ov.id}
        type="button"
        onClick={() => {
          setActiveOverlayIds((prev) =>
            prev.includes(ov.id) ? prev.filter((id) => id !== ov.id) : [...prev, ov.id]
          );
        }}
        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold transition-all duration-200 ${
          isSelected
            ? "border border-white/30 bg-white/15 text-white shadow-[0_2px_8px_rgba(0,0,0,0.4),inset_0_1px_1px_rgba(255,255,255,0.2)]"
            : "border border-white/10 bg-black/30 text-slate-400 hover:border-white/20 hover:text-slate-200"
        }`}
      >
        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: ov.color, boxShadow: isSelected ? `0 0 6px ${ov.color}` : "none" }} />
        {ov.label} ({ov.unit})
      </button>
    );
  })}
  {/* Envelope & Corridor Toggles */}
  <button
    type="button"
    onClick={() => setShowConfidenceEnvelope((prev) => !prev)}
    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold transition-all duration-200 ${
      showConfidenceEnvelope
        ? "border border-emerald-400/40 bg-emerald-500/15 text-emerald-300 shadow-[0_2px_8px_rgba(16,185,129,0.2)]"
        : "border border-white/10 bg-black/30 text-slate-400 hover:border-white/20 hover:text-slate-200"
    }`}
  >
    Confidence Ribbon
  </button>
  <button
    type="button"
    onClick={() => setShowTargetBand((prev) => !prev)}
    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold transition-all duration-200 ${
      showTargetBand
        ? "border border-sky-400/40 bg-sky-500/15 text-sky-300 shadow-[0_2px_8px_rgba(14,165,233,0.2)]"
        : "border border-white/10 bg-black/30 text-slate-400 hover:border-white/20 hover:text-slate-200"
    }`}
  >
    Target Corridor
  </button>
</div>
```

5. **Live Profile Microclimate Diagnostic Widget**:
```tsx
{/* Microclimate / VPD Agronomic Status */}
{liveVpd && (
  <div className="mt-5 rounded-xl border border-white/10 bg-black/30 p-3.5 backdrop-blur-md shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]">
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-2">
        <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: liveVpd.zoneColor, boxShadow: `0 0 8px ${liveVpd.zoneColor}` }} />
        <span className="text-[12px] font-bold text-white">Microclimate VPD</span>
      </div>
      <span
        className="rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider"
        style={{ backgroundColor: `${liveVpd.zoneColor}20`, color: liveVpd.zoneColor, border: `1px solid ${liveVpd.zoneColor}40` }}
      >
        {liveVpd.zoneLabel}
      </span>
    </div>
    <div className="mt-2.5 flex items-baseline gap-1.5">
      <span className="text-3xl font-black text-white">{liveVpd.vpdLeafKpa?.toFixed(2) ?? "–"}</span>
      <span className="text-xs font-semibold text-slate-400">kPa</span>
      <span className="ml-auto text-[10px] font-medium text-slate-400">
        Air VPD: {liveVpd.vpdAirKpa?.toFixed(2) ?? "–"} kPa
      </span>
    </div>
    <p className="mt-2 text-[10px] leading-relaxed text-slate-300">
      {liveVpd.recommendation}
    </p>
  </div>
)}
```

---

## 4. Caveats

1. **Pure Presentation Invariance**: All VPD values, confidence ribbons, and crosshair synchronizations are calculated purely in-memory in the React presentation tree. No new REST endpoints or WebSocket schema changes are created.
2. **Singlefile Vite Bundling**: Styling uses pure Tailwind CSS utilities and SVG attributes compatible with React 19 and `vite-plugin-singlefile`. No heavy third-party graphing libraries (D3, Chart.js, Recharts) are introduced.
3. **Firmware Untouched**: In compliance with R2, zero files under `esp32/` are modified.

---

## 5. Conclusion

Milestone 3's visual design and canonical documentation pathways are fully explored and mapped:
1. Canonical documentation updates belong in `docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md` (Section 40) and `docs/ROUTE_UX_MAP.md` (Table 2).
2. The luxury dark glassmorphism design elevates the interface to high-end agritech standards using concentric double-bezels (`rounded-[1.75rem]` shell enclosing `rounded-[calc(1.75rem-0.375rem)]` core), specular inner highlights (`shadow-[inset_0_1px_1px_rgba(255,255,255,0.12)]`), and interactive overlay pills.
3. Synchronized crosshair scrubbing across the 6 Matrix Grid cards is achieved via shared `sharedHoverSlot` coordination.
4. The plan is actionable, backward-compatible, and immediately ready for execution by the Milestone 3 Worker.

---

## 6. Verification Method

To independently verify the implementation:
1. **Documentation Governance Check**:
   ```powershell
   git status docs/
   git diff docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md
   git diff docs/ROUTE_UX_MAP.md
   ```
   Verify Section 40 and Route UX updates are present.
2. **TypeScript & Production Build Compilation**:
   ```powershell
   npm run build
   ```
   Must compile cleanly with zero TypeScript errors and output `dist/index.html`.
3. **REST & API Contract Adherence**:
   ```powershell
   npm test
   ```
   Must pass all 28 OpenAPI endpoint contract checks.
4. **Agritech Analytics Math Suite**:
   ```powershell
   node scripts/test_agritech_analytics_math.mjs
   ```
   Must pass all 18 gates (91 scenarios).
5. **Adversarial Stress Harness**:
   ```powershell
   node scripts/test_challenger_m2_2_adversarial.mjs
   ```
   Must pass all 6 suites (40,066 assertions).
