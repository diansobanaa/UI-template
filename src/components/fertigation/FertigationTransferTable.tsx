"use client";

import React, { useState, useMemo, useEffect, type ReactNode } from "react";
import {
  ArrowRight,
  Calendar,
  CalendarDays,
  Clock,
  Droplets,
  FlaskConical,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import type {
  FertigationSchedule,
  Greenhouse,
  ScheduleActivationState,
  ScheduleBlockedReason,
  TriggerType,
  WaterTransferSchedule,
} from "@/lib/types";
import { formatGreenhouseName } from "@/lib/format";
import { useDeviceClock } from "@/lib/device-clock";
import { useToast } from "@/components/ui/toast";
import { IconButton } from "@/components/ui/primitives";
import { ConfirmDialog } from "@/components/ui/overlay";
import { AddFertigationDrawer } from "@/components/schedule/AddFertigationDrawer";
import {
  complexService,
  greenhouseService,
  scheduleService,
} from "@/lib/services";
import { errorMessage } from "@/lib/errors";
import { esp32Client } from "@/lib/api/esp32-client";
import { isDirectEsp32Enabled } from "@/lib/api/backend-client";
import { buildFertigationPairedRows, calculateWaterTransferNextRun } from "@/lib/fertigationPairedRows";

interface DosingComponentInfo {
  componentId: string;
  name: string;
  channel?: string;
  calibrationId?: string;
  calibrationVersion?: number;
}

const DEFAULT_DOSING_COMPONENTS: DosingComponentInfo[] = [
  { componentId: "dp_a", name: "Dosing Pump A", channel: "A" },
  { componentId: "dp_b", name: "Dosing Pump B", channel: "B" },
];

export interface FertigationTransferTableProps {
  schedules: FertigationSchedule[];
  greenhouses: Greenhouse[];
  transferSchedules?: WaterTransferSchedule[];
  complexId?: string;
  complexName?: string;
  onOpenCreate?: () => void;
  onToggleSchedule?: (id: string, enabled: boolean) => Promise<void> | void;
  isActionLoading?: boolean;
  className?: string;
  todaySchedule?: any[];
  activeJob?: any;
  activeDeliveries?: any[];
}

interface ScheduleRow {
  id: string;
  scheduleId?: string;
  name: string;
  greenhouse: string;
  ghId?: string;
  time: string | undefined;
  trigger?: TriggerType;
  endTime?: string;
  date?: string;
  intervalMin?: number;
  intervalHours?: number;
  repeat: string;
  detail: string;
  lastRun: string | null;
  nextRun: string | null;
  nextMixRun?: string;
  enabled: boolean;
  status: FertigationSchedule["status"];
  statusReason?: string;
  activationState?: ScheduleActivationState;
  blockedReasons?: ScheduleBlockedReason[];
  type: "fertigation" | "water-transfer";
  rawSchedule?: FertigationSchedule;
  kind?: string;
  targetFertigationTime?: string;
  mixingTime?: string;
  mixingLeadTimeMinutes?: number;
  sortKey?: string;
  realOccurrenceState?: string;
}

export function FertigationTransferTable({
  schedules,
  greenhouses,
  transferSchedules = [],
  complexId = "complex-01",
  complexName,
  onOpenCreate,
  onToggleSchedule,
  isActionLoading = false,
  className = "",
  todaySchedule,
  activeJob,
  activeDeliveries,
}: FertigationTransferTableProps) {
  const clock = useDeviceClock();
  const currentMinutes = Math.floor(clock.secondsSinceMidnight / 60);
  const toast = useToast();

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "enabled" | "disabled">("all");
  const [selectedGhFilter, setSelectedGhFilter] = useState<string>("ALL");

  const [fertOpen, setFertOpen] = useState(false);
  const [editFert, setEditFert] = useState<FertigationSchedule | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string; type: "fertigation" | "water-transfer" } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [optimisticDeletedIds, setOptimisticDeletedIds] = useState<Set<string>>(new Set());
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [dosingComponents, setDosingComponents] = useState<DosingComponentInfo[]>(DEFAULT_DOSING_COMPONENTS);

  const effectiveComplexId =
    complexId ||
    (greenhouses[0]?.complexId) ||
    complexService.list()[0]?.id ||
    "complex-01";

  const resolvedComplexCode = useMemo(() => {
    if (complexName) return complexName;
    const c = complexService.get(effectiveComplexId);
    return c?.code || effectiveComplexId || "complex-01";
  }, [complexName, effectiveComplexId]);

  // Load physical dosing components from ESP32 inventory if available
  useEffect(() => {
    let cancelled = false;
    async function loadDosingComponents() {
      if (!isDirectEsp32Enabled()) {
        setDosingComponents(DEFAULT_DOSING_COMPONENTS);
        return;
      }
      try {
        const inventory = await esp32Client.getInventory();
        if (!inventory?.components) {
          setDosingComponents(DEFAULT_DOSING_COMPONENTS);
          return;
        }
        const components = inventory.components
          .filter((c) => ["COMMISSIONED", "ENABLED"].includes(c.lifecycleState))
          .filter((c) => /DOSING/i.test(`${c.role ?? ""} ${c.supportedTypeId ?? ""} ${c.name ?? ""}`))
          .slice(0, 7)
          .map((c) => ({
            componentId: c.componentId,
            name: c.name,
            channel: c.parameters?.channel != null ? String(c.parameters.channel) : undefined,
            calibrationId: typeof c.parameters?.calibrationReference === "string" ? c.parameters.calibrationReference : undefined,
            calibrationVersion: typeof c.parameters?.calibrationVersion === "number" ? c.parameters.calibrationVersion : undefined,
          }));
        if (!cancelled) {
          setDosingComponents(components.length > 0 ? components : DEFAULT_DOSING_COMPONENTS);
        }
      } catch {
        if (!cancelled) setDosingComponents(DEFAULT_DOSING_COMPONENTS);
      }
    }
    loadDosingComponents();
    return () => {
      cancelled = true;
    };
  }, [effectiveComplexId]);

  // Filter raw fertigation schedules based on greenhouse selector and optimistic deletions
  const filteredSchedules = useMemo(() => {
    const active = optimisticDeletedIds.size === 0
      ? schedules
      : schedules.filter((s) => !optimisticDeletedIds.has(s.id) && (!s.linkedScheduleId || !optimisticDeletedIds.has(s.linkedScheduleId)));
    if (selectedGhFilter === "ALL") return active;
    return active.filter((s) => s.ghId === selectedGhFilter);
  }, [schedules, selectedGhFilter, optimisticDeletedIds]);

  // Build combined schedule rows (Fertigation + Water Transfer)
  const runtimeSnapshot = scheduleService.getLatestFertigationRuntimeSnapshot();
  const effectiveTodaySchedule = todaySchedule ?? runtimeSnapshot.todaySchedule;
  const effectiveActiveJob = activeJob ?? runtimeSnapshot.activeJob;
  const effectiveActiveDeliveries = activeDeliveries ?? runtimeSnapshot.activeDeliveries;

  const rows: ScheduleRow[] = useMemo(() => {
    const fertRows = buildFertigationPairedRows(
      filteredSchedules,
      greenhouses,
      currentMinutes,
      clock.date,
      effectiveTodaySchedule,
      effectiveActiveJob,
      effectiveActiveDeliveries
    ) as ScheduleRow[];

    const activeTransfers =
      transferSchedules.length > 0
        ? transferSchedules
        : scheduleService.waterTransferForComplex(effectiveComplexId);

    const transferRows: ScheduleRow[] = activeTransfers.map((t) => ({
      id: t.id,
      name: t.name,
      greenhouse: "Complex",
      time: t.time,
      trigger: (t.trigger as TriggerType) || "specific-time",
      repeat: t.repeat || "Daily",
      detail: `Transfer: ${t.durationMin} min`,
      lastRun: t.lastRun || null,
      nextRun: t.nextRun || calculateWaterTransferNextRun(t, clock.date, currentMinutes),
      enabled: t.enabled,
      status: t.status === "running" ? "scheduled" : (t.status || "scheduled"),
      activationState: t.activationState,
      blockedReasons: t.blockedReasons,
      type: "water-transfer" as const,
    }));

    return [...fertRows, ...transferRows];
  }, [filteredSchedules, transferSchedules, greenhouses, currentMinutes, clock.date, effectiveComplexId, effectiveTodaySchedule, effectiveActiveJob, effectiveActiveDeliveries]);

  // Apply Search Query and Status Filter
  const filteredRows = useMemo(() => {
    return rows
      .filter((r) => {
        const q = query.trim().toLowerCase();
        if (!q) return true;
        return (
          r.name.toLowerCase().includes(q) ||
          (r.trigger && r.trigger.toLowerCase().includes(q)) ||
          (r.repeat && r.repeat.toLowerCase().includes(q))
        );
      })
      .filter((r) => (statusFilter === "all" ? true : statusFilter === "enabled" ? r.enabled : !r.enabled))
      .sort((a, b) => {
        if (a.sortKey && b.sortKey) return a.sortKey.localeCompare(b.sortKey);
        return (a.time ?? "").localeCompare(b.time ?? "");
      });
  }, [rows, query, statusFilter]);

  // Handlers
  const handleOpenAdd = () => {
    setEditFert(null);
    setFertOpen(true);
  };

  const handleEdit = (scheduleId: string) => {
    let s = schedules.find((item) => item.id === scheduleId);
    if (s && (s.kind === "mixing" || s.action === "MIXING") && s.linkedScheduleId) {
      const fertPartner = schedules.find((item) => item.id === s!.linkedScheduleId);
      if (fertPartner) s = fertPartner;
    }
    if (!s) {
      s = schedules.find((item) => item.linkedScheduleId === scheduleId && item.kind !== "mixing");
    }
    if (s) {
      setEditFert(s);
      setFertOpen(true);
    }
  };

  const handleDeleteClick = (id: string, name: string, type: "fertigation" | "water-transfer") => {
    setDeleteTarget({ id, name, type });
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);

    if (target.type === "fertigation") {
      const targetSched = schedules.find((s) => s.id === target.id);
      const linkedId = targetSched?.linkedScheduleId;

      // Optimistically hide immediately from UI (0ms perceived latency)
      setOptimisticDeletedIds((prev) => {
        const next = new Set(prev);
        next.add(target.id);
        if (linkedId) next.add(linkedId);
        return next;
      });

      setDeleting(true);
      try {
        await scheduleService.deleteFertigation(target.id);
        toast(`Jadwal "${target.name}" berhasil dihapus`, "info");
      } catch (err: any) {
        // Rollback optimistic removal if deletion was rejected or failed
        setOptimisticDeletedIds((prev) => {
          const next = new Set(prev);
          next.delete(target.id);
          if (linkedId) next.delete(linkedId);
          return next;
        });
        toast(errorMessage(err), "error");
      } finally {
        setDeleting(false);
      }
    } else {
      toast("Penghapusan Water Transfer belum didukung", "warning");
    }
  };

  const handleToggle = async (id: string, enabled: boolean, type: "fertigation" | "water-transfer") => {
    setTogglingId(id);
    try {
      if (type === "fertigation") {
        if (onToggleSchedule) {
          await onToggleSchedule(id, enabled);
        } else {
          await scheduleService.updateFertigation(id, {
            enabled,
            status: enabled ? "scheduled" : "disabled",
          });
          toast(
            enabled ? "Jadwal fertigasi diaktifkan" : "Jadwal fertigasi dinonaktifkan",
            enabled ? "success" : "info"
          );
        }
      }
    } catch (err: any) {
      toast(errorMessage(err), "error");
    } finally {
      setTogglingId(null);
    }
  };

  const handleFertSubmit = async (
    input: Omit<FertigationSchedule, "id">,
    initial: FertigationSchedule | null
  ) => {
    try {
      if (initial) {
        await scheduleService.updateFertigation(initial.id, input);
        toast(`Jadwal Fertigasi "${input.name}" berhasil diperbarui`, "success");
      } else {
        await scheduleService.createFertigation(input);
        toast(`Jadwal Fertigasi "${input.name}" berhasil dibuat`, "success");
      }
      setFertOpen(false);
      setEditFert(null);
    } catch (err: any) {
      toast(errorMessage(err), "error");
    }
  };

  const handleAddWaterTransfer = () => {
    toast("Form Water Transfer belum diimplementasikan di controller ini", "info");
  };

  // Determine active target greenhouse for drawer
  const targetGhForFert = useMemo(() => {
    if (editFert) {
      return (
        greenhouses.find((g) => g.id === editFert.ghId) ||
        greenhouseService.get(editFert.ghId) ||
        greenhouses[0]
      );
    }
    if (selectedGhFilter !== "ALL") {
      const match = greenhouses.find((g) => g.id === selectedGhFilter);
      if (match) return match;
    }
    return (
      greenhouses[0] ||
      (effectiveComplexId ? greenhouseService.byComplex(effectiveComplexId)[0] : undefined)
    );
  }, [editFert, selectedGhFilter, greenhouses]);

  return (
    <>
      {/* Outer Shell (Double-Bezel Architecture) */}
      <div
        className={`relative overflow-hidden rounded-[2rem] border border-slate-800/80 bg-gradient-to-b from-[#0e1d2e] via-[#091522] to-[#060e18] p-1.5 shadow-[0_20px_60px_rgba(0,0,0,0.45)] ring-1 ring-white/5 ${className}`}
      >
        {/* Inner Core Container */}
        <div className="rounded-[calc(2rem-0.375rem)] bg-[#0a1827]/90 p-3.5 sm:p-6 backdrop-blur-xl border border-white/5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)] space-y-5">
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-blue-400/20 bg-blue-500/10 text-blue-300 shadow-[0_0_15px_rgba(59,130,246,0.15)]">
                <Droplets className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm sm:text-base font-bold tracking-tight text-slate-100 flex items-center gap-2 flex-wrap">
                  <span>Jadwal Fertigasi &amp; Mixing — {resolvedComplexCode}</span>
                  <span className="rounded-full border border-blue-500/30 bg-blue-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-blue-300">
                    {rows.length} Jadwal
                  </span>
                </h3>
                <p className="mt-0.5 text-xs text-slate-400 font-medium">
                  Daftar terpadu jadwal fertigasi (distribusi nutrisi), mixing (persiapan central dosing 15 menit sebelumnya), dan transfer air baku
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <ActionButton tone="blue" onClick={handleOpenAdd}>
                <Plus className="h-3.5 w-3.5" /> Buat Jadwal Fertigasi
              </ActionButton>
            </div>
          </div>

          {/* Search, Status Filter & Multi-GH selector */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search schedules…"
                  className="h-10 w-full rounded-xl border border-slate-700/80 bg-[#091524] px-3 pl-8.5 text-[12px] font-medium text-slate-200 outline-none transition placeholder:text-slate-600 hover:border-slate-600 focus:border-blue-500/50 focus:ring-2 focus:ring-blue-500/10"
                />
              </div>

              <div className="relative w-full sm:w-36">
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
                  className="h-10 w-full sm:w-36 appearance-none rounded-xl border border-slate-700/80 bg-[#091524] px-3.5 pr-8 text-[12px] font-medium text-slate-200 outline-none transition hover:border-slate-600 focus:border-blue-500/50 focus:ring-2 focus:ring-blue-500/10 cursor-pointer"
                >
                  <option value="all">All statuses</option>
                  <option value="enabled">Enabled</option>
                  <option value="disabled">Disabled</option>
                </select>
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">⌄</span>
              </div>
            </div>

            {greenhouses.length > 1 && (
              <div className="flex rounded-full border border-slate-800 bg-slate-900/80 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setSelectedGhFilter("ALL")}
                  className={`rounded-full px-3 py-1 font-semibold transition ${selectedGhFilter === "ALL"
                      ? "bg-slate-800 text-slate-100 shadow-sm"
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
                    className={`rounded-full px-3 py-1 font-semibold transition ${selectedGhFilter === g.id
                        ? "bg-blue-600/80 text-white shadow-sm"
                        : "text-slate-400 hover:text-slate-200"
                      }`}
                  >
                    {g.code || g.id}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Unified Schedule Table */}
          {filteredRows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-[#081320]/60 px-4 py-8 text-center">
              <Clock className="mx-auto mb-2 h-8 w-8 text-slate-600" />
              <p className="text-[13px] font-medium text-slate-400">
                {rows.length === 0
                  ? "No fertigation & transfer schedules configured."
                  : "No schedules match your search or filter."}
              </p>
              {rows.length === 0 ? (
                <button
                  type="button"
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3.5 py-1.5 text-xs font-semibold text-blue-300 transition hover:bg-blue-500/20"
                  onClick={handleOpenAdd}
                >
                  <Plus className="h-3.5 w-3.5" /> Add Fertigation Schedule
                </button>
              ) : (
                <button
                  type="button"
                  className="mt-3 rounded-lg border border-slate-800 bg-[#0d1929] px-3 py-1.5 text-[11px] font-semibold text-slate-400 transition hover:border-slate-700 hover:bg-slate-800/70 hover:text-slate-200"
                  onClick={() => {
                    setQuery("");
                    setStatusFilter("all");
                  }}
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <div className="scroll-thin overflow-x-auto rounded-xl border border-slate-800/80 bg-[#08121e]/50">
              <table className="w-full min-w-[980px] text-[12px]">
                <thead>
                  <tr className="border-b border-slate-800/90 text-left text-[9px] uppercase tracking-[0.14em] text-slate-500 bg-slate-900/50">
                    <th className="px-4 py-3 font-semibold">Task</th>
                    <th className="px-4 py-3 font-semibold">Greenhouse</th>
                    <th className="px-4 py-3 font-semibold">Trigger / Schedule Time</th>
                    <th className="px-4 py-3 font-semibold">Repeat</th>
                    <th className="px-4 py-3 font-semibold">Last Run</th>
                    <th className="px-4 py-3 font-semibold">Next Run</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 font-semibold">Enabled</th>
                    <th className="px-4 py-3 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {filteredRows.map((r) => {
                    const isMixing = r.type === "fertigation" && (r.rawSchedule?.kind === "mixing" || r.rawSchedule?.action === "MIXING");
                    return (
                      <tr
                        key={r.id}
                        className={`transition-colors duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] hover:bg-slate-800/35 ${r.enabled ? "" : "opacity-45"
                          } ${r.type === "water-transfer" ? "bg-indigo-950/15" : isMixing ? "bg-cyan-950/10" : ""}`}
                      >
                        <td className="px-4 py-3.5">
                          <div className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-100">
                            {r.type === "water-transfer" && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[9px] font-bold text-indigo-300 tracking-wider uppercase">
                                <RefreshCw className="h-2.5 w-2.5 text-indigo-300 shrink-0" /> TRANSFER
                              </span>
                            )}
                            {r.type === "fertigation" && isMixing && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-cyan-500/30 bg-cyan-500/15 px-2 py-0.5 font-mono text-[9px] font-bold text-cyan-300 tracking-wider uppercase">
                                <FlaskConical className="h-2.5 w-2.5 text-cyan-300 stroke-[1.5] shrink-0" /> MIXING
                              </span>
                            )}
                            {r.type === "fertigation" && !isMixing && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 font-mono text-[9px] font-bold text-emerald-300 tracking-wider uppercase">
                                <Droplets className="h-2.5 w-2.5 text-emerald-300 stroke-[1.5] shrink-0" /> FERTIGASI
                              </span>
                            )}
                            <span>{r.name}</span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400">{r.detail}</div>
                          {r.type === "fertigation" && r.mixingTime && (
                            <div className="mt-1 flex items-center gap-1.5 font-mono text-[10px] text-cyan-300/90">
                              <FlaskConical className="h-2.5 w-2.5 text-cyan-400 shrink-0" />
                              Persiapan Central Dosing: <span className="font-bold text-cyan-200">{r.mixingTime}</span>
                              <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1 text-[9px] text-cyan-200">
                                -{r.rawSchedule?.mixingLeadTimeMinutes || r.mixingLeadTimeMinutes || 15}m JIT
                              </span>
                            </div>
                          )}
                          {isMixing && r.rawSchedule?.targetFertigationTime && (
                            <div className="mt-1 flex items-center gap-1.5 font-mono text-[10px] text-cyan-300/90">
                              <ArrowRight className="h-2.5 w-2.5 text-cyan-400 shrink-0" />
                              Target Fertigasi: <span className="font-bold text-emerald-300">{r.rawSchedule.targetFertigationTime}</span>
                              <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1 text-[9px] text-cyan-200">
                                -{r.rawSchedule.mixingLeadTimeMinutes || 15}m JIT
                              </span>
                            </div>
                          )}
                          {(r.status === "blocked" || r.activationState === "BLOCKED") &&
                            r.blockedReasons &&
                            r.blockedReasons.length > 0 && (
                              <div className="mt-1.5 inline-flex items-center gap-1.5 rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                                <span>⚠</span>
                                <span>{r.blockedReasons[0].message}</span>
                              </div>
                            )}
                        </td>
                        <td className="px-4 py-3.5 font-medium text-slate-300">{r.greenhouse}</td>
                        <td className="px-4 py-3.5">
                          <div className="flex flex-col gap-1.5 items-start">
                            {r.rawSchedule?.isFallback ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-rose-400/30 bg-rose-500/15 px-2 py-0.5 font-mono text-[9px] font-bold text-rose-300 tracking-wider uppercase">
                                <Droplets className="h-2.5 w-2.5 text-rose-300 shrink-0" /> STANDBY FLUSH
                              </span>
                            ) : r.type === "water-transfer" ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[9px] font-bold text-indigo-300 tracking-wider uppercase">
                                <Clock className="h-2.5 w-2.5 text-indigo-300 shrink-0" /> SPECIFIC TIME
                              </span>
                            ) : r.trigger === "interval" ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-sky-400/30 bg-sky-500/15 px-2 py-0.5 font-mono text-[9px] font-bold text-sky-300 tracking-wider uppercase">
                                <RefreshCw className="h-2.5 w-2.5 text-sky-300 shrink-0" /> INTERVAL
                              </span>
                            ) : r.trigger === "days-of-week" ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-purple-400/30 bg-purple-500/15 px-2 py-0.5 font-mono text-[9px] font-bold text-purple-300 tracking-wider uppercase">
                                <Calendar className="h-2.5 w-2.5 text-purple-300 shrink-0" /> DAYS OF WEEK
                              </span>
                            ) : r.trigger === "specific-date" ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-500/15 px-2 py-0.5 font-mono text-[9px] font-bold text-amber-300 tracking-wider uppercase">
                                <CalendarDays className="h-2.5 w-2.5 text-amber-300 shrink-0" /> SPECIFIC DATE
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 font-mono text-[9px] font-bold text-emerald-300 tracking-wider uppercase">
                                <Clock className="h-2.5 w-2.5 text-emerald-300 shrink-0" /> SPECIFIC TIME
                              </span>
                            )}

                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[11px] font-bold tracking-tight shadow-sm ${
                                  r.type === "water-transfer"
                                    ? "border-indigo-400/20 bg-indigo-500/10 text-indigo-300"
                                    : isMixing
                                      ? "border-cyan-400/25 bg-cyan-500/10 text-cyan-300 shadow-[0_0_10px_rgba(6,182,212,0.1)]"
                                      : "border-emerald-400/25 bg-emerald-500/10 text-emerald-300 shadow-[0_0_10px_rgba(16,185,129,0.1)]"
                                }`}
                              >
                                <Clock className="h-3 w-3 stroke-[1.5]" />
                                <span>{r.time || "--:--"}</span>
                                {r.trigger === "interval" && r.endTime && (
                                  <span className="text-slate-400 font-normal">s/d {r.endTime}</span>
                                )}
                              </span>
                              {r.trigger === "specific-date" && r.date && (
                                <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
                                  {r.date}
                                </span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3.5 text-slate-300">{r.repeat}</td>
                        <td className="px-4 py-3.5 text-slate-500 font-mono text-[11px]">{r.lastRun ?? "–"}</td>
                        <td className="px-4 py-3.5 font-medium text-slate-300 font-mono text-[11px]">
                          {r.status === "running" && (r.nextRun === "Running now" || r.nextRun?.includes("Running")) ? (
                            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5 font-semibold text-emerald-300 animate-pulse">
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                              Running now
                            </span>
                          ) : r.realOccurrenceState === "AWAITING_DECISION" ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-amber-300 font-sans text-[10px] font-semibold">
                              ⚠ Menunggu Keputusan
                            </span>
                          ) : (
                            <div>
                              <div className="font-semibold text-slate-200">{r.nextRun ?? "–"}</div>
                              {r.type === "fertigation" && r.mixingTime && r.nextRun && !r.nextRun.includes("Running") && r.nextRun !== "–" && (
                                <div className="text-[10px] text-cyan-400/80 font-mono mt-0.5">
                                  Mix: {r.mixingTime} (-{r.rawSchedule?.mixingLeadTimeMinutes || r.mixingLeadTimeMinutes || 15}m)
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex flex-col items-start gap-1">
                            <StatusPill status={r.status === "running" && (!r.nextRun || !r.nextRun.includes("Running")) ? "scheduled" : r.status} />
                            {r.statusReason && (r.status === "waiting" || r.status === "failed" || r.status === "cancelled" || r.status === "missed") && (
                              <span className="max-w-[210px] text-[10px] leading-snug text-slate-400">
                                {r.statusReason}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3.5">
                          <ScheduleToggle
                            checked={r.enabled}
                            onChange={(v) => handleToggle(r.scheduleId || r.id, v, r.type)}
                            disabled={togglingId === (r.scheduleId || r.id) || isActionLoading}
                          />
                        </td>
                        <td className="px-4 py-3.5 text-right">
                          <div className="flex justify-end gap-1">
                            {r.type === "fertigation" && (
                              <IconButton
                                aria-label="Edit"
                                title="Edit"
                                onClick={() => handleEdit(r.scheduleId || r.id)}
                                className="text-slate-400 hover:bg-blue-500/10 hover:text-blue-300"
                              >
                                <Pencil className="h-4 w-4" />
                              </IconButton>
                            )}
                            <IconButton
                              aria-label="Delete"
                              title="Delete"
                              onClick={() => handleDeleteClick(r.scheduleId || r.id, r.name, r.type)}
                              className="text-slate-400 hover:bg-red-500/10 hover:text-red-300"
                            >
                              <Trash2 className="h-4 w-4" />
                            </IconButton>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Drawer for Adding / Editing Fertigation Schedule */}
      {targetGhForFert && (
        <AddFertigationDrawer
          open={fertOpen}
          onClose={() => {
            setFertOpen(false);
            setEditFert(null);
          }}
          ghId={targetGhForFert.id}
          ghCode={targetGhForFert.code}
          recipes={targetGhForFert.recipes || []}
          dosingComponents={dosingComponents}
          initial={editFert}
          tankCapacityL={targetGhForFert.telemetry?.tankCapacityL || 80}
          onSubmit={handleFertSubmit}
        />
      )}

      {/* Confirmation Dialog for Deleting Schedule */}
      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        onConfirm={handleDeleteConfirm}
        loading={deleting}
        title="Delete Schedule"
        message={`Apakah Anda yakin ingin menghapus jadwal "${deleteTarget?.name}"? Tindakan ini tidak dapat dibatalkan.`}
        confirmLabel="Hapus"
        danger
      />
    </>
  );
}

function ActionButton({
  children,
  tone = "blue",
  size = "md",
  className = "",
  onClick,
  disabled = false,
}: {
  children: ReactNode;
  tone?: "blue" | "cyan" | "green" | "violet" | "slate";
  size?: "sm" | "md";
  className?: string;
  onClick?: () => void;
  disabled?: boolean;
}) {
  const tones = {
    blue: "border-blue-400/30 bg-gradient-to-r from-blue-600/90 to-blue-500/80 text-blue-50 shadow-[0_8px_24px_rgba(37,99,235,0.22)] hover:border-blue-300/40 hover:from-blue-500 hover:to-blue-400",
    cyan: "border-cyan-400/30 bg-gradient-to-r from-cyan-600/85 to-cyan-500/75 text-cyan-50 shadow-[0_8px_24px_rgba(6,182,212,0.22)] hover:border-cyan-300/40 hover:from-cyan-500 hover:to-cyan-400",
    green: "border-emerald-400/30 bg-gradient-to-r from-emerald-600/85 to-teal-500/75 text-emerald-50 shadow-[0_8px_24px_rgba(16,185,129,0.22)] hover:border-emerald-300/40 hover:from-emerald-500 hover:to-emerald-400",
    violet: "border-violet-400/30 bg-gradient-to-r from-violet-600/85 to-purple-500/75 text-violet-50 shadow-[0_8px_24px_rgba(139,92,246,0.22)] hover:border-violet-300/40 hover:from-violet-500 hover:to-violet-400",
    slate: "border-slate-700 bg-slate-800/60 text-slate-200 hover:bg-slate-700/70 hover:text-white",
  }[tone];
  const sizing = size === "sm" ? "h-9 px-3.5 text-[11px]" : "h-10 px-4 text-[12px]";
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`group inline-flex items-center justify-center gap-2 rounded-full border font-semibold tracking-tight transition-all duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 ${sizing} ${tones} ${className}`}
    >
      {children}
    </button>
  );
}

function StatusPill({ status }: { status: FertigationSchedule["status"] }) {
  const config: Record<FertigationSchedule["status"], string> = {
    completed: "border-emerald-400/20 bg-emerald-500/10 text-emerald-300",
    scheduled: "border-blue-400/20 bg-blue-500/10 text-blue-300",
    running: "border-cyan-400/25 bg-cyan-500/10 text-cyan-300",
    waiting: "border-amber-400/30 bg-amber-500/12 text-amber-200",
    missed: "border-red-400/20 bg-red-500/10 text-red-300",
    failed: "border-rose-400/25 bg-rose-500/15 text-rose-300",
    cancelled: "border-slate-500/30 bg-slate-700/35 text-slate-300",
    disabled: "border-slate-700 bg-slate-800/50 text-slate-500",
    blocked: "border-amber-400/30 bg-amber-500/15 text-amber-300",
    draft: "border-slate-600/30 bg-slate-700/20 text-slate-400",
    invalid: "border-rose-400/30 bg-rose-500/15 text-rose-300",
  };
  const labels: Record<FertigationSchedule["status"], string> = {
    completed: "Completed",
    scheduled: "Scheduled",
    running: "Running",
    waiting: "Waiting for Fertigate",
    missed: "Missed",
    failed: "Failed",
    cancelled: "Cancelled",
    disabled: "Disabled",
    blocked: "Blocked (No Hardware)",
    draft: "Draft",
    invalid: "Invalid",
  };
  const dot: Record<FertigationSchedule["status"], string> = {
    completed: "bg-emerald-400",
    scheduled: "bg-blue-400",
    running: "bg-cyan-300 animate-pulse",
    waiting: "bg-amber-300 animate-pulse",
    missed: "bg-red-400",
    failed: "bg-rose-400",
    cancelled: "bg-slate-400",
    disabled: "bg-slate-500",
    blocked: "bg-amber-400 animate-pulse",
    draft: "bg-slate-400",
    invalid: "bg-rose-400",
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold ${config[status] ?? config.scheduled
        }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dot[status] ?? dot.scheduled}`} />
      {labels[status] ?? status}
    </span>
  );
}

function ScheduleToggle({
  checked,
  onChange,
  disabled = false,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={checked ? "Disable schedule" : "Enable schedule"}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-5 w-9 rounded-full border transition cursor-pointer ${checked ? "border-blue-400/30 bg-blue-500" : "border-slate-700 bg-slate-800"
        } disabled:opacity-40 disabled:cursor-not-allowed`}
    >
      <span
        className={`absolute top-0.5 h-4 w-4 rounded-full shadow-sm transition ${checked ? "left-[18px] bg-white" : "left-0.5 bg-slate-500"
          }`}
      />
    </button>
  );
}
