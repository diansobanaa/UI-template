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
  Terminal,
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
import type { Greenhouse, FertigationSchedule } from "@/lib/types";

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

const STORAGE_KEY = "agrotech_fertigation_mixing_logs_v2";
const RESET_CUTOFF_KEY = "agrotech_fertigation_logs_reset_cutoff_ms";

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
        setStoredLogs((prev) => {
          const updated = prev.map((item) => {
            const rawId = item.occurrenceId || item.id;
            const itemCleanId = rawId.replace(/^(sched-)+/, "");
            if (
              rawId === occurrenceId ||
              rawId === cleanId ||
              itemCleanId === cleanId ||
              item.id === occurrenceId ||
              item.id === `sched-${cleanId}` ||
              item.id === `sched-${occurrenceId}`
            ) {
              return {
                ...item,
                status: decision === "continue" ? ("RUNNING" as OperationStatus) : ("SKIPPED" as OperationStatus),
                errorCode: decision === "continue" ? undefined : "SKIPPED_BY_OPERATOR",
              };
            }
            return item;
          });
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
        const now = Date.now();
        return parsed
          .filter((item) => {
            if ((item.timestampMs || 0) <= cutoff) return false;
            // Guard: Discard future occurrences (have not executed yet)
            if ((item.timestampMs || 0) > now + 120000) {
              return false;
            }
            // Discard duplicate intermediate actuator events (e.g. sub-step pulses)
            if (
              item.source === "ESP32_EVENT" &&
              !item.id.includes("FINISHED") &&
              !item.id.includes("FAILED") &&
              !item.id.includes("COMPLETE") &&
              item.status !== "FAILED"
            ) {
              return false;
            }
            return true;
          })
          .map((item) => {
            let updated = { ...item };
            if (item.id.includes("-fert-") || item.id.includes("occ-fert")) {
              updated = {
                ...updated,
                type: "FERTIGATION",
                recipeName: item.recipeName && !item.recipeName.toLowerCase().includes("formula") 
                  ? item.recipeName 
                  : "Penyaluran Nutrisi ke Tanaman",
                dosingAml: undefined,
                dosingBml: undefined,
                deliveryPumpId: item.deliveryPumpId || "pump_dist",
              };
            }
            // Auto-heal stale running state (older than 30 mins) to FAILED
            if (updated.status === "RUNNING" && now - (updated.timestampMs || 0) > 1800000) {
              updated = {
                ...updated,
                status: "FAILED",
                errorCode: updated.errorCode || "STALE_EXECUTION_TIMEOUT",
                failureReason: updated.failureReason || "Operasi penyaluran nutrisi terhenti sebelum selesai (terputus / hardware restart).",
              };
            }
            return updated;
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

            const isFailed =
              evt.level === "ERROR" ||
              evt.level === "CRITICAL" ||
              code.includes("FAILED") ||
              code.includes("FAULT") ||
              code.includes("TIMEOUT");

            const isPaused = code === "FERTIGATION_PAUSED";

            // Only capture terminal events (completion or failure), NOT intermediate telemetry sub-steps
            // (e.g. START_MIXING, START_MIXING_PUMP, START_DOSING, STOP_DOSING, START_DIST_PUMP, STOP_DIST_PUMP)
            const isMixingTerminal =
              code === "MIXING_FINISHED" ||
              code === "BATCH_COMPLETE" ||
              code === "MIX_COMPLETE" ||
              ((code.includes("MIX") || code.includes("RAW_WATER") || code.includes("DOSING")) && isFailed);

            const isFertTerminal =
              code === "WATER_TRANSFER_FINISHED" ||
              code === "DELIVERY_COMPLETE" ||
              code === "FERTIGATION_FINISHED" ||
              ((code.includes("DELIVER") || code.includes("FERTIGATION") || code.includes("WATER_TRANSFER")) && isFailed);

            if (!isMixingTerminal && !isFertTerminal) return;

            const isMixing = isMixingTerminal;

            const logStatus: OperationStatus = isFailed
              ? "FAILED"
              : isPaused
              ? "PAUSED"
              : "COMPLETED";

            const targetGhId = evt.ghId || evt.greenhouseId || selectedGhId || "";
            const gh = effectiveGreenhouses.find((g: Greenhouse) => g.id.toLowerCase() === targetGhId.toLowerCase());
            const ghCode = gh?.code || targetGhId || "GH";
            const ghName = formatGreenhouseName(gh, 0);

            // Match schedule to retrieve operator-configured volume and dosing amounts
            const matchedSched = schedules.find((s) =>
              (evt.commandId && s.id === evt.commandId) ||
              (targetGhId && s.ghId && s.ghId.toLowerCase() === targetGhId.toLowerCase())
            );

            const resolvedWaterL = Number(
              evt.targetWaterL ||
              (evt.targetWaterMl ? evt.targetWaterMl / 1000 : 0) ||
              matchedSched?.targetWaterL ||
              gh?.recipes?.[0]?.waterL ||
              50
            );

            const resolvedDosingA = isMixing
              ? (evt.dosingAml ||
                 matchedSched?.dosingAml ||
                 matchedSched?.dosingChannels?.[0]?.requestedMl ||
                 gh?.recipes?.[0]?.dosingAml ||
                 Math.round(resolvedWaterL * 4))
              : undefined;

            const resolvedDosingB = isMixing
              ? (evt.dosingBml ||
                 matchedSched?.dosingBml ||
                 matchedSched?.dosingChannels?.[1]?.requestedMl ||
                 gh?.recipes?.[0]?.dosingBml ||
                 Math.round(resolvedWaterL * 4))
              : undefined;

            const resolvedRecipeName = evt.commandId
              ? `Batch ${evt.commandId}`
              : matchedSched?.name
              ? (isMixing ? `Peracikan (${matchedSched.name})` : `Penyaluran (${matchedSched.name})`)
              : isMixing
              ? "Peracikan Nutrisi"
              : "Penyaluran Nutrisi ke Tanaman";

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
                recipeName: resolvedRecipeName,
                targetWaterL: resolvedWaterL,
                dosingAml: resolvedDosingA,
                dosingBml: resolvedDosingB,
                targetEc: isMixing ? evt.targetEc : undefined,
                targetPpm: isMixing ? evt.targetPpm : undefined,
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
  }, [selectedGhId, effectiveGreenhouses, schedules, resetCutoff]);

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
        const now = Date.now();
        todaySchedule.forEach((occ: any, idx: number) => {
          const occId = occ.occurrenceId || occ.occurrence_id || `occ-${idx}`;
          const isAwaiting = occ.state === "AWAITING_DECISION" || occ.status === "AWAITING_DECISION" || occ.errorCode === "MISSED_AWAITING_DECISION";
          const isDone = occ.state === "COMPLETED" || occ.status === "COMPLETED";
          const isReady = occ.state === "READY_TO_SEND" || occ.status === "READY_TO_SEND";
          const isDistributing = occ.state === "DISTRIBUTING" || occ.status === "DISTRIBUTING";

          const tsMs = occ.scheduledTimestamp
            ? occ.scheduledTimestamp * 1000
            : now - idx * 60000;

          const logId = `sched-${occId}`;

          if (tsMs <= resetCutoff) {
            existingMap.delete(logId);
            return;
          }

          // Guard 1: Future schedules (e.g. 15:14 when now is 02:14) have NOT run yet!
          // They cannot be distributing and must NOT appear as historical execution logs.
          if (tsMs > now + 120000) {
            existingMap.delete(logId);
            return;
          }

          // Guard 2: Stale distributing occurrences (>30 mins old, e.g. from yesterday)
          const isStaleDistributing = isDistributing && (now - tsMs > 1800000);
          const isFailed = isStaleDistributing || (!isAwaiting && (occ.state === "FAILED" || occ.status === "FAILED" || Boolean(occ.errorCode)));
          const isTrulyDistributing = isDistributing && !isStaleDistributing;

          // Only record if completed, failed, awaiting decision, or truly distributing right now
          if (!isFailed && !isDone && !isReady && !isTrulyDistributing && !isAwaiting) {
            existingMap.delete(logId);
            return;
          }

          const targetGhId = occ.ghId || occ.gh_id || "";
          const gh = effectiveGreenhouses.find((g: Greenhouse) => g.id.toLowerCase() === targetGhId.toLowerCase());
          const ghCode = gh?.code || targetGhId || "GH";
          const ghName = formatGreenhouseName(gh, 0);

          const errCode = occ.errorCode || (isAwaiting ? "MISSED_AWAITING_DECISION" : isStaleDistributing ? "STALE_EXECUTION_TIMEOUT" : isFailed ? "DISPATCH_REJECTED" : undefined);
          const diag = errCode ? resolveFertigationError(errCode, occ.affectedComponent) : undefined;
          const failureReason = diag?.description || (isStaleDistributing ? "Operasi penyaluran nutrisi terhenti sebelum selesai (terputus / hardware restart)." : undefined);

          const logStatus: OperationStatus = isAwaiting
            ? "AWAITING_DECISION"
            : isFailed
            ? "FAILED"
            : isTrulyDistributing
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

          const occSchedId = occ.scheduleId || occ.schedule_id;
          const matchedSched = schedules.find((s) =>
            (occSchedId && s.id === occSchedId) ||
            (targetGhId && s.ghId && s.ghId.toLowerCase() === targetGhId.toLowerCase())
          );

          const resolvedWaterL = Number(
            occ.targetWaterL ||
            (occ.targetWaterMl ? occ.targetWaterMl / 1000 : 0) ||
            matchedSched?.targetWaterL ||
            gh?.recipes?.[0]?.waterL ||
            50
          );

          const resolvedDosingA = opType === "MIXING"
            ? (occ.dosingAml ||
               matchedSched?.dosingAml ||
               matchedSched?.dosingChannels?.[0]?.requestedMl ||
               gh?.recipes?.[0]?.dosingAml ||
               Math.round(resolvedWaterL * 4))
            : undefined;

          const resolvedDosingB = opType === "MIXING"
            ? (occ.dosingBml ||
               matchedSched?.dosingBml ||
               matchedSched?.dosingChannels?.[1]?.requestedMl ||
               gh?.recipes?.[0]?.dosingBml ||
               Math.round(resolvedWaterL * 4))
            : undefined;

          const resolvedRecipeName = opType === "FERTIGATION"
            ? (occ.recipeName && !occ.recipeName.toLowerCase().includes("formula")
                ? occ.recipeName
                : matchedSched?.name
                ? `Penyaluran (${matchedSched.name})`
                : "Penyaluran Nutrisi ke Tanaman")
            : (occ.recipeName || (matchedSched?.name ? `Peracikan (${matchedSched.name})` : "Formula Nutrisi Terjadwal"));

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
              recipeName: resolvedRecipeName,
              targetWaterL: resolvedWaterL,
              dosingAml: resolvedDosingA,
              dosingBml: resolvedDosingB,
              targetEc: opType === "MIXING" ? (occ.targetEc || occ.recipe?.targetEc) : undefined,
              targetPpm: opType === "MIXING" ? (occ.targetPpm || occ.recipe?.targetPpm) : undefined,
              deliveryPumpId: opType === "FERTIGATION" ? (occ.deliveryPumpId || "pump_dist") : undefined,
              status: logStatus,
              errorCode: errCode,
              affectedComponent: occ.affectedComponent || diag?.componentId,
              failureReason: failureReason || diag?.description,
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

          const matchedSched = schedules.find((s) =>
            (slot.scheduleId && s.id === slot.scheduleId) ||
            (slot.occurrenceId && s.id === slot.occurrenceId) ||
            (targetGhId && s.ghId && s.ghId.toLowerCase() === targetGhId.toLowerCase())
          );
          const resolvedWaterL = slot.deliveryTargetMl
            ? slot.deliveryTargetMl / 1000
            : (matchedSched?.targetWaterL || gh?.recipes?.[0]?.waterL || 50);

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
            recipeName: matchedSched?.name ? `Penyaluran (${matchedSched.name})` : "Penyaluran Nutrisi ke Tanaman",
            targetWaterL: resolvedWaterL,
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

      // Cleanup pass: purge future occurrences and auto-heal stale running items
      const now = Date.now();
      existingMap.forEach((item, id) => {
        if (item.status === "RUNNING") {
          if ((item.timestampMs || 0) > now + 120000) {
            existingMap.delete(id);
          } else if (now - (item.timestampMs || 0) > 1800000) {
            existingMap.set(id, {
              ...item,
              status: "FAILED",
              errorCode: item.errorCode || "STALE_EXECUTION_TIMEOUT",
              failureReason: item.failureReason || "Operasi penyaluran nutrisi terhenti sebelum selesai (terputus / hardware restart).",
            });
          }
        }
      });

      const merged = Array.from(existingMap.values()).sort(
        (a, b) => b.timestampMs - a.timestampMs
      );
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(merged.slice(0, 100)));
      } catch {}
      return merged;
    });
  }, [todaySchedule, activeDeliveries, effectiveGreenhouses, schedules, resetCutoff]);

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
    <section className={`rounded-2xl border border-slate-800 bg-[#090d16] p-3 sm:p-4 shadow-xl font-mono text-xs ${className}`}>
      {/* ================= Terminal Header ================= */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2.5">
          {/* Terminal Window Dots */}
          <div className="flex items-center gap-1.5 mr-1">
            <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80 inline-block" />
            <span className="h-2.5 w-2.5 rounded-full bg-amber-500/80 inline-block" />
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-500/80 inline-block" />
          </div>

          <Terminal className="h-4 w-4 text-cyan-400" />
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-bold text-slate-200">
                terminal ~ audit_operasional.log
              </span>
              <span className="text-slate-500">•</span>
              <span className="text-slate-400 font-semibold">{resolvedComplexCode}</span>
              <span className="text-[10px] text-emerald-400 font-semibold bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 rounded">
                [EVENT-DRIVEN]
              </span>
              <span className="text-[10px] text-slate-400 font-semibold bg-slate-800/80 border border-slate-700 px-1.5 py-0.5 rounded">
                TOTAL: {counts.all}
              </span>
              {counts.failed > 0 && (
                <span className="text-[10px] text-rose-300 font-bold bg-rose-500/20 border border-rose-500/40 px-1.5 py-0.5 rounded animate-pulse">
                  GAGAL: {counts.failed}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchEsp32Events(true)}
            disabled={isRefreshing}
            title="Sinkronisasi log audit dari kontroler ESP32"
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
            <span>Reset Log Fertigasi</span>
          </button>
        </div>
      </div>

      {/* ================= Terminal Toolbar / Filter Row ================= */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 py-2.5 border-b border-slate-800/60 text-[11px]">
        {/* Quick Filter Prompts */}
        <div className="flex flex-wrap items-center gap-1 text-slate-400">
          <span className="text-slate-600 mr-1">$ filter:</span>
          <button
            type="button"
            onClick={() => setFilterType("ALL")}
            className={`px-2 py-0.5 rounded transition ${
              filterType === "ALL"
                ? "bg-slate-700 text-white font-bold"
                : "hover:text-slate-200"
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
            [GAGAL ({counts.failed})]
          </button>
        </div>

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
            <span className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500 text-[10px]">grep:</span>
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="kata kunci..."
              className="h-6 w-36 sm:w-44 rounded border border-slate-700/80 bg-slate-900/90 pl-10 pr-2 text-[11px] text-slate-200 placeholder:text-slate-600 outline-none focus:border-cyan-500/50"
            />
          </div>
        </div>
      </div>

      {/* ================= Terminal Output Screen ================= */}
      <div className="mt-3 rounded-xl border border-slate-800/80 bg-[#040711] p-3 sm:p-4 font-mono text-[11px] sm:text-xs leading-relaxed max-h-[560px] overflow-y-auto">
        {filteredLogs.length === 0 ? (
          <div className="py-8 text-center text-slate-500 space-y-1">
            <p>&gt; [INFO] Tidak ada entri log riwayat operasional {filterType !== "ALL" ? `dengan filter ${filterType}` : ""}.</p>
            <p className="text-[10px] text-slate-600">Semua aktivitas mixing nutrisi dan fertigasi tanaman akan terekam otomatis di sini.</p>
          </div>
        ) : (
          <div className="space-y-3.5">
            {filteredLogs.map((item) => {
              const isMixing = item.type === "MIXING";
              const isFertigation = item.type === "FERTIGATION";
              const isFailed = item.status === "FAILED" || item.status === "ABORTED";
              const isAwaiting = item.status === "AWAITING_DECISION" || item.errorCode === "MISSED_AWAITING_DECISION";
              const isRunning = item.status === "RUNNING";
              const isPaused = item.status === "PAUSED";
              const diag = item.diagnostic || (item.errorCode ? resolveFertigationError(item.errorCode, item.affectedComponent) : undefined);
              const targetOccId = (item.occurrenceId || item.id).replace(/^(sched-)+/, "");

              const matchedSched = schedules.find((s) =>
                (item.occurrenceId && s.id === item.occurrenceId) ||
                (targetOccId && s.id === targetOccId) ||
                (item.ghId && s.ghId && s.ghId.toLowerCase() === item.ghId.toLowerCase())
              );

              const waterVol = item.actualWaterL || item.targetWaterL || matchedSched?.targetWaterL || 50;
              const dosA = item.dosingAml ?? (isMixing ? (matchedSched?.dosingAml || matchedSched?.dosingChannels?.[0]?.requestedMl || Math.round(waterVol * 4)) : undefined);
              const dosB = item.dosingBml ?? (isMixing ? (matchedSched?.dosingBml || matchedSched?.dosingChannels?.[1]?.requestedMl || Math.round(waterVol * 4)) : undefined);
              const ratioA = waterVol > 0 && dosA !== undefined ? (dosA / waterVol).toFixed(2) : "—";
              const ratioB = waterVol > 0 && dosB !== undefined ? (dosB / waterVol).toFixed(2) : "—";

              return (
                <div key={item.id} className="border-b border-slate-900 pb-3 last:border-b-0 space-y-1">
                  {/* Line 1: Header Row */}
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-slate-500 font-mono">[{item.timestamp}]</span>
                    {isMixing ? (
                      <span className="font-bold text-cyan-400">[MIXING]</span>
                    ) : (
                      <span className="font-bold text-emerald-400">[FERTIGASI]</span>
                    )}

                    {item.status === "COMPLETED" && (
                      <span className="font-bold text-emerald-400">[SUKSES]</span>
                    )}
                    {isRunning && (
                      <span className="font-bold text-cyan-400 animate-pulse">[BERJALAN]</span>
                    )}
                    {isPaused && (
                      <span className="font-bold text-amber-400">[TERJEDA]</span>
                    )}
                    {isAwaiting && (
                      <span className="font-bold text-amber-400">[TERLEWAT]</span>
                    )}
                    {isFailed && (
                      <span className="font-bold text-rose-400">[GAGAL]</span>
                    )}
                    {item.status === "SKIPPED" && (
                      <span className="font-bold text-slate-500">[DILEWATI]</span>
                    )}

                    <span className="text-slate-200 font-semibold">{item.ghCode}{item.ghName ? ` (${item.ghName})` : ""}</span>
                    <span className="text-slate-600">|</span>
                    <span className="text-slate-300">{item.recipeName}</span>
                    <span className="ml-auto text-[10px] text-slate-600 font-mono">id:{item.id}</span>
                  </div>

                  {/* Line 2+: Dosing & Operational Parameters */}
                  {isMixing && (
                    <div className="pl-2 space-y-0.5 text-slate-400">
                      <div>
                        <span className="text-slate-600">├──</span> Target Air : <strong className="text-slate-200 font-mono">{waterVol} L</strong>
                        {item.actualWaterL && item.actualWaterL !== waterVol && (
                          <span className="text-slate-500 ml-1.5">(Realisasi: {item.actualWaterL} L)</span>
                        )}
                      </div>
                      <div>
                        <span className="text-slate-600">├──</span> Dosing     : <span className="text-slate-300">Nutrisi A:</span> <strong className="text-cyan-300 font-mono">{dosA} ml</strong> <span className="text-slate-500 font-mono">({ratioA} ml/L)</span> <span className="text-slate-600">|</span> <span className="text-slate-300">Nutrisi B:</span> <strong className="text-cyan-300 font-mono">{dosB} ml</strong> <span className="text-slate-500 font-mono">({ratioB} ml/L)</span>
                      </div>
                      <div>
                        <span className="text-slate-600">{isFailed || isAwaiting ? "├──" : "└──"}</span> Parameter  : <span className="text-slate-300">Pompa:</span> <span className="text-slate-400 font-mono">[pump_dosing_a, pump_dosing_b]</span>
                        {item.targetEc && (
                          <span className="text-slate-400"> <span className="text-slate-600">|</span> Target EC: <strong className="text-slate-200 font-mono">{item.targetEc} mS/cm</strong></span>
                        )}
                        {item.targetPpm && (
                          <span className="text-slate-400"> <span className="text-slate-600">|</span> PPM: <strong className="text-slate-200 font-mono">{item.targetPpm}</strong></span>
                        )}
                      </div>
                    </div>
                  )}

                  {isFertigation && (
                    <div className="pl-2 space-y-0.5 text-slate-400">
                      <div>
                        <span className="text-slate-600">├──</span> Volume Salur: <strong className="text-slate-200 font-mono">{waterVol} L</strong>
                      </div>
                      <div>
                        <span className="text-slate-600">{isFailed || isAwaiting ? "├──" : "└──"}</span> Distribusi  : <span className="text-slate-300">Pompa:</span> <strong className="text-emerald-300 font-mono">{item.deliveryPumpId || "pump_dist"}</strong> <span className="text-slate-600">|</span> <span className="text-slate-300">Jalur:</span> <span className="text-slate-200 font-mono">{item.ghCode}</span>
                      </div>
                    </div>
                  )}

                  {/* Failure Diagnostics: JIKA GAGAL KENAPA */}
                  {isFailed && (
                    <div className="pl-2 space-y-0.5 text-rose-300 bg-rose-950/20 border-l border-rose-500/50 p-2 my-1 rounded-r">
                      <div>
                        <span className="text-rose-500 font-bold">└── PENYEBAB :</span>{" "}
                        <strong className="text-rose-200">[{item.errorCode || "ERR_OPERATION_FAILED"}] {diag?.title || item.failureReason || "Kendala Operasi Kontroler"}</strong>
                      </div>
                      {(diag?.description || item.failureReason) && (
                        <div className="text-slate-300 pl-4 text-[11px] leading-relaxed">
                          {diag?.description || item.failureReason}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-3 pl-4 pt-1 text-[11px] text-slate-400">
                        {item.affectedComponent && (
                          <span>Komponen: <strong className="text-amber-300 font-mono">{item.affectedComponent}</strong></span>
                        )}
                        {diag?.actionLabel && (
                          <span>Rekomendasi: <strong className="text-slate-200">{diag.actionLabel}</strong></span>
                        )}
                        {diag?.actionType === "CALIBRATE_PUMP" && (
                          <button
                            type="button"
                            onClick={() => navigate(`/calibration?componentId=${encodeURIComponent(item.affectedComponent || "pump_dosing_a")}`)}
                            className="inline-flex items-center gap-1 text-amber-400 underline hover:text-amber-300 font-bold"
                          >
                            <Wrench className="h-3 w-3" /> [Kalibrasi Sekarang]
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Missed / Awaiting Decision Handling */}
                  {isAwaiting && (
                    <div className="pl-2 space-y-1 text-amber-300 bg-amber-950/20 border-l border-amber-500/50 p-2 my-1 rounded-r">
                      <div>
                        <span className="text-amber-500 font-bold">├── KETERANGAN:</span> Jadwal terlewat batas waktu toleransi kontroler (MISSED_AWAITING_DECISION).
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <span className="text-amber-500 font-bold">└── PILIHAN AKSI:</span>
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
