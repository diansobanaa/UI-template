# Dispatch: Explorer M1-1 (VPD Mathematical Formulation & Edge Cases)

Read the authoritative user request at `d:\agrochatgpt\.agents\teamwork\ORIGINAL_REQUEST.md` and project spec at `d:\agrochatgpt\.agents\teamwork\orchestrator_1\PROJECT.md`.

## Milestone Scope
Milestone 1: Agritech Analytics Core (`src/lib/telemetry-presentation.ts`).

## Task
1. Investigate the exact mathematical formulation of ASABE D497.7 / Tetens formula for Vapor Pressure Deficit (VPD):
   - $VP_{sat}(T) = 0.61078 \times \exp\left(\frac{17.27 \times T}{T + 237.3}\right)$ [kPa]
   - Actual vapor pressure $VP_{air} = VP_{sat}(T_{air}) \times (RH / 100)$ [kPa]
   - Leaf canopy temperature $T_{leaf} = T_{air} + \Delta T_{leaf}$ (default $\Delta T_{leaf} = -2.0^\circ\text{C}$)
   - $VPD_{leaf} = \max(0, VP_{sat}(T_{leaf}) - VP_{air})$ [kPa]
   - $VPD_{air} = \max(0, VP_{sat}(T_{air}) - VP_{air})$ [kPa]
2. Define the exact agronomic target zone classification:
   - `danger_low`: $< 0.40$ kPa (Under-transpiration / mold risk)
   - `propagation`: $0.40 - 0.80$ kPa (Seedling / early root)
   - `vegetative`: $0.80 - 1.20$ kPa (Optimal canopy growth)
   - `flowering`: $1.20 - 1.60$ kPa (Fruit set / high nutrient pull)
   - `danger_high`: $> 1.60$ kPa (Extreme drying / stomatal closure)
3. Identify edge cases: null/undefined temperature or humidity, out-of-range sensor values, saturated humidity (100%), negative temperatures, non-finite values.
4. Recommend exact function signatures and implementation strategy for `calculateVpd`.

Write your handoff report to `d:\agrochatgpt\.agents\teamwork\explorer_m1_1\handoff.md`.

