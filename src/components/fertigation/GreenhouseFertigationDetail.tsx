"use client";

import React, { useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Beaker,
  CheckCircle2,
  Clock,
  Droplets,
  FlaskConical,
  Layers,
  PauseCircle,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  StopCircle,
  Timer,
  Waves,
  Zap,
} from "lucide-react";
import type { Greenhouse } from "@/lib/types";
import type { DosingQueueJob } from "./DosingQueueSection";
import type { GreenhouseTankInfo } from "./GreenhouseMixingTanks";
import { ClearReadyButton } from "./ClearReadyButton";
import { formatGreenhouseName } from "@/lib/format";

export interface GreenhouseFertigationDetailProps {
  gh: Greenhouse;
  status:
    | "READY"
    | "MIXING"
    | "DISTRIBUTING"
    | "QUEUED"
    | "WAITING_SCHEDULE"
    | "STANDBY"
    | "COMPLETED"
    | "ERROR";
  statusLabel: string;
  statusTone: "emerald" | "cyan" | "purple" | "amber" | "slate" | "rose";
  statusDesc: string;
  currentOperationText: string;
  nextScheduleTime: string | null;
  nextRecipeName: string | null;
  targetWaterL: number | null;
  cyclesCompletedToday: number;
  totalCyclesToday: number;
  cyclesFailedToday?: number;
  cyclesPendingToday?: number;
  totalDeliveredLitersToday?: number;
  totalTargetLitersToday?: number;
  failedLitersToday?: number;
  failedReasons?: string[];
  mixingTank: GreenhouseTankInfo;
  activeJob?: DosingQueueJob | null;
  queuedJobs?: DosingQueueJob[];
  onOpenCreate?: () => void;
  onPreMix?: () => void;
  onDeliver?: () => void;
  onAbort?: () => void;
  onPauseActive?: () => void;
  onResumeActive?: () => void;
  isPaused?: boolean;
  onClearReady?: () => void | Promise<void>;
  onOpenCycleAnalysis?: () => void;
  isActionLoading?: boolean;
  className?: string;
}

export function GreenhouseFertigationDetail({
  gh,
  status,
  statusLabel,
  statusTone,
  statusDesc,
  currentOperationText,
  nextScheduleTime,
  nextRecipeName,
  targetWaterL,
  cyclesCompletedToday,
  totalCyclesToday,
  cyclesFailedToday = 0,
  cyclesPendingToday = 0,
  totalDeliveredLitersToday,
  totalTargetLitersToday,
  failedLitersToday,
  failedReasons = [],
  mixingTank,
  activeJob,
  queuedJobs = [],
  onOpenCreate,
  onPreMix,
  onDeliver,
  onAbort,
  onPauseActive,
  onResumeActive,
  isPaused = false,
  onClearReady,
  onOpenCycleAnalysis,
  isActionLoading = false,
  className = "",
}: GreenhouseFertigationDetailProps) {
  const [showPauseConfirm, setShowPauseConfirm] = useState(false);
  const [showAbortConfirm, setShowAbortConfirm] = useState(false);
  const displayName = formatGreenhouseName(gh);
  const ghCode = displayName;

  const isTankReady = mixingTank.mixingTankState === "READY_TO_FERTIGATE" || status === "READY";
  const isTankFillingOrMixing =
    mixingTank.mixingTankState === "FILLING" || status === "MIXING" || Boolean(activeJob);
  const canTriggerPreMix =
    Boolean(onPreMix) &&
    !activeJob &&
    !isTankFillingOrMixing &&
    (mixingTank.canPreMixNow || mixingTank.mixingTankState === "EMPTY" || status === "STANDBY" || status === "WAITING_SCHEDULE");

  const activeStep = activeJob?.steps?.find((s) => s.status === "RUNNING");
  const dailyProgressPct = totalCyclesToday > 0 ? Math.round((cyclesCompletedToday / totalCyclesToday) * 100) : 0;
  const failedCount = cyclesFailedToday;
  const effectiveCycleWater = typeof targetWaterL === "number" && targetWaterL > 0 ? targetWaterL : 0;
  const deliveredLiters =
    typeof totalDeliveredLitersToday === "number"
      ? totalDeliveredLitersToday
      : cyclesCompletedToday * effectiveCycleWater;
  const targetLiters =
    typeof totalTargetLitersToday === "number"
      ? totalTargetLitersToday
      : totalCyclesToday * effectiveCycleWater;
  const failedLiters =
    typeof failedLitersToday === "number"
      ? failedLitersToday
      : failedCount * effectiveCycleWater;
  const failedReasonsText = failedReasons.length > 0 ? failedReasons.join(", ") : "";

  return (
    <div
      className={`relative overflow-hidden rounded-[2.25rem] border border-white/10 bg-gradient-to-b from-slate-900/90 via-[#071322] to-[#040810] p-1.5 sm:p-2 shadow-[0_30px_90px_rgba(0,0,0,0.65)] ring-1 ring-white/5 ${className}`}
    >
      {/* Background Ambient Glowing Orbs */}
      <div className="pointer-events-none absolute -left-20 -top-20 h-64 w-64 rounded-full bg-cyan-500/10 blur-[80px]" />
      <div className="pointer-events-none absolute -right-20 -bottom-20 h-64 w-64 rounded-full bg-emerald-500/10 blur-[80px]" />

      {/* Inner Core Container (Double-Bezel Architecture) */}
      <div className="relative rounded-[calc(2.25rem-0.5rem)] bg-[#071424]/90 p-3.5 sm:p-6 backdrop-blur-2xl border border-white/[0.08] shadow-[inset_0_1px_1px_rgba(255,255,255,0.12)] space-y-6">
        
        {/* ---------------- 1. Top Executive Control Deck ---------------- */}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.08] pb-5">
          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              {/* Microscopic Eyebrow Badge */}
              <span className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[10px] font-semibold tracking-[0.2em] uppercase text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 shadow-sm">
                <Sparkles className="h-2.5 w-2.5 text-emerald-400" />
                Operasi Fertigasi &amp; Nutrisi
              </span>

              {/* Dynamic Live Status Badge */}
              {isPaused ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1 text-xs font-bold text-amber-300 animate-pulse shadow-sm">
                  <PauseCircle className="h-3.5 w-3.5" />
                  DOSING TERJEDA (SAFE HOLD)
                </span>
              ) : (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold shadow-sm ${
                    statusTone === "emerald"
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                      : statusTone === "cyan"
                      ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-300"
                      : statusTone === "purple"
                      ? "border-purple-500/40 bg-purple-500/15 text-purple-300"
                      : statusTone === "amber"
                      ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                      : statusTone === "rose"
                      ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                      : "border-slate-700 bg-slate-800 text-slate-300"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      statusTone === "emerald"
                        ? "bg-emerald-400"
                        : statusTone === "cyan"
                        ? "bg-cyan-400 animate-ping"
                        : statusTone === "purple"
                        ? "bg-purple-400 animate-ping"
                        : statusTone === "amber"
                        ? "bg-amber-400"
                        : statusTone === "rose"
                        ? "bg-rose-400"
                        : "bg-slate-500"
                    }`}
                  />
                  {statusLabel}
                </span>
              )}
            </div>

            <div className="flex items-center gap-3">
              <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white">
                Operasi Fertigasi &amp; Nutrisi {ghCode}
              </h2>
            </div>

            <p className="text-xs text-slate-400 flex items-center gap-2">
              <span>Status Operasional:</span>
              <span className="font-semibold text-slate-200">{currentOperationText}</span>
              {mixingTank.recipeName && (
                <>
                  <span className="text-slate-600">•</span>
                  <span className="text-cyan-300 font-medium">Formula: {mixingTank.recipeName}</span>
                </>
              )}
            </p>
          </div>

          {/* Action Island (Button-in-Button Architecture) */}
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            {/* 1. Pre-Mix Trigger (Racik Nutrisi Sekarang) */}
            {canTriggerPreMix && (
              <button
                type="button"
                onClick={onPreMix}
                disabled={isActionLoading}
                className="group inline-flex items-center gap-2 rounded-full border border-cyan-400/50 bg-gradient-to-r from-cyan-600 via-teal-600 to-emerald-600 pl-4 pr-2 py-1.5 text-xs font-bold text-white shadow-lg shadow-cyan-950/60 transition-all duration-300 hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
                title="Mulai proses peracikan air dan dosing nutrisi ke tangki mixing sekarang"
              >
                <span>Racik Nutrisi Sekarang</span>
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/20 text-white transition-transform duration-300 group-hover:scale-110">
                  <Beaker className="h-3 w-3" />
                </span>
              </button>
            )}

            {/* 2. Deliver Trigger (Siram ke Tanaman Sekarang) */}
            {mixingTank.canDeliverNow && onDeliver && (
              <button
                type="button"
                onClick={onDeliver}
                disabled={isActionLoading}
                className="group inline-flex items-center gap-2 rounded-full border border-emerald-400/50 bg-gradient-to-r from-emerald-600 to-teal-600 pl-4 pr-2 py-1.5 text-xs font-bold text-white shadow-lg shadow-emerald-950/60 transition-all duration-300 hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
                title="Mulai pompa distribusi fertigasi ke tanaman di greenhouse ini"
              >
                <span>Siram ke Tanaman Sekarang</span>
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/20 text-white transition-transform duration-300 group-hover:scale-110">
                  <Droplets className="h-3 w-3" />
                </span>
              </button>
            )}

            {/* 2b. Manual Water Transfer Trigger (Nyalakan Pompa Fertigasi Manual) */}
            {!mixingTank.canDeliverNow && status !== "DISTRIBUTING" && status !== "MIXING" && onDeliver && (
              <button
                type="button"
                onClick={onDeliver}
                disabled={isActionLoading}
                className="group inline-flex items-center gap-2 rounded-full border border-teal-400/50 bg-gradient-to-r from-teal-600 via-emerald-600 to-cyan-700 pl-4 pr-2 py-1.5 text-xs font-bold text-white shadow-lg shadow-teal-950/60 transition-all duration-300 hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
                title="Nyalakan pompa fertigasi manual (Water Transfer). Berhenti otomatis saat sensor pelampung bawah tong mixing mendeteksi air habis."
              >
                <span>Nyalakan Pompa Fertigasi (Transfer Air)</span>
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/20 text-white transition-transform duration-300 group-hover:scale-110">
                  <Waves className="h-3 w-3" />
                </span>
              </button>
            )}

            {/* 2c. Active Distributing State & Stop Control */}
            {status === "DISTRIBUTING" && (
              <div className="inline-flex items-center gap-2">
                <div className="inline-flex items-center gap-2 rounded-full border border-purple-500/50 bg-purple-950/60 px-3.5 py-1.5 text-xs font-bold text-purple-200 animate-pulse shadow-lg shadow-purple-950/50">
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-purple-500/20 text-purple-300">
                    <Waves className="h-3.5 w-3.5 animate-spin" style={{ animationDuration: "3s" }} />
                  </span>
                  <span>Pompa Fertigasi Aktif (Transfer Air)</span>
                </div>
                {onAbort && (
                  <button
                    type="button"
                    onClick={onAbort}
                    disabled={isActionLoading}
                    className="group inline-flex items-center gap-1.5 rounded-full border border-rose-500/60 bg-gradient-to-r from-rose-600 to-red-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-md shadow-rose-950/60 transition-all hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
                    title="Hentikan pompa fertigasi / penyaluran air sekarang"
                  >
                    <StopCircle className="h-3.5 w-3.5" />
                    <span>Hentikan Penyaluran</span>
                  </button>
                )}
              </div>
            )}

            {/* 3. Pause / Resume Control (Active Job Context) */}
            {activeJob && (
              <>
                {isPaused ? (
                  onResumeActive && (
                    <button
                      type="button"
                      onClick={onResumeActive}
                      disabled={isActionLoading}
                      className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/50 bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-md shadow-emerald-950/50 transition hover:bg-emerald-500 active:scale-[0.98] disabled:opacity-50"
                      title="Lanjutkan sisa takaran peracikan dari titik jeda"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                      Lanjutkan
                    </button>
                  )
                ) : (
                  onPauseActive && (
                    <button
                      type="button"
                      onClick={() => setShowPauseConfirm(true)}
                      disabled={isActionLoading}
                      className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-300 transition hover:bg-amber-500/25 active:scale-[0.98] disabled:opacity-50"
                      title="Jeda peracikan sementara (Safe OFF seluruh pompa)"
                    >
                      <PauseCircle className="h-3.5 w-3.5" />
                      Jeda
                    </button>
                  )
                )}

                {onAbort && (
                  <button
                    type="button"
                    onClick={() => setShowAbortConfirm(true)}
                    disabled={isActionLoading}
                    className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/25 active:scale-[0.98] disabled:opacity-50"
                    title="Batalkan batch aktif ini sepenuhnya"
                  >
                    <StopCircle className="h-3.5 w-3.5" />
                    Batalkan Batch
                  </button>
                )}
              </>
            )}

            {/* 4. Manual Clear Ready (If Tank is in Ready state) */}
            {isTankReady && (mixingTank.readyOccurrenceId || mixingTank.readyBatchId) && (
              <ClearReadyButton
                occurrenceId={mixingTank.readyOccurrenceId}
                batchId={mixingTank.readyBatchId}
                ghLabel={ghCode}
                disabled={isActionLoading}
                onCleared={onClearReady}
              />
            )}

            {/* 5. Cycle Analysis Modal Trigger */}
            {onOpenCycleAnalysis && (
              <button
                type="button"
                onClick={onOpenCycleAnalysis}
                className="group inline-flex items-center gap-2 rounded-full border border-cyan-500/40 bg-cyan-950/40 pl-3.5 pr-2 py-1.5 text-xs font-semibold text-cyan-200 transition-all duration-300 hover:bg-cyan-900/50 hover:border-cyan-400/60 active:scale-[0.98] shadow-sm"
                title="Lihat Analisis Potensi & Estimasi Waktu Siklus (Hardware)"
              >
                <span>Analisis Siklus</span>
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-cyan-500/20 text-cyan-300 transition-transform duration-300 group-hover:scale-110">
                  <Timer className="h-3 w-3" />
                </span>
              </button>
            )}

            {/* 6. Tambah Jadwal Button */}
            {onOpenCreate && (
              <button
                type="button"
                onClick={onOpenCreate}
                className="group inline-flex items-center gap-2 rounded-full border border-slate-700 bg-slate-800/90 pl-3.5 pr-2 py-1.5 text-xs font-semibold text-slate-200 transition-all duration-300 hover:bg-slate-750 hover:text-white active:scale-[0.98] shadow-sm"
              >
                <span>Tambah Jadwal</span>
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/10 text-slate-300 transition-transform duration-300 group-hover:scale-110">
                  <Plus className="h-3 w-3" />
                </span>
              </button>
            )}
          </div>
        </div>

        {/* ---------------- 2. Authoritative 4-Phase Mixing & Fertigation Pipeline Strip ---------------- */}
        {mixingTank.lifecycle && mixingTank.lifecycle.phases.length === 4 ? (
          <div className="rounded-2xl border border-cyan-500/30 bg-gradient-to-r from-cyan-950/35 via-[#0a1e2d] to-teal-950/25 p-4 shadow-[0_8px_30px_rgba(6,182,212,0.1)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-2">
                {mixingTank.lifecycle.phases.some((p) => p.status === "ACTIVE") ? (
                  <Activity className="h-3.5 w-3.5 text-cyan-400 animate-spin" />
                ) : (
                  <Layers className="h-3.5 w-3.5 text-cyan-400" />
                )}
                Tahapan Mixing &amp; Fertigasi (4 Fase Otoritatif ESP32) • {mixingTank.lifecycle.overallHeadline}
              </span>
              <span className="text-xs font-bold text-white font-mono">
                Formula: {mixingTank.recipeName || nextRecipeName || "Data belum tersedia"} • Target:{" "}
                {mixingTank.targetWaterL && mixingTank.targetWaterL > 0 ? `${mixingTank.targetWaterL} L` : "Data belum tersedia"}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {mixingTank.lifecycle.phases.map((ph) => {
                const isRunning = ph.status === "ACTIVE";
                const isDone = ph.status === "COMPLETED";
                const isFailed = ph.status === "FAILED";
                const isCancelled = ph.status === "CANCELLED";
                return (
                  <div
                    key={ph.id}
                    className={`flex flex-col justify-between rounded-xl border p-3 transition-all ${
                      isRunning
                        ? "border-cyan-400/60 bg-cyan-500/15 shadow-[0_0_15px_rgba(6,182,212,0.22)] ring-1 ring-cyan-400/25"
                        : isDone
                        ? "border-emerald-500/40 bg-emerald-500/10"
                        : isFailed
                        ? "border-rose-500/45 bg-rose-500/15"
                        : isCancelled
                        ? "border-slate-600/45 bg-slate-900/65 opacity-75"
                        : "border-slate-800/80 bg-slate-900/60 opacity-75"
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-1 text-xs">
                        <span className="font-bold text-slate-100">
                          {ph.phaseNumber}. {ph.title}
                        </span>
                        {isDone ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        ) : isRunning ? (
                          <Activity className="h-3.5 w-3.5 shrink-0 text-cyan-400 animate-spin" />
                        ) : isFailed ? (
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                        ) : (
                          <Clock className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                        )}
                      </div>
                      <p className="mt-1.5 text-[11px] font-medium text-slate-200 leading-snug">
                        {ph.primaryMetric}
                      </p>
                      {ph.secondaryDetail && (
                        <p className={`mt-1 text-[10px] leading-snug ${isFailed ? "text-rose-300" : "text-slate-400"}`}>
                          {ph.secondaryDetail}
                        </p>
                      )}
                    </div>
                    <div className="mt-2.5 border-t border-white/[0.06] pt-1.5 flex items-center justify-between text-[10px]">
                      <span
                        className={`font-bold ${
                          isRunning
                            ? "text-cyan-300"
                            : isDone
                            ? "text-emerald-300"
                            : isFailed
                            ? "text-rose-300"
                            : isCancelled
                            ? "text-slate-400"
                            : "text-slate-500"
                        }`}
                      >
                        {ph.statusLabel}
                      </span>
                      {typeof ph.progressPct === "number" && isRunning && ph.progressPct > 0 && (
                        <span className="font-mono text-cyan-200">{Math.round(ph.progressPct)}%</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : activeJob ? (
          <div className="rounded-2xl border border-cyan-500/30 bg-gradient-to-r from-cyan-950/40 via-[#0a1e2d] to-teal-950/30 p-4 shadow-[0_8px_30px_rgba(6,182,212,0.1)] space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-2">
                <Activity className="h-3.5 w-3.5 text-cyan-400 animate-spin" />
                Tahapan Peracikan Nyata Sedang Berlangsung di ESP32
              </span>
              <span className="text-xs font-bold text-white font-mono">
                Formula: {activeJob.recipeName} • Target: {activeJob.targetWaterL > 0 ? `${activeJob.targetWaterL} L` : "Data belum tersedia"}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {activeJob.steps.map((st) => {
                const isRunning = st.status === "RUNNING";
                const isDone = st.status === "COMPLETED";
                const isFailed = st.status === "FAILED";
                return (
                  <div
                    key={st.stepNumber}
                    className={`rounded-xl border p-2.5 transition-all ${
                      isRunning
                        ? "border-cyan-400/60 bg-cyan-500/15 shadow-[0_0_15px_rgba(6,182,212,0.25)]"
                        : isDone
                        ? "border-emerald-500/40 bg-emerald-500/10"
                        : isFailed
                        ? "border-rose-500/45 bg-rose-500/15"
                        : "border-slate-800/80 bg-slate-900/60 opacity-60"
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-slate-200">
                        {st.stepNumber}. {st.name}
                      </span>
                      {isDone ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      ) : isRunning ? (
                        <Activity className="h-3.5 w-3.5 text-cyan-400 animate-spin" />
                      ) : isFailed ? (
                        <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
                      ) : (
                        <Clock className="h-3.5 w-3.5 text-slate-500" />
                      )}
                    </div>
                    <p className="mt-1 text-[11px] text-slate-400">{st.description}</p>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* ---------------- 3. Asymmetrical Bento Dashboard (3 Main Operational Pillars) ---------------- */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          
          {/* Bento Card 1: Physical Tank Reactor (Tangki Pencampur GH) */}
          <div className="rounded-2xl border border-white/[0.08] bg-gradient-to-b from-[#0c2333]/90 via-[#081824] to-[#05101a] p-5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)] flex flex-col justify-between space-y-4">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <span className="flex items-center gap-1.5 text-cyan-300">
                  <Beaker className="h-3.5 w-3.5 text-cyan-400" />
                  {mixingTank.tankName}
                </span>
                <div className="flex items-center gap-2">
                  {mixingTank.isDry || mixingTank.floatLowerOk === false ? (
                    <span
                      title="Lower Float Switch: Pelampung bawah kering (dasar tangki kosong/titik nol)"
                      className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-300 flex items-center gap-1 cursor-default normal-case"
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                      Pelampung: Kering
                    </span>
                  ) : (
                    <span
                      title="Lower Float Switch: Pelampung bawah terendam aman"
                      className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300 flex items-center gap-1 cursor-default normal-case"
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      Pelampung: Aman
                    </span>
                  )}
                  <span className="text-[10px] font-mono text-slate-400">
                    Kapasitas: {mixingTank.capacityL} L
                  </span>
                </div>
              </div>

              {/* Volume Display & Circular Flow Gauge */}
              <div className="mt-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 sm:gap-4">
                <div className="flex items-center gap-3.5">
                  {/* SVG Circular Meter */}
                  <div className="relative flex shrink-0 items-center justify-center" style={{ width: 72, height: 72 }}>
                    <svg width={72} height={72} className="-rotate-90">
                      <circle cx={36} cy={36} r={30} fill="none" stroke="#1e293b" strokeWidth={6} />
                      <circle
                        cx={36}
                        cy={36}
                        r={30}
                        fill="none"
                        stroke={
                          isTankReady
                            ? "#10b981"
                            : isTankFillingOrMixing
                            ? "#06b6d4"
                            : "#3b82f6"
                        }
                        strokeWidth={6}
                        strokeDasharray={`${(Math.min(100, Math.max(0, mixingTank.levelPct)) / 100) * (2 * Math.PI * 30)} ${2 * Math.PI * 30}`}
                        strokeLinecap="round"
                        className="transition-all duration-700"
                      />
                    </svg>
                    <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                      <span className="text-base font-black text-white font-mono leading-none">
                        {typeof mixingTank.measuredVolumeL === "number"
                          ? mixingTank.measuredVolumeL.toFixed(1)
                          : (mixingTank.targetWaterL ? ((Math.min(100, Math.max(0, mixingTank.levelPct)) / 100) * mixingTank.targetWaterL).toFixed(1) : "0.0")}
                      </span>
                      <span className="text-[9px] font-bold text-cyan-400 uppercase tracking-wider mt-0.5">
                        Liter
                      </span>
                    </div>
                  </div>

                  <div>
                    <div className="text-2xl font-extrabold text-white font-mono tracking-tight">
                      {mixingTank.volumeDisplayValue}
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {isTankReady
                        ? "Larutan Siap Didistribusikan"
                        : isTankFillingOrMixing
                        ? "Sedang Proses Peracikan (Sensor Pulsa ZJ-B1)"
                        : "Volume Terukur Sensor"}
                    </div>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <span
                    className={`text-lg font-bold font-mono px-2.5 py-0.5 rounded-lg border ${
                      isTankReady
                        ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-300"
                        : isTankFillingOrMixing
                        ? "border-cyan-500/40 bg-cyan-500/20 text-cyan-300 animate-pulse"
                        : "border-slate-700 bg-slate-800/80 text-slate-300"
                    }`}
                  >
                    {Math.round(mixingTank.levelPct)}%
                  </span>
                </div>
              </div>

              {/* Physical Fluid Depth Gauge */}
              <div className="mt-4 h-3 w-full overflow-hidden rounded-full bg-slate-900/90 border border-slate-700/60 p-0.5">
                <div
                  className={`h-full rounded-full transition-all duration-700 ease-[cubic-bezier(0.32,0.72,0,1)] ${
                    isTankReady
                      ? "bg-gradient-to-r from-emerald-500 to-teal-400 shadow-[0_0_15px_rgba(52,211,153,0.5)]"
                      : isTankFillingOrMixing
                      ? "bg-gradient-to-r from-cyan-500 to-blue-500 shadow-[0_0_15px_rgba(6,182,212,0.5)] animate-pulse"
                      : "bg-gradient-to-r from-slate-600 to-blue-600/70"
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, mixingTank.levelPct))}%` }}
                />
              </div>
            </div>

            {/* Target Schedule Info */}
            <div className="pt-3 border-t border-white/[0.06] flex items-center justify-between text-xs">
              <span className="text-slate-400 flex items-center gap-1.5 text-[11px]">
                <Clock className="h-3 w-3 text-amber-400" />
                Target Jadwal Batch:
              </span>
              <span className={`font-extrabold font-mono ${mixingTank.targetScheduleTime || nextScheduleTime ? "text-amber-300" : "text-slate-400"}`}>
                {mixingTank.targetScheduleTime
                  ? `Pukul ${mixingTank.targetScheduleTime}`
                  : nextScheduleTime
                  ? `Pukul ${nextScheduleTime}`
                  : totalCyclesToday === 0
                  ? "Jadwal Nonaktif"
                  : "Menunggu Jadwal"}
              </span>
            </div>
          </div>

          {/* Bento Card 2: Metrik Siklus Fertigasi Hari Ini (Cadence & Fulfillment) */}
          <div className="rounded-2xl border border-white/[0.08] bg-gradient-to-b from-[#0a261f]/90 via-[#071915] to-[#04100d] p-5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)] flex flex-col justify-between space-y-4">
            <div>
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <span className="flex items-center gap-1.5 text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                  Cadence Fertigasi Hari Ini
                </span>
                <span
                  className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                    dailyProgressPct === 100
                      ? "text-emerald-300 bg-emerald-500/20 border-emerald-500/40"
                      : failedCount > 0
                      ? "text-amber-300 bg-amber-500/15 border-amber-500/30"
                      : "text-emerald-400/90 bg-emerald-500/10 border-emerald-500/20"
                  }`}
                >
                  {dailyProgressPct}% Selesai
                </span>
              </div>

              {/* Metric Counter & Explicit Indonesian Status */}
              <div className="mt-3">
                <div className="flex flex-wrap items-baseline gap-2">
                  <div className="text-3xl font-extrabold text-white font-mono tracking-tight">
                    {cyclesCompletedToday}
                  </div>
                  <div className="text-lg font-bold text-slate-500 font-mono">
                    / {totalCyclesToday}
                  </div>
                  <span className={`text-xs font-bold ${totalCyclesToday === 0 ? "text-slate-400" : "text-emerald-400"}`}>
                    {totalCyclesToday === 0
                      ? "Jadwal Nonaktif"
                      : cyclesCompletedToday === 1
                      ? "1 Siklus Selesai"
                      : cyclesCompletedToday > 1
                      ? `${cyclesCompletedToday} Siklus Selesai`
                      : "0 Siklus Selesai"}
                  </span>
                </div>

                {/* Subtitle statement */}
                <div className="text-xs mt-1">
                  {totalCyclesToday === 0 ? (
                    <span className="text-slate-400">Semua jadwal fertigasi dinonaktifkan</span>
                  ) : cyclesCompletedToday === 0 ? (
                    <span className="text-slate-400">Belum ada siklus fertigasi yang tuntas hari ini</span>
                  ) : cyclesCompletedToday === totalCyclesToday && totalCyclesToday > 0 ? (
                    <span className="text-emerald-300 font-medium flex items-center gap-1">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 inline shrink-0" />
                      Semua {totalCyclesToday} siklus fertigasi selesai tuntas!
                    </span>
                  ) : (
                    <span className="text-slate-300">
                      {cyclesCompletedToday === 1
                        ? `1 siklus selesai dari total ${totalCyclesToday} siklus terjadwal`
                        : `${cyclesCompletedToday} siklus selesai dari total ${totalCyclesToday} siklus terjadwal`}
                    </span>
                  )}
                </div>
              </div>

              {/* Status Siklus Terlewat / Gagal (Explicit Notice if any) */}
              {failedCount > 0 ? (
                <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs">
                  <div className="flex items-center gap-2 text-rose-300 font-semibold">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                    <span>
                      {failedCount === 1 ? "1 siklus terlewat / gagal" : `${failedCount} siklus terlewat / gagal`}
                    </span>
                  </div>
                  {failedReasonsText && (
                    <span className="text-[10px] text-rose-300/90 font-mono bg-rose-500/15 px-2 py-0.5 rounded border border-rose-500/25">
                      {failedReasonsText}
                    </span>
                  )}
                </div>
              ) : totalCyclesToday > 0 && cyclesCompletedToday > 0 ? (
                <div className="mt-2.5 flex items-center gap-1.5 text-[11px] text-emerald-400/90 font-medium">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                  0 siklus terlewat (Ketaatan jadwal 100%)
                </div>
              ) : null}

              {/* Cadence Progress Bar (Multi-Segment) */}
              <div className="mt-3.5 h-2.5 w-full overflow-hidden rounded-full bg-slate-900/90 border border-slate-700/60 flex">
                <div
                  className="h-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-all duration-700 ease-[cubic-bezier(0.32,0.72,0,1)] shadow-[0_0_12px_rgba(52,211,153,0.4)]"
                  style={{ width: `${Math.min(100, Math.max(0, dailyProgressPct))}%` }}
                />
                {failedCount > 0 && totalCyclesToday > 0 && (
                  <div
                    className="h-full bg-rose-500/80 transition-all duration-700"
                    style={{
                      width: `${Math.min(100 - dailyProgressPct, Math.max(0, (failedCount / totalCyclesToday) * 100))}%`,
                    }}
                  />
                )}
              </div>
            </div>

            {/* Total Air Section */}
            <div className="pt-3 border-t border-white/[0.08] space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300 flex items-center gap-1.5 font-medium text-[11px]">
                  <Droplets className="h-3.5 w-3.5 text-cyan-400" />
                  Total Air Tersalur:
                </span>
                <span className="font-extrabold text-emerald-300 font-mono text-sm">
                  {deliveredLiters} Liter
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>Target Air Harian:</span>
                <span className="font-mono text-slate-200 font-semibold">
                  {totalCyclesToday === 0
                    ? "0 Liter (Jadwal Nonaktif)"
                    : `${targetLiters} Liter (${totalCyclesToday} siklus × ~${targetWaterL || (totalCyclesToday > 0 ? Math.round(targetLiters / totalCyclesToday) : 50)}L)`}
                </span>
              </div>
              {failedCount > 0 && failedLiters > 0 && (
                <div className="flex items-center justify-between text-[11px] text-rose-400/90 font-medium">
                  <span>Air Tidak Tersalur (Terlewat):</span>
                  <span className="font-mono font-bold">
                    ~{failedLiters} Liter
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Bento Card 3: Jadwal Terdekat & Matrix Nutrisi */}
          <div className="rounded-2xl border border-white/[0.08] bg-gradient-to-b from-[#1b1c2b]/90 via-[#12131e] to-[#090a12] p-5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)] flex flex-col justify-between space-y-4">
            <div>
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <span className="flex items-center gap-1.5 text-amber-300">
                  <Clock className="h-3.5 w-3.5 text-amber-400" />
                  Jadwal Fertigasi Terdekat
                </span>
                <span className="text-[10px] font-semibold text-amber-400/90 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/20">
                  Otomasi RTC
                </span>
              </div>

              {/* Next Time Display */}
              <div className="mt-3">
                {nextScheduleTime ? (
                  <div className="text-3xl font-extrabold text-amber-300 font-mono tracking-tight">
                    Pukul {nextScheduleTime}
                  </div>
                ) : totalCyclesToday === 0 ? (
                  <div className="text-xl font-bold text-slate-400 font-mono">
                    Nonaktif
                  </div>
                ) : (
                  <div className="text-lg font-bold text-slate-400">
                    Selesai Hari Ini
                  </div>
                )}
                <div className="text-xs text-slate-400 mt-0.5 truncate">
                  {totalCyclesToday === 0
                    ? "Semua jadwal fertigasi dinonaktifkan"
                    : nextRecipeName
                    ? `Resep: ${nextRecipeName}`
                    : "Siaga Jadwal Berikutnya"}
                </div>
              </div>

              {/* Recipe Pill Matrix */}
              <div className="mt-4 rounded-xl border border-white/[0.06] bg-black/30 p-2.5 space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-400">Formula Aktif:</span>
                  <span className="font-semibold text-slate-200 truncate max-w-[120px] sm:max-w-[180px]">
                    {nextRecipeName || mixingTank.recipeName || "Nutrisi Standar"}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-400">Dosing Pompa:</span>
                  <span className="font-mono text-cyan-300">Dosing A + B Simultan</span>
                </div>
              </div>
            </div>

            {/* Automation State Indicator */}
            <div className="pt-3 border-t border-white/[0.06] flex items-center justify-between text-xs">
              <span className="text-slate-400 flex items-center gap-1.5 text-[11px]">
                <Zap className="h-3 w-3 text-emerald-400" />
                Status Mesin:
              </span>
              <span className="font-bold text-slate-200">
                {totalCyclesToday === 0
                  ? "Siaga (Jadwal Nonaktif)"
                  : status === "WAITING_SCHEDULE"
                  ? "Standby Terjadwal"
                  : status === "READY"
                  ? "Siap Distribusi"
                  : status === "MIXING"
                  ? "Peracikan Aktif"
                  : "Otomasi Normal"}
              </span>
            </div>
          </div>

        </div>

      </div>

      {/* Quick Pause Confirmation Modal Dialog */}
      {showPauseConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-in fade-in duration-150">
          <div className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-[#0e1a2a] p-6 shadow-2xl shadow-black/90 space-y-4">
            <div className="flex items-start gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-400">
                <PauseCircle className="h-6 w-6" />
              </div>
              <div className="flex-1">
                <h3 className="text-base font-bold text-slate-100">
                  Jeda Proses Peracikan {ghCode}?
                </h3>
                <p className="mt-1 text-xs text-slate-300 leading-relaxed">
                  Seluruh pompa (air baku, dosing nutrisi, dan mixing pump) akan segera dimatikan ke status aman (<span className="text-amber-300 font-semibold">Safe OFF</span>).
                </p>
                <p className="mt-1.5 text-[11px] text-slate-400 leading-relaxed">
                  Sisa takaran air dan nutrisi tersimpan presisi di checkpoint pool ESP32. Anda dapat melanjutkannya kapan saja tanpa risiko overdosis atau meluap.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowPauseConfirm(false)}
                className="rounded-xl border border-slate-700 bg-slate-800/80 px-4 py-2 text-xs font-semibold text-slate-300 transition hover:bg-slate-700 hover:text-white active:scale-95"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowPauseConfirm(false);
                  onPauseActive?.();
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/50 bg-amber-600 px-4 py-2 text-xs font-bold text-white shadow-md shadow-amber-950/50 transition hover:bg-amber-500 active:scale-95"
              >
                <PauseCircle className="h-4 w-4" />
                Ya, Jeda Sekarang
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Abort Active Batch Confirmation Modal */}
      {showAbortConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-in fade-in duration-200">
          <div className="w-full max-w-md rounded-2xl border border-rose-500/40 bg-[#0e1a2a] p-6 shadow-2xl shadow-black/90 space-y-4">
            <div className="flex items-start gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-400">
                <StopCircle className="h-6 w-6" />
              </div>
              <div className="flex-1">
                <h3 className="text-base font-bold text-slate-100">
                  Batalkan Batch Peracikan {ghCode}?
                </h3>
                <p className="mt-1 text-xs text-slate-300 leading-relaxed">
                  Seluruh pompa (air baku, dosing nutrisi, dan mixing pump) akan segera dimatikan ke status aman (<span className="text-rose-300 font-semibold">Safe OFF</span>).
                </p>
                <p className="mt-1.5 text-[11px] text-slate-400 leading-relaxed">
                  Batch ini akan dibatalkan secara permanen dari antrean dan tidak akan dilanjutkan kembali. Checkpoint interupsi akan dihapus.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowAbortConfirm(false)}
                className="rounded-xl border border-slate-700 bg-slate-800/80 px-4 py-2 text-xs font-semibold text-slate-300 transition hover:bg-slate-700 hover:text-white active:scale-95"
              >
                Kembali
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAbortConfirm(false);
                  onAbort?.();
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/50 bg-rose-600 px-4 py-2 text-xs font-bold text-white shadow-md shadow-rose-950/50 transition hover:bg-rose-500 active:scale-95"
              >
                <StopCircle className="h-4 w-4" />
                Ya, Batalkan Batch
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
