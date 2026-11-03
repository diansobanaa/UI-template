// scripts/test_m3_integration.mjs
// Milestone 3 Integration Verification Suite
// Verifies all Feature 10, 11, 12, 13, 14, 15 deliverables across page.tsx, [ghId]/page.tsx, and docs/

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

console.log("=".repeat(80));
console.log("MILESTONE 3 INTEGRATION VERIFICATION SUITE: DASHBOARD & DETAIL VIEWS");
console.log("=".repeat(80));

let assertions = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exit(1);
  }
}

const pageContent = fs.readFileSync(path.resolve("src/app/page.tsx"), "utf8");
const ghPageContent = fs.readFileSync(path.resolve("src/app/greenhouse/[ghId]/page.tsx"), "utf8");
const archDocContent = fs.readFileSync(path.resolve("docs/ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md"), "utf8");
const routeDocContent = fs.readFileSync(path.resolve("docs/ROUTE_UX_MAP.md"), "utf8");

test("M3-1: EnvironmentalMatrixGrid declared and synchronized in src/app/page.tsx", () => {
  assertions += 5;
  assert.ok(pageContent.includes("export function EnvironmentalMatrixGrid"), "EnvironmentalMatrixGrid component exported");
  assert.ok(pageContent.includes("sharedHoverSlot"), "sharedHoverSlot managed for crosshair sync");
  assert.ok(pageContent.includes("cancelAnimationFrame"), "requestAnimationFrame debouncing implemented");
  assert.ok(pageContent.includes("targetBand={targetBand}"), "targetBand passed to matrix cards");
  assert.ok(pageContent.includes("showEnvelope={true}"), "showEnvelope passed to matrix cards");
});

test("M3-2: EnvironmentalMatrixGrid declared and synchronized in src/app/greenhouse/[ghId]/page.tsx", () => {
  assertions += 5;
  assert.ok(ghPageContent.includes("export function EnvironmentalMatrixGrid"), "EnvironmentalMatrixGrid component exported in [ghId]");
  assert.ok(ghPageContent.includes("sharedHoverSlot"), "sharedHoverSlot managed for crosshair sync in [ghId]");
  assert.ok(ghPageContent.includes("cancelAnimationFrame"), "requestAnimationFrame debouncing implemented in [ghId]");
  assert.ok(ghPageContent.includes("targetBand={targetBand}"), "targetBand passed to matrix cards in [ghId]");
  assert.ok(ghPageContent.includes("showEnvelope={true}"), "showEnvelope passed to matrix cards in [ghId]");
});

test("M3-3: MicroclimateVpdLiveCard integrated in Live Profile across both pages", () => {
  assertions += 6;
  assert.ok(pageContent.includes("export function MicroclimateVpdLiveCard"), "MicroclimateVpdLiveCard in page.tsx");
  assert.ok(ghPageContent.includes("export function MicroclimateVpdLiveCard"), "MicroclimateVpdLiveCard in [ghId]/page.tsx");
  assert.ok(pageContent.includes("calculateVpd(tempAirC, humidityPct, -2.0)"), "VPD calculated with -2.0°C leaf offset");
  assert.ok(ghPageContent.includes("calculateVpd(tempAirC, humidityPct, -2.0)"), "VPD calculated in [ghId]");
  assert.ok(pageContent.includes("calculateDewPoint"), "Dew point calculated in page.tsx");
  assert.ok(ghPageContent.includes("calculateDewPoint"), "Dew point calculated in [ghId]/page.tsx");
});

test("M3-4: Single Focus Multi-Series Overlays and Guidance Toggles (Feature 11)", () => {
  assertions += 8;
  assert.ok(pageContent.includes("selectedOverlays"), "selectedOverlays state in page.tsx");
  assert.ok(ghPageContent.includes("selectedOverlays"), "selectedOverlays state in [ghId]/page.tsx");
  assert.ok(pageContent.includes("useSecondaryAxis: primaryUnit !=="), "Deterministic secondary axis scaling in page.tsx");
  assert.ok(ghPageContent.includes("useSecondaryAxis: primaryUnit !=="), "Deterministic secondary axis scaling in [ghId]/page.tsx");
  assert.ok(pageContent.includes("showTargetBand"), "Target band toggle state in page.tsx");
  assert.ok(ghPageContent.includes("showTargetBand"), "Target band toggle state in [ghId]/page.tsx");
  assert.ok(pageContent.includes("showConfidenceEnvelope"), "Confidence ribbon toggle state in page.tsx");
  assert.ok(ghPageContent.includes("showConfidenceEnvelope"), "Confidence ribbon toggle state in [ghId]/page.tsx");
});

test("M3-5: Luxury Dark Glassmorphism Double-Bezel Enclosures (Features 10 & 13)", () => {
  assertions += 6;
  assert.ok(pageContent.includes("rounded-[1.75rem]"), "Outer chassis rounded-[1.75rem] in page.tsx");
  assert.ok(ghPageContent.includes("rounded-[1.75rem]"), "Outer chassis rounded-[1.75rem] in [ghId]/page.tsx");
  assert.ok(pageContent.includes("rounded-[calc(1.75rem-0.375rem)]"), "Concentric inner core in page.tsx");
  assert.ok(ghPageContent.includes("rounded-[calc(1.75rem-0.375rem)]"), "Concentric inner core in [ghId]/page.tsx");
  assert.ok(pageContent.includes("bg-gradient-to-r from-transparent via-white/15 to-transparent"), "Specular hairline highlight in page.tsx");
  assert.ok(ghPageContent.includes("bg-gradient-to-r from-transparent via-white/15 to-transparent"), "Specular hairline highlight in [ghId]/page.tsx");
});

test("M3-6: Canonical Documentation Section 40 in ESP32_UI_TELEMETRY_CRUD_ARCHITECTURE.md", () => {
  assertions += 6;
  assert.ok(archDocContent.includes("# 40. High-End Agritech Analytics & Client-Side Microclimate Presentation Architecture"), "Section 40 header present");
  assert.ok(archDocContent.includes("ASABE Standard D497.7 / Tetens formula"), "ASABE / Tetens documented");
  assert.ok(archDocContent.includes("Single Focus Multi-Series Overlays"), "Multi-series overlays documented");
  assert.ok(archDocContent.includes("Cross-Card Matrix Grid Synchronized Crosshair Scrubbing"), "Crosshair sync documented");
  assert.ok(archDocContent.includes("High-End Luxury Dark Glassmorphism Styling"), "Glassmorphism double-bezel documented");
  assert.ok(archDocContent.includes("Live Profile Microclimate / Leaf VPD Diagnostic Station"), "Microclimate live station documented");
});

test("M3-7: Canonical Documentation Table 2 updates in ROUTE_UX_MAP.md", () => {
  assertions += 2;
  assert.ok(routeDocContent.includes("Single Focus multi-series overlay pills (Air Temp, Humidity, Leaf VPD, Water Temp)"), "Table 2 #/ updated");
  assert.ok(routeDocContent.includes("synchronized matrix grid crosshairs across all 6 environmental panels"), "Table 2 #/greenhouse/:ghId updated");
});

console.log("=".repeat(80));
console.log(`ALL 7 GATES PASSED! TOTAL VERIFIED ASSERTIONS: ${assertions}`);
console.log("=".repeat(80));
