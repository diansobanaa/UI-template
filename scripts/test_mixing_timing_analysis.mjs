import assert from "node:assert";
import { calculateMixingTimingAnalysis } from "../src/lib/calibration-math.ts";

console.log("=== Testing calculateMixingTimingAnalysis ===");

// Test 1: User's exact scenario
// Target: 20000 ml, raw rate: 147.3333 ml/s, pulses: 666.2162, threshold: 20%, post mix: 30s
// Dosing A: 200 ml @ 1.66667 ml/s
// Dosing B: 200 ml @ 1.75 ml/s
const res1 = calculateMixingTimingAnalysis({
  rawWaterTargetMl: 20000,
  rawWaterRateMlSec: 147.3333,
  flowPulsesPerL: 666.2162,
  thresholdPercent: 20,
  postMixDurationSec: 30,
  channels: [
    { componentId: "pump_dosing_a", name: "Nutrient Dosing Pump A (Stock A)", targetVolumeMl: 200, rateMlSec: 1.66667 },
    { componentId: "pump_dosing_b", name: "Nutrient Dosing Pump B (Stock B)", targetVolumeMl: 200, rateMlSec: 1.75 },
  ],
});

console.log("Test 1 Result:", JSON.stringify(res1, null, 2));

assert.strictEqual(res1.rawWaterPulses, 13324, "Raw water pulses should be 13324");
assert.ok(Math.abs(res1.rawWaterPump.runtimeSec - 135.75) < 0.1, `Raw runtime expected ~135.75, got ${res1.rawWaterPump.runtimeSec}`);
assert.ok(Math.abs(res1.thresholdReachedTimeSec - 27.15) < 0.1, `Threshold time expected ~27.15, got ${res1.thresholdReachedTimeSec}`);
assert.strictEqual(res1.dosingChannels.length, 2, "Should have 2 dosing channels");

const chA = res1.dosingChannels[0];
const chB = res1.dosingChannels[1];
assert.ok(Math.abs(chA.runtimeSec - 120.0) < 0.1, `Channel A runtime expected ~120s, got ${chA.runtimeSec}`);
assert.ok(Math.abs(chB.runtimeSec - 114.29) < 0.1, `Channel B runtime expected ~114.29s, got ${chB.runtimeSec}`);
assert.ok(Math.abs(chA.endTimeSec - 147.15) < 0.1, `Channel A end expected ~147.15, got ${chA.endTimeSec}`);
assert.ok(Math.abs(chB.endTimeSec - 141.44) < 0.1, `Channel B end expected ~141.44, got ${chB.endTimeSec}`);

// Post mix starts at max(135.75, 147.15) = 147.15s
assert.ok(Math.abs(res1.postMixStartTimeSec - 147.15) < 0.1, `Post mix start expected ~147.15, got ${res1.postMixStartTimeSec}`);
assert.ok(Math.abs(res1.postMixEndTimeSec - 177.15) < 0.1, `Post mix end expected ~177.15, got ${res1.postMixEndTimeSec}`);
assert.ok(Math.abs(res1.mixingPump.runtimeSec - 150.0) < 0.1, `Mixing pump runtime expected ~150.0, got ${res1.mixingPump.runtimeSec}`);
assert.ok(Math.abs(res1.totalTheoreticalTimeSec - 177.15) < 0.1, `Total theoretical time expected ~177.15, got ${res1.totalTheoreticalTimeSec}`);

// Test 2: User's exact scenario with 2000 mL dosing, 80 L raw water, 0s post-mix
// Dosing is the TRUE bottleneck because 1111s dosing > 360s water
const res2 = calculateMixingTimingAnalysis({
  rawWaterTargetMl: 80000,
  rawWaterRateMlSec: 222.22,
  flowPulsesPerL: 660.0,
  thresholdPercent: 20,
  postMixDurationSec: 0,
  channels: [
    { componentId: "pump_dosing_a", name: "Pompa Dosing A", targetVolumeMl: 2000, rateMlSec: 1.80 },
    { componentId: "pump_dosing_b", name: "Pompa Dosing B", targetVolumeMl: 2000, rateMlSec: 1.80 },
  ],
});

console.log("Test 2 Result (80L, 2000mL Dosing, 0s Post-mix):", {
  totalTheoreticalTimeSec: res2.totalTheoreticalTimeSec,
  rawRuntimeSec: res2.rawWaterPump.runtimeSec,
  dosingRuntimeSec: res2.dosingChannels[0].runtimeSec,
  dosingFinishTimeSec: res2.dosingFinishTimeSec,
  bottleneck: res2.bottleneckComponentId,
  isDosingBottleneck: res2.isDosingBottleneck,
  isRawWaterBottleneck: res2.isRawWaterBottleneck,
  postMixDurationSec: res2.postMixDurationSec,
});

assert.strictEqual(res2.postMixDurationSec, 0, "Post mix should be 0s");
assert.ok(res2.isDosingBottleneck, "Dosing MUST be bottleneck for 2000 mL");
assert.strictEqual(res2.bottleneckComponentId, "pump_dosing_a", "Dosing A must be bottleneck");
assert.ok(res2.totalTheoreticalTimeSec > 1150, "Total time should be > 1150s");

// Test 3: 80L raw water with small dosing (150 mL) and 0s post-mix
// Raw water is the TRUE bottleneck because 360s water > 155s dosing
const res3 = calculateMixingTimingAnalysis({
  rawWaterTargetMl: 80000,
  rawWaterRateMlSec: 222.22,
  flowPulsesPerL: 660.0,
  thresholdPercent: 20,
  postMixDurationSec: 0,
  channels: [
    { componentId: "pump_dosing_a", name: "Pompa Dosing A", targetVolumeMl: 150, rateMlSec: 1.80 },
    { componentId: "pump_dosing_b", name: "Pompa Dosing B", targetVolumeMl: 150, rateMlSec: 1.80 },
  ],
});

console.log("Test 3 Result (80L, 150mL Dosing, 0s Post-mix):", {
  totalTheoreticalTimeSec: res3.totalTheoreticalTimeSec,
  rawRuntimeSec: res3.rawWaterPump.runtimeSec,
  dosingFinishTimeSec: res3.dosingFinishTimeSec,
  bottleneck: res3.bottleneckComponentId,
  isRawWaterBottleneck: res3.isRawWaterBottleneck,
  isDosingBottleneck: res3.isDosingBottleneck,
});

assert.ok(res3.isRawWaterBottleneck, "Raw water MUST be bottleneck for 150 mL");
assert.strictEqual(res3.bottleneckComponentId, "pump_submersible", "pump_submersible must be bottleneck");
assert.strictEqual(res3.totalTheoreticalTimeSec, 360, "Total time should equal raw water runtime (360s)");

console.log("All tests passed successfully!");
