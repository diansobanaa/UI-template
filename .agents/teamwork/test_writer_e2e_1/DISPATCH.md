# Dispatch: E2E Testing Track (Test Suite & Harness Writer)

Read the authoritative user request at `d:\agrochatgpt\.agents\teamwork\ORIGINAL_REQUEST.md` and the project spec at `d:\agrochatgpt\.agents\teamwork\orchestrator_1\PROJECT.md`.

## Mission
Design and implement the comprehensive, requirement-driven opaque-box test suite for the AgroTech Advanced Telemetry Web UI & Analytics.

## Deliverables
1. Create `TEST_INFRA.md` at project root (`d:\agrochatgpt\.agents\teamwork\TEST_INFRA.md` or `d:\agrochatgpt\TEST_INFRA.md`) adhering to the 4-tier methodology:
   - Tier 1: Feature Coverage (>=5 test cases per feature)
   - Tier 2: Boundary & Corner Cases (>=5 per feature)
   - Tier 3: Cross-Feature Combinations (pairwise interactions)
   - Tier 4: Real-World Agronomic Workload Scenarios
2. Implement standalone executable Node.js test script: `scripts/test_agritech_analytics_math.mjs` verifying:
   - Tetens/Buck Leaf & Air VPD mathematical precision against ASABE D497.7.
   - Growth zone threshold classifications (`danger_low`, `propagation`, `vegetative`, `flowering`, `danger_high`).
   - 288-slot history slot synchronization and strict nulling of future slots.
   - Closed SVG polygon path generation for statistical distribution ribbons.
   - Dual-axis Y-coordinate mapping & normalization.
   - Sensor retry state tracking and gap handling.
3. Verify that `scripts/test_advanced_telemetry_chart.mjs`, `scripts/test_agritech_analytics_math.mjs`, `npm run test`, and `npm run build` all pass cleanly.
4. When complete, publish `TEST_READY.md` at project root with full tier counts and runner command.
5. Write your handoff report to `d:\agrochatgpt\.agents\teamwork\test_writer_e2e_1\handoff.md`.

