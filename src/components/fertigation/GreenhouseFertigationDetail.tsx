"use client";

import React from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Beaker,
  CheckCircle2,
  Clock,
  Droplets,
  FlaskConical,
  Plus,
  RotateCcw,
  Sparkles,
  StopCircle,
  Timer,
  Waves,
} from "lucide-react";
import type { Greenhouse, FertigationSchedule } from "@/lib/types";
import type { DosingQueueJob } from "./DosingQueueSection";
import type { GreenhouseTankInfo } from "./GreenhouseMixingTanks";
import { formatGreenhouseName } from "@/lib/format";

interface GreenhouseFertigationDetailProps {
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
  mixingTank: GreenhouseTankInfo;
  activeJob?: DosingQueueJob | null;
  queuedJobs?: DosingQueueJob[];
  onOpenCreate?: () => void;
  onPreMix?: () => void;
  onDeliver?: () => void;
  onAbort?: () => void;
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
  mixingTank,
  activeJob,
  onOpenCreate,
  onPreMix,
  onDeliver,
  onAbort,
  onOpenCycleAnalysis,
  isActionLoading = false,
  className = "",
}: GreenhouseFertigationDetailProps) {
  const displayName = formatGreenhouseName(gh);
  const ghCode = displayName;

  return (
    <div className={`relative overflow-hidden rounded-[2rem] border border-slate-800/80 bg-gradient-to-b from-[#0e1d2e] via-[#091522] to-[#060e18] p-1.5 shadow-[0_20px_60px_rgba(0,0,0,0.45)] ring-1 ring-white/5 ${className}`}>
      {/* Inner Core Container (Double-Bezel Architecture) */}
      <div className="rounded-[calc(2rem-0.375rem)] bg-[#0a1827]/90 p-5 sm:p-6 backdrop-blur-xl border border-white/5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)] space-y-6">
        
        {/* ---------------- 1. Top Status Banner (GH Summary) ---------------- */}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800/80 pb-5">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 rounded-full px-3 py-0.5 text-[10px] font-semibold tracking-[0.18em] uppercase text-emerald-400 bg-emerald-500/10 border border-emerald-500/20">
                <Sparkles className="h-2.5 w-2.5 text-emerald-400" />
                Unit Fertigasi Greenhouse
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-0.5 text-xs font-semibold ${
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
            </div>

            <h3 className="text-lg sm:text-xl font-bold tracking-tight text-white">
              Operasi Fertigasi &amp; Nutrisi {ghCode}
            </h3>

            <p className="text-xs text-slate-400">
              Status Operasional:{" "}
              <span className="font-semibold text-slate-200">{currentOperationText}</span>
            </p>
          </div>

          {/* Action Buttons (Button-in-Button Architecture) */}
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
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

            {mixingTank.canDeliverNow && onDeliver && (
              <button
                type="button"
                onClick={onDeliver}
                disabled={isActionLoading}
                className="group inline-flex items-center gap-2 rounded-full border border-emerald-500/50 bg-gradient-to-r from-emerald-600 to-teal-600 pl-4 pr-2 py-1.5 text-xs font-bold text-white shadow-lg shadow-emerald-950/50 transition-all duration-300 hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
              >
                <span>Siram ke Tanaman Sekarang</span>
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/20 text-white transition-transform duration-300 group-hover:scale-110">
                  <Droplets className="h-3 w-3" />
                </span>
              </button>
            )}

            {status === "WAITING_SCHEDULE" && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-700/80 bg-slate-800/60 px-3 py-1 text-xs font-medium text-slate-300">
                <Clock className="h-3.5 w-3.5 text-amber-400/90" />
                {nextScheduleTime ? `Terjadwal Pukul ${nextScheduleTime}` : "Otomasi Terjadwal"}
              </span>
            )}

            {activeJob && onAbort && (
              <button
                type="button"
                onClick={onAbort}
                disabled={isActionLoading}
                className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/25 active:scale-[0.98] disabled:opacity-50"
              >
                <StopCircle className="h-3.5 w-3.5" />
                Batalkan Batch
              </button>
            )}
          </div>
        </div>

        {/* ---------------- 2. KPI Cards (Double-Bezel Micro-Architecture) ---------------- */}
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
          {/* Card 1: Next Schedule */}
          <div className="rounded-2xl border border-slate-800/80 bg-gradient-to-br from-[#0c1f30] to-[#071320] p-4 shadow-[inset_0_1px_1px_rgba(255,255,255,0.05)] space-y-2">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <span className="flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-amber-400" />
                Jadwal Fertigasi Terdekat
              </span>
            </div>
            <div className="text-xl font-extrabold text-white">
              {nextScheduleTime ? (
                <span className="text-amber-300">Pukul {nextScheduleTime}</span>
              ) : (
                <span className="text-slate-500 text-sm font-semibold">Tidak Ada Jadwal Hari Ini</span>
              )}
            </div>
            <div className="text-xs text-slate-400 truncate">
              {nextRecipeName ? `Formula: ${nextRecipeName}` : "Unit Siaga"}
            </div>
          </div>

          {/* Card 2: Cycles completed */}
          <div className="rounded-2xl border border-slate-800/80 bg-gradient-to-br from-[#0c2420] to-[#07151a] p-4 shadow-[inset_0_1px_1px_rgba(255,255,255,0.05)] space-y-2">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                Fertigasi Hari Ini
              </span>
            </div>
            <div className="text-xl font-extrabold text-white">
              {cyclesCompletedToday} / {totalCyclesToday}{" "}
              <span className="text-xs font-normal text-slate-400">Siklus Selesai</span>
            </div>
            <div className="text-xs text-slate-400">
              {targetWaterL ? `Target: ${targetWaterL} L per batch` : "Sesuai resep aktif"}
            </div>
          </div>

          {/* Card 3: Mixing Tank Physical State */}
          <div className="rounded-2xl border border-slate-800/80 bg-gradient-to-br from-[#0a232f] to-[#06141c] p-4 shadow-[inset_0_1px_1px_rgba(255,255,255,0.05)] space-y-2">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <span className="flex items-center gap-1.5">
                <Beaker className="h-3.5 w-3.5 text-cyan-400" />
                {mixingTank.tankName}
              </span>
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-mono text-cyan-300">
                  {mixingTank.mixingTankState === "READY_TO_FERTIGATE"
                    ? "READY"
                    : mixingTank.mixingTankState === "FILLING"
                    ? "FILLING"
                    : "EMPTY"}
                </span>
                {(mixingTank.targetScheduleTime || nextScheduleTime) && (
                  <span
                    title={`Batch tangki mixing ini disiapkan untuk jadwal fertigasi pukul ${mixingTank.targetScheduleTime || nextScheduleTime}`}
                    className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-300 flex items-center gap-1 shadow-sm"
                  >
                    <Clock className="h-2.5 w-2.5 text-amber-400" />
                    Pukul {mixingTank.targetScheduleTime || nextScheduleTime}
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between text-xl font-extrabold text-white">
              <span className={mixingTank.status === "Ready for fertigation" ? "text-emerald-300" : "text-slate-200"}>
                {mixingTank.status}
              </span>
              <span className="text-xs font-semibold text-slate-400 font-mono">
                {mixingTank.volumeDisplayValue}
              </span>
            </div>

            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800/90 border border-slate-700/50">
              <div
                className={`h-full transition-all duration-500 ${
                  mixingTank.status === "Ready for fertigation"
                    ? "bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.5)]"
                    : mixingTank.status === "Mixing" || mixingTank.status === "Dosing nutrients"
                    ? "bg-cyan-400 animate-pulse shadow-[0_0_12px_rgba(6,182,212,0.5)]"
                    : "bg-blue-500/70"
                }`}
                style={{ width: `${Math.min(100, Math.max(0, mixingTank.levelPct))}%` }}
              />
            </div>

            {/* Target Schedule Time Information */}
            <div className="flex items-center justify-between pt-1 border-t border-slate-800/70 text-xs">
              <span className="text-slate-400 flex items-center gap-1.5 text-[11px]">
                <Clock className="h-3 w-3 text-amber-400" />
                {mixingTank.mixingTankState === "READY_TO_FERTIGATE"
                  ? "Larutan Siap untuk:"
                  : mixingTank.mixingTankState === "FILLING"
                  ? "Sedang Diracik untuk:"
                  : "Target Jadwal Batch:"}
              </span>
              <span className="font-extrabold text-amber-300 text-xs">
                {mixingTank.targetScheduleTime
                  ? `Pukul ${mixingTank.targetScheduleTime}`
                  : nextScheduleTime
                  ? `Pukul ${nextScheduleTime}`
                  : "Menunggu Jadwal"}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
