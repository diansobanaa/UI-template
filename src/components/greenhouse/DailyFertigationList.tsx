"use client";

import React from "react";
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  Droplets,
  FlaskConical,
  Truck,
  Sparkles,
} from "lucide-react";

export type DailyItemStatus =
  | "menunggu-mixing"   // Belum diracik, di queue mixing
  | "mixing"            // Sedang diracik
  | "ready"             // Tong ready, menunggu jadwal
  | "delivering"        // Sedang distribusi
  | "selesai"           // Selesai
  | "gagal";            // Gagal

export interface DailyFertigationItem {
  id: string;
  time: string;          // "06:00"
  ghId: string;
  ghCode: string;
  recipeName: string;
  targetWaterL: number;
  status: DailyItemStatus;
  tankReady?: boolean;
}

const STATUS_CONFIG: Record<
  DailyItemStatus,
  { label: string; icon: React.ComponentType<{ className?: string }>; classes: string; dotColor: string }
> = {
  "menunggu-mixing": {
    label: "Menunggu Mixing",
    icon: Clock,
    classes: "border-white/10 bg-white/[0.03] text-slate-400",
    dotColor: "bg-slate-500",
  },
  "mixing": {
    label: "Sedang Mixing",
    icon: FlaskConical,
    classes: "border-cyan-500/40 bg-cyan-500/15 text-cyan-300 shadow-[0_0_12px_rgba(6,182,212,0.18)]",
    dotColor: "bg-cyan-400 ring-4 ring-cyan-400/20",
  },
  "ready": {
    label: "Ready to Fertigate",
    icon: CheckCircle2,
    classes: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 shadow-[0_0_12px_rgba(16,185,129,0.18)]",
    dotColor: "bg-emerald-400 ring-4 ring-emerald-400/20",
  },
  "delivering": {
    label: "Distributing",
    icon: Truck,
    classes: "border-purple-500/40 bg-purple-500/15 text-purple-300 shadow-[0_0_12px_rgba(168,85,247,0.18)]",
    dotColor: "bg-purple-400 ring-4 ring-purple-400/20",
  },
  "selesai": {
    label: "Selesai",
    icon: CheckCircle2,
    classes: "border-emerald-500/30 bg-emerald-950/20 text-emerald-300",
    dotColor: "bg-emerald-500",
  },
  "gagal": {
    label: "Gagal",
    icon: Clock,
    classes: "border-rose-500/40 bg-rose-500/15 text-rose-300",
    dotColor: "bg-rose-500",
  },
};

export function DailyFertigationList({
  items,
  dateLabel,
}: {
  items: DailyFertigationItem[];
  dateLabel?: string;
}) {
  const sorted = [...items].sort((a, b) => a.time.localeCompare(b.time));

  return (
    <div className="relative overflow-hidden rounded-[2rem] border border-white/10 bg-gradient-to-b from-[#0b2027] via-[#07171e] to-[#040e13] p-1.5 shadow-[0_20px_50px_rgba(0,0,0,0.35)] ring-1 ring-white/5">
      {/* Inner Core Container */}
      <div className="rounded-[calc(2rem-0.375rem)] bg-[#07161e]/90 p-5 sm:p-6 border border-white/5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]">
        {/* Header */}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-blue-400/20 bg-blue-500/10 text-blue-300 shadow-[0_0_15px_rgba(59,130,246,0.15)] ring-1 ring-white/5">
              <CalendarClock className="h-5 w-5 stroke-[1.5]" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <span className="rounded-full border border-blue-500/30 bg-blue-500/15 px-2.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.2em] font-semibold text-blue-300">
                  DAILY DISPATCH
                </span>
                <h3 className="font-bold text-white tracking-tight">Jadwal Fertigasi Hari Ini</h3>
              </div>
              <p className="mt-0.5 text-xs text-slate-400 font-medium">
                {dateLabel || "Autoritatif Telemetri"} • <span className="font-mono text-slate-300">{sorted.length}</span> eksekusi terjadwal
              </p>
            </div>
          </div>
        </div>

        {sorted.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] p-8 text-center ring-1 ring-white/5">
            <CalendarClock className="mx-auto mb-2 h-8 w-8 text-slate-600 stroke-[1.25]" />
            <p className="font-semibold text-slate-300 text-sm">Tidak ada jadwal hari ini</p>
            <p className="mt-1 text-xs text-slate-500">Buat jadwal untuk mengisi daftar eksekusi harian otomatis.</p>
          </div>
        ) : (
          <div className="relative space-y-0">
            {/* Timeline vertical track */}
            <div className="absolute bottom-5 left-[58px] top-4 w-px bg-gradient-to-b from-white/20 via-white/10 to-transparent" />

            {sorted.map((item) => {
              const cfg = STATUS_CONFIG[item.status];
              const Icon = cfg.icon;
              const isActive = item.status === "mixing" || item.status === "delivering";

              return (
                <div key={item.id} className="relative flex gap-4 py-3.5">
                  {/* Monospace Timestamp */}
                  <div className="w-16 shrink-0 pt-1 text-right">
                    <div className="font-mono text-sm font-bold tracking-tight text-white">{item.time}</div>
                  </div>

                  {/* Concentric Timeline Node */}
                  <div className="relative z-10 flex shrink-0 items-start justify-center pt-1" style={{ width: 28 }}>
                    <span
                      className={`flex h-6 w-6 items-center justify-center rounded-full border transition-all duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] ${
                        isActive
                          ? "border-cyan-400/80 bg-cyan-950/80 shadow-[0_0_12px_rgba(6,182,212,0.5)]"
                          : item.status === "selesai" || item.status === "ready"
                          ? "border-emerald-500/80 bg-emerald-950/80 shadow-[0_0_10px_rgba(16,185,129,0.3)]"
                          : "border-white/15 bg-black/60"
                      }`}
                    >
                      <span className={`h-2 w-2 rounded-full transition-all duration-300 ${cfg.dotColor}`} />
                    </span>
                  </div>

                  {/* High-End Event Card */}
                  <div className="min-w-0 flex-1">
                    <div
                      className={`rounded-2xl border p-4 transition-all duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] hover:scale-[1.005] ${
                        isActive
                          ? "border-cyan-500/35 bg-cyan-950/20 shadow-[0_8px_30px_rgba(6,182,212,0.12)]"
                          : "border-white/5 bg-white/[0.025] hover:border-white/10 hover:bg-white/[0.04]"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 font-mono text-[10px] font-bold text-slate-200">
                            {item.ghCode}
                          </span>
                          <span className="text-sm font-bold text-slate-100 tracking-tight">{item.recipeName}</span>
                        </div>

                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold tracking-wide uppercase ${cfg.classes}`}
                        >
                          <Icon className="h-3 w-3 stroke-[1.5]" />
                          {cfg.label}
                        </span>
                      </div>

                      <div className="mt-2.5 flex items-center gap-4 text-xs text-slate-400 font-mono">
                        <span className="flex items-center gap-1.5">
                          <Droplets className="h-3.5 w-3.5 text-blue-400 stroke-[1.5]" />
                          {item.targetWaterL} Liter Air Baku
                        </span>
                        {item.tankReady && (
                          <span className="flex items-center gap-1.5 text-emerald-300 font-semibold">
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 stroke-[1.5]" />
                            Tangki GH Siap
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
