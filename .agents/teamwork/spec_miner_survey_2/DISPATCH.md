# Dispatch: Spec Miner Survey 2 (API Contracts, Data Schemas & Firmware Invariance)

Read the authoritative user request at `d:\agrochatgpt\.agents\teamwork\ORIGINAL_REQUEST.md`.

## Objective
Investigate authoritative contracts, data schemas, and firmware boundary constraints:
1. Examine `contracts/UI_ESP32_OPENAPI.yaml`, `UI_ESP32_COMMUNICATION_SPEC.md`, `GEMINI.md`, and `AGENTS.md`.
2. Inspect telemetry endpoints, data structures, fields (temperature, humidity/RH, soil moisture, light, CO2, VPD, etc.), units, and intervals.
3. Verify firmware files under `esp32/` and document the strict invariance boundary: no modifications to `esp32/` files and zero breaking changes to existing REST contracts.
4. Document how frontend client/service adapters consume telemetry and what derived metrics (e.g. VPD) can be calculated purely client-side without changing server contracts.

Write your findings and comprehensive report to `d:\agrochatgpt\.agents\teamwork\spec_miner_survey_2\handoff.md`.

