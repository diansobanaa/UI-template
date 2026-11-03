# Project: AgroTech Advanced Telemetry Web UI Presentation & Analytics

## Architecture
- **Layer 1: Telemetry Ingestion & Transport (Existing / Invariant)**
  - WebSocket `/api/v1/telemetry/stream` managed by `TelemetryStreamManager`.
  - RAM fast-path `GET /api/v1/telemetry/current` and 288-slot history `GET /api/v1/telemetry/history`.
  - Zero backend/ESP32 modifications; REST schemas strictly preserved.
- **Layer 2: Agritech Analytics Presentation Engine (`src/lib/telemetry-presentation.ts`)**
  - Pure client-side derivation of Microclimate / Vapor Pressure Deficit (VPD in kPa via ASABE D497.7 / Tetens formula with -2.0°C canopy offset).
  - 5 Agronomic growth zone classifications (`danger_low`, `propagation`, `vegetative`, `flowering`, `danger_high`).
  - Synchronized 288-slot VPD series generator aligned with 24H device RTC clock.
  - Moving statistics envelopes (min/avg/max confidence ribbons) and agronomic target corridors.
- **Layer 3: Visualization & Interactive SVG Engine (`src/components/ui/charts.tsx`)**
  - Pure native SVG rendering (`viewBox="0 0 1000 260"`) with zero third-party chart dependencies (React 19 & single-file bundle compliant).
  - Physical multi-series overlay curves with dual Y-axes (left primary, right secondary).
  - Statistics distribution ribbon rendering via closed SVG polygon paths ($M \dots L \dots Z$).
  - Agronomic target corridor rendering via dashed rectangular bands.
  - Synchronized crosshair scrubbing (`sharedHoverSlot`) across multi-metric grid panels.
  - Interactive zoom brush windowing and frosted dark glassmorphic tooltips.
- **Layer 4: Dashboard & Detail Views (`src/app/page.tsx`, `src/app/greenhouse/[ghId]/page.tsx`)**
  - Single Focus view with multi-series overlay selector pills.
  - Matrix Grid view with synchronized hover scrubbing.
  - Double-bezel luxury glassmorphism cards (`high-end-visual-design`) with specular inner highlights.
  - Microclimate / VPD live status indicator in Live Profile.
- **Layer 5: Dual-Track Verification & Quality Assurance**
  - Independent E2E Testing Track generating Tiers 1–4 requirement-driven tests.
  - Forensic integrity auditing ensuring zero hardcoded outputs, zero facade logic, and zero firmware modifications.

---

## Feature Inventory
Every feature from the Survey phase appears here with its assigned milestone:

| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | Microclimate / VPD Calculation | Client-side ASABE/Tetens VPD derivation from $T_{air}$ and $RH$ with -2°C canopy offset and 5 growth zones | M1 | Survey (explorer_3 & spec_miner_2) |
| 2 | 288-Slot Synchronized VPD Series | Generate 288 5-min slots for VPD matching device time, strictly nulling future slots | M1 | Survey (explorer_3 & spec_miner_2) |
| 3 | Statistical Envelopes & Target Corridors Helper | Calculate rolling min/avg/max confidence envelopes and crop recipe target ranges | M1 | Survey (explorer_3) |
| 4 | Physical SVG Multi-Series Overlay Curves | Render secondary `<path>` curves on the SVG canvas with distinct color and stroke style | M2 | Survey (explorer_1 & explorer_3) |
| 5 | Dual Y-Axis & Normalized Coordinate Scaling | Primary left Y-axis and secondary right Y-axis for multi-metric overlay comparisons | M2 | Survey (explorer_1 & explorer_3) |
| 6 | Statistical Envelope SVG Ribbon Rendering | Draw closed polygon SVG paths ($M \dots L \dots Z$) for confidence ribbons | M2 | Survey (explorer_3) |
| 7 | Agronomic Target Corridors SVG Rendering | Semi-transparent horizontal shaded target bands with dashed boundaries | M2 | Survey (explorer_3) |
| 8 | Synchronized Crosshair Scrubbing Support | Crosshair locks to `sharedHoverSlot` with synchronized multi-metric tooltip markers | M2 | Survey (explorer_1 & explorer_3) |
| 9 | Interactive Scrubber Brush Mini-Map | Timeline brush slider for intuitive window navigation | M2 | Survey (explorer_1) |
| 10 | Luxury Dark Glassmorphic Chart Aesthetics | Double-bezel styling, radial opacity gridlines, frosted glass tooltips | M2 | Survey (explorer_1 & explorer_3) |
| 11 | Single Focus Multi-Series Overlay Pills | Interactive toggle pills (`[● Air Temp]`, `[● Humidity]`, `[● VPD]`, `[● Water Temp]`) | M3 | Survey (explorer_1 & explorer_3) |
| 12 | Matrix Grid Crosshair Synchronization | Coordinate `sharedHoverSlot` across all 6 environmental cards in Matrix mode | M3 | Survey (explorer_1) |
| 13 | Double-Bezel Dashboard Cards | Nested enclosures with specular inner highlights and metric haptic glows | M3 | Survey (explorer_1 & explorer_3) |
| 14 | Microclimate / VPD Live Profile Widget | Agronomic diagnostic badge and transpiration status in Live Profile panel | M3 | Survey (explorer_1 & explorer_3) |
| 15 | Canonical Documentation Updates | Reflect UI enhancements and telemetry presentation in `docs/` per GEMINI.md | M3 | Survey (spec_miner_2) |
| 16 | Strict Firmware & Contract Invariance | 0 modifications to `esp32/` files and 0 breaking changes to REST contracts | All / M4 | Survey (spec_miner_2) |
| 17 | E2E Test Suite & Adversarial Hardening | Comprehensive Tiers 1–4 tests and Tier 5 adversarial stress testing | M4 & E2E Track | Survey (all) |

---

## Milestones

| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| M1 | Agritech Analytics Core | Implement VPD math, 288-slot series, statistics envelopes, and target corridors in `src/lib/telemetry-presentation.ts` | none | DONE (Gate 1 Passed, 100% tests) |
| M2 | Chart Visualization Engine | Implement multi-series SVG curves, dual Y-axis, distribution ribbons, target corridors, synchronized scrubbing, and glassmorphic styling in `src/components/ui/charts.tsx` | M1 | PLANNED |
| M3 | Dashboard & Detail Views Integration | Add overlay pills, matrix scrubber sync, double-bezel glassmorphism cards, VPD widget in `src/app/page.tsx` & `src/app/greenhouse/[ghId]/page.tsx`, and update `docs/` | M1, M2 | PLANNED |
| M4 | Final Acceptance & Hardening | Verify 100% E2E test suite pass (Tiers 1–4) and adversarial coverage hardening (Tier 5) | M1, M2, M3, E2E Track | PLANNED |
| E2E | E2E Testing Track | Requirement-driven test suite (`scripts/test_agritech_analytics_math.mjs`, test runners) publishing `TEST_READY.md` | none | IN_PROGRESS |

---

## Interface Contracts

### M1 ↔ M2 / M3 (`src/lib/telemetry-presentation.ts`)
```typescript
export interface VpdResult {
  vpdLeafKpa: number | null;
  vpdAirKpa: number | null;
  zone: 'danger_low' | 'propagation' | 'vegetative' | 'flowering' | 'danger_high';
  zoneLabel: string;
  zoneColor: string; // Tailwind color class or hex
  recommendation: string;
}

export function calculateVpd(
  tempAirC: number | null,
  humidityPct: number | null,
  leafOffsetC?: number // default -2.0
): VpdResult | null;

export function deriveVpdSeries(
  airTempPoints: SeriesPoint[],
  humidityPoints: SeriesPoint[],
  leafOffsetC?: number
): SeriesPoint[];

export interface StatEnvelope {
  upper: (number | null)[];
  center: (number | null)[];
  lower: (number | null)[];
}

export function calculateStatisticalEnvelopes(
  points: SeriesPoint[],
  windowSize?: number
): StatEnvelope;

export interface TargetBand {
  min: number;
  max: number;
  label: string;
  color?: string;
}

export const AGRONOMIC_TARGET_BANDS: Record<string, TargetBand>;
```

### M2 ↔ M3 (`src/components/ui/charts.tsx`)
```typescript
export interface ActiveOverlaySpec {
  metricId: string;
  label: string;
  color: string;
  points: SeriesPoint[];
  unit: string;
  useSecondaryAxis?: boolean;
}

export interface AreaChartProps {
  points: SeriesPoint[];
  color?: string;
  unit?: string;
  height?: number;
  compact?: boolean;
  activeOverlays?: ActiveOverlaySpec[];
  targetBand?: TargetBand;
  showEnvelope?: boolean;
  sharedHoverSlot?: number | null;
  onHoverSlotChange?: (slot: number | null) => void;
  // ... existing props preserved for full backward compatibility
}
```

---

## Code Layout
- `src/lib/telemetry-presentation.ts`: Owned exclusively by Milestone 1 Worker.
- `src/components/ui/charts.tsx`: Owned exclusively by Milestone 2 Worker.
- `src/app/page.tsx` & `src/app/greenhouse/[ghId]/page.tsx`: Owned exclusively by Milestone 3 Worker.
- `docs/`: Owned by Milestone 3 Worker.
- `scripts/`: Owned by E2E Testing Track Worker & Milestone 4.
- `esp32/`: STRICTLY READ-ONLY. NO WRITES PERMITTED.
- `contracts/UI_ESP32_OPENAPI.yaml`: STRICTLY READ-ONLY. NO BREAKING CHANGES PERMITTED.