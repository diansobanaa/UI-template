"use client";

import React, { useEffect, useState, useMemo, useRef } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Gauge,
  Info,
  Timer,
  Waves,
  X,
  Zap,
} from "lucide-react";
import {
  calculateMixingTimingAnalysis,
  type MixingTimingAnalysisResult,
} from "@/lib/calibration-math";
import { calibrationService } from "@/lib/services";
import type { CalibrationRates } from "@/lib/api/contracts";

export interface MixingCycleAnalysisModalProps {
  open: boolean;
  onClose: () => void;
  // Batch details (single authoritative source)
  batchId?: string | null;
  occurrenceId?: string | null;
  cycleKey?: string | null;
  cycleSource?: string | null;
  batchTitle?: string;
  greenhouseName?: string;
  recipeName?: string | null;
  rawWaterTargetMl: number;
  dosingAml: number;
  dosingBml: number;
  thresholdPercent?: number;
  postMixDurationSec?: number;
  calibrationRates?: CalibrationRates | null;
  // Live execution tracking state
  isActive?: boolean;
  currentPhase?: string;
  actualWaterMl?: number;
  rawWaterPulses?: number;
  flowRateLpm?: number;
  flowRateMlSec?: number;
  elapsedSec?: number;
  // Actual duration recorded after execution completes
  actualDurationSec?: number;
  actualCompletedDurationSec?: number;
  volumeMeasured?: boolean;
}

function formatMinutesSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0s";
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m === 0) return `${s}s`;
  return `${m}m ${s.toString().padStart(2, "0")}s`;
}

export function MixingCycleAnalysisModal({
  open,
  onClose,
  batchId,
  occurrenceId,
  cycleKey,
  cycleSource,
  batchTitle = "Siklus Peracikan Nutrisi",
  greenhouseName,
  recipeName,
  rawWaterTargetMl,
  dosingAml,
  dosingBml,
  thresholdPercent = 20,
  postMixDurationSec = 0,
  calibrationRates,
  isActive = false,
  currentPhase = "",
  actualWaterMl = 0,
  rawWaterPulses = 0,
  flowRateLpm = 0,
  flowRateMlSec = 0,
  elapsedSec: externalElapsedSec,
  actualDurationSec: actualDurationSecProp,
  actualCompletedDurationSec,
  volumeMeasured = false,
}: MixingCycleAnalysisModalProps) {
  const actualDurationSec = actualDurationSecProp ?? actualCompletedDurationSec;
  const [fetchedRates, setFetchedRates] = useState<CalibrationRates | null>(null);
  const [ratesLoaded, setRatesLoaded] = useState<boolean>(false);
  const [showTechnicalDetails, setShowTechnicalDetails] = useState<boolean>(false);
  const [internalElapsedSec, setInternalElapsedSec] = useState<number>(0);

  const effectiveRates = calibrationRates ?? fetchedRates;

  // Determine current active phase description
  const phaseUpper = (currentPhase || "").toUpperCase();
  const isPhaseDosing = phaseUpper.includes("DOSING") || phaseUpper.includes("MIXING_AND_DOSING");
  const isPhasePostMix = phaseUpper.includes("POST_MIX") || phaseUpper.includes("FINAL_MIXING");
  const isPhaseRawWater = phaseUpper.includes("RAW_WATER") || phaseUpper.includes("FILLING");
  const isPhaseTransfer = phaseUpper.includes("DELIVER") || phaseUpper.includes("DISTRIBUT") || phaseUpper.includes("TRANSFER");
  const isPhaseReady = phaseUpper === "MIX_READY" || phaseUpper === "READY";
  const isPhaseSuccess =
    phaseUpper.includes("SUCCESS") || phaseUpper.includes("COMPLETE") || isPhaseReady;

  const isActuallyRunning = Boolean(
    isActive &&
      !isPhaseSuccess &&
      !isPhaseReady &&
      phaseUpper !== "IDLE" &&
      phaseUpper !== "COMPLETE"
  );

  // Monotonic tracker keyed by active batch identity so live progress never jumps backward on polling
  const batchIdentity = `${batchId || occurrenceId || cycleKey || "standby"}:${greenhouseName || ""}:${rawWaterTargetMl}`;
  const monotonicRef = useRef<{
    key: string;
    elapsedSec: number;
    waterMl: number;
    pulses: number;
  }>({
    key: batchIdentity,
    elapsedSec: 0,
    waterMl: 0,
    pulses: 0,
  });

  if (monotonicRef.current.key !== batchIdentity || (!isActuallyRunning && !isPhaseSuccess && !isPhaseReady && !isPhaseTransfer)) {
    monotonicRef.current = {
      key: batchIdentity,
      elapsedSec: 0,
      waterMl: 0,
      pulses: 0,
    };
  }

  // Fetch active calibration rates from ESP32 when modal opens
  useEffect(() => {
    if (!open || calibrationRates) return;

    let isSubscribed = true;
    calibrationService
      .getRates()
      .then((rates) => {
        if (isSubscribed) {
          if (rates) setFetchedRates(rates);
          setRatesLoaded(true);
        }
      })
      .catch((err) => {
        console.warn("[MixingCycleAnalysisModal] Failed to fetch calibration rates:", err);
        if (isSubscribed) setRatesLoaded(true);
      });

    return () => {
      isSubscribed = false;
    };
  }, [open, calibrationRates]);

  // Sync internal elapsed monotonically with external telemetry
  useEffect(() => {
    if (!isActuallyRunning) {
      if (!isPhaseSuccess) setInternalElapsedSec(0);
      return;
    }
    if (externalElapsedSec !== undefined && externalElapsedSec > 0) {
      setInternalElapsedSec((prev) => Math.max(prev, externalElapsedSec));
    }
  }, [externalElapsedSec, isActuallyRunning, isPhaseSuccess]);

  useEffect(() => {
    if (!open || !isActuallyRunning) return;
    const interval = setInterval(() => {
      setInternalElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [open, isActuallyRunning]);

  // Enforce monotonic progress during active execution
  let currentElapsed = 0;
  let monotonicWaterMl = Math.max(0, Number(actualWaterMl) || 0);
  let monotonicPulses = Math.max(0, Number(rawWaterPulses) || 0);

  if (isActuallyRunning) {
    const candidateElapsed = Math.max(
      internalElapsedSec,
      externalElapsedSec !== undefined && externalElapsedSec > 0 ? externalElapsedSec : 0
    );
    monotonicRef.current.elapsedSec = Math.max(monotonicRef.current.elapsedSec, candidateElapsed);
    monotonicRef.current.waterMl = Math.max(monotonicRef.current.waterMl, monotonicWaterMl);
    monotonicRef.current.pulses = Math.max(monotonicRef.current.pulses, monotonicPulses);

    currentElapsed = monotonicRef.current.elapsedSec;
    monotonicWaterMl = monotonicRef.current.waterMl;
    monotonicPulses = monotonicRef.current.pulses;
  } else if (isPhaseSuccess) {
    currentElapsed =
      (actualDurationSec && actualDurationSec > 0
        ? actualDurationSec
        : externalElapsedSec && externalElapsedSec > 0
        ? externalElapsedSec
        : 0);
  }

  // Deterministic projected geometry + separated live telemetry metrics
  const timingAnalysis = useMemo<MixingTimingAnalysisResult>(() => {
    const rawRate = Number(
      effectiveRates?.rateRawWaterPumpMlSec ||
        effectiveRates?.dosingRates?.["pump_submersible"] ||
        effectiveRates?.dosingRates?.["pump_raw"] ||
        0
    );
    const pulses = Number(effectiveRates?.flowRawPulsesPerL || 0);
    const rateA = Number(
      effectiveRates?.dosingRates?.["pump_dosing_a"] ?? effectiveRates?.rateDosingAMlSec ?? 0
    );
    const rateB = Number(
      effectiveRates?.dosingRates?.["pump_dosing_b"] ?? effectiveRates?.rateDosingBMlSec ?? 0
    );

    return calculateMixingTimingAnalysis({
      rawWaterTargetMl: Math.max(0, Number(rawWaterTargetMl) || 0),
      rawWaterRateMlSec: rawRate,
      flowPulsesPerL: pulses,
      thresholdPercent: Number(thresholdPercent) > 0 ? Number(thresholdPercent) : 20,
      postMixDurationSec: Number(postMixDurationSec) >= 0 ? Number(postMixDurationSec) : 0,
      channels: [
        {
          componentId: "pump_dosing_a",
          name: "Pompa Dosing Nutrisi A",
          targetVolumeMl: Math.max(0, Number(dosingAml) || 0),
          rateMlSec: rateA,
          isCalibrated: rateA > 0,
        },
        {
          componentId: "pump_dosing_b",
          name: "Pompa Dosing Nutrisi B",
          targetVolumeMl: Math.max(0, Number(dosingBml) || 0),
          rateMlSec: rateB,
          isCalibrated: rateB > 0,
        },
      ],
      isActive: isActuallyRunning,
      currentPhase,
      actualWaterMl: monotonicWaterMl,
      rawWaterPulsesActual: monotonicPulses,
      flowRateLpm,
      flowRateMlSec,
      elapsedSec: currentElapsed,
      actualCompletedDurationSec: actualDurationSec,
    });
  }, [
    rawWaterTargetMl,
    dosingAml,
    dosingBml,
    thresholdPercent,
    postMixDurationSec,
    effectiveRates,
    isActuallyRunning,
    currentPhase,
    monotonicWaterMl,
    monotonicPulses,
    flowRateLpm,
    flowRateMlSec,
    currentElapsed,
    actualDurationSec,
  ]);

  if (!open) return null;

  const hasValidTarget = timingAnalysis.hasValidTarget;
  const hasValidCalibration = timingAnalysis.hasValidCalibration;
  const targetLitersText = hasValidTarget
    ? `${(timingAnalysis.rawWaterTargetMl / 1000).toFixed(1)} L`
    : "Data belum tersedia";
  const thresholdLitersText = hasValidTarget
    ? `${(timingAnalysis.thresholdVolumeMl / 1000).toFixed(1)} L`
    : "—";

  const totalTime = Math.max(1, timingAnalysis.totalTheoreticalTimeSec);
  const liveElapsedPct = isPhaseSuccess
    ? 100
    : timingAnalysis.totalTheoreticalTimeSec > 0
    ? Math.min(100, Math.max(0, (currentElapsed / totalTime) * 100))
    : 0;

  // Measured water liters (never fabricates target volume when unmeasured!)
  const hasMeasuredVolume = Boolean(
    volumeMeasured || timingAnalysis.actualWaterMl > 0 || timingAnalysis.rawWaterPulsesActual > 0
  );
  const liveWaterLiters = timingAnalysis.actualWaterL > 0
    ? timingAnalysis.actualWaterL
    : timingAnalysis.rawWaterPulsesActual > 0 && timingAnalysis.pulsesPerLiter > 0
    ? Number((timingAnalysis.rawWaterPulsesActual / timingAnalysis.pulsesPerLiter).toFixed(1))
    : 0;
  const waterFillPct =
    hasValidTarget && hasMeasuredVolume
      ? Math.min(100, ((liveWaterLiters * 1000) / timingAnalysis.rawWaterTargetMl) * 100)
      : isPhaseSuccess && hasValidTarget && volumeMeasured
      ? 100
      : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/75 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative flex flex-col w-full max-w-4xl max-h-[92vh] rounded-2xl border border-slate-700/80 bg-gradient-to-b from-slate-900 via-[#0e1a2a] to-slate-950 text-slate-100 shadow-[0_25px_70px_rgba(0,0,0,0.6)] overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4 bg-[#0f1d30]/90">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 shadow-[0_0_15px_rgba(16,185,129,0.15)]">
              <Timer className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm sm:text-base font-bold tracking-tight text-white truncate">
                  Analisis Potensi &amp; Estimasi Waktu Siklus (Hardware)
                </h3>

                {/* Explicit Cycle Identity Badge */}
                {(batchId || cycleKey) && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-mono text-cyan-300 bg-cyan-950/70 border border-cyan-500/40 px-2 py-0.5 rounded-md">
                    Siklus: {batchId || cycleKey}
                  </span>
                )}

                {/* Explicit State Classification Badge */}
                {!hasValidTarget || (!hasValidCalibration && ratesLoaded) ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-300 bg-amber-500/15 border border-amber-500/40 px-2 py-0.5 rounded-full">
                    <AlertTriangle className="h-3 w-3 text-amber-400" />
                    Data Konfigurasi / Kalibrasi Belum Tersedia
                  </span>
                ) : isActuallyRunning ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-cyan-300 bg-cyan-500/20 border border-cyan-500/40 px-2 py-0.5 rounded-full animate-pulse">
                    <Activity className="h-3 w-3 animate-spin text-cyan-400" />
                    Estimasi &amp; Progres Hardware Aktif
                  </span>
                ) : isPhaseTransfer ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-cyan-300 bg-cyan-500/20 border border-cyan-500/40 px-2 py-0.5 rounded-full">
                    <Waves className="h-3 w-3 text-cyan-400" />
                    Penyaluran Nutrisi (Water Transfer) Aktif
                  </span>
                ) : isPhaseReady ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-300 bg-emerald-500/20 border border-emerald-500/40 px-2 py-0.5 rounded-full">
                    <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                    Larutan Siap di Tangki Pencampuran
                  </span>
                ) : isPhaseSuccess && timingAnalysis.actualCompletedDurationSec !== null ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-300 bg-emerald-500/20 border border-emerald-500/40 px-2 py-0.5 rounded-full">
                    <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                    Durasi Aktual Pasca-Eksekusi
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[10px] font-medium text-sky-300 bg-sky-500/10 border border-sky-500/30 px-2 py-0.5 rounded-full">
                    <Clock className="h-3 w-3 text-sky-400" />
                    Estimasi Teoritis (Konfigurasi &amp; Kalibrasi)
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-0.5 truncate">
                {greenhouseName ? `${greenhouseName} • ` : ""}
                {recipeName ? `Formula: ${recipeName} • ` : ""}
                Target Batch:{" "}
                <strong className="text-slate-200 font-mono">{targetLitersText}</strong>
                {occurrenceId ? (
                  <span className="text-slate-500 font-mono"> • Occ: {occurrenceId}</span>
                ) : null}
                {" • "}Aturan paralel{" "}
                <code className="font-mono text-emerald-400 font-semibold">protocol_mixing()</code>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-800/80 text-slate-400 hover:text-white hover:bg-slate-700 transition"
            aria-label="Tutup Modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Modal Scrollable Body */}
        <div className="overflow-y-auto p-4 sm:p-6 space-y-5 text-slate-200 text-xs">
          {/* Missing Target / Missing Calibration Guard Banner */}
          {(!hasValidTarget || (!hasValidCalibration && ratesLoaded)) && (
            <div className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-950/30 p-3.5 text-amber-200">
              <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400 mt-0.5" />
              <div className="space-y-1">
                <div className="font-bold text-amber-200">
                  {!hasValidTarget
                    ? "Target Volume Batch Belum Tersedia"
                    : "Data Kalibrasi Aktuator / Sensor Belum Lengkap"}
                </div>
                <p className="text-[11px] text-amber-200/85 leading-relaxed">
                  {!hasValidTarget
                    ? "Belum ada jadwal aktif atau batch dengan target air valid pada greenhouse ini. Buat atau aktifkan jadwal fertigasi untuk menghitung target pulsa dan durasi siklus tanpa angka default."
                    : "Sebagian parameter kalibrasi pompa/flow meter dari ESP32 belum tersedia atau bernilai 0. Lakukan kalibrasi pada menu Kalibrasi agar estimasi durasi akurat."}
                </p>
              </div>
            </div>
          )}

          {/* State / Progress Banner (Separating Theoretical Estimate, Live Hardware Progress, and Post-Execution Actual) */}
          {hasValidTarget && hasValidCalibration && (
            <>
              {isActuallyRunning ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-500/40 bg-gradient-to-r from-cyan-950/50 via-[#0a202c] to-[#0e1a2a] p-3.5 shadow-[0_0_20px_rgba(6,182,212,0.12)]">
                  <div className="flex items-center gap-2.5">
                    <span className="relative flex h-3 w-3">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-cyan-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-3 w-3 bg-cyan-500"></span>
                    </span>
                    <div>
                      <div className="text-xs font-bold text-cyan-200">
                        Durasi Berlalu (Hardware Aktif): {formatMinutesSeconds(currentElapsed)} ({currentElapsed}s · {liveElapsedPct.toFixed(0)}%)
                      </div>
                      <div className="text-[11px] text-slate-300">
                        {isPhaseRawWater
                          ? `Fase 1: Persiapan Air Baku (${liveWaterLiters.toFixed(1)} L / ${targetLitersText} · ${timingAnalysis.rawWaterPulsesActual.toLocaleString()} pulsa)`
                          : isPhaseDosing
                          ? "Fase 2: Dosing Nutrisi A & B + Pompa Mixing Aktif Simultan"
                          : isPhasePostMix
                          ? "Pengadukan Akhir Homogenisasi (Post-Mix)"
                          : `Fase Berjalan: ${currentPhase || "MIXING"}`}
                      </div>
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="font-mono text-xs font-bold text-cyan-300">
                      Proyeksi Kalibrasi: {formatMinutesSeconds(timingAnalysis.totalTheoreticalTimeSec)}
                    </span>
                    <div className="text-[10px] text-slate-400 font-mono">
                      Sisa Real-Time: ~{formatMinutesSeconds(timingAnalysis.estimatedRemainingSec)}
                      {timingAnalysis.liveEstimatedTotalSec !== null && (
                        <span> (Est. Hardware: ~{formatMinutesSeconds(timingAnalysis.liveEstimatedTotalSec)})</span>
                      )}
                    </div>
                  </div>
                </div>
              ) : isPhaseSuccess ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-gradient-to-r from-emerald-950/40 via-[#0a201d] to-[#0e1a2a] p-3.5 shadow-[0_0_20px_rgba(16,185,129,0.12)]">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                      <CheckCircle2 className="h-4 w-4" />
                    </div>
                    <div>
                      <div className="text-xs font-bold text-emerald-200">
                        Siklus Peracikan Selesai
                      </div>
                      <div className="text-[11px] text-slate-300">
                        Target batch {targetLitersText} ({timingAnalysis.rawWaterPulses.toLocaleString()} pulsa) telah selesai diracik.
                      </div>
                    </div>
                  </div>
                  <div className="text-right font-mono">
                    {timingAnalysis.actualCompletedDurationSec !== null ? (
                      <>
                        <span className="text-xs font-bold text-emerald-300">
                          Durasi Aktual: {formatMinutesSeconds(timingAnalysis.actualCompletedDurationSec)}
                        </span>
                        <div className="text-[10px] text-slate-400">
                          Estimasi Teoritis: {formatMinutesSeconds(timingAnalysis.totalTheoreticalTimeSec)}
                        </div>
                      </>
                    ) : (
                      <>
                        <span className="text-xs font-bold text-emerald-300">
                          Estimasi Teoritis: {formatMinutesSeconds(timingAnalysis.totalTheoreticalTimeSec)}
                        </span>
                        <div className="text-[10px] text-slate-400">
                          Durasi aktual tidak tercatat
                        </div>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0c1827]/80 p-3 shadow-inner text-slate-300">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-800 text-slate-400 border border-slate-700">
                      <Clock className="h-4 w-4 text-sky-400" />
                    </div>
                    <div>
                      <div className="text-xs font-bold text-slate-200">
                        Estimasi Teoritis Berdasarkan Konfigurasi Batch &amp; Kalibrasi
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Tidak sedang mengeksekusi batch di hardware (Pompa Baku: {timingAnalysis.calibratedRawRateMlSec.toFixed(1)} mL/s · K = {timingAnalysis.pulsesPerLiter.toFixed(1)} pulsa/L).
                      </div>
                    </div>
                  </div>
                  <div className="text-right font-mono">
                    <div className="text-xs font-bold text-sky-300">
                      Proyeksi Teoritis: ~{formatMinutesSeconds(timingAnalysis.totalTheoreticalTimeSec)}
                    </div>
                    <div className="text-[10px] text-slate-400">Standby (Teoritis)</div>
                  </div>
                </div>
              )}
            </>
          )}

          {/* Flow Meter Raw Water Circular Gauge Card */}
          <div className="rounded-xl border border-cyan-500/40 bg-gradient-to-r from-[#071d2b]/95 via-[#0b1b2a] to-[#0f1724] p-4 shadow-[0_4px_25px_rgba(6,182,212,0.12)] flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-4 w-full sm:w-auto">
              <div className="relative flex shrink-0 items-center justify-center" style={{ width: 88, height: 88 }}>
                <svg width={88} height={88} className="-rotate-90">
                  <circle cx={44} cy={44} r={36} fill="none" stroke="#1e293b" strokeWidth={7} />
                  <circle
                    cx={44}
                    cy={44}
                    r={36}
                    fill="none"
                    stroke="#06b6d4"
                    strokeWidth={7}
                    strokeDasharray={`${(Math.min(100, Math.max(0, waterFillPct)) / 100) * (2 * Math.PI * 36)} ${2 * Math.PI * 36}`}
                    strokeLinecap="round"
                    className="transition-all duration-700"
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                  <span className="text-xl font-black text-white font-mono tracking-tight leading-none drop-shadow">
                    {hasValidTarget ? (hasMeasuredVolume ? liveWaterLiters.toFixed(1) : "0.0") : "—"}
                  </span>
                  <span className="text-[10px] font-bold text-cyan-400 uppercase tracking-wider mt-0.5">
                    Liter
                  </span>
                  <span className="text-[9px] font-mono text-slate-400">
                    {hasValidTarget ? `${waterFillPct.toFixed(0)}%` : "N/A"}
                  </span>
                </div>
              </div>

              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Waves className="h-4 w-4 text-cyan-400" />
                    Pengisian Air Baku Flow Meter (ZJ-B1)
                  </span>
                  <span className="rounded-full border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 text-[9px] font-bold text-cyan-300">
                    {isActuallyRunning && timingAnalysis.isFlowSensorActive
                      ? "Telemetri Sensor Pulsa Aktif"
                      : "Parameter Kalibrasi"}
                  </span>
                </div>
                <div className="text-[11px] text-slate-300">
                  Volume Aktual:{" "}
                  <span className="font-mono font-bold text-cyan-300">
                    {hasMeasuredVolume ? `${liveWaterLiters.toFixed(1)} L` : "0.0 L"}
                  </span>{" "}
                  / Target:{" "}
                  <span className="font-mono font-semibold text-white">
                    {hasValidTarget
                      ? `${targetLitersText} (${timingAnalysis.rawWaterTargetMl.toLocaleString()} mL)`
                      : "Data belum tersedia"}
                  </span>
                </div>
                <div className="text-[11px] text-slate-400 flex items-center gap-2 flex-wrap">
                  <span>Debit Kalibrasi:</span>
                  <span className="font-mono font-bold text-slate-200">
                    {timingAnalysis.calibratedRawRateMlSec > 0
                      ? `${((timingAnalysis.calibratedRawRateMlSec * 60) / 1000).toFixed(2)} L/min (${timingAnalysis.calibratedRawRateMlSec.toFixed(1)} mL/s)`
                      : "Belum dikalibrasi"}
                  </span>
                  {isActuallyRunning && timingAnalysis.liveEffectiveRawRateMlSec !== null && (
                    <span className="text-cyan-300 font-mono">
                      • Aktual Sensor: {timingAnalysis.flowRateLpm.toFixed(2)} L/min ({timingAnalysis.liveEffectiveRawRateMlSec.toFixed(1)} mL/s)
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap sm:flex-col items-start sm:items-end gap-1.5 w-full sm:w-auto text-left sm:text-right border-t sm:border-t-0 border-slate-800 pt-3 sm:pt-0">
              <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/40 px-3 py-1.5 w-full sm:w-auto">
                <div className="text-[10px] text-cyan-400 font-medium">Pulsa Flow Meter</div>
                <div className="text-base font-extrabold text-white font-mono">
                  {hasValidTarget && timingAnalysis.pulsesPerLiter > 0 ? (
                    <>
                      {timingAnalysis.rawWaterPulsesActual.toLocaleString()}{" "}
                      <span className="text-xs text-cyan-300 font-normal">
                        / {timingAnalysis.rawWaterPulses.toLocaleString()} pulsa
                      </span>
                    </>
                  ) : (
                    <span className="text-xs text-slate-400 font-normal">Data belum tersedia</span>
                  )}
                </div>
              </div>
              <div className="text-[10px] text-slate-400 font-mono">
                {timingAnalysis.pulsesPerLiter > 0
                  ? `K = ${timingAnalysis.pulsesPerLiter.toFixed(1)} pulsa/L • Ambang ${timingAnalysis.thresholdPercent}% (${thresholdLitersText})`
                  : "Faktor K belum terkalibrasi"}
              </div>
            </div>
          </div>

          {/* Metric Hero Cards (3 Cards — All sharing identical single target source) */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl border border-blue-500/30 bg-gradient-to-br from-blue-950/40 to-slate-900/60 p-3.5 space-y-1 shadow-sm">
              <div className="flex items-center justify-between text-[11px] font-semibold text-blue-400 uppercase tracking-wider">
                <span>Estimasi Teoritis</span>
                <Clock className="h-4 w-4 text-blue-400" />
              </div>
              <div className="text-2xl font-extrabold text-blue-100">
                {hasValidTarget && hasValidCalibration
                  ? formatMinutesSeconds(timingAnalysis.totalTheoreticalTimeSec)
                  : "—"}
              </div>
              <div className="text-[11px] text-blue-300/90 font-medium">
                {hasValidTarget && hasValidCalibration
                  ? `${timingAnalysis.totalTheoreticalTimeSec.toFixed(1)} detik (stabil berdasar kalibrasi)`
                  : "Menunggu data target & kalibrasi"}
              </div>
            </div>

            <div className="rounded-xl border border-emerald-500/30 bg-gradient-to-br from-emerald-950/40 to-slate-900/60 p-3.5 space-y-1 shadow-sm">
              <div className="flex items-center justify-between text-[11px] font-semibold text-emerald-400 uppercase tracking-wider">
                <span>
                  {isActuallyRunning && timingAnalysis.liveEstimatedTotalSec !== null
                    ? "Estimasi Hardware Aktif"
                    : timingAnalysis.actualCompletedDurationSec !== null
                    ? "Durasi Aktual Tercatat"
                    : "Rentang Operasional"}
                </span>
                <Activity className="h-4 w-4 text-emerald-400" />
              </div>
              <div className="text-2xl font-extrabold text-emerald-100">
                {!hasValidTarget || !hasValidCalibration
                  ? "—"
                  : isActuallyRunning && timingAnalysis.liveEstimatedTotalSec !== null
                  ? `~${formatMinutesSeconds(timingAnalysis.liveEstimatedTotalSec)}`
                  : timingAnalysis.actualCompletedDurationSec !== null
                  ? formatMinutesSeconds(timingAnalysis.actualCompletedDurationSec)
                  : `${formatMinutesSeconds(timingAnalysis.totalRealMinTimeSec)} – ${formatMinutesSeconds(timingAnalysis.totalRealMaxTimeSec)}`}
              </div>
              <div className="text-[11px] text-emerald-300/90 font-medium">
                {!hasValidTarget || !hasValidCalibration
                  ? "Data belum tersedia"
                  : isActuallyRunning && timingAnalysis.liveEstimatedTotalSec !== null
                  ? `Berdasarkan debit sensor riil (${timingAnalysis.flowRateLpm.toFixed(2)} L/min)`
                  : timingAnalysis.actualCompletedDurationSec !== null
                  ? `Waktu eksekusi aktual batch (${timingAnalysis.actualCompletedDurationSec.toFixed(0)}s)`
                  : `Rentang toleransi hidrolik ±2–3%`}
              </div>
            </div>

            <div className="rounded-xl border border-amber-500/30 bg-gradient-to-br from-amber-950/40 to-slate-900/60 p-3.5 space-y-1 shadow-sm">
              <div className="flex items-center justify-between text-[11px] font-semibold text-amber-400 uppercase tracking-wider">
                <span>Target Pulsa Sensor</span>
                <Gauge className="h-4 w-4 text-amber-400" />
              </div>
              <div className="text-2xl font-extrabold text-amber-100">
                {hasValidTarget && timingAnalysis.pulsesPerLiter > 0 ? (
                  <>
                    {timingAnalysis.rawWaterPulses.toLocaleString()}{" "}
                    <span className="text-xs font-normal text-amber-300">pulsa</span>
                  </>
                ) : (
                  <span className="text-base text-slate-400">Belum tersedia</span>
                )}
              </div>
              <div className="text-[11px] text-amber-300/90 font-medium">
                {hasValidTarget
                  ? `Target ${targetLitersText} • Aktual: ${timingAnalysis.rawWaterPulsesActual.toLocaleString()} pulsa`
                  : "Target volume belum dikonfigurasi"}
              </div>
            </div>
          </div>

          {/* Visual Execution Timeline (Gantt Chart — Strictly Stable Projected Widths) */}
          <div className="rounded-xl border border-slate-800 bg-[#0b1725]/80 p-4 space-y-3 shadow-inner">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-slate-200">
              <span className="flex items-center gap-1.5">
                <BarChart3 className="h-4 w-4 text-slate-400" />
                Urutan &amp; Timeline Eksekusi Multi-Aktuator (Proyeksi Stabil)
              </span>
              <span className="text-[11px] font-normal text-slate-400 font-mono">
                {hasValidTarget && hasValidCalibration
                  ? `Total Proyeksi Paralel: ${timingAnalysis.totalTheoreticalTimeSec.toFixed(1)}s`
                  : "Menunggu konfigurasi valid"}
              </span>
            </div>

            {hasValidTarget && hasValidCalibration ? (
              <>
                <div className="relative space-y-3 pt-2">
                  {/* Monotonic Live Progress Needle (Moves smoothly forward without resizing bars) */}
                  {(isActuallyRunning || isPhaseSuccess) && currentElapsed >= 0 && (
                    <div
                      className="absolute top-0 bottom-6 z-20 pointer-events-none transition-all duration-300"
                      style={{ left: `${Math.min(99, Math.max(1, liveElapsedPct))}%` }}
                    >
                      <div
                        className={`h-full w-0.5 ${
                          isPhaseSuccess
                            ? "bg-emerald-400 shadow-[0_0_12px_rgba(16,185,129,1)]"
                            : "bg-cyan-400 shadow-[0_0_12px_rgba(6,182,212,1)]"
                        }`}
                      />
                      <div
                        className={`absolute -top-3.5 -translate-x-1/2 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[9px] font-bold shadow-md ${
                          isPhaseSuccess ? "bg-emerald-500 text-slate-950" : "bg-cyan-500 text-slate-950"
                        }`}
                      >
                        {isPhaseSuccess ? "Selesai" : "Progres"}: {formatMinutesSeconds(currentElapsed)}
                      </div>
                    </div>
                  )}

                  {/* 1. Raw Water Pump Bar */}
                  <div>
                    <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                      <span className="font-semibold text-sky-400 flex items-center gap-1">
                        1. Pompa Air Baku 12V (pump_submersible)
                        {timingAnalysis.isRawWaterBottleneck && (
                          <span className="text-[9px] text-sky-300 bg-sky-500/20 border border-sky-500/40 px-1 py-0.2 rounded font-bold">
                            Jalur Kritis
                          </span>
                        )}
                        {isActuallyRunning && isPhaseRawWater && (
                          <span className="h-2 w-2 rounded-full bg-sky-400 animate-ping inline-block" />
                        )}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">
                        0.0s → {timingAnalysis.rawWaterPump.endTimeSec.toFixed(1)}s ({timingAnalysis.rawWaterPump.runtimeSec.toFixed(1)}s)
                      </span>
                    </div>
                    <div className="relative h-4 w-full rounded-md bg-slate-800/90 overflow-hidden border border-slate-700/50">
                      <div
                        className="absolute top-0 bottom-0 bg-sky-500/85 rounded-md flex items-center px-2 text-[9px] font-bold text-white overflow-hidden text-ellipsis whitespace-nowrap shadow-sm"
                        style={{
                          left: 0,
                          width: `${Math.min(100, (timingAnalysis.rawWaterPump.runtimeSec / totalTime) * 100)}%`,
                        }}
                      >
                        Air Baku {targetLitersText} ({timingAnalysis.rawWaterPump.runtimeSec.toFixed(0)}s)
                      </div>
                    </div>
                  </div>

                  {/* 2. Dosing Channels Bars (Parallel at Threshold) */}
                  {timingAnalysis.dosingChannels.map((ch, idx) => {
                    const leftPct = (ch.startTimeSec / totalTime) * 100;
                    const widthPct = ch.runtimeSec > 0 ? (ch.runtimeSec / totalTime) * 100 : 0;
                    const colorClass = idx === 0 ? "bg-amber-500/90" : "bg-orange-500/90";

                    return (
                      <div key={ch.componentId}>
                        <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                          <span className="font-semibold text-amber-300 flex items-center gap-1">
                            2.{idx + 1} {ch.name} ({ch.componentId})
                            {ch.componentId === timingAnalysis.bottleneckComponentId && (
                              <span className="text-[9px] text-amber-300 bg-amber-500/20 border border-amber-500/40 px-1 py-0.2 rounded font-bold">
                                Jalur Kritis
                              </span>
                            )}
                            {isActuallyRunning && isPhaseDosing && (ch.targetMl || 0) > 0 && (
                              <span className="h-2 w-2 rounded-full bg-amber-400 animate-ping inline-block" />
                            )}
                          </span>
                          <span className="font-mono text-[10px] text-slate-400">
                            {ch.runtimeSec > 0
                              ? `${ch.startTimeSec.toFixed(1)}s → ${ch.endTimeSec.toFixed(1)}s (${ch.runtimeSec.toFixed(1)}s)`
                              : "0 mL (Tidak aktif)"}
                          </span>
                        </div>
                        <div className="relative h-4 w-full rounded-md bg-slate-800/90 overflow-hidden border border-slate-700/50">
                          {ch.runtimeSec > 0 && (
                            <div
                              className={`absolute top-0 bottom-0 ${colorClass} rounded-md flex items-center px-2 text-[9px] font-bold text-white overflow-hidden text-ellipsis whitespace-nowrap shadow-sm`}
                              style={{
                                left: `${leftPct}%`,
                                width: `${Math.max(2, Math.min(100 - leftPct, widthPct))}%`,
                              }}
                            >
                              {ch.targetMl} mL ({ch.runtimeSec.toFixed(0)}s)
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {/* 3. Mixing Agitation Pump Bar (Simultaneous from Threshold) */}
                  <div>
                    <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                      <span className="font-semibold text-emerald-400 flex items-center gap-1">
                        3. Pompa Pengaduk (Mixing Pump — Simultan)
                        {isActuallyRunning && (isPhaseDosing || isPhasePostMix) && (
                          <span className="h-2 w-2 rounded-full bg-emerald-400 animate-ping inline-block" />
                        )}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">
                        {timingAnalysis.mixingPump.startTimeSec.toFixed(1)}s → {timingAnalysis.mixingPump.endTimeSec.toFixed(1)}s ({timingAnalysis.mixingPump.runtimeSec.toFixed(1)}s)
                      </span>
                    </div>
                    <div className="relative h-4 w-full rounded-md bg-slate-800/90 overflow-hidden border border-slate-700/50">
                      <div
                        className="absolute top-0 bottom-0 bg-emerald-600/90 rounded-md flex items-center px-2 text-[9px] font-bold text-white overflow-hidden text-ellipsis whitespace-nowrap shadow-sm"
                        style={{
                          left: `${(timingAnalysis.mixingPump.startTimeSec / totalTime) * 100}%`,
                          width: `${Math.max(2, (timingAnalysis.mixingPump.runtimeSec / totalTime) * 100)}%`,
                        }}
                      >
                        Agitasi Simultan ({timingAnalysis.mixingPump.runtimeSec.toFixed(0)}s)
                      </div>
                    </div>
                  </div>

                  {/* 4. Post-Mix Duration Bar */}
                  {timingAnalysis.postMixDurationSec > 0 ? (
                    <div>
                      <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                        <span className="font-semibold text-indigo-400 flex items-center gap-1">
                          4. Post-Mix Agitasi Akhir
                          {isActuallyRunning && isPhasePostMix && (
                            <span className="h-2 w-2 rounded-full bg-indigo-400 animate-ping inline-block" />
                          )}
                        </span>
                        <span className="font-mono text-[10px] text-slate-400">
                          {timingAnalysis.postMixStartTimeSec.toFixed(1)}s → {timingAnalysis.postMixEndTimeSec.toFixed(1)}s ({timingAnalysis.postMixDurationSec}s)
                        </span>
                      </div>
                      <div className="relative h-4 w-full rounded-md bg-slate-800/90 overflow-hidden border border-slate-700/50">
                        <div
                          className="absolute top-0 bottom-0 bg-indigo-500 rounded-md flex items-center px-2 text-[9px] font-bold text-white overflow-hidden text-ellipsis whitespace-nowrap shadow-sm"
                          style={{
                            left: `${(timingAnalysis.postMixStartTimeSec / totalTime) * 100}%`,
                            width: `${Math.max(2, (timingAnalysis.postMixDurationSec / totalTime) * 100)}%`,
                          }}
                        >
                          Post-Mix ({timingAnalysis.postMixDurationSec}s)
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between text-[11px] text-slate-400 py-1.5 px-3 rounded-md bg-slate-800/40 border border-slate-800/60 font-mono">
                      <span className="flex items-center gap-1.5">
                        <span className="h-1.5 w-1.5 rounded-full bg-slate-500" />
                        4. Post-Mix Agitasi Akhir: <strong className="text-slate-300">0s (Non-Aktif)</strong>
                      </span>
                      <span className="text-[10px] text-emerald-400 font-sans">
                        Selesai tepat saat air baku &amp; dosing paralel tuntas
                      </span>
                    </div>
                  )}
                </div>

                <div className="relative pt-2.5 text-[10px] text-slate-400 border-t border-slate-800 flex justify-between font-mono flex-wrap gap-1">
                  <span>0.0s (Mulai)</span>
                  <span>
                    Threshold {timingAnalysis.thresholdPercent}% / {thresholdLitersText} (~{timingAnalysis.thresholdReachedTimeSec.toFixed(1)}s)
                  </span>
                  <span>Air Selesai ({timingAnalysis.rawWaterPump.endTimeSec.toFixed(1)}s)</span>
                  <span>Dosing Selesai ({timingAnalysis.dosingFinishTimeSec.toFixed(1)}s)</span>
                  <span className="font-bold text-white">
                    Total Proyeksi: {timingAnalysis.totalTheoreticalTimeSec.toFixed(1)}s
                  </span>
                </div>
              </>
            ) : (
              <div className="py-6 text-center text-slate-400 text-xs">
                Timeline proyeksi belum dapat ditampilkan karena target batch atau kalibrasi belum tersedia.
              </div>
            )}
          </div>

          {/* Detailed Breakdown Table */}
          <div className="rounded-xl border border-slate-800 overflow-hidden bg-slate-900/60 shadow-sm">
            <div className="bg-slate-850 px-3.5 py-2.5 text-xs font-bold text-slate-200 border-b border-slate-800 flex items-center justify-between">
              <span>Rincian Waktu Proyeksi Masing-Masing Aktuator</span>
              <span className="text-[11px] font-normal text-slate-400">
                Stabil dari konfigurasi batch &amp; kalibrasi
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-300">
                <thead className="bg-slate-900 text-[11px] font-semibold text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3">Aktuator / Pompa</th>
                    <th className="py-2.5 px-3">Target</th>
                    <th className="py-2.5 px-3">Debit Kalibrasi</th>
                    <th className="py-2.5 px-3">Mulai</th>
                    <th className="py-2.5 px-3">Durasi Proyeksi</th>
                    <th className="py-2.5 px-3">Selesai</th>
                    <th className="py-2.5 px-3">Kontrol</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 text-[11px]">
                  <tr className="hover:bg-slate-800/40">
                    <td className="py-2 px-3 font-semibold text-white">
                      {timingAnalysis.rawWaterPump.name}
                    </td>
                    <td className="py-2 px-3 font-mono">
                      {hasValidTarget ? `${timingAnalysis.rawWaterTargetMl.toLocaleString()} mL` : "—"}
                      {hasValidTarget && timingAnalysis.pulsesPerLiter > 0 && (
                        <div className="text-[10px] text-slate-500">
                          {timingAnalysis.rawWaterPulses.toLocaleString()} pulsa
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3 font-mono">
                      {timingAnalysis.rawWaterPump.rateMlSec > 0 ? (
                        <>
                          {timingAnalysis.rawWaterPump.rateMlSec.toFixed(2)} mL/s
                          <div className="text-[10px] text-slate-500">
                            ({timingAnalysis.rawWaterPump.rateMlMin.toFixed(0)} mL/min)
                          </div>
                        </>
                      ) : (
                        <span className="text-amber-300">Belum dikalibrasi</span>
                      )}
                    </td>
                    <td className="py-2 px-3 font-mono">{hasValidTarget ? "0.0s" : "—"}</td>
                    <td className="py-2 px-3 font-mono font-bold text-sky-400">
                      {hasValidTarget && timingAnalysis.rawWaterPump.rateMlSec > 0
                        ? `${timingAnalysis.rawWaterPump.runtimeSec.toFixed(1)}s`
                        : "—"}
                    </td>
                    <td className="py-2 px-3 font-mono">
                      {hasValidTarget && timingAnalysis.rawWaterPump.rateMlSec > 0
                        ? `${timingAnalysis.rawWaterPump.endTimeSec.toFixed(1)}s`
                        : "—"}
                    </td>
                    <td className="py-2 px-3">
                      <span className="inline-flex text-[10px] font-semibold text-sky-300 bg-sky-950/60 border border-sky-800/60 px-1.5 py-0.5 rounded">
                        Pulsa ZJ-B1
                      </span>
                    </td>
                  </tr>

                  {timingAnalysis.dosingChannels.map((ch) => (
                    <tr key={ch.componentId} className="hover:bg-slate-800/40">
                      <td className="py-2 px-3 font-semibold text-white">
                        {ch.name}
                        <div className="text-[10px] text-slate-500 font-mono">{ch.componentId}</div>
                      </td>
                      <td className="py-2 px-3 font-mono">{ch.targetMl ?? 0} mL</td>
                      <td className="py-2 px-3 font-mono">
                        {ch.rateMlSec > 0 ? (
                          <>
                            {ch.rateMlSec.toFixed(2)} mL/s
                            <div className="text-[10px] text-slate-500">
                              ({ch.rateMlMin.toFixed(1)} mL/min)
                            </div>
                          </>
                        ) : (
                          <span className="text-amber-300">Belum dikalibrasi</span>
                        )}
                      </td>
                      <td className="py-2 px-3 font-mono">
                        {hasValidTarget && ch.runtimeSec > 0 ? `${ch.startTimeSec.toFixed(1)}s` : "—"}
                      </td>
                      <td className="py-2 px-3 font-mono font-bold text-amber-400">
                        {hasValidTarget && ch.rateMlSec > 0 ? `${ch.runtimeSec.toFixed(1)}s` : "—"}
                      </td>
                      <td className="py-2 px-3 font-mono">
                        {hasValidTarget && ch.runtimeSec > 0 ? `${ch.endTimeSec.toFixed(1)}s` : "—"}
                      </td>
                      <td className="py-2 px-3">
                        <span className="inline-flex text-[10px] font-semibold text-amber-300 bg-amber-950/60 border border-amber-800/60 px-1.5 py-0.5 rounded">
                          Timer Paralel
                        </span>
                      </td>
                    </tr>
                  ))}

                  <tr className="hover:bg-slate-800/40">
                    <td className="py-2 px-3 font-semibold text-white">
                      {timingAnalysis.mixingPump.name}
                    </td>
                    <td className="py-2 px-3 text-slate-400">Agitasi Sirkulasi</td>
                    <td className="py-2 px-3 text-slate-500 font-mono">—</td>
                    <td className="py-2 px-3 font-mono">
                      {hasValidTarget && hasValidCalibration
                        ? `${timingAnalysis.mixingPump.startTimeSec.toFixed(1)}s`
                        : "—"}
                    </td>
                    <td className="py-2 px-3 font-mono font-bold text-emerald-400">
                      {hasValidTarget && hasValidCalibration
                        ? `${timingAnalysis.mixingPump.runtimeSec.toFixed(1)}s`
                        : "—"}
                    </td>
                    <td className="py-2 px-3 font-mono">
                      {hasValidTarget && hasValidCalibration
                        ? `${timingAnalysis.mixingPump.endTimeSec.toFixed(1)}s`
                        : "—"}
                    </td>
                    <td className="py-2 px-3">
                      <span className="inline-flex text-[10px] font-semibold text-emerald-300 bg-emerald-950/60 border border-emerald-800/60 px-1.5 py-0.5 rounded">
                        Simultan Threshold
                      </span>
                    </td>
                  </tr>

                  <tr className="hover:bg-slate-800/40 bg-indigo-950/20">
                    <td className="py-2 px-3 font-semibold text-indigo-300">
                      Post-Mix Agitasi Akhir
                    </td>
                    <td className="py-2 px-3 text-indigo-200">Homogenisasi Larutan</td>
                    <td className="py-2 px-3 text-slate-500 font-mono">—</td>
                    <td className="py-2 px-3 font-mono">
                      {hasValidTarget && timingAnalysis.postMixDurationSec > 0
                        ? `${timingAnalysis.postMixStartTimeSec.toFixed(1)}s`
                        : "—"}
                    </td>
                    <td className="py-2 px-3 font-mono font-bold text-indigo-400">
                      {timingAnalysis.postMixDurationSec > 0
                        ? `${timingAnalysis.postMixDurationSec.toFixed(1)}s`
                        : "0.0s (Non-Aktif)"}
                    </td>
                    <td className="py-2 px-3 font-mono">
                      {hasValidTarget && timingAnalysis.postMixDurationSec > 0
                        ? `${timingAnalysis.postMixEndTimeSec.toFixed(1)}s`
                        : "—"}
                    </td>
                    <td className="py-2 px-3">
                      <span
                        className={`inline-flex text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                          timingAnalysis.postMixDurationSec > 0
                            ? "text-indigo-300 bg-indigo-950/60 border-indigo-800/60"
                            : "text-slate-400 bg-slate-800/60 border-slate-700/60"
                        }`}
                      >
                        {timingAnalysis.postMixDurationSec > 0 ? "Agitasi Akhir" : "Non-Aktif"}
                      </span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Technical Explanation Collapsible */}
          <div className="rounded-xl border border-slate-800 bg-[#08131e]/80 p-3">
            <button
              type="button"
              onClick={() => setShowTechnicalDetails(!showTechnicalDetails)}
              className="flex w-full items-center justify-between text-xs font-semibold text-slate-300 hover:text-white"
            >
              <span className="flex items-center gap-1.5">
                <Info className="h-4 w-4 text-blue-400" />
                Penjelasan Protokol Paralel &amp; Pemisahan Proyeksi vs Progres Aktual
              </span>
              {showTechnicalDetails ? (
                <ChevronUp className="h-4 w-4 text-slate-400" />
              ) : (
                <ChevronDown className="h-4 w-4 text-slate-400" />
              )}
            </button>

            {showTechnicalDetails && (
              <div className="pt-3 mt-2 border-t border-slate-800 text-xs text-slate-400 space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                  <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 space-y-1">
                    <strong className="text-slate-200 block">1. Proyeksi Stabil (Tanpa Fluktuasi Polling)</strong>
                    <p>
                      Panjang batang timeline dihitung murni dari target batch ({targetLitersText}) dan kalibrasi aktif. Detak polling telemetri hanya menggerakkan jarum progres monotoik, bukan mengubah lebar batang proyeksi.
                    </p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 space-y-1">
                    <strong className="text-slate-200 block">2. Eksekusi Paralel protocol_mixing()</strong>
                    <p>
                      Setelah air baku mencapai threshold {timingAnalysis.thresholdPercent}% ({thresholdLitersText}), pompa pengaduk dan pompa dosing A &amp; B menyala simultan sambil pengisian air baku berlanjut hingga 100%.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 px-5 py-3.5 bg-[#0f1d30]/90">
          <div className="text-[11px] text-slate-400">
            {batchTitle} • Target Batch:{" "}
            <span className="font-semibold text-slate-200 font-mono">{targetLitersText}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-700 hover:text-white active:scale-95 shadow-sm"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
}
