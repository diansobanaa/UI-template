# Original User Request

## Initial Request — 2026-10-29T13:33:26Z

Advance the AgroTech Web UI telemetry presentation with world-class agritech analytics aesthetics, multi-series inspection, and rich data visualization without modifying ESP32 firmware or existing REST API contracts.

Integrity mode: development

## Requirements

### R1. Telemetry Web UI Redesign and Advanced Analytics
Redesign and elevate the AgroTech Web UI telemetry presentation across `src/components/ui/charts.tsx`, `src/app/page.tsx`, `src/app/greenhouse/[ghId]/page.tsx`, and `src/lib/telemetry-presentation.ts` to high-end agritech analytics standards (inspired by Grafana/TradingView with luxury dark glassmorphism). The team may implement any combination of multi-series overlay comparisons, synchronized scrubbers, interactive zoom/brush, microclimate/VPD analysis derived from Temp and RH, min/avg/max statistics envelopes, and rich telemetry tooltips to make the telemetry presentation significantly more advanced.

### R2. Strict Firmware and Contract Invariance
Do not modify ESP32 firmware, and strictly preserve all existing REST API contracts, endpoints, and data schemas without breaking changes.

## Acceptance Criteria

### Telemetry Presentation & Visual Design
- [ ] Telemetry presentation across the greenhouse dashboard and detail views displays an advanced high-end visual design with dark glassmorphism aesthetic.
- [ ] Multi-metric environmental telemetry supports interactive inspection, rich tooltips, and comparative analytics (such as min/avg/max statistics envelopes or VPD analysis where relevant).
- [ ] No ESP32 firmware files or code under `esp32/` are modified.
- [ ] Existing REST API contracts and data models remain unchanged and fully compatible.

### Code Quality & Build Verification
- [ ] Project builds cleanly via `npm run build` with zero TypeScript compilation errors.
- [ ] Automated contract and test suite checks (`npm run test`) pass without regression.
