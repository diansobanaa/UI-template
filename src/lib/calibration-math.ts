/**
 * Dosing Pump Calibration Mathematics & Aggregation Module
 *
 * Canonical Formula:
 * Flow Rate (ml/min) = (Measured Volume (ml) / Actual Duration (sec)) * 60
 * Flow Rate (ml/sec) = Flow Rate (ml/min) / 60 = Measured Volume (ml) / Actual Duration (sec)
 */

export interface CalibrationSample {
  volumeMl: number;
  durationSec: number;
  rateMlMin?: number;
}

export interface CalibrationAggregateResult {
  valid: boolean;
  totalVolumeMl: number;
  totalDurationSec: number;
  flowRateMlMin: number;
  rateMlSec: number;
  rates: number[];
  stageDeviationsPct: number[];
  referenceRateMlMin: number;
  maxDeviationPct: number;
  isConsistent: boolean;
  errorMessage?: string;
}

/**
 * Standard tolerance threshold for dosing pump calibration consistency across durations.
 * Defined as 10.0% deviation from the reference flow rate (median).
 */
export const DOSING_CALIBRATION_CONSISTENCY_TOLERANCE_PCT = 10.0;

/**
 * Calculates flow rate in ml/min from volume and duration.
 * Returns 0 if inputs are non-positive or invalid.
 */
export function calculateDosingFlowRate(volumeMl: number, durationSec: number): number {
  if (!Number.isFinite(volumeMl) || !Number.isFinite(durationSec)) {
    return 0;
  }
  if (volumeMl <= 0 || durationSec <= 0) {
    return 0;
  }
  return (volumeMl / durationSec) * 60;
}

/**
 * Validates volume input for dosing calibration.
 */
export function validateVolumeInput(
  value: string | number,
  durationSec: number
): { valid: boolean; volumeMl: number; error?: string } {
  const num = typeof value === "number" ? value : parseFloat(String(value).trim());
  if (String(value).trim() === "" || !Number.isFinite(num)) {
    return { valid: false, volumeMl: 0, error: "Masukkan volume cairan yang terukur." };
  }
  if (num <= 0) {
    return { valid: false, volumeMl: 0, error: "Volume cairan harus lebih besar dari 0 ml." };
  }
  if (durationSec <= 0 || !Number.isFinite(durationSec)) {
    return { valid: false, volumeMl: 0, error: "Durasi pengujian tidak valid." };
  }
  const flowRate = (num / durationSec) * 60;
  if (flowRate < 1.0) {
    return { valid: false, volumeMl: num, error: `Volume terlalu kecil (${num} ml). Debit terhitung ${flowRate.toFixed(1)} ml/mnt di bawah batas minimum (1 ml/mnt).` };
  }
  if (flowRate > 2500.0) {
    return { valid: false, volumeMl: num, error: `Volume terlalu besar (${num} ml). Debit terhitung ${flowRate.toFixed(1)} ml/mnt melampaui batas pompa (2500 ml/mnt).` };
  }
  return { valid: true, volumeMl: num };
}

/**
 * Aggregates one or multiple calibration samples using weighted duration formula:
 * Final Flow Rate = (Total Measured Volume / Total Actual Duration) * 60
 *
 * For consistency validation across multiple durations (10s, 30s, 60s):
 * Compares each stage rate against the median rate to eliminate single-outlier skew.
 * Maximum allowable deviation is governed by DOSING_CALIBRATION_CONSISTENCY_TOLERANCE_PCT (10.0%).
 */
export function aggregateDosingSamples(
  samples: CalibrationSample[],
  tolerancePct: number = DOSING_CALIBRATION_CONSISTENCY_TOLERANCE_PCT
): CalibrationAggregateResult {
  if (!samples || samples.length === 0) {
    return {
      valid: false,
      totalVolumeMl: 0,
      totalDurationSec: 0,
      flowRateMlMin: 0,
      rateMlSec: 0,
      rates: [],
      stageDeviationsPct: [],
      referenceRateMlMin: 0,
      maxDeviationPct: 0,
      isConsistent: false,
      errorMessage: "Belum ada sampel pengukuran.",
    };
  }

  let totalVolumeMl = 0;
  let totalDurationSec = 0;
  const rates: number[] = [];

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!Number.isFinite(s.volumeMl) || s.volumeMl <= 0 || !Number.isFinite(s.durationSec) || s.durationSec <= 0) {
      return {
        valid: false,
        totalVolumeMl: 0,
        totalDurationSec: 0,
        flowRateMlMin: 0,
        rateMlSec: 0,
        rates: [],
        stageDeviationsPct: [],
        referenceRateMlMin: 0,
        maxDeviationPct: 0,
        isConsistent: false,
        errorMessage: `Sampel ${i + 1} memiliki nilai volume atau durasi yang tidak valid.`,
      };
    }
    totalVolumeMl += s.volumeMl;
    totalDurationSec += s.durationSec;
    rates.push((s.volumeMl / s.durationSec) * 60);
  }

  const flowRateMlMin = totalDurationSec > 0 ? (totalVolumeMl / totalDurationSec) * 60 : 0;
  const rateMlSec = flowRateMlMin / 60;

  // Reference for comparison: Median of rates to prevent single-outlier distortion
  const sortedRates = [...rates].sort((a, b) => a - b);
  const mid = Math.floor(sortedRates.length / 2);
  const referenceRate =
    sortedRates.length % 2 !== 0
      ? sortedRates[mid]
      : (sortedRates[mid - 1] + sortedRates[mid]) / 2;

  const stageDeviationsPct: number[] = [];
  let maxDeviationPct = 0;

  if (referenceRate > 0 && rates.length > 1) {
    for (const r of rates) {
      const dev = Math.abs((r - referenceRate) / referenceRate) * 100;
      stageDeviationsPct.push(dev);
      if (dev > maxDeviationPct) maxDeviationPct = dev;
    }
  } else {
    for (let i = 0; i < rates.length; i++) {
      stageDeviationsPct.push(0);
    }
  }

  // Consistency threshold check
  const isConsistent = rates.length <= 1 || maxDeviationPct <= tolerancePct;

  return {
    valid: true,
    totalVolumeMl,
    totalDurationSec,
    flowRateMlMin,
    rateMlSec,
    rates,
    stageDeviationsPct,
    referenceRateMlMin: referenceRate,
    maxDeviationPct,
    isConsistent,
    errorMessage: isConsistent
      ? undefined
      : `Debit antar tahap tidak konsisten (Deviasi maksimal ${maxDeviationPct.toFixed(1)}% melampaui batas toleransi ${tolerancePct}%). Periksa selang atau tegangan pompa.`,
  };
}

/* ------------------------------------------------------------------ */
/* Raw Water Flow Sensor (ZJ-B1) & Pump Verification Mathematics     */
/* ------------------------------------------------------------------ */

export const FLOW_CALIBRATION_TOLERANCE_PCT = 5.0; // ±5.0% proposed acceptance tolerance

export interface FlowVerificationRun {
  runIndex: number; // 0: initial, 1: validation 1, 2: validation 2
  durationSec: number;
  sessionPulses: number;
  measuredVolumeL: number;
  measuredVolumeMl: number;
  estimatedVolumeL: number;
  estimatedVolumeMl: number;
  calFactorUsed: number;
  candidateFactor: number;
  pumpFlowRateMlSec: number;
  pumpFlowRateLpm: number;
  errorPct: number;
  absDiffL: number;
  isPassed: boolean;
  status: "CALIBRATION_PENDING" | "VERIFIED" | "FAILED";
}

/**
 * Calculates candidate pulses-per-liter factor:
 * K_candidate = N_session_pulses / V_actual_liters
 */
export function calculateCandidateFlowK(sessionPulses: number, actualVolumeL: number): number {
  if (!Number.isFinite(sessionPulses) || !Number.isFinite(actualVolumeL)) return 0;
  if (sessionPulses <= 0 || actualVolumeL <= 0) return 0;
  return sessionPulses / actualVolumeL;
}

/**
 * Calculates raw water pump flow rate from physical measurement:
 * Q_actual_ml_sec = V_actual_ml / t_session_sec
 * Q_actual_lpm = (Q_actual_ml_sec * 60) / 1000
 */
export function calculateRawPumpRate(volumeMl: number, durationSec: number): { mlPerSec: number; lPerMin: number } {
  if (!Number.isFinite(volumeMl) || !Number.isFinite(durationSec) || volumeMl <= 0 || durationSec <= 0) {
    return { mlPerSec: 0, lPerMin: 0 };
  }
  const mlPerSec = volumeMl / durationSec;
  const lPerMin = (mlPerSec * 60) / 1000;
  return { mlPerSec, lPerMin };
}

/**
 * Calculates estimated volume from session pulses and calibration factor:
 * V_estimated_liters = N_session_pulses / K_pulses_per_l
 */
export function calculateEstimatedFlowVolume(sessionPulses: number, pulsesPerL: number): { volumeL: number; volumeMl: number } {
  if (!Number.isFinite(sessionPulses) || !Number.isFinite(pulsesPerL) || sessionPulses <= 0 || pulsesPerL <= 0) {
    return { volumeL: 0, volumeMl: 0 };
  }
  const volumeL = sessionPulses / pulsesPerL;
  const volumeMl = volumeL * 1000;
  return { volumeL, volumeMl };
}

/**
 * Calculates verification percentage error between estimated and actual volume:
 * E_% = (|V_estimated - V_actual| / V_actual) * 100%
 */
export function calculateFlowVerificationError(
  estimatedVolumeL: number,
  actualVolumeL: number,
  tolerancePct: number = FLOW_CALIBRATION_TOLERANCE_PCT
): { errorPct: number; absDiffL: number; isPassed: boolean; message: string } {
  if (!Number.isFinite(estimatedVolumeL) || !Number.isFinite(actualVolumeL) || actualVolumeL <= 0) {
    return { errorPct: 0, absDiffL: 0, isPassed: false, message: "Volume fisik tidak valid." };
  }
  const absDiffL = Math.abs(estimatedVolumeL - actualVolumeL);
  const errorPct = (absDiffL / actualVolumeL) * 100;
  const isPassed = errorPct <= tolerancePct;
  const message = isPassed
    ? `Deviasi ${errorPct.toFixed(2)}% dalam batas toleransi ±${tolerancePct.toFixed(1)}%.`
    : `Deviasi ${errorPct.toFixed(2)}% melampaui batas toleransi ±${tolerancePct.toFixed(1)}%. Verifikasi belum lolos.`;
  return { errorPct, absDiffL, isPassed, message };
}

/**
 * Validates physical volume input (in liters).
 * Rejects negative, zero, non-finite, or absurdly large/small volumes.
 */
export function validatePhysicalVolumeInput(
  value: string | number,
  durationSec: number
): { valid: boolean; volumeL: number; volumeMl: number; error?: string } {
  const num = typeof value === "number" ? value : parseFloat(String(value).trim());
  if (String(value).trim() === "" || !Number.isFinite(num)) {
    return { valid: false, volumeL: 0, volumeMl: 0, error: "Masukkan volume fisik cairan hasil penampungan." };
  }
  if (num <= 0) {
    return { valid: false, volumeL: 0, volumeMl: 0, error: "Volume fisik cairan harus lebih besar dari 0 Liter." };
  }
  if (durationSec <= 0 || !Number.isFinite(durationSec)) {
    return { valid: false, volumeL: 0, volumeMl: 0, error: "Durasi pengujian tidak valid." };
  }
  // Sanity check for 12V submersible pump (typical 1-30 L/min)
  const lpm = (num / durationSec) * 60;
  if (lpm < 0.1) {
    return { valid: false, volumeL: num, volumeMl: num * 1000, error: `Volume terlalu kecil (${num} L dalam ${durationSec}s = ${lpm.toFixed(2)} L/mnt). Periksa apakah pompa menyala dan air mengalir.` };
  }
  if (lpm > 60.0) {
    return { valid: false, volumeL: num, volumeMl: num * 1000, error: `Volume terlalu besar (${num} L dalam ${durationSec}s = ${lpm.toFixed(2)} L/mnt). Melampaui kapasitas pompa air baku 12V.` };
  }
  return { valid: true, volumeL: num, volumeMl: num * 1000 };
}

/**
 * Mixing Protocol Timing & Hardware Execution Analysis
 */
export interface MixingPumpTiming {
  componentId: string;
  name: string;
  role: "raw_water" | "dosing" | "mixing_pump" | "post_mix";
  targetMl?: number;
  rateMlSec: number;
  rateMlMin: number;
  runtimeSec: number;
  startTimeSec: number;
  endTimeSec: number;
  timeoutSec: number;
  controlType: "pulse_sensor" | "timed" | "state_dependent";
  isCalibrated: boolean;
}

export interface MixingTimingAnalysisInput {
  rawWaterTargetMl: number;
  rawWaterRateMlSec: number;
  flowPulsesPerL?: number;
  thresholdPercent: number;
  postMixDurationSec: number;
  channels: Array<{
    componentId: string;
    name?: string;
    targetVolumeMl: number;
    rateMlSec: number;
    isCalibrated?: boolean;
    actualRuntimeMs?: number;
    expectedRuntimeMs?: number;
    completed?: boolean;
  }>;
  // Live hardware execution synchronization (strictly separated from projected bar widths)
  isActive?: boolean;
  currentPhase?: string;
  actualWaterMl?: number;
  rawWaterPulsesActual?: number;
  flowRateLpm?: number;
  flowRateMlSec?: number;
  elapsedSec?: number;
  actualCompletedDurationSec?: number;
}

export type CycleEstimationMode =
  | "THEORETICAL_CONFIG_CALIBRATION"
  | "LIVE_HARDWARE_TELEMETRY"
  | "POST_EXECUTION_ACTUAL"
  | "DATA_UNAVAILABLE";

export interface MixingTimingAnalysisResult {
  hasValidTarget: boolean;
  hasValidCalibration: boolean;
  estimationMode: CycleEstimationMode;

  rawWaterTargetMl: number;
  rawWaterPulses: number;
  rawWaterPulsesActual: number;
  actualWaterMl: number;
  actualWaterL: number;
  flowRateLpm: number;
  flowRateMlSec: number;
  isFlowSensorActive: boolean;
  pulsesPerLiter: number;
  thresholdPercent: number;
  thresholdVolumeMl: number;
  thresholdReachedTimeSec: number;
  postMixDurationSec: number;

  rawWaterPump: MixingPumpTiming;
  mixingPump: MixingPumpTiming;
  dosingChannels: MixingPumpTiming[];

  bottleneckComponentId: string;
  isRawWaterBottleneck: boolean;
  isDosingBottleneck: boolean;
  estimatedRemainingSec: number;
  effectiveRawRateMlSec: number;
  calibratedRawRateMlSec: number;
  liveEffectiveRawRateMlSec: number | null;
  liveEstimatedTotalSec: number | null;
  actualCompletedDurationSec: number | null;

  longestDosingChannelId: string;
  longestDosingDurationSec: number;
  dosingFinishTimeSec: number;

  postMixStartTimeSec: number;
  postMixEndTimeSec: number;

  totalTheoreticalTimeSec: number;
  totalRealMinTimeSec: number;
  totalRealMaxTimeSec: number;
  maxSafeTimeoutSec: number;
}

/**
 * Calculates end-to-end multi-pump timing analysis for canonical protocol_mixing().
 *
 * Architectural invariant:
 * - Projected actuator durations and Gantt positions (`rawWaterPump`, `dosingChannels`,
 *   `mixingPump`, `thresholdReachedTimeSec`, `postMixStartTimeSec`, `totalTheoreticalTimeSec`)
 *   are computed STRICTLY from batch target configuration + calibrated rates.
 * - Periodic telemetry polling (`elapsedSec`, `actualWaterMl`, `flowRateLpm`) NEVER mutates
 *   projected bar widths or start/end coordinates.
 * - Live hardware estimates and post-execution actual durations are reported in dedicated fields.
 */
export function calculateMixingTimingAnalysis(input: MixingTimingAnalysisInput): MixingTimingAnalysisResult {
  const rawTargetMl = Math.max(0, Number(input.rawWaterTargetMl) || 0);
  const hasValidTarget = rawTargetMl > 0;

  const calibratedRawRate = Number(input.rawWaterRateMlSec) > 0 ? Number(input.rawWaterRateMlSec) : 0;
  const pulsesPerL = Number(input.flowPulsesPerL) > 0 ? Number(input.flowPulsesPerL) : 0;
  const thresholdPct = Math.min(100, Math.max(0, input.thresholdPercent ?? 20));
  const postMixSec = Math.max(0, input.postMixDurationSec ?? 0);

  const requestedChannels = input.channels || [];
  const allDosingChannelsCalibrated = requestedChannels.every(
    (ch) => (ch.targetVolumeMl || 0) <= 0 || ((ch.rateMlSec || 0) > 0 && ch.isCalibrated !== false)
  );
  const hasValidCalibration =
    calibratedRawRate > 0 && pulsesPerL > 0 && allDosingChannelsCalibrated;

  // Live execution telemetry (used ONLY for live telemetry metrics & remaining estimate, NEVER for projected bar widths)
  const isActive = Boolean(input.isActive);
  const elapsedSec = Math.max(0, input.elapsedSec || 0);
  const rawCompletedDur =
    input.actualCompletedDurationSec ?? (input as { actualDurationSec?: number }).actualDurationSec;
  const actualCompletedDurationSec =
    typeof rawCompletedDur === "number" && rawCompletedDur > 0
      ? Number(rawCompletedDur.toFixed(1))
      : null;

  let rawWaterPulsesActual = Math.max(0, input.rawWaterPulsesActual || 0);
  let actualWaterMl = Math.max(0, input.actualWaterMl || 0);
  if (rawWaterPulsesActual > 0 && actualWaterMl === 0 && pulsesPerL > 0) {
    actualWaterMl = Math.round((rawWaterPulsesActual / pulsesPerL) * 1000.0);
  } else if (actualWaterMl > 0 && rawWaterPulsesActual === 0 && pulsesPerL > 0) {
    rawWaterPulsesActual = Math.round((actualWaterMl / 1000.0) * pulsesPerL);
  }
  const actualWaterL = Number((actualWaterMl / 1000.0).toFixed(2));

  // Live instantaneous flow rate (strictly isolated from projected Gantt geometry)
  let isFlowSensorActive = false;
  let flowRateLpm = Math.max(0, input.flowRateLpm || 0);
  let flowRateMlSec = Math.max(0, input.flowRateMlSec || 0);
  let liveEffectiveRawRateMlSec: number | null = null;

  if (isActive) {
    if (flowRateMlSec > 0) {
      liveEffectiveRawRateMlSec = flowRateMlSec;
      isFlowSensorActive = true;
      if (flowRateLpm <= 0) flowRateLpm = (flowRateMlSec * 60) / 1000;
    } else if (flowRateLpm > 0) {
      liveEffectiveRawRateMlSec = (flowRateLpm * 1000) / 60;
      flowRateMlSec = liveEffectiveRawRateMlSec;
      isFlowSensorActive = true;
    }
  }

  // 1. Raw Water Pump (Projected strictly from calibrated rate + target)
  const rawWaterPulses =
    hasValidTarget && pulsesPerL > 0 ? Math.round((rawTargetMl / 1000.0) * pulsesPerL) : 0;
  const rawRuntimeSec =
    hasValidTarget && calibratedRawRate > 0 ? rawTargetMl / calibratedRawRate : 0;
  const rawTimeoutSec = rawRuntimeSec * 1.5;

  const rawWaterPump: MixingPumpTiming = {
    componentId: "pump_submersible",
    name: "Pompa Air Baku 12V",
    role: "raw_water",
    targetMl: rawTargetMl,
    rateMlSec: Number(calibratedRawRate.toFixed(2)),
    rateMlMin: Number((calibratedRawRate * 60).toFixed(1)),
    runtimeSec: Number(rawRuntimeSec.toFixed(2)),
    startTimeSec: 0,
    endTimeSec: Number(rawRuntimeSec.toFixed(2)),
    timeoutSec: Number(rawTimeoutSec.toFixed(2)),
    controlType: "pulse_sensor",
    isCalibrated: calibratedRawRate > 0 && pulsesPerL > 0,
  };

  // 2. Threshold Dosing Trigger (Projected strictly from calibrated rate — never mutated by elapsedSec!)
  const thresholdVolumeMl = hasValidTarget ? (rawTargetMl * thresholdPct) / 100.0 : 0;
  const thresholdReachedTimeSec =
    hasValidTarget && calibratedRawRate > 0 ? thresholdVolumeMl / calibratedRawRate : 0;

  // 3. Dosing Channels (Parallel / Simultaneous execution starting at threshold, per protocol_mixing())
  let longestDosingSec = 0;
  let longestChannelId = "";
  const dosingChannels: MixingPumpTiming[] = requestedChannels.map((ch, idx) => {
    const rate = ch.rateMlSec > 0 ? Number(ch.rateMlSec) : 0;
    const targetMl = Math.max(0, ch.targetVolumeMl || 0);
    const runSec = hasValidTarget && targetMl > 0 && rate > 0 ? targetMl / rate : 0;
    const startSec = thresholdReachedTimeSec;
    const endSec = startSec + runSec;
    const timeoutSec = runSec * 1.5;

    if (runSec > longestDosingSec) {
      longestDosingSec = runSec;
      longestChannelId = ch.componentId;
    }

    return {
      componentId: ch.componentId,
      name: ch.name || `Pompa Dosing ${idx + 1}`,
      role: "dosing",
      targetMl,
      rateMlSec: Number(rate.toFixed(2)),
      rateMlMin: Number((rate * 60).toFixed(1)),
      runtimeSec: Number(runSec.toFixed(2)),
      startTimeSec: Number(startSec.toFixed(2)),
      endTimeSec: Number(endSec.toFixed(2)),
      timeoutSec: Number(timeoutSec.toFixed(2)),
      controlType: "timed",
      isCalibrated: rate > 0 && ch.isCalibrated !== false,
    };
  });

  const dosingFinishTimeSec = thresholdReachedTimeSec + longestDosingSec;

  // 4. Critical Path & Bottleneck Determination (Parallel overlap per protocol_mixing)
  const isDosingBottleneck = dosingFinishTimeSec > rawRuntimeSec && longestDosingSec > 0;
  const isRawWaterBottleneck = !isDosingBottleneck;
  const bottleneckComponentId = isDosingBottleneck
    ? longestChannelId || "pump_dosing_a"
    : "pump_submersible";

  // 5. Post-Mix Agitation (starts strictly when BOTH raw water target reached AND all parallel dosing finished)
  const postMixStartTimeSec = Math.max(rawRuntimeSec, dosingFinishTimeSec);
  const postMixEndTimeSec = postMixStartTimeSec + (hasValidTarget ? postMixSec : 0);

  // 6. Mixing Pump (Agitation pump active simultaneously from threshold trigger until cycle completion)
  const mixingPumpRuntimeSec = hasValidTarget
    ? Math.max(0, postMixEndTimeSec - thresholdReachedTimeSec)
    : 0;
  const mixingPump: MixingPumpTiming = {
    componentId: "mixing_pump",
    name: "Pompa Pengaduk (Mixing Pump)",
    role: "mixing_pump",
    rateMlSec: 0,
    rateMlMin: 0,
    runtimeSec: Number(mixingPumpRuntimeSec.toFixed(2)),
    startTimeSec: Number(thresholdReachedTimeSec.toFixed(2)),
    endTimeSec: Number(postMixEndTimeSec.toFixed(2)),
    timeoutSec: Number((mixingPumpRuntimeSec * 1.5).toFixed(2)),
    controlType: "state_dependent",
    isCalibrated: true,
  };

  // 7. Theoretical Projected Totals (Strictly deterministic — invariant under telemetry polling)
  const totalTheoreticalTimeSec = Number(postMixEndTimeSec.toFixed(2));
  const totalRealMinTimeSec = hasValidTarget ? Number((totalTheoreticalTimeSec * 0.98).toFixed(1)) : 0;
  const totalRealMaxTimeSec = hasValidTarget ? Number((totalTheoreticalTimeSec * 1.03 + 2).toFixed(1)) : 0;
  const maxSafeTimeoutSec = hasValidTarget
    ? Number(
        (
          Math.max(rawTimeoutSec, thresholdReachedTimeSec + longestDosingSec * 1.5) + postMixSec
        ).toFixed(1)
      )
    : 0;

  // 8. Live Hardware Remaining Estimate (Strictly separated from projected bar widths)
  const rateForRemaining = liveEffectiveRawRateMlSec ?? calibratedRawRate;
  let estimatedRemainingSec = Math.max(0, Number((totalTheoreticalTimeSec - elapsedSec).toFixed(1)));
  let liveEstimatedTotalSec: number | null = null;

  if (isActive && hasValidTarget && rateForRemaining > 0) {
    const remainingWaterMl = Math.max(0, rawTargetMl - actualWaterMl);
    const remainingRawSec = remainingWaterMl > 0 ? remainingWaterMl / rateForRemaining : 0;

    let maxRemainingDosingSec = 0;
    for (const ch of dosingChannels) {
      const rem = Math.max(0, ch.endTimeSec - elapsedSec);
      if (rem > maxRemainingDosingSec) {
        maxRemainingDosingSec = rem;
      }
    }

    let remainingPostMixSec = 0;
    if (postMixSec > 0) {
      remainingPostMixSec =
        elapsedSec >= postMixStartTimeSec
          ? Math.max(0, postMixEndTimeSec - elapsedSec)
          : postMixSec;
    }

    estimatedRemainingSec = Number(
      (Math.max(remainingRawSec, maxRemainingDosingSec) + remainingPostMixSec).toFixed(1)
    );
    if (isFlowSensorActive) {
      liveEstimatedTotalSec = Number((elapsedSec + estimatedRemainingSec).toFixed(1));
    }
  }

  let estimationMode: CycleEstimationMode = "THEORETICAL_CONFIG_CALIBRATION";
  if (!hasValidTarget || !hasValidCalibration) {
    estimationMode = "DATA_UNAVAILABLE";
  } else if (!isActive && actualCompletedDurationSec !== null) {
    estimationMode = "POST_EXECUTION_ACTUAL";
  } else if (isActive && isFlowSensorActive && liveEstimatedTotalSec !== null) {
    estimationMode = "LIVE_HARDWARE_TELEMETRY";
  }

  return {
    hasValidTarget,
    hasValidCalibration,
    estimationMode,
    rawWaterTargetMl: rawTargetMl,
    rawWaterPulses,
    rawWaterPulsesActual,
    actualWaterMl,
    actualWaterL,
    flowRateLpm: Number(flowRateLpm.toFixed(2)),
    flowRateMlSec: Number(flowRateMlSec.toFixed(2)),
    isFlowSensorActive,
    pulsesPerLiter: pulsesPerL,
    thresholdPercent: thresholdPct,
    thresholdVolumeMl: Number(thresholdVolumeMl.toFixed(1)),
    thresholdReachedTimeSec: Number(thresholdReachedTimeSec.toFixed(2)),
    postMixDurationSec: postMixSec,
    rawWaterPump,
    mixingPump,
    dosingChannels,
    bottleneckComponentId,
    isRawWaterBottleneck,
    isDosingBottleneck,
    estimatedRemainingSec,
    effectiveRawRateMlSec: Number((liveEffectiveRawRateMlSec ?? calibratedRawRate).toFixed(2)),
    calibratedRawRateMlSec: Number(calibratedRawRate.toFixed(2)),
    liveEffectiveRawRateMlSec:
      liveEffectiveRawRateMlSec !== null ? Number(liveEffectiveRawRateMlSec.toFixed(2)) : null,
    liveEstimatedTotalSec,
    actualCompletedDurationSec,
    longestDosingChannelId: longestChannelId,
    longestDosingDurationSec: Number(longestDosingSec.toFixed(2)),
    dosingFinishTimeSec: Number(dosingFinishTimeSec.toFixed(2)),
    postMixStartTimeSec: Number(postMixStartTimeSec.toFixed(2)),
    postMixEndTimeSec: Number(postMixEndTimeSec.toFixed(2)),
    totalTheoreticalTimeSec,
    totalRealMinTimeSec,
    totalRealMaxTimeSec,
    maxSafeTimeoutSec,
  };
}

/* ========================================================================== */
/* Nutrient PPM Feed-Forward Calibration & Dosing Translation (1:1 AB Mix)    */
/* ========================================================================== */

export const NUTRIENT_PPM_MAX_TARGET = 3000;
export const NUTRIENT_PPM_MIN_DOSING_ML = 5;
export const NUTRIENT_PPM_MAX_RAW_WATER = 1000;
export const NUTRIENT_PPM_MIN_YIELD_K = 20;
export const NUTRIENT_PPM_MAX_YIELD_K = 1000;

export interface PpmYieldCalculationResult {
  valid: boolean;
  concentrationMlPerL: number;
  deltaPpm: number;
  ppmYieldFactor: number;
  warning?: string;
  error?: string;
}

/**
 * Benchtop Dilution Test (Uji Encer):
 * k = (PPM_campuran - PPM_baku) / (sampleDosingMl / sampleWaterL)
 */
export function calculatePpmYieldFactor(
  rawWaterPpm: number,
  sampleMeasuredPpm: number,
  sampleWaterL: number,
  sampleDosingMl: number
): PpmYieldCalculationResult {
  if (!Number.isFinite(rawWaterPpm) || rawWaterPpm < 0 || rawWaterPpm > NUTRIENT_PPM_MAX_RAW_WATER) {
    return {
      valid: false,
      concentrationMlPerL: 0,
      deltaPpm: 0,
      ppmYieldFactor: 0,
      error: `PPM air baku harus antara 0 – ${NUTRIENT_PPM_MAX_RAW_WATER} PPM.`,
    };
  }
  if (!Number.isFinite(sampleWaterL) || sampleWaterL <= 0) {
    return {
      valid: false,
      concentrationMlPerL: 0,
      deltaPpm: 0,
      ppmYieldFactor: 0,
      error: "Volume air sampel uji harus lebih besar dari 0 L.",
    };
  }
  if (!Number.isFinite(sampleDosingMl) || sampleDosingMl <= 0) {
    return {
      valid: false,
      concentrationMlPerL: 0,
      deltaPpm: 0,
      ppmYieldFactor: 0,
      error: "Volume pekatan uji (per saluran A & B) harus lebih besar dari 0 mL.",
    };
  }
  if (!Number.isFinite(sampleMeasuredPpm) || sampleMeasuredPpm <= rawWaterPpm) {
    return {
      valid: false,
      concentrationMlPerL: 0,
      deltaPpm: 0,
      ppmYieldFactor: 0,
      error: "PPM campuran terukur harus lebih tinggi dari PPM air baku.",
    };
  }

  const concentrationMlPerL = sampleDosingMl / sampleWaterL;
  const deltaPpm = sampleMeasuredPpm - rawWaterPpm;
  const ppmYieldFactor = deltaPpm / concentrationMlPerL;

  if (ppmYieldFactor < NUTRIENT_PPM_MIN_YIELD_K || ppmYieldFactor > NUTRIENT_PPM_MAX_YIELD_K) {
    return {
      valid: false,
      concentrationMlPerL: Number(concentrationMlPerL.toFixed(3)),
      deltaPpm: Number(deltaPpm.toFixed(1)),
      ppmYieldFactor: Number(ppmYieldFactor.toFixed(2)),
      error: `Koefisien k (${ppmYieldFactor.toFixed(1)}) di luar batas wajar (${NUTRIENT_PPM_MIN_YIELD_K}–${NUTRIENT_PPM_MAX_YIELD_K} PPM per mL/L). Periksa kembali volume & pembacaan pen meter.`,
    };
  }

  let warning: string | undefined;
  if (ppmYieldFactor < 100 || ppmYieldFactor > 400) {
    warning = `Nilai k = ${ppmYieldFactor.toFixed(1)} PPM/(mL/L) agak jauh dari tipikal AB Mix (150–300). Pastikan kepekatan larutan stok memang sesuai.`;
  }

  return {
    valid: true,
    concentrationMlPerL: Number(concentrationMlPerL.toFixed(3)),
    deltaPpm: Number(deltaPpm.toFixed(1)),
    ppmYieldFactor: Number(ppmYieldFactor.toFixed(2)),
    warning,
  };
}

export interface PpmDosingTranslationResult {
  valid: boolean;
  deltaPpm: number;
  dosingAml: number;
  dosingBml: number;
  mlPerLiter: number;
  estimatedEcMsCm: number;
  errorCode?: string;
  error?: string;
  warning?: string;
}

/**
 * Translates Target PPM + Target Water (L) into exact 1:1 AB Mix dosing volumes (mL).
 * Mirrors ESP32 `calibration_mgr_resolve_ppm_dosing_ml()` 1:1.
 */
export function calculateDosingFromPpm(
  targetPpm: number,
  targetWaterL: number,
  calibration: {
    calibrated: boolean;
    rawWaterPpm: number;
    ppmYieldFactor: number;
    ppmScale?: 500 | 700;
  } | null | undefined
): PpmDosingTranslationResult {
  const empty = (errorCode: string, error: string): PpmDosingTranslationResult => ({
    valid: false,
    deltaPpm: 0,
    dosingAml: 0,
    dosingBml: 0,
    mlPerLiter: 0,
    estimatedEcMsCm: 0,
    errorCode,
    error,
  });

  if (
    !calibration ||
    !calibration.calibrated ||
    !Number.isFinite(calibration.ppmYieldFactor) ||
    calibration.ppmYieldFactor < NUTRIENT_PPM_MIN_YIELD_K ||
    calibration.ppmYieldFactor > NUTRIENT_PPM_MAX_YIELD_K
  ) {
    return empty(
      "PPM_NOT_CALIBRATED",
      "Kalibrasi Nutrisi PPM belum dilakukan di ESP32. Lakukan uji encer di halaman Kalibrasi terlebih dahulu."
    );
  }

  if (!Number.isFinite(targetWaterL) || targetWaterL <= 0) {
    return empty("INVALID_TARGET_WATER", "Target volume air harus lebih besar dari 0 L.");
  }

  if (!Number.isFinite(targetPpm) || targetPpm <= 0) {
    return empty("INVALID_TARGET_PPM", "Target PPM harus lebih besar dari 0.");
  }

  if (targetPpm > NUTRIENT_PPM_MAX_TARGET) {
    return empty(
      "PPM_EXCEEDS_MAX_LIMIT",
      `Target PPM (${targetPpm}) melebihi batas aman maksimum ${NUTRIENT_PPM_MAX_TARGET} PPM (Crop Burn Protection).`
    );
  }

  const rawPpm = Number.isFinite(calibration.rawWaterPpm) ? calibration.rawWaterPpm : 0;
  const deltaPpm = targetPpm - rawPpm;
  if (deltaPpm <= 0) {
    return empty(
      "PPM_BELOW_RAW_WATER",
      `Target PPM (${targetPpm}) harus lebih tinggi dari PPM air baku (${Math.round(rawPpm)} PPM).`
    );
  }

  const mlPerLiter = deltaPpm / calibration.ppmYieldFactor;
  const doseMl = Math.round(mlPerLiter * targetWaterL);
  if (doseMl < NUTRIENT_PPM_MIN_DOSING_ML) {
    return empty(
      "DOSING_VOLUME_TOO_SMALL",
      `Volume dosis terhitung (${doseMl} mL) terlalu kecil (< ${NUTRIENT_PPM_MIN_DOSING_ML} mL) untuk akurasi pompa dosing.`
    );
  }

  const scale = calibration.ppmScale === 700 ? 700 : 500;
  const estimatedEcMsCm = Number((targetPpm / scale).toFixed(2));

  return {
    valid: true,
    deltaPpm: Number(deltaPpm.toFixed(1)),
    dosingAml: doseMl,
    dosingBml: doseMl,
    mlPerLiter: Number(mlPerLiter.toFixed(2)),
    estimatedEcMsCm,
  };
}

export interface PpmAutoTuneResult {
  valid: boolean;
  errorPct: number;
  signedErrorPpm: number;
  withinTolerance: boolean;
  recommendedK: number;
  error?: string;
}

/**
 * Post-mixing field verification & 1-click empirical auto-tune for k:
 * k_new = k_old * ((PPM_actual - PPM_raw) / (PPM_target - PPM_raw))
 */
export function calculateAutoTunedYieldFactor(
  oldK: number,
  rawWaterPpm: number,
  targetPpm: number,
  actualMeasuredPpm: number,
  tolerancePct = 5.0
): PpmAutoTuneResult {
  if (!Number.isFinite(oldK) || oldK < NUTRIENT_PPM_MIN_YIELD_K) {
    return { valid: false, errorPct: 0, signedErrorPpm: 0, withinTolerance: false, recommendedK: 0, error: "Koefisien k lama tidak valid." };
  }
  if (!Number.isFinite(targetPpm) || targetPpm <= rawWaterPpm) {
    return { valid: false, errorPct: 0, signedErrorPpm: 0, withinTolerance: false, recommendedK: 0, error: "Target PPM harus lebih besar dari PPM air baku." };
  }
  if (!Number.isFinite(actualMeasuredPpm) || actualMeasuredPpm <= rawWaterPpm) {
    return { valid: false, errorPct: 0, signedErrorPpm: 0, withinTolerance: false, recommendedK: 0, error: "PPM aktual tangki harus lebih besar dari PPM air baku." };
  }

  const signedErrorPpm = actualMeasuredPpm - targetPpm;
  const errorPct = (Math.abs(signedErrorPpm) / targetPpm) * 100;
  const ratio = (actualMeasuredPpm - rawWaterPpm) / (targetPpm - rawWaterPpm);
  const recommendedK = Number((oldK * ratio).toFixed(2));

  if (recommendedK < NUTRIENT_PPM_MIN_YIELD_K || recommendedK > NUTRIENT_PPM_MAX_YIELD_K) {
    return {
      valid: false,
      errorPct: Number(errorPct.toFixed(2)),
      signedErrorPpm: Number(signedErrorPpm.toFixed(1)),
      withinTolerance: false,
      recommendedK,
      error: `Hasil auto-tune k (${recommendedK}) di luar batas aman (${NUTRIENT_PPM_MIN_YIELD_K}–${NUTRIENT_PPM_MAX_YIELD_K}). Periksa keakuratan pompa dosing atau flow meter ZJ-B1 terlebih dahulu.`,
    };
  }

  return {
    valid: true,
    errorPct: Number(errorPct.toFixed(2)),
    signedErrorPpm: Number(signedErrorPpm.toFixed(1)),
    withinTolerance: errorPct <= tolerancePct,
    recommendedK,
  };
}
