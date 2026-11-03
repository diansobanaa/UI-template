# AgroTech Advanced Telemetry Web UI & Analytics — Test Infrastructure (TEST_INFRA.md)

**Document Version:** 1.0.0  
**Author:** `test_writer_e2e_1` (Specialist, QA)  
**Date:** 2026-10-29  
**Authority:** `d:\agrochatgpt\.agents\teamwork\ORIGINAL_REQUEST.md`, `d:\agrochatgpt\.agents\teamwork\orchestrator_1\PROJECT.md`

---

## 1. Test Architecture Overview

This document specifies the comprehensive 4-Tier test methodology for the AgroTech Advanced Telemetry Web UI & Analytics platform. The test suite validates pure client-side mathematical derivations, multi-series SVG chart rendering, synchronized scrubbing, dynamic zoom windowing, and agronomic diagnostic models without altering ESP32 firmware or existing REST API contracts.

### Verification Principles
1. **Authoritative Ground Truth**: All expected mathematical outputs derive from documented physical standards:
   - **ASABE Standard D497.7 / Tetens Equation**: Saturation Vapor Pressure $SVP(T) = 0.61078 \times \exp((17.27 \times T)/(T + 237.3))\text{ kPa}$.
   - **FAO-56 / Magnus Equation**: Dew Point and actual vapor pressure calculations.
   - **Greenhouse Crop Physiology**: 5-zone VPD classification thresholds (`danger_low`, `propagation`, `vegetative`, `flowering`, `danger_high`).
   - **288-Slot 24H Matrix Specification**: 5-minute fixed resolution from 00:00 to 23:55 aligned with DS3231 RTC.
2. **Firmware & Contract Invariance**: Strictly zero modifications to `esp32/` C source files, FreeRTOS tasks, or `template/contracts/UI_ESP32_OPENAPI.yaml`.
3. **No Facade Logic**: Every test gate executes real computation with strict deterministic assertions (`node:assert/strict`).

---

## 2. The 4-Tier Test Matrix

```
┌────────────────────────────────────────────────────────────────────────┐
│                        AGROTECH TEST MATRIX                            │
├────────────────────────────────────────────────────────────────────────┤
│ Tier 1: Feature Coverage (>=5 test cases per feature)                  │
│   • 1.1 Microclimate / VPD Calculation (Tetens / ASABE D497.7)        │
│   • 1.2 288-Slot History Synchronization & 24H Alignment               │
│   • 1.3 Physical SVG Multi-Series Overlay Curves & Dual Y-Axis         │
│   • 1.4 Statistical Distribution Envelopes (Confidence Ribbons)       │
│   • 1.5 Agronomic Target Corridors (Guidance Envelopes)                │
│   • 1.6 Synchronized Crosshair Scrubbing & Hover Alignment             │
│   • 1.7 Telemetry Formatting & Unit Presentation                      │
├────────────────────────────────────────────────────────────────────────┤
│ Tier 2: Boundary & Corner Cases (>=5 test cases per feature)           │
│   • 2.1 Zero, Null, and Non-Finite Telemetry Inputs                    │
│   • 2.2 Strict Future Slot Nulling & RTC Boundary Clamping             │
│   • 2.3 Extreme Temperature and Humidity Limits                        │
│   • 2.4 Sensor Outage Gaps & Retry State Tracking                      │
│   • 2.5 Missing Metrics and Partial Payloads                           │
├────────────────────────────────────────────────────────────────────────┤
│ Tier 3: Cross-Feature Combinations (Pairwise & Multi-System)           │
│   • 3.1 Temperature + RH -> VPD Dynamic Covariance                     │
│   • 3.2 Multi-Series Dual-Axis Coordinate Synchronization              │
│   • 3.3 Zoom Windowing Interacting with Timeline Scrubber              │
├────────────────────────────────────────────────────────────────────────┤
│ Tier 4: Real-World Agronomic Workload Scenarios                        │
│   • 4.1 Diurnal 24-Hour Day/Night Natural Greenhouse Cycle             │
│   • 4.2 Extreme Heatwave & Transpiration Desiccation Stress            │
│   • 4.3 Nocturnal Condensation & Fungal Disease Risk (Dew Point Breach)│
└────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Tier 1: Feature Coverage Specifications (>= 5 cases per feature)

### Feature 1.1: Microclimate / Vapor Pressure Deficit (VPD) Calculation
- **Mathematical Specification**:
  - $SVP(T) = 0.61078 \times \exp\left(\frac{17.27 \times T}{T + 237.3}\right)$ [kPa]
  - $AVP(T_{air}, RH) = SVP(T_{air}) \times \frac{RH}{100}$ [kPa]
  - $T_{leaf} = T_{air} + \text{leafOffsetC}$ (default: $-2.0^\circ\text{C}$)
  - $VPD_{leaf} = \max(0, SVP(T_{leaf}) - AVP)$ [kPa]
  - $VPD_{air} = \max(0, SVP(T_{air}) - AVP) = SVP(T_{air}) \times (1 - \frac{RH}{100})$ [kPa]
- **Target Zones**:
  - `danger_low`: $VPD < 0.40\text{ kPa}$
  - `propagation`: $0.40 \le VPD < 0.80\text{ kPa}$
  - `vegetative`: $0.80 \le VPD < 1.20\text{ kPa}$
  - `flowering`: $1.20 \le VPD \le 1.60\text{ kPa}$
  - `danger_high`: $VPD > 1.60\text{ kPa}$
- **Test Cases**:
  - **TC-1.1.1**: Vegetative canopy ($T_{air}=25.0^\circ\text{C}, RH=60.0\%, \Delta T=-2.0^\circ\text{C}$) yields $VPD_{leaf} \approx 0.91\text{ kPa}$, Zone: `vegetative`.
  - **TC-1.1.2**: Propagation nursery ($T_{air}=24.0^\circ\text{C}, RH=70.0\%, \Delta T=-2.0^\circ\text{C}$) yields $VPD_{leaf} \approx 0.56\text{ kPa}$, Zone: `propagation`.
  - **TC-1.1.3**: Generative flowering ($T_{air}=27.0^\circ\text{C}, RH=50.0\%, \Delta T=-2.0^\circ\text{C}$) yields $VPD_{leaf} \approx 1.39\text{ kPa}$, Zone: `flowering`.
  - **TC-1.1.4**: Fungal risk low VPD ($T_{air}=21.0^\circ\text{C}, RH=92.0\%, \Delta T=-2.0^\circ\text{C}$) yields $VPD_{leaf} \approx 0.00\text{ kPa}$, Zone: `danger_low`.
  - **TC-1.1.5**: Transpiration stress high VPD ($T_{air}=34.0^\circ\text{C}, RH=35.0\%, \Delta T=-2.0^\circ\text{C}$) yields $VPD_{leaf} \approx 2.90\text{ kPa}$, Zone: `danger_high`.
  - **TC-1.1.6**: Zero leaf offset ($\Delta T=0.0^\circ\text{C}$) asserts $VPD_{leaf} \equiv VPD_{air}$.

### Feature 1.2: 288-Slot History Synchronization & 24H Alignment
- **Specification**: Fixed 288 slots representing 1440 minutes / 5 minutes = 288 buckets per day, indexed 0..287.
- **Test Cases**:
  - **TC-1.2.1**: Midnight slot 0 maps to "00:00" label and minute 0.
  - **TC-1.2.2**: Noon slot 144 maps to "12:00" label and minute 720.
  - **TC-1.2.3**: Last slot 287 maps to "23:55" label and minute 1435.
  - **TC-1.2.4**: Synchronized VPD series matches 288-length array aligned with Air Temp and Humidity.
  - **TC-1.2.5**: Point metadata fields (`slot`, `label`, `date`, `sensorName`, `status`, `quality`) populated on all slots.

### Feature 1.3: Physical SVG Multi-Series Overlay Curves & Dual Y-Axis
- **Specification**:
  - Primary axis: $Y_1(v) = padT + (1 - \frac{v - min_1}{max_1 - min_1}) \times plotH$
  - Secondary axis: $Y_2(v) = padT + (1 - \frac{v - min_2}{max_2 - min_2}) \times plotH$
  - Normalization mode: $v_{norm} = \frac{v - min}{max - min} \times 100$
- **Test Cases**:
  - **TC-1.3.1**: Primary coordinate mapping maps minimum to bottom baseline ($padT + plotH$) and maximum to top ($padT$).
  - **TC-1.3.2**: Secondary coordinate mapping scales independent physical units (e.g., 0–100% RH alongside 15–35°C Temp).
  - **TC-1.3.3**: Normalized 0–100% transform scales dissimilar metric values to identical visual coordinate bounds.
  - **TC-1.3.4**: SVG `<path d="...">` generator produces syntactically valid $M \dots L$ path commands.
  - **TC-1.3.5**: Multi-series pill toggle toggles curve inclusion without affecting unselected series.

### Feature 1.4: Statistical Distribution Envelopes (Confidence Ribbons)
- **Specification**: Closed polygon path $D_{ribbon} = M(x_0, y_{upper,0}) \prod L(x_i, y_{upper,i}) \prod L(x_i, y_{lower,i}) Z$.
- **Test Cases**:
  - **TC-1.4.1**: Rolling window computes moving min, avg, max for each slot.
  - **TC-1.4.2**: Invariant check: $y_{upper} \le y_{center} \le y_{lower}$ (in inverted SVG coordinate space).
  - **TC-1.4.3**: Polygon path generator emits closed path starting with $M$, joining with $L$, and terminating with $Z$.
  - **TC-1.4.4**: Missing/null slots in data skip ribbon segments cleanly without NaN in coordinates.
  - **TC-1.4.5**: Constant signal produces zero ribbon spread ($upper = lower = center$).

### Feature 1.5: Agronomic Target Corridors (Guidance Envelopes)
- **Specification**: Horizontal shaded band across plot area $[padL, padL + plotW]$ between $Y(Target_{max})$ and $Y(Target_{min})$.
- **Test Cases**:
  - **TC-1.5.1**: Target band configuration exists for `temperature`, `humidity`, `vpd`, `waterTemperature`.
  - **TC-1.5.2**: SVG rectangle parameters compute valid $y = Y(Target_{max})$ and $height = Y(Target_{min}) - Y(Target_{max})$.
  - **TC-1.5.3**: Target corridor boundary clamps within visual plot area boundaries.
  - **TC-1.5.4**: Target compliance evaluation calculates percentage of points within target corridor.
  - **TC-1.5.5**: Target breach flags distinguish between high excursion and low excursion.

### Feature 1.6: Synchronized Crosshair Scrubbing & Hover Alignment
- **Specification**: Slot derivation from cursor: $S = \text{round}((X - padL) / plotW \times 287)$, clamped to $[0, 287]$.
- **Test Cases**:
  - **TC-1.6.1**: Center coordinate $X = padL + plotW / 2$ derives slot 144.
  - **TC-1.6.2**: Left boundary $X \le padL$ clamps to slot 0.
  - **TC-1.6.3**: Right boundary $X \ge padL + plotW$ clamps to slot 287.
  - **TC-1.6.4**: Synchronized hover extracts values across all active metrics at identical slot.
  - **TC-1.6.5**: Delta relative to preceding valid sample correctly calculated at scrubber slot.

### Feature 1.7: Telemetry Formatting & Unit Presentation
- **Specification**: Formatting rules:
  - Temperature, Water Temp, Humidity: 1 decimal place (`num.toFixed(1)`)
  - Light: klux; $\ge 100$ rounded integer with commas, $< 100$ 1 decimal place
  - Tank Level & Fertigation: integer if whole number, else 1 decimal place
  - VPD: 2 decimal places (`num.toFixed(2)`)
  - Null/undefined/empty: "–"
- **Test Cases**:
  - **TC-1.7.1**: Standard temperature formatting ($26.43 \to$ "26.4", $28.0 \to$ "28.0").
  - **TC-1.7.2**: High light lux formatting ($12450.0 \to$ "12,450", $45.2 \to$ "45.2").
  - **TC-1.7.3**: Whole number tank level suppression ($85.0 \to$ "85", $85.5 \to$ "85.5").
  - **TC-1.7.4**: VPD two-decimal precision ($0.952 \to$ "0.95", $1.200 \to$ "1.20").
  - **TC-1.7.5**: Falsy / invalid inputs (`null`, `undefined`, `""`, `NaN`, `Infinity`) return "–".

---

## 4. Tier 2: Boundary & Corner Cases (>= 5 cases per feature)

### Feature 2.1: Zero, Null, and Non-Finite Telemetry Inputs
- **Test Cases**:
  - **TC-2.1.1**: Both Temp and RH are `null` -> `calculateVpd` returns `null`.
  - **TC-2.1.2**: Temp is valid, RH is `null` -> `calculateVpd` returns `null`.
  - **TC-2.1.3**: Temp is `null`, RH is valid -> `calculateVpd` returns `null`.
  - **TC-2.1.4**: Non-finite inputs (`NaN`, `Infinity`, `-Infinity`) return `null` safely without throwing.
  - **TC-2.1.5**: Legitimate zero inputs ($0.0^\circ\text{C}$, $0\%$ RH, $0\text{ L}$) are preserved and formatted as "0.0" or "0".

### Feature 2.2: Strict Future Slot Nulling & RTC Boundary Clamping
- **Test Cases**:
  - **TC-2.2.1**: Midnight RTC ($S_{now} = 0$): slots 1..287 are strictly `null` with status "Upcoming".
  - **TC-2.2.2**: Noon RTC ($S_{now} = 144$): slots 0..144 have data; slots 145..287 are strictly `null`.
  - **TC-2.2.3**: Late night RTC ($S_{now} = 287$): 0 future slots; all slots eligible for telemetry data.
  - **TC-2.2.4**: Out-of-bounds RTC timestamps (e.g. invalid date or daylight saving shift) clamp to $[0, 287]$.
  - **TC-2.2.5**: SVG path generator strictly terminates at $S_{now}$ without drawing line to 0 baseline.

### Feature 2.3: Extreme Temperature and Humidity Limits
- **Test Cases**:
  - **TC-2.3.1**: Freezing limit ($T_{air}=0.0^\circ\text{C}, RH=50\%$): $SVP=0.611\text{ kPa}$, returns valid non-negative VPD.
  - **TC-2.3.2**: Sub-zero temperature ($T_{air}=-5.0^\circ\text{C}, RH=80\%$): evaluated without NaN or crashes.
  - **TC-2.3.3**: Extreme heat wave ($T_{air}=50.0^\circ\text{C}, RH=15\%$): VPD classified as `danger_high`.
  - **TC-2.3.4**: 100% saturation ($RH=100\%$): Leaf cooler than air yields $VPD_{leaf} = 0.00\text{ kPa}$ (clamped at 0).
  - **TC-2.3.5**: 0% bone-dry air ($RH=0\%$): $AVP = 0\text{ kPa}$, $VPD_{leaf} = SVP(T_{leaf})$.

### Feature 2.4: Sensor Outage Gaps & Retry State Tracking
- **Test Cases**:
  - **TC-2.4.1**: Contiguous outage gap (slots 36–54 null) splits SVG path into disjoint segments.
  - **TC-2.4.2**: Delta calculation on first sample following gap compares against last valid sample before gap.
  - **TC-2.4.3**: Sensor retry progression from 0 to 10 transitions from `ONLINE` $\to$ `RETRYING` $\to$ `RETRY_EXHAUSTED`.
  - **TC-2.4.4**: Quality mapping: `GOOD` $\to$ "Valid", `UNCERTAIN` $\to$ "Uncertain", `BAD`/null $\to$ "No sample".
  - **TC-2.4.5**: Single isolated sample surrounded by nulls renders as standalone marker without crashing SVG generator.

### Feature 2.5: Missing Metrics and Partial Payloads
- **Test Cases**:
  - **TC-2.5.1**: Snapshot missing `temperatureWaterC` returns "–" for water temp while air temp renders normally.
  - **TC-2.5.2**: Snapshot missing `lightLux` renders light card with "–" and zero sparkline crash.
  - **TC-2.5.3**: Empty history response (`dailyHistory: []`) populates 288 empty slots with status "No sample".
  - **TC-2.5.4**: Multi-series chart handles active overlay targeting missing metric without uncaught exceptions.
  - **TC-2.5.5**: Duplicate sequence samples in WebSocket batches are deduplicated without corrupting slot aggregation.

---

## 5. Tier 3: Cross-Feature Combinations

### Feature 3.1: Temperature + RH -> VPD Dynamic Covariance
- **Test Cases**:
  - **TC-3.1.1**: Step-wise temperature rise ($20 \to 30^\circ\text{C}$) paired with humidity drop ($80 \to 40\%$) produces strictly monotonic VPD increase.
  - **TC-3.1.2**: Asynchronous sample arrival for Temp and RH correctly bins into identical 5-minute slot.
  - **TC-3.1.3**: Fogger activation (RH spike to 98% at 26°C) drops VPD sharply into `danger_low` within 2 slots.
  - **TC-3.1.4**: Night cooling (Temp drop to 16°C, RH rise to 90%) drives Leaf VPD toward 0.05 kPa.
  - **TC-3.1.5**: Evaporative cooling pad simulation (Temp 32°C cooled with 75% RH) maintains VPD in `propagation` band (0.68 kPa).

### Feature 3.2: Multi-Series Dual-Axis Coordinate Synchronization
- **Test Cases**:
  - **TC-3.2.1**: Both primary and secondary series share identical X pixel coordinate for all 288 slots.
  - **TC-3.2.2**: Dual Y-axis gridlines: left axis (°C) and right axis (% RH) render distinct labels on shared horizontal guides.
  - **TC-3.2.3**: Synchronized crosshair projects distinct marker dots at $(X(S), Y_1(S))$ and $(X(S), Y_2(S))$.
  - **TC-3.2.4**: Toggling off secondary metric removes secondary axis labels and restores single-axis canvas.
  - **TC-3.2.5**: Synchronized hover tooltip renders multi-metric cards with appropriate units and colors.

### Feature 3.3: Zoom Windowing Interacting with Timeline Scrubber
- **Test Cases**:
  - **TC-3.3.1**: Zoom window $[S_{start}, S_{end}]$ rescales X domain so slot $S_{start} \to padL$ and $S_{end} \to padL + plotW$.
  - **TC-3.3.2**: Cursor $X$ hovering inside zoomed window correctly maps to slot $S \in [S_{start}, S_{end}]$.
  - **TC-3.3.3**: Cursor moving outside zoom bounds clamps crosshair to visible boundaries.
  - **TC-3.3.4**: Adaptive milestone ticks compute 15-min intervals for 1H, 1-hr for 6H/12H, and 3-hr for 24H.
  - **TC-3.3.5**: Statistical envelope ribbon polygons clip cleanly to zoom boundaries $[S_{start}, S_{end}]$.

---

## 6. Tier 4: Real-World Agronomic Workload Scenarios

### Feature 4.1: Diurnal 24-Hour Day/Night Natural Greenhouse Cycle
- **Scenario**: 288-slot simulation of standard tropical/subtropical greenhouse:
  - Night (00:00–06:00): $T \approx 18–20^\circ\text{C}, RH \approx 82–88\%, VPD \approx 0.35–0.50\text{ kPa}$
  - Morning (06:00–12:00): $T$ rises $20 \to 28^\circ\text{C}, RH$ drops $85 \to 55\%, VPD \approx 0.50 \to 1.15\text{ kPa}$
  - Mid-day (12:00–15:00): $T \approx 30–32^\circ\text{C}, RH \approx 45–50\%, VPD \approx 1.40–1.60\text{ kPa}$
  - Afternoon (15:00–18:00): $T$ drops $30 \to 24^\circ\text{C}, RH$ rises $50 \to 70\%$
  - Dusk/Night (18:00–23:55): $T \approx 19^\circ\text{C}, RH \approx 85\%$
- **Test Cases**:
  - **TC-4.1.1**: Full 288-slot generation produces continuous valid series with 0 missing slots.
  - **TC-4.1.2**: Aggregate statistics (min, max, avg) match realistic physical boundaries.
  - **TC-4.1.3**: Target corridor compliance tracks exact minutes spent in each growth zone.
  - **TC-4.1.4**: Moving statistics ribbon captures diurnal inflection points without distortion.
  - **TC-4.1.5**: Multi-series overlay demonstrates negative correlation between temperature and humidity.

### Feature 4.2: Extreme Heatwave & Transpiration Desiccation Stress
- **Scenario**: Solar radiation surge combined with ventilation failure:
  - Ambient air temperature surges to $38.5^\circ\text{C}$, relative humidity plummets to $28\%$.
  - Leaf VPD escalates beyond $2.50\text{ kPa}$.
- **Test Cases**:
  - **TC-4.2.1**: Immediate transition into `danger_high` zone (> 1.60 kPa).
  - **TC-4.2.2**: Visual stress badge triggered with transpiration alert and recommendation.
  - **TC-4.2.3**: Statistical envelope expands to reflect high-temperature excursion.
  - **TC-4.2.4**: Irrigation water temperature tracking verifies root-zone thermal safety ($> 28^\circ\text{C}$ alarm).
  - **TC-4.2.5**: Simulated misting/fogger recovery returns VPD to optimal vegetative zone within 6 slots (30 min).

### Feature 4.3: Nocturnal Condensation & Fungal Disease Risk (Dew Point Breach)
- **Scenario**: Rapid nocturnal radiative heat loss through greenhouse glazing:
  - Air temperature cools to $15.5^\circ\text{C}$ while relative humidity reaches $96\%$.
  - Dew point $T_{dew} \approx 14.9^\circ\text{C}$; condensation margin $\Delta T = T_{air} - T_{dew} = 0.6^\circ\text{C} < 1.0^\circ\text{C}$.
  - Leaf temperature $T_{leaf} = 13.5^\circ\text{C} < T_{dew} \implies$ moisture condenses directly on foliage.
- **Test Cases**:
  - **TC-4.3.1**: Leaf VPD drops to $0.00\text{ kPa}$ (clamped, avoiding negative values).
  - **TC-4.3.2**: Zone classification flags `danger_low` with pathogen/Botrytis alert.
  - **TC-4.3.3**: Magnus dew point calculation matches theoretical formula within $0.05^\circ\text{C}$.
  - **TC-4.3.4**: Condensation margin alarm trips when $\Delta T_{margin} < 1.5^\circ\text{C}$.
  - **TC-4.3.5**: Sunrise heating recovery clears condensation margin back above $3.0^\circ\text{C}$.

---

## 7. Execution Commands

```powershell
# 1. Execute Agritech Analytics Mathematical & Algorithmic Verification Suite
node scripts/test_agritech_analytics_math.mjs

# 2. Execute Existing Advanced Telemetry Chart Verification Suite
node scripts/test_advanced_telemetry_chart.mjs

# 3. Execute Canonical OpenAPI REST & Mock ESP32 Contract Verification
npm run test

# 4. Verify Clean TypeScript Compilation & Single-File Packaging
npm run build
```
