import { compileScheduleSet } from '../src/lib/runtime/schedule-compiler.js';

const wellPumpSchedule = {
  scheduleId: "wellPump-1793239337798",
  ownerId: "wellPump-1793239337798",
  complexId: "complex-01",
  action: "WATER_PUMP",
  enabled: true,
  priority: 100,
  trigger: {
    type: "INTERVAL",
    intervalMin: 5,
    startTime: "08:00",
    endTime: "23:59"
  },
  missedRunPolicy: "SKIP",
  parameters: {
    durationSec: 30,
    endTime: "23:59"
  }
};

const fertSchedule = {
  scheduleId: "fert-1793250483978",
  ownerId: "fert-1793250483978",
  complexId: "complex-01",
  ghId: "gh-muii7dtg",
  action: "FERTIGATION",
  enabled: true,
  priority: 100,
  trigger: {
    type: "DAILY",
    hour: 12,
    minute: 15,
    daysOfWeek: 127
  },
  recipeId: "recipe-01",
  parameters: {
    rawWaterStartThresholdPercent: 20,
    rawWaterVolumeMl: 32000,
    durationSec: 960,
    automaticDosing: true,
    requireFlowSensor: true,
    requireLevelSensor: true
  }
};

const mixSchedule = {
  scheduleId: "mix-1793250483978",
  ownerId: "mix-1793250483978",
  complexId: "complex-01",
  ghId: "gh-muii7dtg",
  action: "MIXING",
  enabled: true,
  priority: 100,
  trigger: {
    type: "DAILY",
    hour: 12,
    minute: 12,
    daysOfWeek: 127
  },
  parameters: {
    durationSec: 300
  }
};

const mockConfig = {
  version: 39,
  complexId: "complex-01",
  greenhouses: [{ ghId: "gh-muii7dtg" }],
  capabilities: {
    byGh: {
      "gh-muii7dtg": {
        CAN_RUN_AUTONOMOUSLY: true,
        CAN_AUTO_MIX: true,
        CAN_DELIVER: true,
        CAN_AUTO_DOSE: true
      }
    }
  },
  components: [
    { componentId: "pump_well", assignment: { complexId: "complex-01" }, resourceId: "res-well" },
    { componentId: "pump_dist", assignment: { ghId: "gh-muii7dtg" }, resourceId: "res-dist" },
    { componentId: "pump_submersible", assignment: { complexId: "complex-01" }, resourceId: "res-sub" },
    { componentId: "pump_dosing_a", assignment: { complexId: "complex-01" }, resourceId: "res-dosa" },
    { componentId: "pump_dosing_b", assignment: { complexId: "complex-01" }, resourceId: "res-dosb" },
    { componentId: "pump_mixing", assignment: { ghId: "gh-muii7dtg" }, resourceId: "res-mix" },
    { componentId: "mixing_tank", assignment: { ghId: "gh-muii7dtg" }, resourceId: "res-tank" },
    { componentId: "flow_raw_zjb1", assignment: { complexId: "complex-01" }, resourceId: "res-fraw" },
    { componentId: "flow_fert_fs400a", assignment: { ghId: "gh-muii7dtg" }, resourceId: "res-ffert" },
    { componentId: "float_lower", assignment: { ghId: "gh-muii7dtg" }, resourceId: "res-float" }
  ],
  resources: [
    { resourceId: "res-well", shared: false },
    { resourceId: "res-dist", shared: false },
    { resourceId: "res-sub", shared: false },
    { resourceId: "res-dosa", shared: false },
    { resourceId: "res-dosb", shared: false },
    { resourceId: "res-mix", shared: false },
    { resourceId: "res-tank", shared: false },
    { resourceId: "res-fraw", shared: false },
    { resourceId: "res-ffert", shared: false },
    { resourceId: "res-float", shared: false }
  ],
  recipes: [
    { recipeId: "recipe-01", name: "Standard" }
  ]
};

const res1 = compileScheduleSet(mockConfig, [wellPumpSchedule, fertSchedule, mixSchedule], { nowTimestamp: 1000000, autoGeneratePlan: true });
console.log("Compilation 1 results:", JSON.stringify(res1.results, null, 2));
console.log("Compilation 1 compiled count:", res1.compiled.length);
for (const c of res1.compiled) {
  console.log(" - compiledId:", c.compiledId, "action:", c.action);
}

const res2 = compileScheduleSet(mockConfig, [wellPumpSchedule, fertSchedule, mixSchedule], { nowTimestamp: 2000000, autoGeneratePlan: true });
console.log("Compilation 2 compiled count:", res2.compiled.length);
for (const c of res2.compiled) {
  console.log(" - compiledId:", c.compiledId, "action:", c.action);
}
