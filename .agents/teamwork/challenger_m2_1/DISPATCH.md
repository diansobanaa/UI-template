# Dispatch: Challenger M2-1 (Adversarial Multi-Series & SVG Stress Testing)

Read the authoritative user request at `d:\agrochatgpt\.agents\teamwork\ORIGINAL_REQUEST.md`.
Also read `d:\agrochatgpt\.agents\teamwork\orchestrator_1\PROJECT.md` and `d:\agrochatgpt\.agents\teamwork\worker_m2\handoff.md`.

## Target under Challenge
`src/components/ui/charts.tsx`.

## Challenge Objectives
1. Write and execute an adversarial test harness (using node:assert) that subjects `AreaChart`, `computeSegmentPaths`, `buildEnvelopeRibbonPath`, and overlay rendering to empirical stress:
   - Stress test with 0, 1, 5, 20 simultaneous overlays.
   - Malformed data points: non-finite values, empty arrays, missing labels/slots, extreme values ($10^6$, $-10^6$).
   - Verify that statistical confidence ribbons generate closed polygons ($M \dots L \dots Z$) without bridging across missing data gaps.
   - Verify that target corridor coordinates clamp safely within plot bounds `[padT, H - padB]`.
   - Benchmark rendering computation throughput.
2. Report empirical findings and issue an explicit verdict: `APPROVE` or `REQUEST_CHANGES`.

Write your handoff report to `d:\agrochatgpt\.agents\teamwork\challenger_m2_1\handoff.md`.
