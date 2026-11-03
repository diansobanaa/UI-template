# Dispatch: Explorer M1-3 (Moving Statistics Envelopes & Agronomic Target Corridors)

Read the authoritative user request at `d:\agrochatgpt\.agents\teamwork\ORIGINAL_REQUEST.md` and project spec at `d:\agrochatgpt\.agents\teamwork\orchestrator_1\PROJECT.md`.

## Milestone Scope
Milestone 1: Agritech Analytics Core (`src/lib/telemetry-presentation.ts`).

## Task
1. Investigate how moving statistics envelopes (confidence ribbons) should be calculated across series points:
   - Rolling min, avg, max values over sliding window or 24H aggregation.
   - Returning structured data: `{ upper: (number | null)[], center: (number | null)[], lower: (number | null)[] }`.
   - Handling null slots, gaps, and boundaries cleanly without NaN or array index out of bounds.
2. Define standard greenhouse crop recipe target bands `AGRONOMIC_TARGET_BANDS`:
   - `temperature`: min 22.0, max 28.0 °C
   - `waterTemperature`: min 19.0, max 23.0 °C
   - `humidity`: min 60.0, max 75.0 %
   - `vpd`: min 0.80, max 1.20 kPa
   - `light`: min 10.0, max 45.0 klux
   - `tank`: min 40.0, max 90.0 %
3. Verify TypeScript export signatures so Milestone 2 (Charts) and Milestone 3 (Dashboard) can consume them seamlessly.

Write your handoff report to `d:\agrochatgpt\.agents\teamwork\explorer_m1_3\handoff.md`.

