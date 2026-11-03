# Handoff Report — Frontend Telemetry Visualization & UI Architecture Survey

**Agent**: `explorer_survey_1`  
**Date**: 2026-10-29  
**Mission**: Investigate the existing frontend telemetry presentation, chart components, data flow, dependencies, and styling architecture to formulate recommendations for Grafana/TradingView-grade dark glassmorphism agritech analytics.

---

## 1. Observations

### 1.1 Dependency & Build Profile (`package.json`)
- **Direct Runtime Dependencies** (`package.json:30-35`):
  ```json
  "dependencies": {
    "lucide-react": "^0.544.0",
    "react": "19.1.0",
    "react-dom": "19.1.0",
    "react-router-dom": "^7.8.2"
  }
  ```
- **Dev Dependencies & Build Tooling** (`package.json:36-47`):
  ```json
  "devDependencies": {
    "@tailwindcss/postcss": "^4.1.13",
    "@types/node": "^22.18.0",
    "@types/react": "^19.1.0",
    "@types/react-dom": "^19.1.0",
    "@vitejs/plugin-react": "^5.0.2",
    "playwright": "^1.63.0",
    "tailwindcss": "^4.1.13",
    "typescript": "^5.9.2",
    "vite": "^7.1.7",
    "vite-plugin-singlefile": "^2.3.0"
  }
  ```
- **Key Observation**:
  - No external chart libraries (`recharts`, `chart.js`, `echarts`, `apexcharts`, `d3`) are installed.
  - React 19 is in active use (`react@19.1.0`). Many charting libraries (such as older Recharts versions) have severe peer-dependency conflicts with React 19.
  - `vite-plugin-singlefile` inlines everything into a single bundle (`dist/index.html`, currently 1,756.64 kB uncompressed, 412.72 kB gzip) to be served by embedded web servers.
  - Tailwind CSS v4 is used (`tailwindcss@^4.1.13`).
  - `npm run test` executes `node scripts/verify_e2e_contracts.mjs --mock` (runs and passes in ~1s).
  - `npm run build` executes `tsc -b && vite build` (builds cleanly with 0 TypeScript compilation errors in ~10s).

### 1.2 Chart Rendering Architecture (`src/components/ui/charts.tsx`)
- Exports 3 components: `AreaChart` (`lines 50-822`), `DualLineChart` (`lines 826-889`), `Donut` (`lines 893-941`).
- `AreaChart`:
  - Implemented entirely with native SVG: coordinate space `viewBox="0 0 1000 260"` (`W=1000, H=260`), padding `padL=46, padR=14, padT=16, padB=28`, `preserveAspectRatio="none"`.
  - Sparkline compact mode: when `compact={true}` or `height <= 60`, renders a bare SVG curve + gradient fill without axes or tooltips (`lines 437-467`).
  - Interactive mode (`lines 469-821`):
    - Zoom toolbar: presets `1H` (12 slots), `3H` (36 slots), `6H` (72 slots), `12H` (144 slots), `24H` (288 slots) (`lines 258-284`).
    - Navigation: pan left/right buttons, reset zoom button (`lines 505-531`).
    - Drag-to-select range zoom: pointer down/move/up tracking `dragStartSlot` and `dragCurrentSlot` with blue translucent selection box (`lines 309-351, 627-642`).
    - Wheel zoom & keyboard navigation (`ArrowLeft`, `ArrowRight`, `+`, `-`, `r`/`Escape`) (`lines 353-407`).
    - Continuous segments algorithm: splits visible points at missing data gaps (`lines 172-202`) to ensure data outages are physically rendered as gaps without artificial interpolation.
    - Hover crosshair with vertical dashed line, data point pulse marker, and dynamic boundary-clamped floating glassmorphic tooltip (`lines 645-818`).
    - Fertigation event markers along timeline (`lines 610-625`).
- **Critical Chart Limitations Observed**:
  - `multiSeries?: MultiSeriesSpec[]` is accepted as a prop (`line 39`), but inside `AreaChart` it is **only used to render text rows inside the tooltip** (`lines 769-798`). The SVG canvas **only renders a single primary curve** (`segmentPaths` from `points`, `lines 587-608`). It does NOT render secondary curves, multi-series overlays, or secondary Y-axes.
  - No min/avg/max statistical envelope (confidence band) is rendered.
  - No agronomic sweet-spot target threshold zones (e.g. ideal temperature or humidity band) are drawn.
  - No visual timeline scrubber mini-map (range brush) exists below the chart.

### 1.3 Telemetry Presentation Engine (`src/lib/telemetry-presentation.ts`)
- Defines 6 environmental metrics in `METRIC_DEFS` (`lines 7-14`):
  1. `temperature`: "Air Temperature", unit "°C", sensor "DHT22", metricId `TEMPERATURE`
  2. `waterTemperature`: "Water Temperature", unit "°C", sensor "DS18B20", metricId `WATER_TEMPERATURE` / `TEMPERATURE`
  3. `humidity`: "Humidity", unit "%", sensor "DHT22", metricId `HUMIDITY`
  4. `light`: "Light", unit "klux" (converted from lux by dividing by 1000), sensor "BH1750", metricId `LIGHT`
  5. `tank`: "Water/Tank Level", unit "%", sensor "Ultrasonic Level", metricId `LEVEL`
  6. `fertigation`: "Fertigation", unit "L", sensor "Distribution Flow", metricId `FERTIGATION` / `FLOW`
- Generates 288 5-minute slots for 24H history (`daily24hPoints`, `lines 107-197`):
  - Strictly sets future slots (`i > currentSlot`) to `value: null` and `status: "Upcoming"` (never 0°C, never flatlined).
  - Handles gaps (`status: "No sample"`).
  - Attaches non-interpolated deltas relative to previous valid sample (`attachDeltasAndMetadata`, `lines 73-97`).
- Computes statistics: `min`, `max`, `avg`, `current` (`stats`, `lines 284-291`).
- `environmentMetrics(gh, current, history, deviceDate)` (`lines 293-347`) returns enriched metric objects with `ranges: { "24H", "7D", "30D" }`.
- **Critical Agronomic Presentation Gap**:
  - **Vapor Pressure Deficit (VPD)** is completely absent. No VPD formula, no VPD series generation, and no microclimate status classification exist, despite Air Temperature and Humidity being readily available in every 5-minute bucket.

### 1.4 Dashboard & Detail View Architecture (`src/app/page.tsx` & `src/app/greenhouse/[ghId]/page.tsx`)
Both pages have an identical telemetry presentation structure:
1. **Metric Switcher Bar** (`page.tsx:1633-1726`, `[ghId]/page.tsx:2037-2130`):
   - 6 buttons in a responsive grid.
   - Each button displays metric icon, current value, min–max range, and a compact sparkline `AreaChart` (`height={44} compact={true}`).
   - Contains sensor retry badges (`SensorRetryBadge`).
2. **Environmental 24H Section** (`page.tsx:1728-2030`, `[ghId]/page.tsx:2132-2390`):
   - Header with View Mode toggle: `"matrix"` (Matrix Grid) vs `"single"` (Single Focus).
   - In `"matrix"` mode: 6 cards in a 3-column grid (`grid-cols-1 md:grid-cols-2 xl:grid-cols-3`), each rendering an `AreaChart` with `height={155}`.
   - In `"single"` mode:
     - Left column: large `AreaChart` with `height={245}`, showing the active metric, zoom controls, and multi-series tooltip.
     - Right column: "Live Profile" card showing 46px current value, min/max position slider, and delta compared to 24H average.
3. **Environmental 24H Overview Table/Grid** (`page.tsx:2032-2108`, `[ghId]/page.tsx:2392-2468`):
   - 6 cards showing min, avg, max, and current values with a horizontal position bar.
- **Crosshair Synchronization Gap**:
   - In `"matrix"` mode, hovering over one card's chart does NOT synchronize crosshairs or time position across the other 5 cards.

### 1.5 Telemetry Transport & State Synchronization (`src/lib/api/telemetry-stream.ts` & `src/lib/services.ts`)
- `telemetryStreamManager` maintains a persistent WebSocket to `/api/v1/telemetry/stream` with exponential backoff (2s -> 4s -> 8s -> 15s max) (`telemetry-stream.ts:23-74`).
- Incoming batches update in-memory `latestTelemetryCache` without forcing full React page rerenders.
- Periodic 60s history poll fetches newly finalized 5-minute buckets from ESP32 (`page.tsx:1225-1252`).
- 5-minute bucket slot tracker key (`bucketSlotKey = Math.floor(Date.now() / 300000)`) triggers clean recalculation of 24H points as real time advances.

---

## 2. Logic Chain

```
[Observation 1.1] React 19.1.0 in use; pure SVG charts with zero external charting dependencies; singlefile bundle for embedded server
        │
        ▼ (Inference 1)
Any third-party charting library (e.g. recharts, chart.js) risks React 19 peer-dependency conflicts and increases bundle size, violating embedded constraints and Ponytail rules. Extending native SVG in `charts.tsx` is the cleanest, lowest-risk, highest-performance path.

[Observation 1.2 & 1.3] `AreaChart` receives `multiSeries` data, but only displays it as text in tooltips; no secondary SVG curves, dual axes, or target bands are plotted; VPD is completely missing.
        │
        ▼ (Inference 2)
The underlying data pipeline already supplies synchronized multi-series points. By enhancing `AreaChart` to physically plot secondary series (with optional right-hand Y-axis) and deriving VPD from Air Temp & RH in `telemetry-presentation.ts`, the UI can achieve Grafana/TradingView-grade multi-series comparison without any firmware or API changes.

[Observation 1.4] Matrix view contains 6 independent `AreaChart` instances without hover coordination; Live Profile card has simple gauge.
        │
        ▼ (Inference 3)
Adding a lightweight synchronized hover slot (`sharedHoverSlot` + callback) transforms the Matrix view into a cohesive multi-channel monitoring station (Grafana-style). Enhancing the Live Profile with an Agronomic Diagnostic Engine (VPD target classification, transpiration stress status) elevates the agritech domain value.

[Observation 1.1 & 1.4] Current cards use basic dark styling (`border-white/10`, `bg-[#081b24]`).
        │
        ▼ (Inference 4)
Applying the Double-Bezel (Doppelrand) architecture, specular inset highlights (`shadow-[inset_0_1px_1px_rgba(255,255,255,0.12)]`), metric-specific haptic glows, and frosted glass tooltips will fulfill the luxury dark glassmorphism mandate.
```

---

## 3. Detailed Gap Analysis vs Grafana / TradingView Agritech Standards

| Feature | Current Implementation | Target Grafana / TradingView Agritech Standard | Gap Severity |
|---|---|---|---|
| **Multi-Series Comparative Overlay** | `AreaChart` receives `multiSeries` prop but only renders secondary series as text in the floating tooltip. | Interactive multi-line comparative overlay on the same SVG canvas with toggle buttons (`[+ Humidity]`, `[+ VPD]`, `[+ Water Temp]`) and dual Y-axes (left for °C, right for % or kPa). | **High** |
| **VPD Microclimate Analytics** | Not calculated or displayed anywhere. | Real-time Vapor Pressure Deficit (kPa) derived from Air Temp & RH via Tetens equation, complete with agronomic target zones (Low Transpiration, Optimal, Stress). | **High** |
| **Statistical Envelopes (Confidence Bands)** | Single curve with area fill to baseline. No min/max envelope shading. | Translucent shaded ribbon showing diurnal min/max envelope or moving average bands around the primary trend. | **Medium** |
| **Agronomic Sweet-Spot / Target Zones** | No target threshold zones on the chart. | Subtle semi-transparent horizontal shaded target bands (e.g. 22–26°C optimal band or 0.8–1.2 kPa VPD band) with threshold boundary markers. | **Medium** |
| **Crosshair Scrubbing Synchronization** | Matrix Grid panels operate in total isolation; hovering over one card has no effect on the other 5. | Synchronized crosshair line across all 6 panels in Matrix mode (Grafana signature feature). Moving pointer on Temperature scrubs time on Humidity, Light, etc. | **Medium** |
| **Interactive Scrubber / Brush Mini-Map** | Zoom buttons only (1H, 3H, 6H, 12H, 24H); no timeline brush slider. | Integrated compact timeline mini-map scrubber track below chart with draggable window handles. | **Low–Medium** |
| **Visual Styling (Dark Glassmorphism)** | Flat single-border dark cards (`bg-[#081b24]`, `border-white/10`). | "Double-Bezel" (Doppelrand) nested enclosures, metric-specific ambient glows, specular inner highlights (`shadow-[inset_0_1px_1px_rgba(255,255,255,0.12)]`), and frosted glass tooltips (`backdrop-blur-md bg-[#071822]/95`). | **Medium** |

---

## 4. Architectural Recommendations & Implementation Blueprint

### 4.1 Agronomic Analytics Utility (`src/lib/telemetry-presentation.ts`)
1. **Vapor Pressure Deficit (VPD) Derivation**:
   - Equation:
     $$VPsat = 0.61078 \times \exp\left(\frac{17.27 \times T}{T + 237.3}\right) \text{ kPa}$$
     $$VPD = VPsat \times \left(1 - \frac{RH}{100}\right) \text{ kPa}$$
   - Function `calculateVpd(tempC: number | null, humidityPct: number | null): number | null`
   - Agronomic target classification:
     - `< 0.4 kPa`: **Under-transpiring / High Mold Risk** (Humid/Cold)
     - `0.4 – 0.8 kPa`: **Gentle / Propagation & Early Veg**
     - `0.8 – 1.2 kPa`: **Optimal Agronomic Sweet Spot** (Maximum stomatal conductance & nutrient uptake)
     - `1.2 – 1.6 kPa`: **High Transpiration / Generative Stage**
     - `> 1.6 kPa`: **Extreme Water Stress / Stomatal Closure Risk** (Hot/Dry)
2. **Synchronized VPD Series Generation**:
   - Function `deriveVpdSeries(airTempPoints: SeriesPoint[], humidityPoints: SeriesPoint[]): SeriesPoint[]`
   - Produces 288 slots with exact matching timestamps and slot indices, preserving gaps and null future slots.
3. **Statistical Envelope Generator**:
   - Function `calculateStatisticalEnvelopes(points: SeriesPoint[])`: computes rolling min/max bands and moving average for confidence envelope shading.
4. **Metric Agronomic Thresholds**:
   - Provide standard greenhouse optimal ranges for each metric (Air Temp: 22–27°C, Humidity: 60–75%, VPD: 0.8–1.2 kPa, Water Temp: 19–23°C).

### 4.2 Enhanced Native SVG Chart Component (`src/components/ui/charts.tsx`)
1. **Multi-Series Physical Overlay**:
   - Expand `AreaChartProps` to support `activeOverlays?: string[]` (array of metric IDs to plot).
   - When an overlay is active, compute secondary Y-domain and plot secondary SVG `<path>` with distinct stroke color, dashed or semi-translucent styling, and right-aligned Y-axis labels.
2. **Agronomic Target Zone Shading**:
   - Prop `targetBand?: { min: number; max: number; label?: string; color?: string }`.
   - Renders a subtle SVG `<rect>` with vertical gradient fill and dashed boundary lines marking the optimal growing zone.
3. **Statistical Ribbon Envelope**:
   - Prop `showEnvelope?: boolean`.
   - Computes upper and lower bounds for the visible window and renders a shaded `<path>` connecting upper curve to reversed lower curve with `fillOpacity="0.10"`.
4. **Synchronized Hover Context**:
   - Props `sharedHoverSlot?: number | null` and `onHoverSlotChange?: (slot: number | null) => void`.
   - When present, crosshair and tooltip lock to `sharedHoverSlot` across all cards in Matrix Grid view.
5. **Interactive Scrubber Brush Mini-Map**:
   - Renders a 22px high sparkline track below the chart with translucent range selection handles, allowing smooth click-and-drag panning and zooming.
6. **Dark Glassmorphic Aesthetics**:
   - Precision gridlines with radial opacity mask.
   - Glowing hover crosshair dot with concentric pulse rings.
   - Floating glass tooltip with frosted blur (`backdrop-blur-md bg-[#071822]/95 border-white/20`).

### 4.3 Dashboard Integration (`src/app/page.tsx` & `src/app/greenhouse/[ghId]/page.tsx`)
1. **Multi-Series Overlay Controls**:
   - In Single Focus mode, provide interactive overlay toggle pills above the chart (e.g. `[+ Humidity]`, `[+ VPD]`, `[+ Water Temp]`, `[Show Target Zone]`).
2. **Dedicated VPD Microclimate Card**:
   - Add VPD as a 7th metric or prominent microclimate indicator with color-coded agronomic status badge and transpiration gauge.
3. **Synchronized Scrubber State**:
   - Manage `sharedHoverSlot` state in the parent component and pass to all matrix `AreaChart` instances.
4. **Double-Bezel Glassmorphism Styling**:
   - Wrap chart panels in outer shell (`bg-white/5 border border-white/10 rounded-2xl p-1.5`) with inner core (`bg-[#071a22] shadow-[inset_0_1px_1px_rgba(255,255,255,0.12)] rounded-xl p-4`).

---

## 5. Caveats
1. **Firmware & API Contract Invariance**:
   - No modifications can be made to ESP32 firmware under `esp32/` or REST API endpoints in `contracts/UI_ESP32_OPENAPI.yaml`.
   - All analytics (VPD calculation, multi-series overlays, statistical envelopes, synchronized crosshairs) must be performed entirely client-side using existing telemetry streams and history responses.
2. **No Heavy External Chart Libraries**:
   - Third-party chart libraries must NOT be installed. React 19 compatibility and embedded bundle constraints mandate pure React + native SVG implementation.

---

## 6. Conclusion
The AgroTech Web UI telemetry foundation is exceptionally well-architected: clean 288-slot 5-minute data models, robust WebSocket streaming with backoff, and responsive native SVG rendering. The path to Grafana/TradingView-grade agritech excellence does not require replacing the charting engine or altering backend contracts. It is achieved by:
1. Extending `src/lib/telemetry-presentation.ts` with derived VPD calculations and agronomic target classifications.
2. Elevating `src/components/ui/charts.tsx` with physical multi-series SVG overlays, dual Y-axes, target zone shading, and synchronized crosshair scrubbing.
3. Upgrading `src/app/page.tsx` and `src/app/greenhouse/[ghId]/page.tsx` with overlay selector pills, an Agronomic Diagnostic panel, and Double-Bezel luxury dark glass styling.

---

## 7. Verification Method
1. **TypeScript Build Verification**:
   ```bash
   npm run build
   ```
   *Expected output*: `tsc -b && vite build` succeeds with zero errors and generates `dist/index.html`.
2. **Automated Contract & Chart Unit Tests**:
   ```bash
   npm run test
   node scripts/test_advanced_telemetry_chart.mjs
   ```
   *Expected output*: All contract assertions and all 8 chart verification gates pass with 100% success.
3. **Inspection Points**:
   - Verify `src/components/ui/charts.tsx` SVG paths, viewports, and multi-series rendering logic.
   - Verify `src/lib/telemetry-presentation.ts` VPD mathematical formula ($VPsat, VPair, VPD$).
   - Verify `src/app/page.tsx` and `src/app/greenhouse/[ghId]/page.tsx` responsive layout and dark glassmorphic styling.
