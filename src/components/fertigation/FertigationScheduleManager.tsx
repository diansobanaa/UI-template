"use client";

import React, { useState } from "react";
import {
  Calendar,
  CheckCircle2,
  Clock,
  Droplets,
  Layers,
  Play,
  Plus,
  Power,
  RotateCcw,
  Sparkles,
  FlaskConical,
  ArrowRight,
  Gauge,
  Sliders,
} from "lucide-react";
import type { FertigationSchedule, Greenhouse, Recipe } from "@/lib/types";
import type { DosingQueueJob } from "./DosingQueueSection";

interface FertigationScheduleManagerProps {
  schedules: FertigationSchedule[];
  greenhouses: Greenhouse[];
  onOpenCreate?: () => void;
  onToggleSchedule?: (id: string, enabled: boolean) => void;
  isActionLoading?: boolean;
  activeJob?: DosingQueueJob | null;
  queuedJobs?: DosingQueueJob[];
  liveStatus?: any;
  liveQueue?: any[];
  className?: string;
}

export function FertigationScheduleManager({
  schedules,
  greenhouses,
  onOpenCreate,
  onToggleSchedule,
  isActionLoading = false,
  activeJob = null,
  queuedJobs = [],
  liveStatus = null,
  liveQueue = [],
  className = "",
}: FertigationScheduleManagerProps) {
  const [selectedGhFilter, setSelectedGhFilter] = useState<string>("ALL");

  const filteredSchedules = selectedGhFilter === "ALL"
    ? schedules
    : schedules.filter((s) => s.ghId === selectedGhFilter);

  // Helper: dynamically determine operational status for each schedule
  const getScheduleOperationalStatus = (
    s: FertigationSchedule
  ): { label: "on queue dosing" | "ready to fertigate" | "menunggu jam jadwal"; badgeClass: string; dotClass: string } => {
    if (!s.enabled) {
      return {
        label: "menunggu jam jadwal",
        badgeClass: "border-white/10 bg-white/[0.03] text-slate-400",
        dotClass: "bg-slate-500",
      };
    }

    // 1. Ready to fertigate: Batch tank has finished dosing (MIX_READY, READY_TO_SEND, or DISTRIBUTING)
    const todayOccurrences: any[] = Array.isArray(liveStatus?.todaySchedule) ? liveStatus.todaySchedule : [];
    const occForSched = todayOccurrences.find(
      (o) => o.scheduleId === s.id || o.schedule_id === s.id || (s.linkedScheduleId && (o.scheduleId === s.linkedScheduleId || o.schedule_id === s.linkedScheduleId))
    );

    const activeDeliveries: any[] = Array.isArray(liveStatus?.activeDeliveries) ? liveStatus.activeDeliveries : [];
    const isDelivering = activeDeliveries.some((d) => {
      const dSchedId = d.scheduleId || d.schedule_id;
      const isIdMatch = dSchedId === s.id || (s.linkedScheduleId && dSchedId === s.linkedScheduleId);
      const isOccMatch = Boolean(occForSched?.occurrenceId && (d.occurrenceId === occForSched.occurrenceId || d.occurrence_id === occForSched.occurrenceId));
      const isStateActive = d.status === "READY_TO_SEND" || d.status === "DISTRIBUTING" || d.state === "DELIVERING" || Boolean(d.transferActive);
      return (isIdMatch || isOccMatch) && isStateActive;
    });

    const isReadyToSend = isDelivering || Boolean(occForSched && (
      occForSched.state === "READY_TO_SEND" ||
      occForSched.state === 3 ||
      occForSched.status === "READY_TO_SEND" ||
      occForSched.state === "DISTRIBUTING" ||
      occForSched.status === "DISTRIBUTING"
    ));

    if (isReadyToSend) {
      return {
        label: "ready to fertigate",
        badgeClass: "border-emerald-500/30 bg-emerald-500/15 text-emerald-300 font-semibold shadow-[0_0_12px_rgba(16,185,129,0.15)]",
        dotClass: "bg-emerald-400 ring-2 ring-emerald-400/30",
      };
    }

    // 2. On queue dosing: Actively mixing in Central Dosing or waiting in FIFO dosing queue
    const isActiveDosing = Boolean(
      activeJob &&
      (activeJob.scheduleId === s.id ||
       (s.linkedScheduleId && activeJob.scheduleId === s.linkedScheduleId) ||
       (occForSched?.occurrenceId && activeJob.occurrenceId === occForSched.occurrenceId))
    );

    const isInQueuedJobs =
      Array.isArray(queuedJobs) &&
      queuedJobs.some(
        (q) => q.scheduleId === s.id ||
               (s.linkedScheduleId && q.scheduleId === s.linkedScheduleId) ||
               (occForSched?.occurrenceId && q.occurrenceId === occForSched.occurrenceId)
      );

    const isInLiveQueue =
      Array.isArray(liveQueue) &&
      liveQueue.some(
        (q) => ((q.scheduleId || q.schedule_id) === s.id ||
                (s.linkedScheduleId && (q.scheduleId === s.linkedScheduleId || q.schedule_id === s.linkedScheduleId)) ||
                (occForSched?.occurrenceId && (q.occurrenceId === occForSched.occurrenceId || q.occurrence_id === occForSched.occurrenceId))) &&
               (q.status === "PENDING" || q.status === "DISPATCHED" || q.status === "ACTIVE" || q.state === 0 || q.state === 1)
      );

    const isOccInDosingPrep = Boolean(
      occForSched &&
      (occForSched.state === "PREPARING" || occForSched.state === "WAITING_BATCH" || occForSched.status === "PREPARING" || occForSched.status === "WAITING_BATCH")
    );

    if (isActiveDosing || isInQueuedJobs || isInLiveQueue || isOccInDosingPrep) {
      return {
        label: "on queue dosing",
        badgeClass: "border-cyan-500/30 bg-cyan-500/15 text-cyan-300 font-semibold shadow-[0_0_12px_rgba(6,182,212,0.15)]",
        dotClass: "bg-cyan-400 animate-pulse ring-2 ring-cyan-400/30",
      };
    }

    // 3. Menunggu jam jadwal: Default for upcoming scheduled runs
    return {
      label: "menunggu jam jadwal",
      badgeClass: "border-amber-500/20 bg-amber-500/10 text-amber-300/90",
      dotClass: "bg-amber-400",
    };
  };

  // Helper: map trigger and time to clean human Indonesian string
  const formatHumanTiming = (s: FertigationSchedule) => {
    switch (s.trigger) {
      case "specific-time":
        return `Setiap Hari pukul ${s.time}`;
      case "days-of-week":
        return `${s.repeat || "Hari Tertentu"} pukul ${s.time}`;
      case "interval": {
        const mins = s.intervalMin ?? (s.intervalHours ? Math.round(s.intervalHours * 60) : 180);
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        const parts = [h > 0 ? `${h} Jam` : "", m > 0 ? `${m} Menit` : ""].filter(Boolean);
        const label = parts.join(" ") || `${mins} Menit`;
        return `Tiap ${label} (${s.time} s/d ${s.endTime || "Selesai"})`;
      }
      case "specific-date":
        return `Tanggal ${s.date || "Hari Ini"} pukul ${s.time}`;
      default:
        return `Pukul ${s.time}`;
    }
  };

  return (
    <div className={`space-y-5 ${className}`}>
      {/* Header & Controls bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.03] text-emerald-300 shadow-[inset_0_1px_1px_rgba(255,255,255,0.1)] ring-1 ring-white/5">
            <Clock className="h-5 w-5 stroke-[1.5]" />
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.2em] font-semibold text-emerald-300">
                JIT AUTOMATION
              </span>
              <h3
                className="text-sm sm:text-base font-bold tracking-tight text-white cursor-default"
                title="Jadwal otomatisasi penyiraman dan pemberian nutrisi terencana per greenhouse."
              >
                Jadwal Otomasi Fertigasi &amp; Mixing
              </h3>
              <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-slate-300">
                {schedules.length} Jadwal
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-400 font-medium">
              Sistem JIT: Peracikan otomatis Central Dosing mendahului penyaluran ke tangki greenhouse.
            </p>
          </div>
        </div>

        {/* Greenhouse Filter Tabs + Add Button with Island Architecture */}
        <div className="flex flex-wrap items-center gap-2.5">
          {greenhouses.length > 1 && (
            <div className="flex rounded-full border border-white/10 bg-[#07131e]/90 p-1 text-xs shadow-[inset_0_1px_1px_rgba(255,255,255,0.05)] ring-1 ring-white/5">
              <button
                type="button"
                onClick={() => setSelectedGhFilter("ALL")}
                className={`rounded-full px-3 py-1 font-mono text-xs font-semibold transition-all duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] ${
                  selectedGhFilter === "ALL"
                    ? "bg-white/15 text-white shadow-sm ring-1 ring-white/20"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Semua GH
              </button>
              {greenhouses.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setSelectedGhFilter(g.id)}
                  className={`rounded-full px-3 py-1 font-mono text-xs font-semibold transition-all duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] ${
                    selectedGhFilter === g.id
                      ? "bg-emerald-500/25 text-emerald-200 shadow-sm ring-1 ring-emerald-500/40"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {g.code || g.id}
                </button>
              ))}
            </div>
          )}

          {onOpenCreate && (
            <button
              type="button"
              onClick={onOpenCreate}
              className="group relative inline-flex items-center gap-2.5 rounded-full border border-emerald-500/30 bg-gradient-to-r from-emerald-500/20 via-emerald-500/30 to-teal-500/20 pl-4 pr-1.5 py-1.5 text-xs font-semibold text-emerald-100 shadow-[0_0_25px_rgba(16,185,129,0.2)] transition-all duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] hover:border-emerald-500/50 hover:bg-emerald-500/30 active:scale-[0.98]"
            >
              <span>Tambah Jadwal</span>
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-500/25 text-emerald-200 shadow-sm transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] group-hover:rotate-90">
                <Plus className="h-3.5 w-3.5 stroke-[2]" />
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Schedule Cards Grid with Double-Bezel Architecture */}
      {filteredSchedules.length === 0 ? (
        <div className="rounded-[1.75rem] border border-dashed border-white/10 bg-white/[0.02] p-10 text-center ring-1 ring-white/5">
          <Clock className="mx-auto h-9 w-9 text-slate-600 mb-3 stroke-[1.25]" />
          <h4 className="text-sm font-semibold text-slate-200">Belum Ada Jadwal Fertigasi</h4>
          <p className="mt-1 text-xs text-slate-400 max-w-sm mx-auto leading-relaxed">
            Buat jadwal fertigasi terencana untuk menyiram dan meracik nutrisi otomatis pada jam-jam tertentu.
          </p>
          {onOpenCreate && (
            <button
              type="button"
              onClick={onOpenCreate}
              className="group mt-4 inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/20 pl-4 pr-2 py-1.5 text-xs font-semibold text-emerald-200 transition-all duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] hover:bg-emerald-500/30 active:scale-[0.98]"
            >
              <span>Buat Jadwal Baru</span>
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500/30 text-white">
                <Plus className="h-3 w-3 stroke-[2]" />
              </span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredSchedules.map((s) => {
            const gh = greenhouses.find((g) => g.id === s.ghId);
            const recipe = gh?.recipes?.find((r) => r.id === s.recipeId);
            const opStatus = getScheduleOperationalStatus(s);
            const isMixing = s.kind === "mixing" || s.action === "MIXING";

            return (
              <div
                key={s.id}
                className={`group relative rounded-[1.75rem] p-1.5 transition-all duration-500 ease-[cubic-bezier(0.32,0.72,0,1)] hover:scale-[1.01] ${
                  isMixing
                    ? "border border-cyan-500/25 bg-gradient-to-b from-cyan-950/30 via-cyan-900/10 to-transparent shadow-[0_12px_40px_rgba(6,182,212,0.12)] hover:border-cyan-500/45 hover:shadow-[0_16px_50px_rgba(6,182,212,0.2)]"
                    : "border border-emerald-500/25 bg-gradient-to-b from-emerald-950/30 via-emerald-900/10 to-transparent shadow-[0_12px_40px_rgba(16,185,129,0.12)] hover:border-emerald-500/45 hover:shadow-[0_16px_50px_rgba(16,185,129,0.2)]"
                }`}
              >
                {/* Inner Core Container (Concentric Math Radii: calc(1.75rem - 0.375rem)) */}
                <div className="flex h-full flex-col justify-between rounded-[calc(1.75rem-0.375rem)] bg-[#07131e]/95 p-4.5 border border-white/5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)] space-y-4">
                  <div>
                    {/* Top Row: Greenhouse Badge + JIT Action Badge + Power State */}
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 font-mono text-[10px] font-bold text-slate-300">
                            {gh?.code || s.ghId}
                          </span>

                          {isMixing ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-cyan-500/30 bg-cyan-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-cyan-300 tracking-wider uppercase">
                              <FlaskConical className="h-3 w-3 stroke-[1.5] text-cyan-300" /> Mixing (Peracikan Nutrisi)
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300 tracking-wider uppercase">
                              <Droplets className="h-3 w-3 stroke-[1.5] text-emerald-300" /> Fertigasi
                            </span>
                          )}
                        </div>

                        <h4 className="text-[13px] font-bold text-slate-100 tracking-tight">
                          {s.name}
                        </h4>
                        <p className="text-[11px] text-slate-400 font-medium">
                          {formatHumanTiming(s)}
                        </p>
                      </div>

                      {/* Power Status Badge */}
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold transition ${
                          s.enabled
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                            : "border-white/10 bg-white/5 text-slate-500"
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            s.enabled ? "bg-emerald-400 ring-2 ring-emerald-400/30" : "bg-slate-500"
                          }`}
                        />
                        {s.enabled ? "Aktif" : "Nonaktif"}
                      </span>
                    </div>

                    {/* Clock & Schedule Time Display with JIT Connection */}
                    <div className="mt-3.5 rounded-2xl border border-white/5 bg-black/35 p-3.5 space-y-2.5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.03)]">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-slate-400">
                          {isMixing ? "Waktu Peracikan Central:" : "Waktu Penyaluran GH:"}
                        </span>
                        <div className="flex items-baseline gap-1.5">
                          <span className={`font-mono text-xl font-bold tracking-tight ${isMixing ? "text-cyan-300" : "text-amber-300"}`}>
                            {s.time}
                          </span>
                          {s.nextRun && (
                            <span className="font-mono text-[10px] text-slate-400">
                              ({s.nextRun})
                            </span>
                          )}
                        </div>
                      </div>

                      {/* If this is a mixing job with a linked target fertigation time, show high-end connection pill */}
                      {isMixing && s.targetFertigationTime && (
                        <div className="flex items-center justify-between rounded-xl border border-cyan-500/20 bg-cyan-950/25 px-2.5 py-1.5 text-[11px]">
                          <span className="text-cyan-300/80 font-medium flex items-center gap-1">
                            <ArrowRight className="h-3 w-3 text-cyan-400" />
                            Target Fertigasi:
                          </span>
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-bold text-emerald-300">
                              {s.targetFertigationTime}
                            </span>
                            <span className="rounded-md border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.2 text-[9px] font-mono text-cyan-200">
                              -{s.mixingLeadTimeMinutes || 15}m JIT
                            </span>
                          </div>
                        </div>
                      )}

                      {/* Recipe & Dosing Details */}
                      <div className="flex items-center justify-between text-xs pt-1 border-t border-white/5">
                        <span className="text-slate-400">Resep Nutrisi:</span>
                        <span className="font-semibold text-slate-200 truncate max-w-[170px]" title={recipe?.name || "Nutrisi Standar"}>
                          {recipe?.name || "Nutrisi Standar"}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-400">Target Air Baku:</span>
                        <span className="font-mono font-semibold text-slate-200">
                          {s.targetWaterL && s.targetWaterL > 0 ? `${s.targetWaterL} Liter` : "Data belum tersedia"}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-400">Dosing A / B:</span>
                        <span className="font-mono text-slate-300">
                          {s.dosingAml || s.dosingChannels?.[0]?.requestedMl || recipe?.dosingAml || 0} mL / {s.dosingBml || s.dosingChannels?.[1]?.requestedMl || recipe?.dosingBml || 0} mL
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-xs pt-1 border-t border-white/5">
                        <span className="text-slate-400">Status Operasi:</span>
                        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium ${opStatus.badgeClass}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${opStatus.dotClass}`} />
                          {opStatus.label}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Footer Action: Button-in-Button Toggle */}
                  <div className="flex items-center justify-between border-t border-white/10 pt-3">
                    <span className="font-mono text-[10px] text-slate-500">
                      ID: {s.id.slice(0, 10)}…
                    </span>

                    {onToggleSchedule && (
                      <button
                        type="button"
                        onClick={() => onToggleSchedule(s.id, !s.enabled)}
                        disabled={isActionLoading}
                        className={`group inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold transition-all duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] active:scale-[0.98] ${
                          s.enabled
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:border-emerald-500/50 hover:bg-emerald-500/20"
                            : "border-white/10 bg-white/5 text-slate-400 hover:border-white/20 hover:text-slate-200"
                        }`}
                      >
                        <span className={`flex h-4 w-4 items-center justify-center rounded-full transition-transform duration-300 group-hover:scale-110 ${
                          s.enabled ? "bg-emerald-500/25 text-emerald-200" : "bg-white/10 text-slate-400"
                        }`}>
                          <Power className="h-2.5 w-2.5 stroke-[2]" />
                        </span>
                        <span>{s.enabled ? "Nonaktifkan" : "Aktifkan"}</span>
                      </button>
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
