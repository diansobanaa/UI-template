# Dispatch: Explorer M2-2 (Statistical Ribbons, Target Corridors & Synchronized Scrubbing)

Read the authoritative user request at `d:\agrochatgpt\.agents\teamwork\ORIGINAL_REQUEST.md`.
Also read `d:\agrochatgpt\.agents\teamwork\orchestrator_1\PROJECT.md`, `d:\agrochatgpt\.agents\teamwork\explorer_m1_3\handoff.md`, and `d:\agrochatgpt\src\components\ui\charts.tsx`.

## Milestone Scope
Milestone 2: Chart Visualization Engine (`src/components/ui/charts.tsx`).

## Task
1. Inspect `src/components/ui/charts.tsx` and `explorer_m1_3/handoff.md` (`buildEnvelopeRibbonPath`).
2. Design the SVG rendering for statistical confidence ribbons:
   - Accept prop `showEnvelope?: boolean`.
   - Calculate envelope on visible points using `calculateStatisticalEnvelopes`.
   - Render closed polygon `<path>` with subtle opacity (`fillOpacity="0.10"`) before main curve.
3. Design the SVG rendering for agronomic target corridors:
   - Accept prop `targetBand?: TargetBand`.
   - Map `targetBand.min` and `targetBand.max` to Y-coordinates.
   - Render `<rect>` corridor with dashed guide lines (`strokeDasharray="4 4"`).
4. Design synchronized crosshair scrubbing:
   - Accept `sharedHoverSlot?: number | null` and `onHoverSlotChange?: (slot: number | null) => void`.
   - Lock crosshair line, dot markers, and tooltips to `sharedHoverSlot`.

Write your handoff report to `d:\agrochatgpt\.agents\teamwork\explorer_m2_2\handoff.md`.

