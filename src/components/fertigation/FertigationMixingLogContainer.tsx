"use client";

import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import {
  Play,
  RefreshCw,
  Terminal,
  Wrench,
  Trash2,
  X,
  Code2,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useToast } from "@/components/ui/toast";
import { ConfirmDialog } from "@/components/ui/overlay";
import { resolveFertigationError, type FertigationErrorInfo } from "@/lib/fertigationErrorMap";
import {
  buildCleanOperationalLogs,
  type CleanOperationalLogEntry,
} from "@/lib/mixingLifecyclePhases";
import { esp32Client } from "@/lib/api/esp32-client";
import { greenhouseService, complexService } from "@/lib/services";
import { formatGreenhouseName } from "@/lib/format";
import { subscribeOperationalState } from "@/lib/operational-state";
import type { Greenhouse, FertigationSchedule } from "@/lib/types";

export type OperationType = "MIXING" | "FERTIGATION";
export type OperationStatus =
  | "COMPLETED"
  | "FAILED"
  | "ABORTED"
  | "RUNNING"
  | "PAUSED"
  | "SKIPPED"
  | "AWAITING_DECISION";

export interface FertigationMixingLogItem {
  id: string;
  occurrenceId?: string;
  timestamp: string;
  timestampMs: number;
  type: OperationType;
  ghId: string;
  ghCode: string;
  ghName: string;
  recipeName: string;
  targetWaterL: number;
  actualWaterL?: number;
  dosingAml?: number;
  dosingBml?: number;
  targetEc?: string;
  targetPpm?: number;
  deliveryPumpId?: string;
  status: OperationStatus;
  durationSec?: number;
  errorCode?: string;
  affectedComponent?: string;
  failureReason?: string;
  diagnostic?: FertigationErrorInfo;
  source: "ESP32_EVENT" | "ESP32_OCCURRENCE" | "ESP32_DELIVERY" | "STORED_HISTORY";
}

export interface FertigationMixingLogContainerProps {
  complexId?: string;
  complexName?: string;
  selectedGhId?: string;
  greenhouses?: Greenhouse[];
  schedules?: FertigationSchedule[];
  todaySchedule?: any[];
  activeDeliveries?: any[];
  className?: string;
  onOccurrenceDecision?: (occurrenceId: string, decision: "continue" | "skip") => Promise<void>;
}

const STORAGE_KEY = "agrotech_fertigation_mixing_logs_v4";
const RESET_CUTOFF_KEY = "agrotech_fertigation_logs_reset_cutoff_ms";
const PAIRS_PER_BATCH = 10;
const ITEMS_PER_BATCH = PAIRS_PER_BATCH * 2; // 10 pasangan mixing & fertigasi = 20 item log

function formatCompactDuration(sec: number | null | undefined): string | null {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec <= 0) return null;
  const total = Math.round(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  if (mins <= 0) return `${rem} dtk`;
  return rem > 0 ? `${mins} mnt ${rem} dtk` : `${mins} mnt`;
}

const FertigationMixingLogContainerComponent: React.FC<FertigationMixingLogContainerProps> = ({
  complexId,
  complexName,
  selectedGhId,
  greenhouses = [],
  schedules = [],
  todaySchedule = [],
  activeDeliveries = [],
  className = "",
  onOccurrenceDecision,
}) => {
  const navigate = useNavigate();
  const toast = useToast();
  const [resetConfirmOpen, setResetConfirmOpen] = useState<boolean>(false);
  const [decisionInProgress, setDecisionInProgress] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"OPERATIONAL" | "HISTORY" | "DIAGNOSTIC">("OPERATIONAL");

  // Active filter states
  const [filterType, setFilterType] = useState<"ALL" | "MIXING" | "FERTIGATION" | "FAILED">("ALL");
  const [selectedGhFilter, setSelectedGhFilter] = useState<string>(selectedGhId || "ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [rawEsp32Events, setRawEsp32Events] = useState<any[]>([]);
  const [visibleLimit, setVisibleLimit] = useState<number>(ITEMS_PER_BATCH);

  // Reset lazy load limit whenever filter or view mode changes
  useEffect(() => {
    setVisibleLimit(ITEMS_PER_BATCH);
  }, [viewMode, filterType, selectedGhFilter, searchQuery]);

  // Reset cutoff timestamp: occurrences or events prior to this instant are excluded
  const [resetCutoff, setResetCutoff] = useState<number>(() => {
    try {
      const savedCutoff = localStorage.getItem(RESET_CUTOFF_KEY);
      if (savedCutoff) {
        return parseInt(savedCutoff, 10);
      }
      const now = Date.now();
      localStorage.setItem(RESET_CUTOFF_KEY, String(now));
      localStorage.removeItem("agrotech_fertigation_mixing_logs_v1");
      localStorage.removeItem("agrotech_fertigation_mixing_logs_v2");
      localStorage.removeItem("agrotech_fertigation_mixing_logs_v3");
      return now;
    } catch {
      return 0;
    }
  });

  // Deduplicated persisted terminal summaries (keyed by dedupKey)
  const [persistedSummaries, setPersistedSummaries] = useState<CleanOperationalLogEntry[]>(() => {
    try {
      const cutoff = parseInt(localStorage.getItem(RESET_CUTOFF_KEY) || "0", 10);
      const saved = localStorage.getItem(STORAGE_KEY);
      if (!saved) return [];
      const parsed: CleanOperationalLogEntry[] = JSON.parse(saved);
      if (!Array.isArray(parsed)) return [];
      const now = Date.now();
      const map = new Map<string, CleanOperationalLogEntry>();
      parsed.forEach((item) => {
        if (!item || !item.dedupKey) return;
        if ((item.timestampMs || 0) <= cutoff || (item.timestampMs || 0) > now + 120000) return;
        map.set(item.dedupKey, item);
      });
      return Array.from(map.values()).sort((a, b) => b.timestampMs - a.timestampMs);
    } catch {
      return [];
    }
  });

  useEffect(() => {
    if (selectedGhId) {
      setSelectedGhFilter(selectedGhId);
    }
  }, [selectedGhId]);

  // Stabilize greenhouses reference across parent re-renders
  const greenhouseKey = (greenhouses || []).map((g) => g.id).join(",");
  const lastGreenhousesRef = useRef<Greenhouse[]>(greenhouses || []);
  const lastGreenhouseKeyRef = useRef<string>(greenhouseKey);

  if (greenhouseKey !== lastGreenhouseKeyRef.current) {
    lastGreenhouseKeyRef.current = greenhouseKey;
    lastGreenhousesRef.current = greenhouses || [];
  }
  const stableGreenhouses = lastGreenhousesRef.current;

  const effectiveGreenhouses: Greenhouse[] = useMemo(() => {
    if (stableGreenhouses && stableGreenhouses.length > 0) return stableGreenhouses;
    const cid = complexId || complexService.list()[0]?.id;
    return cid ? greenhouseService.byComplex(cid) : [];
  }, [stableGreenhouses, complexId]);

  const normalizedGreenhouses = useMemo(
    () =>
      effectiveGreenhouses.map((g, idx) => ({
        id: g.id,
        code: g.code || g.id,
        name: formatGreenhouseName(g, idx),
        recipes: g.recipes,
      })),
    [effectiveGreenhouses]
  );

  const resolvedComplexCode = useMemo(() => {
    if (complexName) return complexName;
    const cid = complexId || complexService.list()[0]?.id;
    const c = cid ? complexService.get(cid) : undefined;
    return c?.name || c?.code || cid || "Complex-01";
  }, [complexName, complexId]);

  const highestSequenceRef = useRef<number>(0);
  const lastFetchTimeRef = useRef<number>(0);
  const isFetchingRef = useRef<boolean>(false);
  const prevGhIdRef = useRef<string | undefined>(selectedGhId);

  // Reset sequence tracker if greenhouse filter changes
  useEffect(() => {
    if (prevGhIdRef.current !== selectedGhId) {
      prevGhIdRef.current = selectedGhId;
      highestSequenceRef.current = 0;
    }
  }, [selectedGhId]);

  const fetchEsp32Events = useCallback(
    async (isManual = false) => {
      const now = Date.now();
      // Throttle automatic background polling to at most once every 4 seconds
      if (!isManual && now - lastFetchTimeRef.current < 4000) {
        return;
      }
      if (isFetchingRef.current) return;
      isFetchingRef.current = true;
      lastFetchTimeRef.current = now;

      if (isManual) setIsRefreshing(true);
      try {
        // Incremental Delta Fetching: pass highestSequence as cursor so ESP32 only returns new events
        const cursor = highestSequenceRef.current > 0 ? String(highestSequenceRef.current) : undefined;
        const resp = await esp32Client.getLogs(cursor, selectedGhId || undefined, 60);
        const events = resp?.events || (resp as any)?.items || [];
        if (Array.isArray(events) && events.length > 0) {
          let maxSeq = highestSequenceRef.current;
          events.forEach((e: any) => {
            const seq = Number(e?.sequence ?? e?.seq ?? 0);
            if (seq > maxSeq) maxSeq = seq;
          });
          const respLatest = Number((resp as any)?.latestSequence ?? (resp as any)?.nextSequence ?? 0);
          if (respLatest > maxSeq) maxSeq = respLatest;
          highestSequenceRef.current = maxSeq;

          setRawEsp32Events((prev) => {
            if (prev.length === 0) return events;
            const map = new Map<string, any>();
            prev.forEach((e) => {
              const k = e.eventId || e.id || (e.sequence != null ? `seq-${e.sequence}` : null) || JSON.stringify(e);
              map.set(k, e);
            });
            events.forEach((e) => {
              const k = e.eventId || e.id || (e.sequence != null ? `seq-${e.sequence}` : null) || JSON.stringify(e);
              map.set(k, e);
            });
            return Array.from(map.values());
          });
        }
      } catch {
        // Offline / mock fallback gracefully retains current logs
      } finally {
        isFetchingRef.current = false;
        if (isManual) setIsRefreshing(false);
      }
    },
    [selectedGhId]
  );

  useEffect(() => {
    void fetchEsp32Events(false);
  }, [fetchEsp32Events]);

  useEffect(() => {
    const unsubscribe = subscribeOperationalState(() => {
      void fetchEsp32Events(false);
    });
    return () => {
      unsubscribe();
    };
  }, [fetchEsp32Events]);

  // Compute authoritative terminal operational logs, full history, and developer diagnostic trace
  const { liveOperationalLogs, liveHistoryLogs, diagnosticLogs } = useMemo(() => {
    const built = buildCleanOperationalLogs({
      events: rawEsp32Events,
      todaySchedule,
      activeDeliveries,
      schedules,
      greenhouses: normalizedGreenhouses,
      resetCutoffMs: resetCutoff,
    });
    return {
      liveOperationalLogs: built.operationalLogs,
      liveHistoryLogs: built.historyLogs,
      diagnosticLogs: built.diagnosticLogs,
    };
  }, [
    rawEsp32Events,
    todaySchedule,
    activeDeliveries,
    schedules,
    normalizedGreenhouses,
    resetCutoff,
  ]);

  // Merge live history into persisted storage without creating duplicate cycle entries
  const lastLiveSigRef = useRef<string>("");
  useEffect(() => {
    const sig = liveHistoryLogs
      .map(
        (x) =>
          `${x.dedupKey}:${x.outcome}:${x.volumeMeasured ? 1 : 0}:${x.measuredWaterL ?? ""}:${x.durationSec ?? ""}:${x.errorCode ?? ""}`
      )
      .join("|");
    if (sig === lastLiveSigRef.current) return;
    lastLiveSigRef.current = sig;

    if (liveHistoryLogs.length === 0) return;

    setPersistedSummaries((prev) => {
      const byKey = new Map<string, CleanOperationalLogEntry>();
      prev.forEach((item) => {
        if (item.timestampMs > resetCutoff) {
          byKey.set(item.dedupKey, item);
        }
      });
      liveHistoryLogs.forEach((liveItem) => {
        const prevItem = byKey.get(liveItem.dedupKey);
        if (!prevItem) {
          byKey.set(liveItem.dedupKey, liveItem);
        } else {
          // Preserve measured fields and newer authoritative outcome for the same cycle
          const mergedMeasured = Boolean(prevItem.volumeMeasured || liveItem.volumeMeasured);
          const mergedMeasuredL =
            liveItem.volumeMeasured && liveItem.measuredWaterL !== null
              ? liveItem.measuredWaterL
              : prevItem.volumeMeasured && prevItem.measuredWaterL !== null
              ? prevItem.measuredWaterL
              : null;
          byKey.set(liveItem.dedupKey, {
            ...prevItem,
            ...liveItem,
            volumeMeasured: mergedMeasured,
            measuredWaterL: mergedMeasuredL,
            targetWaterL: liveItem.targetWaterL ?? prevItem.targetWaterL,
            dosingAml: liveItem.dosingAml ?? prevItem.dosingAml,
            dosingBml: liveItem.dosingBml ?? prevItem.dosingBml,
            durationSec: liveItem.durationSec ?? prevItem.durationSec,
          });
        }
      });
      const merged = Array.from(byKey.values()).sort((a, b) => b.timestampMs - a.timestampMs);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(merged.slice(0, 100)));
      } catch {}
      return merged;
    });
  }, [liveHistoryLogs, resetCutoff]);

  // All historical logs: complete timeline of all executions
  const allHistoricalLogs = useMemo(() => {
    const byKey = new Map<string, CleanOperationalLogEntry>();
    persistedSummaries.forEach((item) => {
      if (item.timestampMs > resetCutoff) byKey.set(item.dedupKey, item);
    });
    liveHistoryLogs.forEach((item) => {
      const existing = byKey.get(item.dedupKey);
      byKey.set(item.dedupKey, existing ? { ...existing, ...item } : item);
    });
    const sorted = Array.from(byKey.values()).sort((a, b) => b.timestampMs - a.timestampMs);

    // Identify latest vs superseded per greenhouse & type
    const latestByGhType = new Map<string, boolean>();
    sorted.forEach((item) => {
      const k = `${(item.ghId || "").trim().toLowerCase()}:${item.type}`;
      if (!latestByGhType.has(k)) {
        latestByGhType.set(k, true);
        item.isLatestForGh = true;
        item.isSuperseded = false;
      } else {
        item.isLatestForGh = false;
        item.isSuperseded = true;
      }
    });

    return sorted;
  }, [persistedSummaries, liveHistoryLogs, resetCutoff]);

  // Operational logs: ONLY active/awaiting decision cycles or the single latest execution per greenhouse & operation type
  // Past expired/superseded failures do NOT pollute the operational summary view!
  const allOperationalLogs = useMemo(() => {
    return allHistoricalLogs.filter((item) => {
      if (item.outcome === "TERLEWAT") return true;
      return item.isLatestForGh === true;
    });
  }, [allHistoricalLogs]);

  const confirmResetLogs = () => {
    const now = Date.now();
    try {
      localStorage.setItem(RESET_CUTOFF_KEY, String(now));
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem("agrotech_fertigation_mixing_logs_v1");
      localStorage.removeItem("agrotech_fertigation_mixing_logs_v2");
      localStorage.removeItem("agrotech_fertigation_mixing_logs_v3");
      localStorage.removeItem("agrotech_dismissed_job_ids");
    } catch {}
    setResetCutoff(now);
    setPersistedSummaries([]);
    setRawEsp32Events([]);
    highestSequenceRef.current = 0;
    setVisibleLimit(ITEMS_PER_BATCH);
    lastLiveSigRef.current = "";
    setResetConfirmOpen(false);
    toast("Seluruh log riwayat fertigasi & mixing berhasil di-reset.", "info");
  };

  const handleLogDecision = async (occurrenceId: string, decision: "continue" | "skip") => {
    const cleanId = occurrenceId.replace(/^(sched-)+/, "");
    setDecisionInProgress(occurrenceId);
    let decisionSuccess = false;
    try {
      if (onOccurrenceDecision) {
        await onOccurrenceDecision(cleanId, decision);
        decisionSuccess = true;
      } else {
        await esp32Client.decideOccurrence(cleanId, decision);
        toast(
          decision === "continue"
            ? "Jadwal terlewat dilanjutkan sebagai late run."
            : "Jadwal terlewat dilewati secara permanen.",
          decision === "continue" ? "success" : "warning"
        );
        decisionSuccess = true;
      }
    } catch (err: any) {
      const errMsg = err?.message || "";
      if (decision === "skip" && (errMsg.toLowerCase().includes("not found") || errMsg.includes("404"))) {
        toast("Jadwal terlewat dilewati (sudah tidak aktif di kontroler).", "warning");
        decisionSuccess = true;
      } else {
        toast(`Gagal memproses keputusan: ${errMsg || "Kesalahan kontroler"}`, "error");
      }
    } finally {
      if (decisionSuccess) {
        setPersistedSummaries((prev) => {
          const updated = prev
            .map((item) => {
              const rawId = (item.occurrenceId || item.id).replace(/^(sched-)+/, "");
              if (rawId !== cleanId) return item;
              if (decision === "continue") {
                // Remove from terminal log while late-run executes; terminal summary will re-appear when finished
                return null;
              }
              return {
                ...item,
                outcome: "DIBATALKAN" as const,
                errorCode: "SKIPPED_BY_OPERATOR",
                failureStage: item.type === "MIXING" ? "Evaluasi Jadwal Mixing" : "Evaluasi Jadwal Fertigasi",
                failureReason: "Jadwal terlewat dilewati secara manual oleh operator.",
              };
            })
            .filter(Boolean) as CleanOperationalLogEntry[];
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(updated.slice(0, 100)));
          } catch {}
          return updated;
        });
      }
      setDecisionInProgress(null);
      void fetchEsp32Events(true);
    }
  };

  const counts = useMemo(() => {
    const activeLogs = viewMode === "OPERATIONAL" ? allOperationalLogs : allHistoricalLogs;
    let mixingCount = 0;
    let fertCount = 0;
    let failedCount = 0;

    activeLogs.forEach((item) => {
      if (item.type === "MIXING") mixingCount++;
      if (item.type === "FERTIGATION") fertCount++;
      if (item.outcome === "GAGAL" || item.outcome === "TERLEWAT") failedCount++;
    });

    return {
      all: activeLogs.length,
      operational: allOperationalLogs.length,
      history: allHistoricalLogs.length,
      mixing: mixingCount,
      fertigation: fertCount,
      failed: failedCount,
      diagnostic: diagnosticLogs.length,
    };
  }, [viewMode, allOperationalLogs, allHistoricalLogs, diagnosticLogs]);

  const filteredLogs = useMemo(() => {
    const sourceList = viewMode === "OPERATIONAL" ? allOperationalLogs : allHistoricalLogs;
    return sourceList.filter((item) => {
      if (selectedGhFilter !== "ALL" && item.ghId.toLowerCase() !== selectedGhFilter.toLowerCase()) {
        return false;
      }
      if (filterType === "MIXING" && item.type !== "MIXING") return false;
      if (filterType === "FERTIGATION" && item.type !== "FERTIGATION") return false;
      if (filterType === "FAILED" && item.outcome !== "GAGAL" && item.outcome !== "TERLEWAT") {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchSchedule = (item.scheduleName || "").toLowerCase().includes(q);
        const matchGh =
          (item.ghCode || "").toLowerCase().includes(q) ||
          (item.ghName || "").toLowerCase().includes(q);
        const matchErr =
          (item.errorCode || "").toLowerCase().includes(q) ||
          (item.failureReason || "").toLowerCase().includes(q) ||
          (item.failureStage || "").toLowerCase().includes(q) ||
          (item.cycleKey || "").toLowerCase().includes(q);
        if (!matchSchedule && !matchGh && !matchErr) return false;
      }
      return true;
    });
  }, [viewMode, allOperationalLogs, allHistoricalLogs, selectedGhFilter, filterType, searchQuery]);

  const filteredDiagnosticLogs = useMemo(() => {
    return diagnosticLogs.filter((d) => {
      if (selectedGhFilter !== "ALL" && d.ghId && d.ghId.toLowerCase() !== selectedGhFilter.toLowerCase()) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        if (
          !d.code.toLowerCase().includes(q) &&
          !d.message.toLowerCase().includes(q) &&
          !d.cycleKey.toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [diagnosticLogs, selectedGhFilter, searchQuery]);

  const displayedLogs = useMemo(() => {
    return filteredLogs.slice(0, visibleLimit);
  }, [filteredLogs, visibleLimit]);

  const remainingLogsCount = Math.max(0, filteredLogs.length - visibleLimit);
  const remainingPairsCount = Math.ceil(remainingLogsCount / 2);

  const displayedDiagnosticLogs = useMemo(() => {
    return filteredDiagnosticLogs.slice(0, visibleLimit);
  }, [filteredDiagnosticLogs, visibleLimit]);

  const remainingDiagCount = Math.max(0, filteredDiagnosticLogs.length - visibleLimit);

  return (
    <section
      className={`rounded-2xl border border-slate-800 bg-[#090d16] p-3 sm:p-4 shadow-xl font-mono text-xs ${className}`}
    >
      {/* ================= Terminal Header ================= */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-1.5 mr-1">
            <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80 inline-block" />
            <span className="h-2.5 w-2.5 rounded-full bg-amber-500/80 inline-block" />
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-500/80 inline-block" />
          </div>

          <Terminal className="h-4 w-4 text-cyan-400" />
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-bold text-slate-200">Ringkasan Log Mixing &amp; Fertigasi</span>
            <span className="text-slate-500">•</span>
            <span className="text-slate-400 font-semibold">{resolvedComplexCode}</span>
            {viewMode === "OPERATIONAL" && (
              <span className="text-[10px] text-cyan-400 font-semibold bg-cyan-500/10 border border-cyan-500/20 px-1.5 py-0.5 rounded">
                RINGKASAN OPERASIONAL AKTIF
              </span>
            )}
            {viewMode === "HISTORY" && (
              <span className="text-[10px] text-indigo-400 font-semibold bg-indigo-500/10 border border-indigo-500/20 px-1.5 py-0.5 rounded">
                RIWAYAT EKSEKUSI LENGKAP
              </span>
            )}
            {viewMode === "DIAGNOSTIC" && (
              <span className="text-[10px] text-amber-400 font-semibold bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 rounded">
                LOG DIAGNOSTIK DEV
              </span>
            )}
            <span className="text-[10px] text-slate-400 font-semibold bg-slate-800/80 border border-slate-700 px-1.5 py-0.5 rounded">
              {viewMode === "DIAGNOSTIC"
                ? `EVENT: ${displayedDiagnosticLogs.length}/${counts.diagnostic}`
                : `SIKLUS: ${displayedLogs.length}/${counts.all}`}
            </span>
            {viewMode !== "DIAGNOSTIC" && counts.failed > 0 && (
              <span className="text-[10px] text-rose-300 font-bold bg-rose-500/20 border border-rose-500/40 px-1.5 py-0.5 rounded">
                {viewMode === "OPERATIONAL" ? "PERLU PERHATIAN:" : "GAGAL/TERLEWAT:"} {counts.failed}
              </span>
            )}
          </div>
        </div>

        {/* Action & Mode Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-700/80 bg-slate-900/90 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setViewMode("OPERATIONAL")}
              title="Ringkasan operasional: hanya siklus aktif atau eksekusi terbaru per greenhouse tanpa kebisingan log lama"
              className={`px-2.5 py-0.5 rounded-md transition ${
                viewMode === "OPERATIONAL"
                  ? "bg-cyan-500/20 text-cyan-300 font-bold border border-cyan-500/30"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Ringkasan Operasional ({counts.operational})
            </button>
            <button
              type="button"
              onClick={() => setViewMode("HISTORY")}
              title="Riwayat eksekusi lengkap: menyimpan seluruh rekam jejak historis termasuk kegagalan dan jadwal terlewat"
              className={`px-2.5 py-0.5 rounded-md transition ${
                viewMode === "HISTORY"
                  ? "bg-indigo-500/20 text-indigo-300 font-bold border border-indigo-500/30"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Riwayat Eksekusi ({counts.history})
            </button>
            <button
              type="button"
              onClick={() => setViewMode("DIAGNOSTIC")}
              title="Log diagnostik teknis developer (transisi state, aktuator, marker) dengan identitas siklus"
              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md transition ${
                viewMode === "DIAGNOSTIC"
                  ? "bg-amber-500/20 text-amber-300 font-bold border border-amber-500/30"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Code2 className="h-3 w-3" />
              Diagnostik Dev ({counts.diagnostic})
            </button>
          </div>

          <button
            type="button"
            onClick={() => void fetchEsp32Events(true)}
            disabled={isRefreshing}
            title="Sinkronisasi log dari kontroler ESP32"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-700 hover:text-white transition active:scale-95 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${isRefreshing ? "animate-spin text-cyan-400" : ""}`} />
            <span>{isRefreshing ? "Syncing..." : "Perbarui Log"}</span>
          </button>

          <button
            type="button"
            onClick={() => setResetConfirmOpen(true)}
            title="Reset dan bersihkan seluruh log riwayat"
            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20 hover:border-rose-500/50 transition active:scale-95"
          >
            <Trash2 className="h-3 w-3 text-rose-400" />
            <span>Reset Log</span>
          </button>
        </div>
      </div>

      {/* ================= Filter Row ================= */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 py-2.5 border-b border-slate-800/60 text-[11px]">
        {viewMode !== "DIAGNOSTIC" ? (
          <div className="flex flex-wrap items-center gap-1 text-slate-400">
            <span className="text-slate-600 mr-1">$ filter:</span>
            <button
              type="button"
              onClick={() => setFilterType("ALL")}
              className={`px-2 py-0.5 rounded transition ${
                filterType === "ALL" ? "bg-slate-700 text-white font-bold" : "hover:text-slate-200"
              }`}
            >
              [SEMUA ({counts.all})]
            </button>
            <button
              type="button"
              onClick={() => setFilterType("MIXING")}
              className={`px-2 py-0.5 rounded transition ${
                filterType === "MIXING"
                  ? "bg-cyan-500/20 text-cyan-300 font-bold border border-cyan-500/30"
                  : "hover:text-cyan-300"
              }`}
            >
              [MIXING ({counts.mixing})]
            </button>
            <button
              type="button"
              onClick={() => setFilterType("FERTIGATION")}
              className={`px-2 py-0.5 rounded transition ${
                filterType === "FERTIGATION"
                  ? "bg-emerald-500/20 text-emerald-300 font-bold border border-emerald-500/30"
                  : "hover:text-emerald-300"
              }`}
            >
              [FERTIGASI ({counts.fertigation})]
            </button>
            <button
              type="button"
              onClick={() => setFilterType("FAILED")}
              className={`px-2 py-0.5 rounded transition ${
                filterType === "FAILED"
                  ? "bg-rose-500/20 text-rose-300 font-bold border border-rose-500/30"
                  : counts.failed > 0
                  ? "text-rose-400 hover:text-rose-300"
                  : "hover:text-slate-200"
              }`}
            >
              [GAGAL/TERLEWAT ({counts.failed})]
            </button>
          </div>
        ) : (
          <div className="text-amber-300/90 text-[11px]">
            Mode Diagnostik Developer: menampilkan event transisi internal kontroler beserta identitas siklus (tidak dicampur ke log operasional pengguna).
          </div>
        )}

        {/* Search & GH Filter */}
        <div className="flex flex-wrap items-center gap-2">
          {effectiveGreenhouses.length > 1 && !selectedGhId && (
            <div className="flex items-center gap-1 text-slate-400">
              <span className="text-slate-600">gh:</span>
              <button
                type="button"
                onClick={() => setSelectedGhFilter("ALL")}
                className={`px-1.5 py-0.5 rounded text-[10px] ${
                  selectedGhFilter === "ALL" ? "bg-slate-700 text-white font-bold" : "hover:text-slate-200"
                }`}
              >
                ALL
              </button>
              {effectiveGreenhouses.map((g: Greenhouse) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setSelectedGhFilter(g.id)}
                  className={`px-1.5 py-0.5 rounded text-[10px] ${
                    selectedGhFilter === g.id ? "bg-cyan-600/60 text-white font-bold" : "hover:text-slate-200"
                  }`}
                >
                  {g.code || g.id}
                </button>
              ))}
            </div>
          )}

          <div className="relative">
            <span className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500 text-[10px]">cari:</span>
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="GH, jadwal, kode siklus..."
              className="h-6 w-40 sm:w-48 rounded border border-slate-700/80 bg-slate-900/90 pl-10 pr-2 text-[11px] text-slate-200 placeholder:text-slate-600 outline-none focus:border-cyan-500/50"
            />
          </div>
        </div>
      </div>

      {/* ================= Output Screen ================= */}
      <div className="mt-3 rounded-xl border border-slate-800/80 bg-[#040711] p-3 sm:p-4 font-mono text-[11px] sm:text-xs leading-relaxed max-h-[560px] overflow-y-auto">
        {viewMode === "DIAGNOSTIC" ? (
          filteredDiagnosticLogs.length === 0 ? (
            <div className="py-8 text-center text-slate-500 space-y-1">
              <p>&gt; [DIAG] Belum ada event diagnostik internal dari kontroler pada sesi ini.</p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {displayedDiagnosticLogs.map((d) => (
                <div
                  key={d.id}
                  className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b border-slate-900/80 pb-1.5 last:border-b-0 text-[11px]"
                >
                  <span className="text-slate-500">[{d.timestamp}]</span>
                  <span className="text-amber-400 font-semibold">[{d.category}]</span>
                  <span className="text-cyan-300 font-semibold">{d.code}</span>
                  {d.ghId && <span className="text-slate-400">gh={d.ghId}</span>}
                  <span className="text-slate-500">cycle={d.cycleKey}</span>
                  <span className="text-slate-300">{d.message}</span>
                </div>
              ))}
              {remainingDiagCount > 0 && (
                <div className="pt-2.5 pb-1 text-center border-t border-slate-900 mt-2">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((prev) => prev + ITEMS_PER_BATCH)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 hover:text-amber-200 text-[11px] font-semibold transition active:scale-95 cursor-pointer shadow-sm"
                  >
                    <span>↓ Muat 20 Log Diagnostik Berikutnya (+{Math.min(ITEMS_PER_BATCH, remainingDiagCount)} event)</span>
                    <span className="text-slate-400 font-normal">• Tersisa {remainingDiagCount} event</span>
                  </button>
                </div>
              )}
            </div>
          )
        ) : filteredLogs.length === 0 ? (
          <div className="py-8 text-center text-slate-500 space-y-1">
            <p>
              &gt; [INFO] Belum ada rekaman siklus {viewMode === "OPERATIONAL" ? "operasional aktif" : "riwayat eksekusi"}{" "}
              {filterType !== "ALL" ? `dengan filter ${filterType}` : ""}.
            </p>
            <p className="text-[10px] text-slate-600">
              {viewMode === "OPERATIONAL"
                ? "Ringkasan operasional difilter ketat untuk siklus aktif atau eksekusi terbaru per greenhouse agar bebas dari noise."
                : "Semua riwayat eksekusi masa lalu tersimpan aman di tab Riwayat Eksekusi tanpa menghapus histori sah."}
            </p>
          </div>
        ) : (
          <div className="space-y-3.5">
            {displayedLogs.map((item) => {
              const isMixing = item.type === "MIXING";
              const isFertigation = item.type === "FERTIGATION";
              const isSuccess = item.outcome === "SUKSES";
              const isFailed = item.outcome === "GAGAL";
              const isCancelled = item.outcome === "DIBATALKAN";
              const isAwaiting = item.outcome === "TERLEWAT";

              const headerTitle = `${isMixing ? "MIXING" : "FERTIGASI"} — ${item.outcome}`;
              const headerBadgeClass = isSuccess
                ? isMixing
                  ? "bg-cyan-500/15 text-cyan-300 border-cyan-500/30"
                  : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                : isFailed
                ? "bg-rose-500/15 text-rose-300 border-rose-500/40"
                : isAwaiting
                ? "bg-amber-500/15 text-amber-300 border-amber-500/40"
                : "bg-slate-700/40 text-slate-300 border-slate-600/50";

              const diag = item.errorCode
                ? resolveFertigationError(item.errorCode, item.affectedComponent)
                : undefined;
              const targetOccId = (item.occurrenceId || item.id).replace(/^(sched-)+/, "");
              const formattedDuration = formatCompactDuration(item.durationSec);

              const hasActualRatio =
                item.volumeMeasured &&
                (item.ratioActualAmlPerL !== null || item.ratioActualBmlPerL !== null);
              const hasTargetRatio =
                item.ratioTargetAmlPerL !== null || item.ratioTargetBmlPerL !== null;

              return (
                <div
                  key={item.dedupKey}
                  className="border-b border-slate-900 pb-3 last:border-b-0 space-y-1.5"
                >
                  {/* Line 1: Canonical Terminal Summary Header */}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span
                      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-bold tracking-wide ${headerBadgeClass}`}
                    >
                      {headerTitle}
                    </span>
                    <span className="text-slate-200 font-semibold">
                      {item.ghCode}
                      {item.ghName && item.ghName !== item.ghCode ? ` (${item.ghName})` : ""}
                    </span>
                    <span className="text-slate-600">•</span>
                    <span className="text-slate-400">Waktu: {item.timestamp}</span>
                    {item.scheduleName && (
                      <>
                        <span className="text-slate-600">•</span>
                        <span className="text-slate-300">{item.scheduleName}</span>
                      </>
                    )}
                    {item.isLatestForGh && viewMode === "HISTORY" && (
                      <span className="text-[10px] text-cyan-400 font-semibold bg-cyan-500/10 border border-cyan-500/20 px-1 py-0.2 rounded">
                        TERKINI
                      </span>
                    )}
                    {item.isSuperseded && viewMode === "HISTORY" && (
                      <span className="text-[10px] text-slate-500 font-semibold bg-slate-800/80 border border-slate-700/60 px-1 py-0.2 rounded" title="Jadwal/siklus historis yang telah terlewati oleh eksekusi yang lebih baru">
                        HISTORIS
                      </span>
                    )}
                    <span className="ml-auto text-[10px] text-slate-600 font-mono">
                      siklus:{item.cycleKey}
                    </span>
                  </div>

                  {/* MIXING — SUKSES Summary */}
                  {isMixing && isSuccess && (
                    <div className="pl-2 space-y-0.5 text-slate-400">
                      <div>
                        <span className="text-slate-600">├──</span> Target Air Baku :{" "}
                        <strong className="text-slate-200 font-mono">
                          {item.targetWaterL !== null ? `${item.targetWaterL} L` : "Data belum tersedia"}
                        </strong>
                        {item.volumeMeasured && item.measuredWaterL !== null && (
                          <span className="text-cyan-300/90 ml-2">
                            (Air Terukur Sensor: <strong>{item.measuredWaterL} L</strong>)
                          </span>
                        )}
                      </div>
                      <div>
                        <span className="text-slate-600">├──</span> Dosis Nutrisi   :{" "}
                        <span className="text-slate-300">Nutrisi A:</span>{" "}
                        <strong className="text-cyan-300 font-mono">
                          {item.dosingAml !== null ? `${item.dosingAml} mL` : "—"}
                        </strong>{" "}
                        <span className="text-slate-600">|</span>{" "}
                        <span className="text-slate-300">Nutrisi B:</span>{" "}
                        <strong className="text-cyan-300 font-mono">
                          {item.dosingBml !== null ? `${item.dosingBml} mL` : "—"}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-600">{formattedDuration ? "├──" : "└──"}</span>{" "}
                        {hasActualRatio ? (
                          <>
                            Rasio Aktual (mL dosis ÷ L air terukur) :{" "}
                            <strong className="text-slate-200 font-mono">
                              A {item.ratioActualAmlPerL ?? "—"} mL/L • B {item.ratioActualBmlPerL ?? "—"} mL/L
                            </strong>
                            {hasTargetRatio && (
                              <span className="text-slate-500 ml-2">
                                (Target: A {item.ratioTargetAmlPerL ?? "—"} • B {item.ratioTargetBmlPerL ?? "—"} mL/L)
                              </span>
                            )}
                          </>
                        ) : hasTargetRatio ? (
                          <>
                            Rasio Target (mL dosis ÷ L target air) :{" "}
                            <strong className="text-slate-200 font-mono">
                              A {item.ratioTargetAmlPerL ?? "—"} mL/L • B {item.ratioTargetBmlPerL ?? "—"} mL/L
                            </strong>
                          </>
                        ) : (
                          <span>Rasio Nutrisi : Data rasio belum tersedia</span>
                        )}
                      </div>
                      {formattedDuration && (
                        <div>
                          <span className="text-slate-600">└──</span> Durasi Mixing   :{" "}
                          <strong className="text-slate-200 font-mono">{formattedDuration}</strong>
                        </div>
                      )}
                    </div>
                  )}

                  {/* FERTIGASI — SUKSES Summary */}
                  {isFertigation && isSuccess && (
                    <div className="pl-2 space-y-0.5 text-slate-400">
                      <div>
                        <span className="text-slate-600">├──</span>{" "}
                        {item.volumeMeasured && item.measuredWaterL !== null ? (
                          <>
                            Volume Terkirim (Terukur Sensor) :{" "}
                            <strong className="text-emerald-300 font-mono">{item.measuredWaterL} L</strong>
                            {item.targetWaterL !== null && (
                              <span className="text-slate-500 ml-2">
                                (Target Batch: {item.targetWaterL} L)
                              </span>
                            )}
                          </>
                        ) : (
                          <>
                            Target Batch Disalurkan :{" "}
                            <strong className="text-slate-200 font-mono">
                              {item.targetWaterL !== null ? `${item.targetWaterL} L` : "Data belum tersedia"}
                            </strong>{" "}
                            <span className="text-slate-500">
                              (Volume kirim aktual tidak terukur sensor flow distribusi)
                            </span>
                          </>
                        )}
                      </div>
                      <div>
                        <span className="text-slate-600">{formattedDuration ? "├──" : "└──"}</span> Jalur Distribusi :{" "}
                        <span className="text-slate-300">GH Tujuan:</span>{" "}
                        <strong className="text-slate-200">{item.ghCode}</strong>{" "}
                        <span className="text-slate-600">|</span>{" "}
                        <span className="text-slate-300">Pompa:</span>{" "}
                        <strong className="text-emerald-300 font-mono">
                          {item.deliveryPumpId || "pump_dist"}
                        </strong>
                        {item.batchId && (
                          <>
                            {" "}
                            <span className="text-slate-600">|</span>{" "}
                            <span className="text-slate-400">Batch: {item.batchId}</span>
                          </>
                        )}
                      </div>
                      {formattedDuration && (
                        <div>
                          <span className="text-slate-600">└──</span> Durasi Penyaluran :{" "}
                          <strong className="text-slate-200 font-mono">{formattedDuration}</strong>
                        </div>
                      )}
                    </div>
                  )}

                  {/* MIXING / FERTIGASI — GAGAL or DIBATALKAN */}
                  {(isFailed || isCancelled) && (
                    <div
                      className={`pl-2 space-y-0.5 border-l p-2 my-1 rounded-r ${
                        isFailed
                          ? "text-rose-300 bg-rose-950/20 border-rose-500/50"
                          : "text-slate-300 bg-slate-900/50 border-slate-600/60"
                      }`}
                    >
                      <div>
                        <span className={isFailed ? "text-rose-400 font-bold" : "text-slate-400 font-bold"}>
                          ├── Tahap :
                        </span>{" "}
                        <strong className="text-slate-100">
                          {item.failureStage || (isMixing ? "Proses Mixing" : "Penyaluran Larutan")}
                        </strong>
                        {item.targetWaterL !== null && (
                          <span className="text-slate-400 ml-2">
                            (Target Batch: {item.targetWaterL} L)
                          </span>
                        )}
                      </div>
                      <div>
                        <span className={isFailed ? "text-rose-400 font-bold" : "text-slate-400 font-bold"}>
                          └── Alasan :
                        </span>{" "}
                        <span className="text-slate-200">
                          {item.failureReason ||
                            diag?.description ||
                            "Proses dihentikan oleh proteksi keselamatan kontroler."}
                        </span>
                      </div>
                      {isFailed && (item.affectedComponent || diag?.actionLabel) && (
                        <div className="flex flex-wrap items-center gap-3 pl-4 pt-1 text-[11px] text-slate-400">
                          {item.affectedComponent && (
                            <span>
                              Komponen:{" "}
                              <strong className="text-amber-300 font-mono">{item.affectedComponent}</strong>
                            </span>
                          )}
                          {diag?.actionLabel && (
                            <span>
                              Tindak Lanjut: <strong className="text-slate-200">{diag.actionLabel}</strong>
                            </span>
                          )}
                          {diag?.actionType === "CALIBRATE_PUMP" && (
                            <button
                              type="button"
                              onClick={() =>
                                navigate(
                                  `/calibration?componentId=${encodeURIComponent(
                                    item.affectedComponent || "pump_dosing_a"
                                  )}`
                                )
                              }
                              className="inline-flex items-center gap-1 text-amber-400 underline hover:text-amber-300 font-bold"
                            >
                              <Wrench className="h-3 w-3" /> [Kalibrasi Sekarang]
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Missed / Awaiting Operator Decision */}
                  {isAwaiting && (
                    <div className="pl-2 space-y-1 text-amber-300 bg-amber-950/20 border-l border-amber-500/50 p-2 my-1 rounded-r">
                      <div>
                        <span className="text-amber-500 font-bold">├── Keterangan:</span> Jadwal melewati
                        batas waktu toleransi kontroler dan menunggu keputusan operator.
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <span className="text-amber-500 font-bold">└── Pilihan Aksi:</span>
                        <button
                          type="button"
                          onClick={() => handleLogDecision(targetOccId, "continue")}
                          disabled={decisionInProgress !== null}
                          className="inline-flex items-center gap-1 rounded bg-emerald-600/30 border border-emerald-500/50 px-2 py-0.5 text-[11px] font-bold text-emerald-300 hover:bg-emerald-600/50 hover:text-white transition disabled:opacity-50"
                        >
                          {decisionInProgress === targetOccId || decisionInProgress === item.id ? (
                            <>
                              <RefreshCw className="h-2.5 w-2.5 animate-spin" /> [ Memproses... ]
                            </>
                          ) : (
                            <>
                              <Play className="h-2.5 w-2.5 fill-current" /> [ Lanjutkan (Late Run) ]
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleLogDecision(targetOccId, "skip")}
                          disabled={decisionInProgress !== null}
                          className="inline-flex items-center gap-1 rounded bg-slate-800 border border-slate-700 px-2 py-0.5 text-[11px] font-semibold text-slate-300 hover:bg-slate-700 hover:text-white transition disabled:opacity-50"
                        >
                          <X className="h-2.5 w-2.5" /> [ Lewati (Skip) ]
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            {remainingLogsCount > 0 && (
              <div className="pt-3 pb-1 text-center border-t border-slate-900 mt-3">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((prev) => prev + ITEMS_PER_BATCH)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-cyan-500/40 bg-cyan-950/40 hover:bg-cyan-900/60 text-cyan-300 hover:text-cyan-100 text-xs font-semibold tracking-wide transition active:scale-95 cursor-pointer shadow-md"
                >
                  <span>
                    ↓ Muat 10 Pasangan Berikutnya ({Math.min(PAIRS_PER_BATCH, remainingPairsCount)} Pasangan Mixing &amp; Fertigasi / +{Math.min(ITEMS_PER_BATCH, remainingLogsCount)} log)
                  </span>
                  <span className="text-slate-400 font-normal">• Tersisa {remainingLogsCount} data</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={resetConfirmOpen}
        onClose={() => setResetConfirmOpen(false)}
        onConfirm={confirmResetLogs}
        title="Reset Log Fertigasi & Mixing"
        message="Apakah Anda yakin ingin mereset dan membersihkan seluruh riwayat log fertigasi dan mixing? Tindakan ini akan menghapus log tersimpan dari tampilan."
        confirmLabel="Reset Sekarang"
        danger
      />
    </section>
  );
};

export const FertigationMixingLogContainer = React.memo(FertigationMixingLogContainerComponent);
