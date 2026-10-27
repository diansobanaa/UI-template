"use client";

import React from "react";
import { Link } from "react-router-dom";
import { ClearReadyButton } from "./ClearReadyButton";
import type { FourPhaseEvaluation } from "@/lib/mixingLifecyclePhases";
import {
  Activity,
  AlertTriangle,
  Beaker,
  CheckCircle2,
  Clock,
  Droplets,
  FlaskConical,
  ListOrdered,
  Play,
  RotateCcw,
  Sparkles,
  Timer,
  Waves,
  Zap,
} from "lucide-react";

export type HumanMixingState =
  | "Standby"
  | "Waiting for schedule"
  | "Waiting in queue"
  | "Preparing water"
  | "Dosing nutrients"
  | "Mixing"
  | "Ready for fertigation"
  | "Fertigation in progress"
  | "Completed"
  | "Failed"
  | "Interrupted";

export type AgroTechMixingTankState = "EMPTY" | "FILLING" | "READY_TO_FERTIGATE";

export interface GreenhouseTankInfo {
  ghId: string;
  ghCode: string;
  displayName: string;
  technicalId: string;
  crop?: string;
  tankName: string;
  status: HumanMixingState;
  mixingTankState?: AgroTechMixingTankState;
  statusTone: "slate" | "blue" | "cyan" | "emerald" | "purple" | "green" | "rose" | "amber";
  statusDescription: string;
  // Volume details per Spec Section 7
  measuredVolumeL: number | null;
  targetWaterL?: number;
  capacityL: number;
  levelPct: number;
  isSensorAvailable: boolean;
  volumeDisplayLabel: string;
  volumeDisplayValue: string;
  // Timing details per Spec Section 8
  timingLabel: string;
  timingValue: string;
  targetScheduleTime?: string | null; // e.g. "09:00" - jam berapa batch ini disiapkan
  targetScheduleLabel?: string | null;
  queuePosition?: number | null;
  recipeName?: string;
  // Action details per Spec Section 9
  canDeliverNow: boolean;
  canPreMixNow: boolean;
  isActionDisabled?: boolean;
  actionDisabledReason?: string;
  // Manual-clear target: diisi pembentuk tanks (dashboard) dari occurrence /
  // delivery slot yang berstatus READY. Opsional agar kompatibel mundur.
  readyOccurrenceId?: string;
  readyBatchId?: string;
  floatLowerOk?: boolean;
  isDry?: boolean;
  rawWaterPulses?: number;
  lifecycle?: FourPhaseEvaluation;
}

interface GreenhouseMixingTanksProps {
  tanks: GreenhouseTankInfo[];
  onPreMix?: (ghId: string) => void;
  onDeliver?: (ghId: string) => void;
  onDeliverBypass?: (ghId: string) => void;
  /** Dipanggil setelah clear manual sukses — parent memakai ini untuk fetch ulang / reconcile. Opsional. */
  onClearReady?: (ghId: string) => void | Promise<void>;
  onOpenCycleAnalysis?: (tank: GreenhouseTankInfo) => void;
  isActionLoading?: boolean;
  className?: string;
}

export function GreenhouseMixingTanks({
  tanks,
  onPreMix,
  onDeliver,
  onDeliverBypass,
  onClearReady,
  onOpenCycleAnalysis,
  isActionLoading = false,
  className = "",
}: GreenhouseMixingTanksProps) {
  return (
    <div className={`space-y-3.5 ${className}`}>
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-500/30 bg-cyan-500/10 text-cyan-300">
            <FlaskConical className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3
                className="text-sm font-bold tracking-tight text-slate-100 cursor-default"
                title="Setiap greenhouse memiliki tangki batch fisik mandiri — larutan nutrisi terisolasi dan tidak bercampur antar greenhouse."
              >
                Tangki Pencampur Tiap Greenhouse (Independent Mixing Tanks)
              </h3>
              <span className="rounded-full border border-cyan-500/30 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-300">
                {tanks.length} Tangki Fisik Mandiri
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Tanks Grid */}
      {tanks.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#0e1a2a]/40 p-6 text-center text-xs text-slate-400">
          Belum ada data tangki batch pencampur terhubung pada complex ini.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
          {tanks.map((tank) => {
            const isReady = tank.status === "Ready for fertigation";
            const isMixing =
              tank.status === "Mixing" ||
              tank.status === "Dosing nutrients" ||
              tank.status === "Preparing water";
            const isDelivering = tank.status === "Fertigation in progress";
            const isQueued = tank.status === "Waiting in queue";
            const isWaitingSchedule = tank.status === "Waiting for schedule";
            const isCompleted = tank.status === "Completed";
            const isFailed = tank.status === "Failed" || tank.status === "Interrupted";

            return (
              <div
                key={tank.ghId}
                className={`relative overflow-hidden rounded-xl border p-4 transition-all ${
                  isReady
                    ? "border-emerald-500/40 bg-gradient-to-b from-[#0c2420] to-[#0a1722] shadow-[0_4px_20px_rgba(16,185,129,0.08)]"
                    : isMixing
                    ? "border-cyan-500/40 bg-gradient-to-b from-[#0a232f] to-[#0a1722] shadow-[0_4px_20px_rgba(6,182,212,0.08)]"
                    : isDelivering
                    ? "border-purple-500/40 bg-gradient-to-b from-[#181329] to-[#0a1722] shadow-[0_4px_20px_rgba(168,85,247,0.08)]"
                    : isQueued
                    ? "border-amber-500/40 bg-gradient-to-b from-[#211a0d] to-[#0a1722] shadow-[0_4px_20px_rgba(245,158,11,0.08)]"
                    : isFailed
                    ? "border-rose-500/40 bg-gradient-to-b from-[#251119] to-[#0a1722]"
                    : "border-slate-800 bg-[#0e1a2a]/80"
                }`}
              >
                {/* Tank Header: Prominent Human-Readable Greenhouse Name & Tank */}
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <Beaker className="h-4 w-4 text-cyan-400" />
                      <h4 className="text-sm font-bold text-slate-100">
                        {tank.tankName}
                      </h4>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-200">{tank.displayName}</span>
                      {tank.crop && (
                        <span className="rounded bg-slate-800/90 border border-slate-700/60 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
                          {tank.crop}
                        </span>
                      )}
                      {tank.mixingTankState === "READY_TO_FERTIGATE" ? (
                        <span
                          title="READY TO FERTIGATE: Racikan telah selesai diproses dan valid untuk didistribusikan. Waktu distribusi tetap ditentukan oleh jadwal asal batch."
                          className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300 flex items-center gap-1 cursor-default shadow-[0_0_8px_rgba(52,211,153,0.2)]"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                          READY TO FERTIGATE
                        </span>
                      ) : tank.mixingTankState === "FILLING" ? (
                        <span
                          title="SEDANG DIISI (FILLING): Proses pengisian air dan/atau pencampuran sedang berlangsung. Tong belum boleh dianggap siap untuk fertigasi."
                          className="rounded-full border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold text-cyan-300 flex items-center gap-1 cursor-default animate-pulse"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 animate-ping" />
                          SEDANG DIISI
                        </span>
                      ) : (
                        <span
                          title="KOSONG (EMPTY): Tong belum berisi racikan yang siap digunakan. Belum ada batch valid yang menempati tong."
                          className="rounded-full border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[10px] font-semibold text-slate-400 flex items-center gap-1 cursor-default"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-slate-500" />
                          KOSONG
                        </span>
                      )}
                      {tank.isDry || tank.floatLowerOk === false ? (
                        <span
                          title="Lower Float Switch (GPIO 16/38): Pelampung bawah kering (dasar tangki kosong/titik nol aman)"
                          className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300 flex items-center gap-1 cursor-default"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                          Pelampung: Kering
                        </span>
                      ) : (
                        <span
                          title="Lower Float Switch (GPIO 16/38): Pelampung bawah terendam aman (ada cairan di dasar tangki)"
                          className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 flex items-center gap-1 cursor-default"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                          Pelampung: Terendam
                        </span>
                      )}
                      {tank.targetScheduleTime && (
                        <span
                          title={`Batch tangki mixing ini disiapkan untuk jadwal fertigasi pukul ${tank.targetScheduleTime}`}
                          className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-300 flex items-center gap-1 cursor-default shadow-sm"
                        >
                          <Clock className="h-2.5 w-2.5 text-amber-400" />
                          {tank.mixingTankState === "READY_TO_FERTIGATE"
                            ? `Untuk Pukul ${tank.targetScheduleTime}`
                            : tank.mixingTankState === "FILLING"
                            ? `Target Pukul ${tank.targetScheduleTime}`
                            : `Jadwal Pukul ${tank.targetScheduleTime}`}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Status Badge */}
                  <span
                    title={tank.statusDescription}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold cursor-default ${
                      isReady
                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                        : isMixing
                        ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-300 animate-pulse"
                        : isDelivering
                        ? "border-purple-500/40 bg-purple-500/15 text-purple-300 animate-pulse"
                        : isQueued
                        ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                        : isCompleted
                        ? "border-emerald-500/30 bg-emerald-950/20 text-emerald-300"
                        : isFailed
                        ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                        : "border-slate-700 bg-slate-800/80 text-slate-300"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        isReady
                          ? "bg-emerald-400"
                          : isMixing
                          ? "bg-cyan-400 animate-ping"
                          : isDelivering
                          ? "bg-purple-400 animate-ping"
                          : isQueued
                          ? "bg-amber-400"
                          : isCompleted
                          ? "bg-emerald-400"
                          : isFailed
                          ? "bg-rose-400"
                          : "bg-slate-500"
                      }`}
                    />
                    {tank.status}
                  </span>
                </div>

                {/* Tank Volume Visual Level with Flow Meter Circular Gauge */}
                <div className="mt-4 rounded-xl border border-slate-800/80 bg-slate-950/60 p-3 flex items-center gap-3">
                  {/* SVG Circular Meter */}
                  <div className="relative flex shrink-0 items-center justify-center" style={{ width: 62, height: 62 }}>
                    <svg width={62} height={62} className="-rotate-90">
                      <circle cx={31} cy={31} r={25} fill="none" stroke="#1e293b" strokeWidth={5} />
                      <circle
                        cx={31}
                        cy={31}
                        r={25}
                        fill="none"
                        stroke={
                          isReady
                            ? "#10b981"
                            : isMixing
                            ? "#06b6d4"
                            : isDelivering
                            ? "#c084fc"
                            : "#3b82f6"
                        }
                        strokeWidth={5}
                        strokeDasharray={`${(Math.min(100, Math.max(0, tank.levelPct)) / 100) * (2 * Math.PI * 25)} ${2 * Math.PI * 25}`}
                        strokeLinecap="round"
                        className="transition-all duration-700"
                      />
                    </svg>
                    <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                      <span className="text-xs font-black text-white font-mono leading-none">
                        {typeof tank.measuredVolumeL === "number"
                          ? tank.measuredVolumeL.toFixed(1)
                          : (tank.targetWaterL ? ((Math.min(100, Math.max(0, tank.levelPct)) / 100) * tank.targetWaterL).toFixed(1) : "0.0")}
                      </span>
                      <span className="text-[8px] font-bold text-cyan-400 uppercase tracking-wider mt-0.5">
                        Liter
                      </span>
                    </div>
                  </div>

                  {/* Volume Information & Linear Gauge */}
                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-400 font-medium flex items-center gap-1.5 truncate">
                        <Waves className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                        <span className="truncate">{tank.volumeDisplayLabel}</span>
                      </span>
                      <span className="font-bold text-slate-200 font-mono text-[11px] shrink-0">
                        {Math.round(tank.levelPct)}%
                      </span>
                    </div>

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        className={`h-full transition-all duration-500 ${
                          isReady
                            ? "bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.5)]"
                            : isMixing
                            ? "bg-cyan-400 animate-pulse"
                            : isDelivering
                            ? "bg-purple-400 animate-pulse"
                            : isQueued
                            ? "bg-amber-400/60"
                            : isFailed
                            ? "bg-rose-400"
                            : "bg-blue-500/50"
                        }`}
                        style={{ width: `${Math.min(100, Math.max(0, tank.levelPct))}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono">
                      <span className="truncate">{tank.volumeDisplayValue}</span>
                      <span className="shrink-0 text-slate-500">Kapasitas: {tank.capacityL} L</span>
                    </div>
                  </div>
                </div>

                {/* Human Timing & Formula Information (Section 8 Spec) */}
                <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded-lg border border-slate-800/50 bg-[#08131e] p-2">
                    <div className="text-[10px] text-slate-500 font-medium flex items-center justify-between">
                      <span>{tank.timingLabel}</span>
                      {tank.targetScheduleTime && (
                        <span className="text-amber-400 font-extrabold text-[10px] flex items-center gap-0.5">
                          <Clock className="h-2.5 w-2.5" />
                          {tank.targetScheduleTime}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 font-bold text-slate-200">
                      <span className={
                        isReady
                          ? "text-emerald-400"
                          : isQueued
                          ? "text-amber-300"
                          : isMixing || isDelivering
                          ? "text-cyan-300"
                          : "text-slate-300"
                      }>
                        {tank.timingValue}
                      </span>
                    </div>
                  </div>

                  <div className="rounded-lg border border-slate-800/50 bg-[#08131e] p-2">
                    <div className="text-[10px] text-slate-500 font-medium">Resep Nutrisi</div>
                    <div className="mt-0.5 font-bold text-slate-200 truncate" title={tank.recipeName || "Resep Standar"}>
                      {tank.recipeName || "Nutrisi Standar"}
                    </div>
                  </div>
                </div>

                {/* 4-Phase Mixing & Fertigation Lifecycle Strip */}
                {tank.lifecycle && tank.lifecycle.phases.length === 4 && (
                  <div className="mt-3 rounded-xl border border-slate-800/80 bg-[#07121d]/90 p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[10px]">
                      <span className="font-bold uppercase tracking-wider text-slate-400">
                        Tahapan Mixing &amp; Fertigasi (4 Fase)
                      </span>
                      <span className="font-mono text-[10px] text-cyan-300 font-semibold truncate">
                        {tank.lifecycle.overallHeadline}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {tank.lifecycle.phases.map((ph) => {
                        const phActive = ph.status === "ACTIVE";
                        const phDone = ph.status === "COMPLETED";
                        const phFailed = ph.status === "FAILED";
                        const phCancelled = ph.status === "CANCELLED";
                        return (
                          <div
                            key={ph.id}
                            className={`rounded-lg border px-2.5 py-2 transition-all ${
                              phActive
                                ? "border-cyan-400/50 bg-cyan-950/35 shadow-[0_0_12px_rgba(6,182,212,0.14)]"
                                : phDone
                                ? "border-emerald-500/30 bg-emerald-950/20"
                                : phFailed
                                ? "border-rose-500/45 bg-rose-950/30"
                                : phCancelled
                                ? "border-slate-600/40 bg-slate-900/50 opacity-75"
                                : "border-slate-800/70 bg-slate-950/40 opacity-75"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1 text-[10px]">
                              <span className="font-bold text-slate-200 truncate">
                                {ph.phaseNumber}. {ph.title}
                              </span>
                              <span
                                className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-bold ${
                                  phActive
                                    ? "bg-cyan-500/20 text-cyan-300 border border-cyan-400/35"
                                    : phDone
                                    ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                                    : phFailed
                                    ? "bg-rose-500/20 text-rose-300 border border-rose-500/35"
                                    : phCancelled
                                    ? "bg-slate-700/40 text-slate-300 border border-slate-600/40"
                                    : "bg-slate-800/70 text-slate-400 border border-slate-700/60"
                                }`}
                              >
                                {ph.statusLabel}
                              </span>
                            </div>
                            <div className="mt-1 text-[10px] text-slate-300 leading-snug">
                              {ph.primaryMetric}
                            </div>
                            {ph.secondaryDetail && (
                              <div className={`mt-0.5 text-[9px] leading-snug ${phFailed ? "text-rose-300" : "text-slate-400"}`}>
                                {ph.secondaryDetail}
                              </div>
                            )}
                            {phActive && typeof ph.progressPct === "number" && ph.progressPct > 0 && (
                              <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-slate-800">
                                <div
                                  className="h-full bg-cyan-400 transition-all duration-300"
                                  style={{ width: `${Math.min(100, Math.max(4, ph.progressPct))}%` }}
                                />
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Action Row & Automation Clarity (Section 9 Spec) */}
                <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-slate-800/60 pt-3">
                  <Link
                    to={`/greenhouse/${tank.ghId}`}
                    className="text-[11px] font-medium text-slate-400 hover:text-emerald-300 transition flex items-center gap-1"
                  >
                    Buka Panel GH →
                  </Link>

                  <div className="flex items-center gap-2">
                    {onOpenCycleAnalysis && (
                      <button
                        type="button"
                        onClick={() => onOpenCycleAnalysis(tank)}
                        className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-xs font-semibold text-cyan-300 transition hover:bg-cyan-500/20 active:scale-95 shadow-sm"
                        title="Lihat Analisis Potensi & Estimasi Waktu Siklus (Hardware)"
                      >
                        <Timer className="h-3 w-3 text-cyan-400" />
                        Analisis Siklus
                      </button>
                    )}

                    {tank.canDeliverNow && onDeliver && (
                      <button
                        type="button"
                        onClick={() => onDeliver(tank.ghId)}
                        disabled={isActionLoading}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-500 active:scale-95 disabled:opacity-50"
                      >
                        <Droplets className="h-3.5 w-3.5" />
                        Siram ke Tanaman Sekarang
                      </button>
                    )}

                    {!tank.canDeliverNow && tank.status !== "Fertigation in progress" && tank.status !== "Mixing" && onDeliver && (
                      <button
                        type="button"
                        onClick={() => onDeliver(tank.ghId)}
                        disabled={isActionLoading}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-teal-500/30 bg-teal-700/80 hover:bg-teal-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition active:scale-95 disabled:opacity-50"
                        title="Nyalakan pompa fertigasi manual (Water Transfer). Berhenti otomatis saat air di tong mixing habis."
                      >
                        <Waves className="h-3.5 w-3.5 text-teal-300" />
                        Transfer Air (Manual)
                      </button>
                    )}

                    {!tank.canDeliverNow && tank.status !== "Fertigation in progress" && tank.status !== "Mixing" && onDeliverBypass && (
                      <button
                        type="button"
                        onClick={() => onDeliverBypass(tank.ghId)}
                        disabled={isActionLoading}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-gradient-to-r from-violet-700/90 to-purple-700/90 hover:from-violet-600 hover:to-purple-600 px-3 py-1.5 text-xs font-bold text-white shadow-sm shadow-purple-950/50 transition active:scale-95 disabled:opacity-50"
                        title="⚡ Transfer Air / Kuras Langsung tanpa pengecekan pelampung & batch (Manual Bypass Operator). Dilengkapi pengaman otomatis 5 menit."
                      >
                        <Zap className="h-3.5 w-3.5 text-amber-300" />
                        Transfer Air (Bypass)
                      </button>
                    )}

                    {/* Manual clear: hanya untuk kartu berstatus READY, hanya saat user menekan. */}
                    {isReady && (
                      <ClearReadyButton
                        occurrenceId={tank.readyOccurrenceId}
                        batchId={tank.readyBatchId}
                        ghLabel={tank.ghCode}
                        disabled={isActionLoading}
                        onCleared={() => onClearReady?.(tank.ghId)}
                      />
                    )}

                    {isWaitingSchedule && (
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-700/60 bg-slate-800/60 px-2.5 py-1 text-[11px] font-medium text-slate-300">
                        <Clock className="h-3 w-3 text-amber-400/80" />
                        {tank.timingValue ? `Terjadwal ${tank.timingValue}` : "Otomasi Terjadwal"}
                      </span>
                    )}


                    {/* Otomasi Penuh: Masuk Antrean Dosing dikelola otomatis via Central Dosing Engine */}
                    {(isMixing || isDelivering || isQueued) && (
                      <span className="text-[10px] text-slate-400 font-medium flex items-center gap-1">
                        <Activity className="h-3 w-3 text-cyan-400 animate-spin" />
                        Alur Otomatis Aktif
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
