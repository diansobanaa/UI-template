# Dispatch: Worker M1 (Agritech Analytics Core Implementation)

Read the authoritative user request at `d:\agrochatgpt\.agents\teamwork\ORIGINAL_REQUEST.md` and the project spec at `d:\agrochatgpt\.agents\teamwork\orchestrator_1\PROJECT.md`.

## Mandatory Integrity Warning
DO NOT CHEAT. All implementations must be genuine. DO NOT hardcode test results, create dummy/facade implementations, or circumvent the intended task. A teamwork_auditor will independently verify your work. Integrity violations WILL be detected and your work WILL be rejected.

## Write Ownership
You exclusively own: `src/lib/telemetry-presentation.ts`.
You MUST NOT edit files in `esp32/` or any REST contract in `contracts/UI_ESP32_OPENAPI.yaml`.

## Reference Handoffs to Read Before Implementation
- `d:\agrochatgpt\.agents\teamwork\explorer_m1_1\handoff.md` (VPD mathematical formulation, Tetens equation with -2.0°C offset, 5 growth zones, 21 edge cases)
- `d:\agrochatgpt\.agents\teamwork\explorer_m1_2\handoff.md` (288-slot history synchronization, strict future nulling, delta preservation, zero-breaking changes)
- `d:\agrochatgpt\.agents\teamwork\explorer_m1_3\handoff.md` (Moving statistics envelopes, sliding window, `AGRONOMIC_TARGET_BANDS`, target corridor helpers)
- `d:\agrochatgpt\TEST_READY.md` & `d:\agrochatgpt\scripts\test_agritech_analytics_math.mjs`

## Implementation Tasks in `src/lib/telemetry-presentation.ts`
1. Export `VpdResult`, `calculateSaturationVaporPressure`, `calculateVpd`, `DEFAULT_LEAF_OFFSET_C`, `VPD_ZONE_CONFIG`.
2. Export `deriveVpdSeries`, `EnvironmentMetricsOptions`, `deriveVpdEnvironmentMetric`.
3. Export `StatEnvelope`, `TargetBand`, `AGRONOMIC_TARGET_BANDS`, `calculateStatisticalEnvelopes`, `getTargetBand`, `isWithinTargetBand`.
4. Update `sensorForMetric` and `formatMetricValue` for `vpd`.
5. Ensure `environmentMetrics` accepts optional 5th parameter `options?: EnvironmentMetricsOptions` without breaking existing 4-parameter calls.

## Verification Requirements
Run and document exact terminal outputs:
1. `node scripts/test_agritech_analytics_math.mjs` (must pass all 18 gates)
2. `node scripts/test_advanced_telemetry_chart.mjs` (must pass all 8 gates)
3. `npm run test` (must pass all 28 OpenAPI checks and 26 C handlers)
4. `npm run build` (must pass with 0 TypeScript compilation errors)

Write your handoff report to `d:\agrochatgpt\.agents\teamwork\worker_m1\handoff.md`.

