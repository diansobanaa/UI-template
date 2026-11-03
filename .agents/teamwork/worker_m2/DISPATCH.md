# Dispatch: Worker M2 (Chart Visualization Engine Implementation)

Read the authoritative user request at `d:\agrochatgpt\.agents\teamwork\ORIGINAL_REQUEST.md` and the project spec at `d:\agrochatgpt\.agents\teamwork\orchestrator_1\PROJECT.md`.

## Mandatory Integrity Warning
DO NOT CHEAT. All implementations must be genuine. DO NOT hardcode test results, create dummy/facade implementations, or circumvent the intended task. A teamwork_auditor will independently verify your work. Integrity violations WILL be detected and your work WILL be rejected.

## Write Ownership
You exclusively own: `src/components/ui/charts.tsx`.
You MUST NOT edit files in `esp32/` or any REST contract in `contracts/UI_ESP32_OPENAPI.yaml`.

## Reference Handoffs to Read Before Implementation
- `d:\agrochatgpt\.agents\teamwork\explorer_m2_1\handoff.md` (SVG multi-series physical curves, `ActiveOverlaySpec`, secondary Y-axis `[secMin, secMax]`, `padR = 48` expansion, reusable `computeSegmentPaths` gap preservation)
- `d:\agrochatgpt\.agents\teamwork\explorer_m2_2\handoff.md` (Closed polygon confidence ribbons `buildEnvelopeRibbonPath`, `targetBand` corridor rectangle with dashed boundary lines, synchronized crosshair scrubbing `sharedHoverSlot` and `onHoverSlotChange`)
- `d:\agrochatgpt\.agents\teamwork\explorer_m2_3\handoff.md` (Double-bezel luxury dark glassmorphism styling, pure SVG radial opacity gridline mask, 4-stop liquid luminosity gradients, dynamic 3-way viewport tooltip boundary clamping)
- `d:\agrochatgpt\TEST_READY.md` & `d:\agrochatgpt\scripts\test_agritech_analytics_math.mjs`

## Implementation Tasks in `src/components/ui/charts.tsx`
1. Export `ActiveOverlaySpec`, `TargetBand`, and update `AreaChartProps` to support:
   - `activeOverlays?: ActiveOverlaySpec[]`
   - `targetBand?: TargetBand`
   - `showEnvelope?: boolean`
   - `sharedHoverSlot?: number | null`
   - `onHoverSlotChange?: (slot: number | null) => void`
   - Keep all existing props fully backward compatible.
2. Implement secondary Y-axis with dynamic padding (`padR = hasSecondaryAxis ? 48 : 14` for standard mode; `padR = 2` for compact mode).
3. Implement reusable `computeSegmentPaths` so both primary and secondary overlay curves break cleanly across sensor gaps without false interpolation.
4. Render statistical confidence ribbon path (`showEnvelope`) with `fillOpacity="0.10"`.
5. Render agronomic target corridor `<rect>` with vertical gradient and dashed horizontal boundary guide lines.
6. Implement synchronized crosshair scrubbing: lock vertical line, pulse dots on all active series, and tooltip to `effectiveHoverSlot = sharedHoverSlot !== undefined ? sharedHoverSlot : localHoverSlot`.
7. Implement pure SVG radial opacity gridline mask (`#grid-radial-mask`) and double-bezel dark glassmorphism styling.
8. Implement dynamic tooltip clamping so tooltips never overflow the viewport edges.
9. Verify zero regression on compact sparklines (`isCompact = compact || height <= 60`).

## Verification Requirements
Run and document exact terminal outputs:
1. `node scripts/test_agritech_analytics_math.mjs` (must pass all 18 gates)
2. `node scripts/test_advanced_telemetry_chart.mjs` (must pass all 8 gates)
3. `npm run test` (must pass all 28 OpenAPI checks and 26 C handlers)
4. `npm run build` (must pass with 0 TypeScript compilation errors)

Write your handoff report to `d:\agrochatgpt\.agents\teamwork\worker_m2\handoff.md`.



## 2026-10-29T14:27:21Z
You are worker_m2. Your working directory is d:\agrochatgpt\.agents\teamwork\worker_m2/.
You MUST read the authoritative user request at d:\agrochatgpt\.agents\teamwork\ORIGINAL_REQUEST.md.
Also read the project architecture at d:\agrochatgpt\.agents\teamwork\orchestrator_1\PROJECT.md.
Also read your task dispatch at d:\agrochatgpt\.agents\teamwork\worker_m2\DISPATCH.md.

MANDATORY INTEGRITY WARNING:
DO NOT CHEAT. All implementations must be genuine. DO NOT hardcode test results, create dummy/facade implementations, or circumvent the intended task. A teamwork_auditor will independently verify your work. Integrity violations WILL be detected and your work WILL be rejected.

Write Ownership:
You own `src/components/ui/charts.tsx` exclusively.
Do NOT modify any file under `esp32/` and do NOT modify `contracts/UI_ESP32_OPENAPI.yaml`.

Mission:
Implement the complete Chart Visualization Engine in `src/components/ui/charts.tsx` as formulated by the explorer reports:
- `d:\agrochatgpt\.agents\teamwork\explorer_m2_1\handoff.md` (SVG multi-series physical curves, ActiveOverlaySpec, secondary Y-axis padR = 48, reusable computeSegmentPaths gap preservation)
- `d:\agrochatgpt\.agents\teamwork\explorer_m2_2\handoff.md` (Statistical confidence ribbons buildEnvelopeRibbonPath, targetBand corridor rectangle with dashed boundary lines, synchronized crosshair scrubbing sharedHoverSlot + onHoverSlotChange)
- `d:\agrochatgpt\.agents\teamwork\explorer_m2_3\handoff.md` (Double-bezel luxury dark glassmorphism styling, pure SVG radial opacity gridline mask, 4-stop liquid luminosity gradients, dynamic tooltip clamping)

Verification Requirements:
You must run:
1. `node scripts/test_agritech_analytics_math.mjs`
2. `node scripts/test_advanced_telemetry_chart.mjs`
3. `npm run test`
4. `npm run build`
Document all verification commands and outputs in your report.

Deliverable:
Write a comprehensive handoff report to `d:\agrochatgpt\.agents\teamwork\worker_m2\handoff.md`.
Send a message back when completed.
