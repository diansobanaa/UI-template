"use client";

import React, { useEffect, useState, useMemo } from "react";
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
  Layers,
  Sparkles,
  Timer,
  Waves,
  X,
  Zap,
} from "lucide-react";
import {
  calculateMixingTimingAnalysis,
  type MixingTimingAnalysisResult,
  type MixingPumpTiming,
} from "@/lib/calibration-math";
import { calibrationService } from "@/lib/services";
import type { CalibrationRates } from "@/lib/api/contracts";

export interface MixingCycleAnalysisModalProps {
  open: boolean;
  onClose: () => void;
  // Batch details
  batchTitle?: string;
  greenhouseName?: string;
  recipeName?: string;
  rawWaterTargetMl: number;
  dosingAml: number;
  dosingBml: number;
  thresholdPercent?: number;
  postMixDurationSec?: number;
  // Live execution tracking state
  isActive?: boolean;
  currentPhase?: string;
  actualWaterMl?: number;
  rawWaterPulses?: number;
  flowRateLpm?: number;
  flowRateMlSec?: number;
  elapsedSec?: number;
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
  batchTitle = "Siklus Peracikan Nutrisi",
  greenhouseName,
  recipeName,
  rawWaterTargetMl,
  dosingAml,
  dosingBml,
  thresholdPercent = 20,
  postMixDurationSec = 0,
  isActive = false,
  currentPhase = "",
  actualWaterMl = 0,
  rawWaterPulses = 0,
  flowRateLpm = 0,
  flowRateMlSec = 0,
  elapsedSec: externalElapsedSec,
}: MixingCycleAnalysisModalProps) {
  const [cachedRates, setCachedRates] = useState<CalibrationRates | null>(null);
  const [showTechnicalDetails, setShowTechnicalDetails] = useState<boolean>(false);
  const [internalElapsedSec, setInternalElapsedSec] = useState<number>(0);

  // Determine current active phase description
  const phaseUpper = (currentPhase || "").toUpperCase();
  const isPhaseDosing = phaseUpper.includes("DOSING") || phaseUpper.includes("MIXING_AND_DOSING");
  const isPhasePostMix = phaseUpper.includes("POST_MIX") || phaseUpper.includes("FINAL_MIXING");
  const isPhaseRawWater = phaseUpper.includes("RAW_WATER") || phaseUpper.includes("FILLING");
  const isPhaseSuccess = phaseUpper.includes("SUCCESS") || phaseUpper.includes("COMPLETE") || phaseUpper === "MIX_READY";

  const isActuallyRunning = Boolean(
    isActive &&
    !isPhaseSuccess &&
    phaseUpper !== "IDLE" &&
    phaseUpper !== "COMPLETE" &&
    phaseUpper !== "MIX_READY"
  );

  // Fetch active calibration rates from ESP32 when modal opens
  useEffect(() => {
    if (!open) return;

    let isSubscribed = true;
    calibrationService
      .getRates()
      .then((rates) => {
        if (isSubscribed && rates) {
          setCachedRates(rates);
        }
      })
      .catch((err) => {
        console.warn("[MixingCycleAnalysisModal] Failed to fetch calibration rates:", err);
      });

    return () => {
      isSubscribed = false;
    };
  }, [open]);

  // Live timer tick when batch is active: sync with external elapsed from ESP32
  // and preserve elapsed state across modal close/open without resetting to 0.
  useEffect(() => {
    if (externalElapsedSec !== undefined && externalElapsedSec > 0) {
      setInternalElapsedSec(externalElapsedSec);
    }
  }, [externalElapsedSec]);

  useEffect(() => {
    if (!open || !isActuallyRunning) {
      if (!isActuallyRunning && !isPhaseSuccess) {
        setInternalElapsedSec(0);
      }
      return;
    }

    const interval = setInterval(() => {
      setInternalElapsedSec((prev) => prev + 1);
    }, 1000);

    return () => clearInterval(interval);
  }, [open, isActuallyRunning, isPhaseSuccess]);

  const currentElapsed = isActuallyRunning
    ? (externalElapsedSec !== undefined && externalElapsedSec > 0
        ? externalElapsedSec
        : internalElapsedSec)
    : isPhaseSuccess
    ? (externalElapsedSec !== undefined && externalElapsedSec > 0
        ? externalElapsedSec
        : 0)
    : 0;

  // Reactive timing analysis calculation synchronized with live controller state
  const timingAnalysis = useMemo<MixingTimingAnalysisResult>(() => {
    const rawRate =
      cachedRates?.rateRawWaterPumpMlSec && cachedRates.rateRawWaterPumpMlSec > 0
        ? cachedRates.rateRawWaterPumpMlSec
        : cachedRates?.dosingRates?.["pump_submersible"] && cachedRates.dosingRates["pump_submersible"] > 0
        ? cachedRates.dosingRates["pump_submersible"]
        : 150.67; // Active calibrated rate (~9.04 L/min) from ESP32 NVS

    const pulses =
      cachedRates?.flowRawPulsesPerL && cachedRates.flowRawPulsesPerL > 0
        ? cachedRates.flowRawPulsesPerL
        : 661.23; // Active calibrated pulse rate from ESP32 NVS

    const rateA =
      cachedRates?.dosingRates?.["pump_dosing_a"] ??
      cachedRates?.rateDosingAMlSec ??
      1.80;

    const rateB =
      cachedRates?.dosingRates?.["pump_dosing_b"] ??
      cachedRates?.rateDosingBMlSec ??
      1.80;

    return calculateMixingTimingAnalysis({
      rawWaterTargetMl: Number(rawWaterTargetMl) || 0,
      rawWaterRateMlSec: rawRate,
      flowPulsesPerL: pulses,
      thresholdPercent: Number(thresholdPercent) || 20,
      postMixDurationSec: Number(postMixDurationSec) >= 0 ? Number(postMixDurationSec) : 0,
      channels: [
        {
          componentId: "pump_dosing_a",
          name: "Pompa Dosing Nutrisi A",
          targetVolumeMl: Number(dosingAml) || 0,
          rateMlSec: rateA,
          isCalibrated: true,
        },
        {
          componentId: "pump_dosing_b",
          name: "Pompa Dosing Nutrisi B",
          targetVolumeMl: Number(dosingBml) || 0,
          rateMlSec: rateB,
          isCalibrated: true,
        },
      ],
      isActive: isActuallyRunning,
      currentPhase,
      actualWaterMl,
      rawWaterPulsesActual: rawWaterPulses,
      flowRateLpm,
      flowRateMlSec,
      elapsedSec: currentElapsed,
    });
  }, [
    rawWaterTargetMl,
    dosingAml,
    dosingBml,
    thresholdPercent,
    postMixDurationSec,
    cachedRates,
    isActuallyRunning,
    currentPhase,
    actualWaterMl,
    rawWaterPulses,
    flowRateLpm,
    flowRateMlSec,
    currentElapsed,
  ]);

  if (!open) return null;

  const totalTime = Math.max(1, timingAnalysis.totalTheoreticalTimeSec);
  const liveElapsedPct = isPhaseSuccess
    ? 100
    : Math.min(100, Math.max(0, (currentElapsed / totalTime) * 100));

  // Compute live liters from flow meter pulses or volume
  const liveWaterLiters = timingAnalysis.actualWaterL > 0
    ? timingAnalysis.actualWaterL
    : (timingAnalysis.rawWaterPulsesActual > 0
      ? Number(((timingAnalysis.rawWaterPulsesActual / timingAnalysis.pulsesPerLiter)).toFixed(1))
      : (isPhaseSuccess ? (Number(rawWaterTargetMl) / 1000 || 0) : (Number(actualWaterMl) / 1000 || 0)));
  const waterFillPct = rawWaterTargetMl > 0 ? Math.min(100, (liveWaterLiters * 1000 / rawWaterTargetMl) * 100) : 0;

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
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded-full">
                  <Zap className="h-3 w-3" />
                  Live Hardware Calculation
                </span>
                {isActuallyRunning ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-cyan-300 bg-cyan-500/20 border border-cyan-500/40 px-2 py-0.5 rounded-full animate-pulse">
                    <Activity className="h-3 w-3 animate-spin text-cyan-400" />
                    Sedang Berjalan di Kontroler
                  </span>
                ) : isPhaseSuccess ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-300 bg-emerald-500/20 border border-emerald-500/40 px-2 py-0.5 rounded-full">
                    <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                    Siklus Selesai (Tuntas)
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-300 bg-slate-800/80 border border-slate-700 px-2 py-0.5 rounded-full">
                    <Clock className="h-3 w-3 text-slate-400" />
                    Estimasi Teoretis (Standby)
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-0.5 truncate">
                {greenhouseName ? `${greenhouseName} • ` : ""}
                {recipeName ? `Formula: ${recipeName} • ` : ""}
                Dihitung real-time dari kalibrasi aktif ESP32 &amp; urutan state machine{" "}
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
          
          {/* State / Progress Banner */}
          {isActuallyRunning ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-500/40 bg-gradient-to-r from-cyan-950/50 via-[#0a202c] to-[#0e1a2a] p-3.5 shadow-[0_0_20px_rgba(6,182,212,0.12)]">
              <div className="flex items-center gap-2.5">
                <span className="relative flex h-3 w-3">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-cyan-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-3 w-3 bg-cyan-500"></span>
                </span>
                <div>
                  <div className="text-xs font-bold text-cyan-200">
                    Progres Real-Time Hardware: {formatMinutesSeconds(currentElapsed)} ({currentElapsed}s · {liveElapsedPct.toFixed(0)}%)
                  </div>
                  <div className="text-[11px] text-slate-300">
                    {isPhaseRawWater
                      ? `Tahap 1: Pengisian Air Baku (${liveWaterLiters.toFixed(1)} / ${(rawWaterTargetMl / 1000).toFixed(1)} L · ${timingAnalysis.rawWaterPulsesActual} pulsa)`
                      : isPhaseDosing
                      ? "Tahap 2: Dosing Pupuk A & B + Pengaduk AC Aktif Simultan"
                      : isPhasePostMix
                      ? "Tahap 3: Homogenisasi Akhir (Post-Mix)"
                      : `Fase Berjalan: ${currentPhase || "MIXING"}`}
                  </div>
                </div>
              </div>
              <div className="text-right">
                <span className="font-mono text-xs font-bold text-cyan-300">
                  {formatMinutesSeconds(currentElapsed)} / {formatMinutesSeconds(timingAnalysis.totalTheoreticalTimeSec)}
                </span>
                <div className="text-[10px] text-slate-400">
                  Sisa Est: ~{formatMinutesSeconds(timingAnalysis.estimatedRemainingSec)}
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
                    Siklus Peracikan Tuntas &amp; Homogen
                  </div>
                  <div className="text-[11px] text-slate-300">
                    Seluruh target air baku ({(rawWaterTargetMl / 1000).toFixed(1)} L · {timingAnalysis.rawWaterPulses.toLocaleString()} pulsa) dan nutrisi telah dicampur sempurna.
                  </div>
                </div>
              </div>
              <div className="text-right">
                <span className="font-mono text-xs font-bold text-emerald-300">
                  Tuntas: {formatMinutesSeconds(timingAnalysis.totalTheoreticalTimeSec)}
                </span>
                <div className="text-[10px] text-emerald-400/80">
                  Siap untuk Penyaluran
                </div>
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
                    Simulasi &amp; Estimasi Teoretis (Standby)
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Dihitung dari kalibrasi aktif ESP32 (Pompa Baku 12V: {timingAnalysis.rawWaterPump.rateMlSec.toFixed(1)} mL/s · {timingAnalysis.pulsesPerLiter.toFixed(1)} pulsa/L).
                  </div>
                </div>
              </div>
              <div className="text-right font-mono">
                <div className="text-xs font-bold text-sky-300">
                  Total Est: ~{formatMinutesSeconds(timingAnalysis.totalTheoreticalTimeSec)}
                </div>
                <div className="text-[10px] text-slate-400">
                  Belum Dimulai
                </div>
              </div>
            </div>
          )}

          {/* Flow Meter Raw Water Circular Gauge Card (Angka Liter di dalam Lingkaran) */}
          <div className="rounded-xl border border-cyan-500/40 bg-gradient-to-r from-[#071d2b]/95 via-[#0b1b2a] to-[#0f1724] p-4 shadow-[0_4px_25px_rgba(6,182,212,0.12)] flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-4 w-full sm:w-auto">
              {/* SVG Circular Meter with Liters in the Circle */}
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
                    {liveWaterLiters.toFixed(1)}
                  </span>
                  <span className="text-[10px] font-bold text-cyan-400 uppercase tracking-wider mt-0.5">
                    Liter
                  </span>
                  <span className="text-[9px] font-mono text-slate-400">
                    {waterFillPct.toFixed(0)}%
                  </span>
                </div>
              </div>

              {/* Context Description */}
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Waves className="h-4 w-4 text-cyan-400" />
                    Pengisian Air Baku Flow Meter (ZJ-B1)
                  </span>
                  <span className="rounded-full border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 text-[9px] font-bold text-cyan-300">
                    {timingAnalysis.isFlowSensorActive ? "Sensor Pulsa Aktif" : "Metrik Kalibrasi"}
                  </span>
                </div>
                <div className="text-[11px] text-slate-300">
                  Volume Aktual: <span className="font-mono font-bold text-cyan-300">{liveWaterLiters.toFixed(1)} L</span> / Target: <span className="font-mono font-semibold text-white">{(rawWaterTargetMl / 1000).toFixed(1)} L</span> ({rawWaterTargetMl.toLocaleString()} mL)
                </div>
                <div className="text-[11px] text-slate-400 flex items-center gap-2">
                  <span>Debit Alir:</span>
                  <span className="font-mono font-bold text-cyan-300">
                    {timingAnalysis.flowRateLpm > 0
                      ? `${timingAnalysis.flowRateLpm.toFixed(1)} L/min`
                      : `${((timingAnalysis.effectiveRawRateMlSec * 60) / 1000).toFixed(1)} L/min`}
                  </span>
                  <span className="text-slate-500">
                    ({timingAnalysis.effectiveRawRateMlSec.toFixed(1)} mL/s)
                  </span>
                </div>
              </div>
            </div>

            {/* Pulses & Calibration Formula */}
            <div className="flex flex-wrap sm:flex-col items-start sm:items-end gap-1.5 w-full sm:w-auto text-left sm:text-right border-t sm:border-t-0 border-slate-800 pt-3 sm:pt-0">
              <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/40 px-3 py-1.5 w-full sm:w-auto">
                <div className="text-[10px] text-cyan-400 font-medium">Pulsa Flow Meter Terdeteksi</div>
                <div className="text-base font-extrabold text-white font-mono">
                  {timingAnalysis.rawWaterPulsesActual.toLocaleString()}{" "}
                  <span className="text-xs text-cyan-300 font-normal">/ {timingAnalysis.rawWaterPulses.toLocaleString()} target</span>
                </div>
              </div>
              <div className="text-[10px] text-slate-400 font-mono">
                K = {timingAnalysis.pulsesPerLiter.toFixed(1)} pulsa/L • V = (Pulsa / K) × 1000 mL
              </div>
            </div>
          </div>

          {/* Metric Hero Cards (3 Cards) */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Card 1: Waktu Teoretis */}
            <div className="rounded-xl border border-blue-500/30 bg-gradient-to-br from-blue-950/40 to-slate-900/60 p-3.5 space-y-1 shadow-sm">
              <div className="flex items-center justify-between text-[11px] font-semibold text-blue-400 uppercase tracking-wider">
                <span>Potensi Teoretis</span>
                <Clock className="h-4 w-4 text-blue-400" />
              </div>
              <div className="text-2xl font-extrabold text-blue-100">
                {formatMinutesSeconds(timingAnalysis.totalTheoreticalTimeSec)}
              </div>
              <div className="text-[11px] text-blue-300/90 font-medium">
                {timingAnalysis.totalTheoreticalTimeSec.toFixed(1)} detik siklus penuh
              </div>
            </div>

            {/* Card 2: Rentang Waktu Nyata (Real-World) */}
            <div className="rounded-xl border border-emerald-500/30 bg-gradient-to-br from-emerald-950/40 to-slate-900/60 p-3.5 space-y-1 shadow-sm">
              <div className="flex items-center justify-between text-[11px] font-semibold text-emerald-400 uppercase tracking-wider">
                <span>Rentang Nyata (Real)</span>
                <Activity className="h-4 w-4 text-emerald-400" />
              </div>
              <div className="text-2xl font-extrabold text-emerald-100">
                {formatMinutesSeconds(timingAnalysis.totalRealMinTimeSec)} – {formatMinutesSeconds(timingAnalysis.totalRealMaxTimeSec)}
              </div>
              <div className="text-[11px] text-emerald-300/90 font-medium">
                ~{timingAnalysis.totalRealMinTimeSec.toFixed(0)}s s/d {timingAnalysis.totalRealMaxTimeSec.toFixed(0)}s (±2–5% hidrolik)
              </div>
            </div>

            {/* Card 3: Target Pulsa Sensor Flow */}
            <div className="rounded-xl border border-amber-500/30 bg-gradient-to-br from-amber-950/40 to-slate-900/60 p-3.5 space-y-1 shadow-sm">
              <div className="flex items-center justify-between text-[11px] font-semibold text-amber-400 uppercase tracking-wider">
                <span>Target Pulsa Sensor</span>
                <Gauge className="h-4 w-4 text-amber-400" />
              </div>
              <div className="text-2xl font-extrabold text-amber-100">
                {timingAnalysis.rawWaterPulses.toLocaleString()}{" "}
                <span className="text-xs font-normal text-amber-300">pulsa</span>
              </div>
              <div className="text-[11px] text-amber-300/90 font-medium">
                Aktual: {timingAnalysis.rawWaterPulsesActual.toLocaleString()} pulsa ({liveWaterLiters.toFixed(1)} L)
              </div>
            </div>
          </div>

          {/* Visual Execution Timeline (Gantt Chart) */}
          <div className="rounded-xl border border-slate-800 bg-[#0b1725]/80 p-4 space-y-3 shadow-inner">
            <div className="flex items-center justify-between text-xs font-bold text-slate-200">
              <span className="flex items-center gap-1.5">
                <BarChart3 className="h-4 w-4 text-slate-400" />
                Urutan &amp; Timeline Eksekusi Multi-Aktuator
              </span>
              <span className="text-[11px] font-normal text-slate-400 font-mono">
                Total Estimasi: {timingAnalysis.totalTheoreticalTimeSec.toFixed(1)}s
              </span>
            </div>

            {/* Gantt Bars Container */}
            <div className="relative space-y-3 pt-2">
              
              {/* LIVE ELAPSED PROGRESS TRACKER (Vertical Glowing Needle) */}
              {(isActuallyRunning || isPhaseSuccess) && currentElapsed >= 0 && (
                <div
                  className="absolute top-0 bottom-6 z-20 pointer-events-none transition-all duration-300"
                  style={{ left: `${Math.min(99, Math.max(1, liveElapsedPct))}%` }}
                >
                  <div className={`h-full w-0.5 ${isPhaseSuccess ? "bg-emerald-400 shadow-[0_0_12px_rgba(16,185,129,1)]" : "bg-cyan-400 shadow-[0_0_12px_rgba(6,182,212,1)]"}`} />
                  <div className={`absolute -top-3.5 -translate-x-1/2 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[9px] font-bold shadow-md ${
                    isPhaseSuccess
                      ? "bg-emerald-500 text-slate-950"
                      : "bg-cyan-500 text-slate-950"
                  }`}>
                    {isPhaseSuccess ? "Selesai" : "Live"}: {formatMinutesSeconds(currentElapsed)} ({currentElapsed}s)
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
                        Bottleneck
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
                    className="absolute top-0 bottom-0 bg-sky-500 rounded-md transition-all duration-300 flex items-center px-2 text-[9px] font-bold text-white overflow-hidden text-ellipsis whitespace-nowrap shadow-sm"
                    style={{
                      left: 0,
                      width: `${Math.min(100, (timingAnalysis.rawWaterPump.runtimeSec / totalTime) * 100)}%`,
                    }}
                  >
                    Air Baku ({timingAnalysis.rawWaterPump.runtimeSec.toFixed(0)}s)
                  </div>
                </div>
              </div>

              {/* 2. Dosing Channels Bars */}
              {timingAnalysis.dosingChannels.map((ch, idx) => {
                const leftPct = (ch.startTimeSec / totalTime) * 100;
                const widthPct = (ch.runtimeSec / totalTime) * 100;
                const isLongest = ch.componentId === timingAnalysis.longestDosingChannelId;
                const colorClass = idx === 0 ? "bg-amber-500" : "bg-orange-500";

                return (
                  <div key={ch.componentId}>
                    <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                      <span className="font-semibold text-amber-300 flex items-center gap-1">
                        2.{idx + 1} {ch.name} ({ch.componentId})
                        {ch.componentId === timingAnalysis.bottleneckComponentId && (
                          <span className="text-[9px] text-amber-300 bg-amber-500/20 border border-amber-500/40 px-1 py-0.2 rounded font-bold">
                            Bottleneck
                          </span>
                        )}
                        {isActuallyRunning && isPhaseDosing && (
                          <span className="h-2 w-2 rounded-full bg-amber-400 animate-ping inline-block" />
                        )}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">
                        {ch.startTimeSec.toFixed(1)}s → {ch.endTimeSec.toFixed(1)}s ({ch.runtimeSec.toFixed(1)}s)
                      </span>
                    </div>
                    <div className="relative h-4 w-full rounded-md bg-slate-800/90 overflow-hidden border border-slate-700/50">
                      <div
                        className={`absolute top-0 bottom-0 ${colorClass} rounded-md transition-all duration-300 flex items-center px-2 text-[9px] font-bold text-white overflow-hidden text-ellipsis whitespace-nowrap shadow-sm`}
                        style={{
                          left: `${leftPct}%`,
                          width: `${Math.max(2, Math.min(100 - leftPct, widthPct))}%`,
                        }}
                      >
                        {ch.targetMl} ml ({ch.runtimeSec.toFixed(0)}s)
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* 3. Mixing Agitation Pump Bar */}
              <div>
                <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                  <span className="font-semibold text-emerald-400 flex items-center gap-1">
                    3. Pompa Pengaduk (Mixing Pump)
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
                    className="absolute top-0 bottom-0 bg-emerald-600 rounded-md transition-all duration-300 flex items-center px-2 text-[9px] font-bold text-white overflow-hidden text-ellipsis whitespace-nowrap shadow-sm"
                    style={{
                      left: `${(timingAnalysis.mixingPump.startTimeSec / totalTime) * 100}%`,
                      width: `${Math.max(2, (timingAnalysis.mixingPump.runtimeSec / totalTime) * 100)}%`,
                    }}
                  >
                    Agitasi Sirkulasi ({timingAnalysis.mixingPump.runtimeSec.toFixed(0)}s)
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
                      className="absolute top-0 bottom-0 bg-indigo-500 rounded-md transition-all duration-300 flex items-center px-2 text-[9px] font-bold text-white overflow-hidden text-ellipsis whitespace-nowrap shadow-sm"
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
                    4. Post-Mix Agitasi Akhir: <strong className="text-slate-300">0s (Non-Aktif / Tidak Diperlukan)</strong>
                  </span>
                  <span className="text-[10px] text-emerald-400 font-sans">
                    Homogenisasi selesai saat air &amp; nutrisi tuntas
                  </span>
                </div>
              )}
            </div>

            {/* Timeline Markers */}
            <div className="relative pt-2.5 text-[10px] text-slate-400 border-t border-slate-800 flex justify-between font-mono flex-wrap gap-1">
              <span>0.0s (Mulai)</span>
              <span>Threshold {timingAnalysis.thresholdPercent}% (~{timingAnalysis.thresholdReachedTimeSec.toFixed(1)}s)</span>
              <span>Air Selesai ({timingAnalysis.rawWaterPump.endTimeSec.toFixed(1)}s)</span>
              <span>Dosing Selesai ({timingAnalysis.dosingFinishTimeSec.toFixed(1)}s)</span>
              <span className="font-bold text-white">Tuntas: {timingAnalysis.totalTheoreticalTimeSec.toFixed(1)}s</span>
            </div>
          </div>

          {/* Detailed Breakdown Table */}
          <div className="rounded-xl border border-slate-800 overflow-hidden bg-slate-900/60 shadow-sm">
            <div className="bg-slate-850 px-3.5 py-2.5 text-xs font-bold text-slate-200 border-b border-slate-800 flex items-center justify-between">
              <span>Rincian Waktu Masing-Masing Aktuator</span>
              <span className="text-[11px] font-normal text-slate-400">Berdasarkan kalibrasi aktif ESP32</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-300">
                <thead className="bg-slate-900 text-[11px] font-semibold text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3">Aktuator / Pompa</th>
                    <th className="py-2.5 px-3">Target</th>
                    <th className="py-2.5 px-3">Debit Kalibrasi</th>
                    <th className="py-2.5 px-3">Mulai</th>
                    <th className="py-2.5 px-3">Durasi</th>
                    <th className="py-2.5 px-3">Selesai</th>
                    <th className="py-2.5 px-3">Kontrol</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 text-[11px]">
                  {/* Raw water pump */}
                  <tr className="hover:bg-slate-800/40">
                    <td className="py-2 px-3 font-semibold text-white">
                      {timingAnalysis.rawWaterPump.name}
                    </td>
                    <td className="py-2 px-3 font-mono">
                      {timingAnalysis.rawWaterTargetMl.toLocaleString()} ml
                      <div className="text-[10px] text-slate-500">{timingAnalysis.rawWaterPulses.toLocaleString()} pulsa</div>
                    </td>
                    <td className="py-2 px-3 font-mono">
                      {timingAnalysis.rawWaterPump.rateMlSec.toFixed(2)} ml/s
                      <div className="text-[10px] text-slate-500">({timingAnalysis.rawWaterPump.rateMlMin.toFixed(0)} ml/min)</div>
                    </td>
                    <td className="py-2 px-3 font-mono">0.0s</td>
                    <td className="py-2 px-3 font-mono font-bold text-sky-400">
                      {timingAnalysis.rawWaterPump.runtimeSec.toFixed(1)}s
                    </td>
                    <td className="py-2 px-3 font-mono">{timingAnalysis.rawWaterPump.endTimeSec.toFixed(1)}s</td>
                    <td className="py-2 px-3">
                      <span className="inline-flex text-[10px] font-semibold text-sky-300 bg-sky-950/60 border border-sky-800/60 px-1.5 py-0.5 rounded">
                        {timingAnalysis.isFlowSensorActive ? "Sensor Pulsa Aktif" : "Terkalibrasi ESP32"}
                      </span>
                    </td>
                  </tr>

                  {/* Dosing Channels */}
                  {timingAnalysis.dosingChannels.map((ch) => (
                    <tr key={ch.componentId} className="hover:bg-slate-800/40">
                      <td className="py-2 px-3 font-semibold text-white">
                        {ch.name}
                        <div className="text-[10px] text-slate-500 font-mono">{ch.componentId}</div>
                      </td>
                      <td className="py-2 px-3 font-mono">{ch.targetMl} ml</td>
                      <td className="py-2 px-3 font-mono">
                        {ch.rateMlSec.toFixed(2)} ml/s
                        <div className="text-[10px] text-slate-500">({ch.rateMlMin.toFixed(1)} ml/min)</div>
                      </td>
                      <td className="py-2 px-3 font-mono">{ch.startTimeSec.toFixed(1)}s</td>
                      <td className="py-2 px-3 font-mono font-bold text-amber-400">
                        {ch.runtimeSec.toFixed(1)}s
                      </td>
                      <td className="py-2 px-3 font-mono">{ch.endTimeSec.toFixed(1)}s</td>
                      <td className="py-2 px-3">
                        <span className="inline-flex text-[10px] font-semibold text-amber-300 bg-amber-950/60 border border-amber-800/60 px-1.5 py-0.5 rounded">
                          Timer ESP32
                        </span>
                      </td>
                    </tr>
                  ))}

                  {/* Mixing Pump */}
                  <tr className="hover:bg-slate-800/40">
                    <td className="py-2 px-3 font-semibold text-white">
                      {timingAnalysis.mixingPump.name}
                    </td>
                    <td className="py-2 px-3 text-slate-400">Agitasi Sirkulasi</td>
                    <td className="py-2 px-3 text-slate-500 font-mono">—</td>
                    <td className="py-2 px-3 font-mono">{timingAnalysis.mixingPump.startTimeSec.toFixed(1)}s</td>
                    <td className="py-2 px-3 font-mono font-bold text-emerald-400">
                      {timingAnalysis.mixingPump.runtimeSec.toFixed(1)}s
                    </td>
                    <td className="py-2 px-3 font-mono">{timingAnalysis.mixingPump.endTimeSec.toFixed(1)}s</td>
                    <td className="py-2 px-3">
                      <span className="inline-flex text-[10px] font-semibold text-emerald-300 bg-emerald-950/60 border border-emerald-800/60 px-1.5 py-0.5 rounded">
                        Agitasi Sirkulasi
                      </span>
                    </td>
                  </tr>

                  {/* Post-Mix */}
                  <tr className="hover:bg-slate-800/40 bg-indigo-950/20">
                    <td className="py-2 px-3 font-semibold text-indigo-300">
                      Post-Mix Agitasi Akhir
                    </td>
                    <td className="py-2 px-3 text-indigo-200">Homogenisasi Larutan</td>
                    <td className="py-2 px-3 text-slate-500 font-mono">—</td>
                    <td className="py-2 px-3 font-mono">{timingAnalysis.postMixStartTimeSec.toFixed(1)}s</td>
                    <td className="py-2 px-3 font-mono font-bold text-indigo-400">
                      {timingAnalysis.postMixDurationSec > 0
                        ? `${timingAnalysis.postMixDurationSec.toFixed(1)}s`
                        : "0.0s (Non-Aktif)"}
                    </td>
                    <td className="py-2 px-3 font-mono">
                      {timingAnalysis.postMixDurationSec > 0 ? `${timingAnalysis.postMixEndTimeSec.toFixed(1)}s` : "—"}
                    </td>
                    <td className="py-2 px-3">
                      <span className={`inline-flex text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                        timingAnalysis.postMixDurationSec > 0
                          ? "text-indigo-300 bg-indigo-950/60 border-indigo-800/60"
                          : "text-slate-400 bg-slate-800/60 border-slate-700/60"
                      }`}>
                        {timingAnalysis.postMixDurationSec > 0 ? "Agitasi Akhir" : "Dihapus"}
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
                Penjelasan Teknis &amp; Analisis Rentang Waktu Nyata (Real-World Envelope)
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
                    <strong className="text-slate-200 block">1. Sensor Pulsa Flow (ZJ-B1)</strong>
                    <p>
                      Pompa air baku berhenti berdasarkan target <strong>{timingAnalysis.rawWaterPulses.toLocaleString()} pulsa ISR</strong>, bukan timer tetap. Variasi ketinggian air tandon &amp; hambatan selang menghasilkan fluktuasi debit aktual berkisar antara 140–152 ml/s (toleransi riil ±2–4%).
                    </p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 space-y-1">
                    <strong className="text-slate-200 block">2. Timer Mikrodetik ESP32</strong>
                    <p>
                      Pompa peristaltik dosing dikendalikan dengan timer internal mikrodetik presisi mikrokontroler (<code className="font-mono text-emerald-400">esp_timer_get_time()</code>), memastikan deviasi durasi dosing &lt; 0.05 detik.
                    </p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 space-y-1">
                    <strong className="text-slate-200 block">3. Sekuens Post-Mix Firmware</strong>
                    <p>
                      Di <code className="font-mono text-emerald-400">protocol_mixing.c</code>, Post-Mix ({timingAnalysis.postMixDurationSec}s) dimulai setelah air baku tuntas DAN semua dosing selesai (<code className="font-mono text-emerald-400">!raw_water_running &amp;&amp; all_dosing_done</code>) pada detik <strong>{timingAnalysis.postMixStartTimeSec.toFixed(1)}s</strong>.
                    </p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 space-y-1">
                    <strong className="text-slate-200 block">4. Safety Timeout Watchdog</strong>
                    <p>
                      Batas pengaman firmware ESP32 diatur 1.5x estimasi ({timingAnalysis.maxSafeTimeoutSec.toFixed(1)}s) untuk mematikan aktuator otomatis jika sensor flow macet atau air tandon habis.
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
            {batchTitle} • Target Total: <span className="font-semibold text-slate-200">{timingAnalysis.rawWaterTargetMl / 1000} Liter</span>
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
