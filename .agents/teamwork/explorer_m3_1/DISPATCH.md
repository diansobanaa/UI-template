## 2026-10-29T14:51:54Z
You are explorer_m3_1, an exploration agent for Milestone 3: Dashboard & Detail Views Integration.
Your working directory is d:\agrochatgpt\.agents\teamwork\explorer_m3_1/

MANDATORY FIRST STEP:
Read d:\agrochatgpt\.agents\teamwork\ORIGINAL_REQUEST.md.
Also read:
- d:\agrochatgpt\.agents\teamwork\orchestrator_1\PROJECT.md
- d:\agrochatgpt\.agents\teamwork\worker_m1\handoff.md
- d:\agrochatgpt\.agents\teamwork\worker_m2\handoff.md
- src/app/page.tsx
- src/app/greenhouse/[ghId]/page.tsx
- src/components/ui/charts.tsx
- src/lib/telemetry-presentation.ts

TASK & SCOPE:
1. Investigate how `src/app/page.tsx` and `src/app/greenhouse/[ghId]/page.tsx` render charts (specifically the Single Focus view and Matrix Grid view).
2. Design the state model and UI components for interactive multi-series overlay toggle pills:
   - Primary metric selector vs overlay metrics (`Air Temp`, `Humidity`, `Leaf VPD`, `Water Temp`).
   - Toggles for `[Show Target Band]` and `[Show Confidence Ribbon]`.
   - How `ActiveOverlaySpec[]` is assembled from greenhouse telemetry series (`daily24hPoints`, `deriveVpdSeries`).
   - Color coordination and secondary axis assignment (e.g., when viewing Air Temp (°C), Humidity (%) uses `useSecondaryAxis: true`, VPD (kPa) uses `useSecondaryAxis: true`).
3. Ensure strict invariance: do NOT touch `esp32/` firmware or `contracts/UI_ESP32_OPENAPI.yaml`.
4. Provide concrete, drop-in TypeScript implementation recommendations for the worker.

DELIVERABLE:
Write your complete findings and implementation plan to d:\agrochatgpt\.agents\teamwork\explorer_m3_1\handoff.md following the Handoff Protocol (Observation, Logic Chain, Caveats, Conclusion, Verification Method).
When finished, send a message to the orchestrator.
