"use client";

import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import {
  AlertTriangle,
  Beaker,
  CheckCircle2,
  Clock,
  Droplets,
  Filter,
  History,
  PauseCircle,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Wrench,
  XCircle,
  ExternalLink,
  Trash2,
  X,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useToast } from "@/components/ui/toast";
import { ConfirmDialog } from "@/components/ui/overlay";
import { resolveFertigationError, type FertigationErrorInfo } from "@/lib/fertigationErrorMap";
import { esp32Client } from "@/lib/api/esp32-client";
import { greenhouseService, complexService } from "@/lib/services";
import { formatGreenhouseName } from "@/lib/format";
import { subscribeOperationalState } from "@/lib/operational-state";
import type { Greenhouse } from "@/lib/types";

export type OperationType = "MIXING" | "FERTIGATION";
export type OperationStatus = "COMPLETED" | "FAILED" | "ABORTED" | "RUNNING" | "PAUSED" | "SKIPPED" | "AWAITING_DECISION";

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
  todaySchedule?: any[];
  activeDeliveries?: any[];
  className?: string;
  onOccurrenceDecision?: (occurrenceId: string, decision: "continue" | "skip") => Promise<void>;
}

const STORAGE_KEY = "agrotech_fertigation_mixing_logs_v2";
const RESET_CUTOFF_KEY = "agrotech_fertigation_logs_reset_cutoff_ms";

const FertigationMixingLogContainerComponent: React.FC<FertigationMixingLogContainerProps> = ({
  complexId,
  complexName,
  selectedGhId,
  greenhouses = [],
  todaySchedule = [],
  activeDeliveries = [],
  className = "",
  onOccurrenceDecision,
}) => {
  const navigate = useNavigate();
  const toast = useToast();
  const [resetConfirmOpen, setResetConfirmOpen] = useState<boolean>(false);
  const [decisionInProgress, setDecisionInProgress] = useState<string | null>(null);

  const handleLogDecision = async (occurrenceId: string, decision: "continue" | "skip") => {
    setDecisionInProgress(occurrenceId);
    try {
      if (onOccurrenceDecision) {
        await onOccurrenceDecision(occurrenceId, decision);
      } else {
        await esp32Client.decideOccurrence(occurrenceId, decision);
        toast(
          decision === "continue"
            ? "Jadwal terlewat dilanjutkan sebagai late run."
            : "Jadwal terlewat dilewati secara permanen.",
          decision === "continue" ? "success" : "warning"
        );
      }
      await fetchEsp32Events(true);
    } catch (err: any) {
      toast(`Gagal memproses keputusan: ${err?.message || "Kesalahan kontroler"}`, "error");
    } finally {
      setDecisionInProgress(null);
    }
  };

  // Active filter states
  const [filterType, setFilterType] = useState<"ALL" | "MIXING" | "FERTIGATION" | "FAILED">("ALL");
  const [selectedGhFilter, setSelectedGhFilter] = useState<string>(selectedGhId || "ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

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
      localStorage.removeItem(STORAGE_KEY);
      return now;
    } catch {
      return Date.now();
    }
  });

  const [storedLogs, setStoredLogs] = useState<FertigationMixingLogItem[]>(() => {
    try {
      const cutoff = parseInt(localStorage.getItem(RESET_CUTOFF_KEY) || "0", 10);
      const saved = localStorage.getItem(STORAGE_KEY);
      if (!saved) return [];
      const parsed: FertigationMixingLogItem[] = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item) => (item.timestampMs || 0) > cutoff)
          .map((item) => {
            if (item.id.includes("-fert-") || item.id.includes("occ-fert")) {
              return {
                ...item,
                type: "FERTIGATION",
                recipeName: item.recipeName && !item.recipeName.toLowerCase().includes("formula") 
                  ? item.recipeName 
                  : "Penyaluran Nutrisi ke Tanaman",
                dosingAml: undefined,
                dosingBml: undefined,
                deliveryPumpId: item.deliveryPumpId || "pump_dist",
              };
            }
            return item;
          });
      }
      return [];
    } catch {
      return [];
    }
  });

  // Track operational signature to avoid redundant re-renders on repeated 3s status polling
  const lastFingerprintRef = useRef<string>("");

  // Sync selectedGhFilter when selectedGhId changes
  useEffect(() => {
    if (selectedGhId) {
      setSelectedGhFilter(selectedGhId);
    }
  }, [selectedGhId]);

  const confirmResetLogs = () => {
    const now = Date.now();
    try {
      localStorage.setItem(RESET_CUTOFF_KEY, String(now));
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem("agrotech_fertigation_mixing_logs_v1");
      localStorage.removeItem("agrotech_dismissed_job_ids");
    } catch {}
    setResetCutoff(now);
    setStoredLogs([]);
    lastFingerprintRef.current = "";
    setResetConfirmOpen(false);
    toast("Seluruh log riwayat fertigasi & mixing berhasil di-reset.", "info");
  };

  // Stabilize greenhouses reference across parent re-renders
  const greenhouseKey = (greenhouses || []).map((g) => g.id).join(",");
  const lastGreenhousesRef = useRef<Greenhouse[]>(greenhouses || []);
  const lastGreenhouseKeyRef = useRef<string>(greenhouseKey);

  if (greenhouseKey !== lastGreenhouseKeyRef.current) {
    lastGreenhouseKeyRef.current = greenhouseKey;
    lastGreenhousesRef.current = greenhouses || [];
  }
  const stableGreenhouses = lastGreenhousesRef.current;

  // Resolve greenhouses
  const effectiveGreenhouses: Greenhouse[] = useMemo(() => {
    if (stableGreenhouses && stableGreenhouses.length > 0) return stableGreenhouses;
    const cid = complexId || complexService.list()[0]?.id;
    return cid ? greenhouseService.byComplex(cid) : [];
  }, [stableGreenhouses, complexId]);

  const resolvedComplexCode = useMemo(() => {
    if (complexName) return complexName;
    const cid = complexId || complexService.list()[0]?.id;
    const c = cid ? complexService.get(cid) : undefined;
    return c?.name || c?.code || cid || "Complex-01";
  }, [complexName, complexId]);

  // Fetch live ESP32 system events and merge into logs
  // isManual === true only when the operator explicitly clicks "Perbarui Log"
  const fetchEsp32Events = useCallback(async (isManual = false) => {
    if (isManual) {
      setIsRefreshing(true);
    }
    try {
      const resp = await esp32Client.getLogs(undefined, selectedGhId || undefined, 40);
      const events = resp?.events || (resp as any)?.items || [];

      if (Array.isArray(events) && events.length > 0) {
        setStoredLogs((prev) => {
          const existingMap = new Map<string, FertigationMixingLogItem>();
          prev.forEach((item) => existingMap.set(item.id, item));

          let hasNewItem = false;
          events.forEach((evt: any) => {
            const code = (evt.code || "").toUpperCase();
            const isMixing =
              code.includes("MIX") ||
              code.includes("BATCH") ||
              code === "FILL_STARTED" ||
              code.includes("DOSING");
            const isFertigation =
              code.includes("DELIVER") ||
              code.includes("FERTIGATION") ||
              code.includes("FLOW_FAULT");

            if (!isMixing && !isFertigation) return;

            const isFailed =
              evt.level === "ERROR" ||
              evt.level === "CRITICAL" ||
              code.includes("FAILED") ||
              code.includes("FAULT") ||
              code.includes("TIMEOUT");

            const isPaused = code === "FERTIGATION_PAUSED";

            const logStatus: OperationStatus = isFailed
              ? "FAILED"
              : isPaused
              ? "PAUSED"
              : "COMPLETED";

            const targetGhId = evt.ghId || evt.greenhouseId || selectedGhId || "";
            const gh = effectiveGreenhouses.find((g: Greenhouse) => g.id.toLowerCase() === targetGhId.toLowerCase());
            const ghCode = gh?.code || targetGhId || "GH";
            const ghName = formatGreenhouseName(gh, 0);

            const errCode = isFailed ? evt.message || code : undefined;
            const diag = errCode ? resolveFertigationError(errCode, evt.componentId) : undefined;

            const ts = evt.timestamp ? new Date(evt.timestamp).getTime() : Date.now();
            if (ts <= resetCutoff) return;

            const logId = evt.eventId || evt.id || `evt-${code}-${ts}`;

            if (!existingMap.has(logId)) {
              hasNewItem = true;
              existingMap.set(logId, {
                id: logId,
                timestamp: evt.timestamp
                  ? new Date(evt.timestamp).toLocaleString("id-ID", {
                      day: "2-digit",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })
                  : "Baru saja",
                timestampMs: ts,
                type: isMixing ? "MIXING" : "FERTIGATION",
                ghId: targetGhId,
                ghCode,
                ghName,
                recipeName: evt.commandId ? `Batch ${evt.commandId}` : isMixing ? "Peracikan Nutrisi" : "Penyaluran Drip",
                targetWaterL: isMixing ? 80 : 80,
                status: logStatus,
                errorCode: errCode,
                affectedComponent: evt.componentId || diag?.componentId,
                failureReason: diag?.description,
                diagnostic: diag,
                source: "ESP32_EVENT",
              });
            }
          });

          // Avoid state updates if no new log events were added and this is not a manual refresh
          if (!hasNewItem && !isManual) {
            return prev;
          }

          const merged = Array.from(existingMap.values()).sort(
            (a, b) => b.timestampMs - a.timestampMs
          );
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(merged.slice(0, 100)));
          } catch {}
          return merged;
        });
      }
    } catch {
      // Direct ESP32 might be offline, fallback gracefully
    } finally {
      if (isManual) {
        setIsRefreshing(false);
      }
    }
  }, [selectedGhId, effectiveGreenhouses, resetCutoff]);

  // Initial passive fetch on mount (once)
  useEffect(() => {
    void fetchEsp32Events(false);
  }, [fetchEsp32Events]);

  // Event-driven listener: triggers strictly when operational state changes (e.g. controller reconnects, state transition)
  useEffect(() => {
    const unsubscribe = subscribeOperationalState(() => {
      void fetchEsp32Events(false);
    });
    return () => {
      unsubscribe();
    };
  }, [fetchEsp32Events]);

  // Synchronize with active occurrences & deliveries from props (Strictly Event-Driven Guard)
  useEffect(() => {
    if (!Array.isArray(todaySchedule) && !Array.isArray(activeDeliveries)) return;

    // Generate lightweight fingerprint of schedule and delivery states
    const schedFingerprint = (todaySchedule || [])
      .map((occ: any, idx: number) => `${occ.occurrenceId || occ.occurrence_id || idx}:${occ.state || occ.status || ''}:${occ.errorCode || ''}:${occ.batchId || ''}`)
      .join(";");
    const dlvFingerprint = (activeDeliveries || [])
      .map((slot: any, idx: number) => `${slot.slot || idx}:${slot.occupied ? '1' : '0'}:${slot.state || slot.status || ''}:${slot.fault || ''}:${slot.completed_at_ms || slot.completedAtMs || ''}`)
      .join(";");
    const currentFingerprint = `${schedFingerprint}#${dlvFingerprint}`;

    // If no operational state, error, or completion event has occurred, SKIP to avoid continuous re-rendering
    if (currentFingerprint === lastFingerprintRef.current) {
      return;
    }
    lastFingerprintRef.current = currentFingerprint;

    setStoredLogs((prev) => {
      const existingMap = new Map<string, FertigationMixingLogItem>();
      prev.forEach((item) => existingMap.set(item.id, item));

      // 1. Ingest Occurrences (Mixing Batches & Scheduled Runs)
      if (Array.isArray(todaySchedule)) {
        todaySchedule.forEach((occ: any, idx: number) => {
          const occId = occ.occurrenceId || occ.occurrence_id || `occ-${idx}`;
          const isAwaiting = occ.state === "AWAITING_DECISION" || occ.status === "AWAITING_DECISION" || occ.errorCode === "MISSED_AWAITING_DECISION";
          const isFailed = !isAwaiting && (occ.state === "FAILED" || occ.status === "FAILED" || Boolean(occ.errorCode));
          const isDone = occ.state === "COMPLETED" || occ.status === "COMPLETED";
          const isReady = occ.state === "READY_TO_SEND" || occ.status === "READY_TO_SEND";
          const isDistributing = occ.state === "DISTRIBUTING" || occ.status === "DISTRIBUTING";

          // Only record if completed, failed, or awaiting decision
          if (!isFailed && !isDone && !isReady && !isDistributing && !isAwaiting) return;

          const targetGhId = occ.ghId || occ.gh_id || "";
          const gh = effectiveGreenhouses.find((g: Greenhouse) => g.id.toLowerCase() === targetGhId.toLowerCase());
          const ghCode = gh?.code || targetGhId || "GH";
          const ghName = formatGreenhouseName(gh, 0);

          const tsMs = occ.scheduledTimestamp
            ? occ.scheduledTimestamp * 1000
            : Date.now() - idx * 60000;

          if (tsMs <= resetCutoff) return;

          const errCode = occ.errorCode || (isAwaiting ? "MISSED_AWAITING_DECISION" : isFailed ? "DISPATCH_REJECTED" : undefined);
          const diag = errCode ? resolveFertigationError(errCode, occ.affectedComponent) : undefined;

          const logStatus: OperationStatus = isAwaiting
            ? "AWAITING_DECISION"
            : isFailed
            ? "FAILED"
            : isDistributing
            ? "RUNNING"
            : "COMPLETED";

          const isFert =
            occ.action === "FERTIGATION" ||
            occ.scheduleAction === "FERTIGATION" ||
            occId.includes("-fert-") ||
            occId.startsWith("occ-fert") ||
            (typeof occ.scheduleId === "string" && occ.scheduleId.startsWith("fert-")) ||
            isDistributing;

          const isMix =
            occ.action === "MIXING" ||
            occ.scheduleAction === "MIXING" ||
            occId.includes("-mix-") ||
            occId.startsWith("occ-mix") ||
            (typeof occ.scheduleId === "string" && occ.scheduleId.startsWith("mix-"));

          const opType: "FERTIGATION" | "MIXING" = isFert ? "FERTIGATION" : isMix ? "MIXING" : "MIXING";

          const logId = `sched-${occId}`;
          if (!existingMap.has(logId) || isFailed || isAwaiting || existingMap.get(logId)?.type !== opType) {
            existingMap.set(logId, {
              id: logId,
              occurrenceId: occId,
              timestamp: new Date(tsMs).toLocaleString("id-ID", {
                day: "2-digit",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              }),
              timestampMs: tsMs,
              type: opType,
              ghId: targetGhId,
              ghCode,
              ghName,
              recipeName: opType === "FERTIGATION"
                ? (occ.recipeName && !occ.recipeName.toLowerCase().includes("formula") ? occ.recipeName : "Penyaluran Nutrisi ke Tanaman")
                : (occ.recipeName || "Formula Nutrisi Terjadwal"),
              targetWaterL: occ.targetWaterL || 80,
              dosingAml: opType === "MIXING" ? (occ.dosingAml || 150) : undefined,
              dosingBml: opType === "MIXING" ? (occ.dosingBml || 150) : undefined,
              deliveryPumpId: opType === "FERTIGATION" ? (occ.deliveryPumpId || "pump_dist") : undefined,
              status: logStatus,
              errorCode: errCode,
              affectedComponent: occ.affectedComponent || diag?.componentId,
              failureReason: diag?.description,
              diagnostic: diag,
              source: "ESP32_OCCURRENCE",
            });
          }
        });
      }

      // 2. Ingest Delivery Slots
      if (Array.isArray(activeDeliveries)) {
        activeDeliveries.forEach((slot: any, idx: number) => {
          if (!slot.occupied && !slot.state && !slot.status) return;
          const isFailed = slot.state === "FAULTED" || slot.status === "FAILED" || Boolean(slot.fault);
          const isDone = slot.state === "COMPLETE" || slot.status === "COMPLETED";
          const isDistributing = slot.state === "DISTRIBUTING" || slot.status === "DISTRIBUTING";

          if (!isFailed && !isDone && !isDistributing) return;

          const targetGhId = slot.ghId || slot.gh_id || "";
          const gh = effectiveGreenhouses.find((g: Greenhouse) => g.id.toLowerCase() === targetGhId.toLowerCase());
          const ghCode = gh?.code || targetGhId || "GH";
          const ghName = formatGreenhouseName(gh, 0);

          const tsMs = slot.completed_at_ms || slot.completedAtMs || Date.now();
          if (tsMs <= resetCutoff) return;

          const errCode = slot.fault || (isFailed ? "DELIVERY_FAULT" : undefined);
          const diag = errCode ? resolveFertigationError(errCode, slot.deliveryPumpId) : undefined;

          const logId = `dlv-${slot.occurrenceId || slot.occurrence_id || idx}`;
          existingMap.set(logId, {
            id: logId,
            timestamp: new Date(tsMs).toLocaleString("id-ID", {
              day: "2-digit",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
            }),
            timestampMs: tsMs,
            type: "FERTIGATION",
            ghId: targetGhId,
            ghCode,
            ghName,
            recipeName: "Penyaluran Nutrisi ke Tanaman",
            targetWaterL: slot.deliveryTargetMl ? slot.deliveryTargetMl / 1000 : 80,
            deliveryPumpId: slot.deliveryPumpId || "pump_dist",
            status: isFailed ? "FAILED" : isDistributing ? "RUNNING" : "COMPLETED",
            errorCode: errCode,
            affectedComponent: slot.deliveryPumpId || diag?.componentId || "pump_dist",
            failureReason: diag?.description,
            diagnostic: diag,
            source: "ESP32_DELIVERY",
          });
        });
      }

      const merged = Array.from(existingMap.values()).sort(
        (a, b) => b.timestampMs - a.timestampMs
      );
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(merged.slice(0, 100)));
      } catch {}
      return merged;
    });
  }, [todaySchedule, activeDeliveries, effectiveGreenhouses, resetCutoff]);

  // Authoritative live log list (no fake history injection when reset)
  const allLogs = useMemo(() => {
    return storedLogs;
  }, [storedLogs]);

  // Compute counts for filter pills
  const counts = useMemo(() => {
    let mixingCount = 0;
    let fertCount = 0;
    let failedCount = 0;

    allLogs.forEach((item) => {
      if (item.type === "MIXING") mixingCount++;
      if (item.type === "FERTIGATION") fertCount++;
      if (item.status === "FAILED" || item.status === "ABORTED" || item.status === "AWAITING_DECISION") failedCount++;
    });

    return {
      all: allLogs.length,
      mixing: mixingCount,
      fertigation: fertCount,
      failed: failedCount,
    };
  }, [allLogs]);

  // Filtered logs
  const filteredLogs = useMemo(() => {
    return allLogs.filter((item) => {
      // 1. Greenhouse filter
      if (selectedGhFilter !== "ALL" && item.ghId.toLowerCase() !== selectedGhFilter.toLowerCase()) {
        return false;
      }

      // 2. Type/status filter
      if (filterType === "MIXING" && item.type !== "MIXING") return false;
      if (filterType === "FERTIGATION" && item.type !== "FERTIGATION") return false;
      if (filterType === "FAILED" && item.status !== "FAILED" && item.status !== "ABORTED" && item.status !== "AWAITING_DECISION") {
        return false;
      }

      // 3. Search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchTitle = (item.recipeName || "").toLowerCase().includes(q);
        const matchGh = (item.ghCode || "").toLowerCase().includes(q) || (item.ghName || "").toLowerCase().includes(q);
        const matchError = (item.errorCode || "").toLowerCase().includes(q) || (item.failureReason || "").toLowerCase().includes(q);
        const matchDiag = (item.diagnostic?.title || "").toLowerCase().includes(q);
        if (!matchTitle && !matchGh && !matchError && !matchDiag) return false;
      }

      return true;
    });
  }, [allLogs, selectedGhFilter, filterType, searchQuery]);

  return (
    <section className={`rounded-[2rem] border border-slate-800/80 bg-gradient-to-b from-[#0b1624] via-[#091320] to-[#060e18] p-1.5 shadow-[0_20px_50px_rgba(0,0,0,0.4)] ${className}`}>
      <div className="rounded-[calc(2rem-0.375rem)] border border-slate-800/60 bg-[#08121e]/90 p-5 md:p-6 space-y-5">
        {/* ================= Container Header ================= */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-cyan-500/30 bg-cyan-500/10 text-cyan-300 shadow-[0_0_20px_rgba(6,182,212,0.15)]">
              <History className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.18em] uppercase text-cyan-400 bg-cyan-500/10 border border-cyan-500/20">
                  Audit &amp; Log Operasional Terpadu
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
                  <Sparkles className="h-2.5 w-2.5" /> Event-Driven
                </span>
                <span className="rounded-full border border-slate-700 bg-slate-800/80 px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
                  {counts.all} Riwayat
                </span>
                {counts.failed > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-bold text-rose-300 animate-pulse">
                    <AlertTriangle className="h-3 w-3 text-rose-400" />
                    {counts.failed} Kendala Gagal
                  </span>
                )}
              </div>
              <h3 className="text-base sm:text-lg font-bold tracking-tight text-white mt-1">
                Log Fertigasi &amp; Mixing — {resolvedComplexCode}
              </h3>
              <p className="text-xs text-slate-400">
                Rekaman historis dan real-time peracikan nutrisi (mixing) serta penyaluran pupuk ke tanaman (fertigasi) dalam 1 wadah.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchEsp32Events(true)}
              disabled={isRefreshing}
              title="Perbarui log audit dari kontroler ESP32 secara manual"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700/80 bg-slate-800/60 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-700 hover:text-white active:scale-95 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin text-cyan-400" : ""}`} />
              <span>{isRefreshing ? "Menyinkronkan..." : "Perbarui Log"}</span>
            </button>

            <button
              type="button"
              onClick={() => setResetConfirmOpen(true)}
              title="Reset dan bersihkan seluruh log riwayat fertigasi & mixing"
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-300 transition hover:border-rose-500/50 hover:bg-rose-500/20 active:scale-95 shadow-sm"
            >
              <Trash2 className="h-3.5 w-3.5 text-rose-400" />
              <span>Reset Log Fertigasi</span>
            </button>
          </div>
        </div>

        {/* ================= Filters & Search Row ================= */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Quick Segment Pills (Semua, Mixing, Fertigasi, Gagal) */}
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-800 bg-[#091524] p-1 text-xs">
            <button
              type="button"
              onClick={() => setFilterType("ALL")}
              className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                filterType === "ALL"
                  ? "bg-slate-800 text-white shadow-sm border border-slate-700"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Semua ({counts.all})
            </button>

            <button
              type="button"
              onClick={() => setFilterType("MIXING")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition ${
                filterType === "MIXING"
                  ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40 shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Beaker className="h-3 w-3 text-cyan-400" />
              Mixing ({counts.mixing})
            </button>

            <button
              type="button"
              onClick={() => setFilterType("FERTIGATION")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition ${
                filterType === "FERTIGATION"
                  ? "bg-emerald-500/20 text-emerald-200 border border-emerald-500/40 shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Droplets className="h-3 w-3 text-emerald-400" />
              Fertigasi ({counts.fertigation})
            </button>

            <button
              type="button"
              onClick={() => setFilterType("FAILED")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition ${
                filterType === "FAILED"
                  ? "bg-rose-500/25 text-rose-200 border border-rose-500/50 shadow-sm"
                  : counts.failed > 0
                  ? "text-rose-400 hover:text-rose-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <AlertTriangle className="h-3 w-3 text-rose-400" />
              Gagal &amp; Kendala ({counts.failed})
            </button>
          </div>

          {/* Search Box & GH Multi-Selector */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative w-56 sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari log resep / kegagalan…"
                className="h-9 w-full rounded-xl border border-slate-700/80 bg-[#091524] px-3 pl-8.5 text-[12px] font-medium text-slate-200 outline-none transition placeholder:text-slate-600 hover:border-slate-600 focus:border-cyan-500/50 focus:ring-2 focus:ring-cyan-500/10"
              />
            </div>

            {effectiveGreenhouses.length > 1 && !selectedGhId && (
              <div className="flex rounded-full border border-slate-800 bg-slate-900/80 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setSelectedGhFilter("ALL")}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                    selectedGhFilter === "ALL"
                      ? "bg-slate-800 text-slate-100 shadow-sm"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Semua GH
                </button>
                {effectiveGreenhouses.map((g: Greenhouse) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setSelectedGhFilter(g.id)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                      selectedGhFilter === g.id
                        ? "bg-cyan-600/80 text-white shadow-sm"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {g.code || g.id}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* ================= Log Items List ================= */}
        {filteredLogs.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-[#081320]/60 px-4 py-10 text-center">
            <History className="mx-auto mb-2.5 h-9 w-9 text-slate-600" />
            <h4 className="text-sm font-semibold text-slate-300">
              {allLogs.length === 0
                ? "Belum ada catatan aktivitas fertigasi atau mixing."
                : "Tidak ada log yang cocok dengan filter atau pencarian."}
            </h4>
            <p className="mt-1 text-xs text-slate-500 max-w-sm mx-auto">
              Setiap kali peracikan nutrisi (mixing) atau penyaluran ke greenhouse (fertigasi) dieksekusi atau mengalami kendala, catatan riwayat akan muncul otomatis di sini.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredLogs.map((item) => {
              const isFailed = item.status === "FAILED" || item.status === "ABORTED";
              const isMixing = item.type === "MIXING";
              const diag = item.diagnostic || (item.errorCode ? resolveFertigationError(item.errorCode, item.affectedComponent) : undefined);

              return (
                <div
                  key={item.id}
                  className={`rounded-2xl border transition-all duration-200 p-4 ${
                    isFailed
                      ? "border-rose-500/40 bg-gradient-to-br from-rose-950/20 via-[#0c1420] to-[#08101a] shadow-[0_4px_20px_rgba(244,63,94,0.08)]"
                      : "border-slate-800/80 bg-[#0a1524]/60 hover:bg-[#0c192c]/80 hover:border-slate-700/80"
                  }`}
                >
                  {/* Item Header Row */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      {/* Operation Type Pill */}
                      {isMixing ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold text-cyan-300 bg-cyan-500/15 border border-cyan-500/30">
                          <Beaker className="h-3 w-3 text-cyan-400" />
                          MIXING (PERACIKAN)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold text-emerald-300 bg-emerald-500/15 border border-emerald-500/30">
                          <Droplets className="h-3 w-3 text-emerald-400" />
                          FERTIGASI (PENYALURAN)
                        </span>
                      )}

                      {/* Greenhouse Badge */}
                      <span className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-0.5 text-xs font-semibold text-slate-200">
                        {item.ghCode} {item.ghName ? `• ${item.ghName}` : ""}
                      </span>

                      {/* Timestamp */}
                      <span className="inline-flex items-center gap-1 text-xs text-slate-400 font-mono">
                        <Clock className="h-3 w-3 text-slate-500" />
                        {item.timestamp}
                      </span>
                    </div>

                    {/* Status Pill */}
                    <div>
                      {item.status === "COMPLETED" && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-300">
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                          Selesai Sukses
                        </span>
                      )}
                      {item.status === "RUNNING" && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/40 bg-cyan-500/15 px-3 py-1 text-xs font-semibold text-cyan-300 animate-pulse">
                          <Play className="h-3 w-3 text-cyan-400 fill-current" />
                          Sedang Berjalan
                        </span>
                      )}
                      {item.status === "PAUSED" && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1 text-xs font-semibold text-amber-300">
                          <PauseCircle className="h-3.5 w-3.5 text-amber-400" />
                          Terjeda (Safe Hold)
                        </span>
                      )}
                      {item.status === "AWAITING_DECISION" && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/50 bg-amber-500/20 px-3 py-1 text-xs font-bold text-amber-300 shadow-[0_0_12px_rgba(245,158,11,0.2)]">
                          <Clock className="h-3.5 w-3.5 text-amber-400 animate-pulse" />
                          Menunggu Keputusan Operator
                        </span>
                      )}
                      {isFailed && item.status !== "AWAITING_DECISION" && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/50 bg-rose-500/20 px-3 py-1 text-xs font-bold text-rose-300 shadow-[0_0_12px_rgba(244,63,94,0.2)]">
                          <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
                          {item.status === "ABORTED" ? "Dibatalkan Operator" : "Gagal / Terganggu"}
                        </span>
                      )}
                      {item.status === "SKIPPED" && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800/80 px-2.5 py-0.5 text-xs text-slate-400">
                          Dilewati
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Operational Recipe & Water Metrics Row */}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs border-t border-slate-800/60 pt-2.5">
                    <div className="flex flex-wrap items-center gap-4 text-slate-300">
                      <div>
                        <span className="text-slate-500 font-medium mr-1.5">Formula / Resep:</span>
                        <span className="font-semibold text-slate-200">{item.recipeName}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 font-medium mr-1.5">Volume Air:</span>
                        <span className="font-semibold text-cyan-300">{item.targetWaterL} L</span>
                      </div>
                      {isMixing && (item.dosingAml || item.dosingBml) && (
                        <div>
                          <span className="text-slate-500 font-medium mr-1.5">Injeksi Nutrisi:</span>
                          <span className="font-mono text-slate-200">
                            A: {item.dosingAml || 150} ml • B: {item.dosingBml || 150} ml
                          </span>
                        </div>
                      )}
                      {!isMixing && (
                        <div>
                          <span className="text-slate-500 font-medium mr-1.5">Metode Distribusi:</span>
                          <span className="font-mono text-emerald-300">Pompa Distribusi ({item.deliveryPumpId || "pump_dist"})</span>
                        </div>
                      )}
                    </div>

                    <div className="text-[11px] text-slate-500 font-mono">
                      ID: {item.id}
                    </div>
                  </div>

                  {/* ================= CRITICAL REQUIREMENT: EXPLICIT FAILURE / DECISION REASON ================= */}
                  {(isFailed || item.status === "AWAITING_DECISION") && (
                    <div className={`mt-3.5 rounded-xl border p-4 space-y-2.5 shadow-inner ${
                      item.status === "AWAITING_DECISION" || item.errorCode === "MISSED_AWAITING_DECISION"
                        ? "border-amber-500/40 bg-gradient-to-r from-amber-950/40 via-[#18140d] to-[#120f0a]"
                        : "border-rose-500/40 bg-gradient-to-r from-rose-950/40 via-[#180d15] to-[#120a10]"
                    }`}>
                      <div className="flex items-start justify-between gap-3 flex-wrap">
                        <div className="flex items-center gap-2">
                          <div className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${
                            item.status === "AWAITING_DECISION" || item.errorCode === "MISSED_AWAITING_DECISION"
                              ? "bg-amber-500/20 text-amber-400"
                              : "bg-rose-500/20 text-rose-400"
                          }`}>
                            {item.status === "AWAITING_DECISION" || item.errorCode === "MISSED_AWAITING_DECISION" ? (
                              <Clock className="h-4 w-4" />
                            ) : (
                              <AlertTriangle className="h-4 w-4" />
                            )}
                          </div>
                          <span className={`text-xs font-bold uppercase tracking-wider ${
                            item.status === "AWAITING_DECISION" || item.errorCode === "MISSED_AWAITING_DECISION"
                              ? "text-amber-300"
                              : "text-rose-300"
                          }`}>
                            {item.status === "AWAITING_DECISION" || item.errorCode === "MISSED_AWAITING_DECISION"
                              ? "Jadwal Terlewat:"
                              : `Alasan Kegagalan ${isMixing ? "Mixing" : "Fertigasi"}:`}
                          </span>
                          <span className="text-sm font-bold text-white">
                            {diag?.title || item.failureReason || "Kendala Operasi Fisik"}
                          </span>
                        </div>

                        {item.errorCode && (
                          <span className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold ${
                            item.status === "AWAITING_DECISION" || item.errorCode === "MISSED_AWAITING_DECISION"
                              ? "border-amber-500/40 bg-amber-500/20 text-amber-200"
                              : "border-rose-500/40 bg-rose-500/20 text-rose-200"
                          }`}>
                            KODE: {item.errorCode}
                          </span>
                        )}
                      </div>

                      {/* Human-friendly operational explanation */}
                      <p className={`text-xs leading-relaxed pl-8 ${
                        item.status === "AWAITING_DECISION" || item.errorCode === "MISSED_AWAITING_DECISION"
                          ? "text-amber-200/90"
                          : "text-rose-200/90"
                      }`}>
                        {diag?.description || item.failureReason || "Operasi peracikan atau penyaluran nutrisi terhenti oleh proteksi keselamatan kontroler ESP32."}
                      </p>

                      {/* Technical detail & Component tag */}
                      <div className={`flex flex-wrap items-center justify-between gap-2 border-t pt-2 pl-8 text-xs ${
                        item.status === "AWAITING_DECISION" || item.errorCode === "MISSED_AWAITING_DECISION"
                          ? "border-amber-500/20"
                          : "border-rose-500/20"
                      }`}>
                        {item.affectedComponent ? (
                          <div className="flex items-center gap-1.5 text-slate-300">
                            <span className="text-slate-400">Komponen Bermasalah:</span>
                            <span className="font-mono font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded">
                              {item.affectedComponent}
                            </span>
                          </div>
                        ) : (
                          <div />
                        )}

                        {item.status === "AWAITING_DECISION" || item.errorCode === "MISSED_AWAITING_DECISION" ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleLogDecision(item.occurrenceId || item.id.replace("sched-", ""), "continue")}
                              disabled={decisionInProgress !== null}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white shadow-md shadow-emerald-950/40 transition hover:bg-emerald-500 active:scale-95 disabled:opacity-50"
                            >
                              {decisionInProgress === (item.occurrenceId || item.id.replace("sched-", "")) ? (
                                <>
                                  <RefreshCw className="h-3 w-3 animate-spin" />
                                  Memproses...
                                </>
                              ) : (
                                <>
                                  <Play className="h-3 w-3 fill-current" />
                                  Lanjutkan (Late Run)
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleLogDecision(item.occurrenceId || item.id.replace("sched-", ""), "skip")}
                              disabled={decisionInProgress !== null}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:bg-slate-700 active:scale-95 disabled:opacity-50"
                            >
                              <X className="h-3 w-3" />
                              Lewati (Skip)
                            </button>
                          </div>
                        ) : diag?.actionType === "CALIBRATE_PUMP" || diag?.actionType === "CALIBRATE_FLOW" ? (
                          <button
                            type="button"
                            onClick={() => navigate(`/calibration?componentId=${encodeURIComponent(item.affectedComponent || "pump_dosing_a")}`)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/20 px-3 py-1 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/30 active:scale-95 shadow-sm"
                          >
                            <Wrench className="h-3.5 w-3.5 text-amber-300" />
                            {diag?.actionLabel || "Kalibrasi Sekarang"}
                          </button>
                        ) : (
                          <div className="text-[11px] text-slate-400">
                            Rekomendasi Tindakan: <strong className="text-slate-200">{diag?.actionLabel || "Periksa Alat & Sambungan Pipa"}</strong>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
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
