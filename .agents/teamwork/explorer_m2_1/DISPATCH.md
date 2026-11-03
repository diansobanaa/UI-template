# Dispatch: Explorer M2-1 (SVG Multi-Series Overlay Curves & Dual Y-Axis)

Read the authoritative user request at `d:\agrochatgpt\.agents\teamwork\ORIGINAL_REQUEST.md`.
Also read `d:\agrochatgpt\.agents\teamwork\orchestrator_1\PROJECT.md` and `d:\agrochatgpt\src\components\ui\charts.tsx`.

## Milestone Scope
Milestone 2: Chart Visualization Engine (`src/components/ui/charts.tsx`).

## Task
1. Inspect `src/components/ui/charts.tsx` (`AreaChart`, `W=1000, H=260, padL=46, padR=14, padT=16, padB=28`).
2. Design the SVG multi-series overlay rendering:
   - Accept `activeOverlays?: ActiveOverlaySpec[]` where each spec provides `{ metricId, label, color, points, unit, useSecondaryAxis?: boolean }`.
   - Calculate secondary Y-domain `[secMin, secMax]` when `useSecondaryAxis: true`.
   - Plot secondary SVG curves using `segmentPaths` to preserve outage gaps without interpolation.
   - Render right-aligned secondary Y-axis tick marks and labels when secondary axis is active.
3. Ensure zero impact on single-metric `compact` sparklines.
4. Recommend exact TypeScript code and coordinate mapping formulas.

Write your handoff report to `d:\agrochatgpt\.agents\teamwork\explorer_m2_1\handoff.md`.

