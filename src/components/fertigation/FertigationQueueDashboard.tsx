"use client";

import React, { useEffect, useState, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  Beaker,
  CheckCircle2,
  Clock,
  Droplets,
  FlaskConical,
  Gauge,
  Layers,
  ListOrdered,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  StopCircle,
  Wifi,
  WifiOff,
  Zap,
  Trash2,
  X,
} from "lucide-react";
import { esp32Client } from "@/lib/api/esp32-client";
import { complexService, fertigationService, greenhouseService, recipeService, scheduleService } from "@/lib/services";
import { useToast } from "@/components/ui/toast";
import { useDbVersion } from "@/lib/useDb";
import { useDeviceClock } from "@/lib/device-clock";
import type { FertigationSchedule, Greenhouse, Recipe } from "@/lib/types";
import { formatGreenhouseName } from "@/lib/format";
import {
  getUpcomingSchedule,
  calculateScheduleNextRun,
  extractNextScheduleDisplayTime,
} from "@/lib/fertigationPairedRows";
import {
  resolveAuthoritativeCycleConfig,
  deriveFourMixingFertigationPhases,
} from "@/lib/mixingLifecyclePhases";

import type { GreenhouseFertigationSummary } from "./ComplexFertigationOverview";
import type {
  DosingQueueJob,
  OperationalStep,
  NextScheduledOperation,
  DosingErrorInfo,
} from "./DosingQueueSection";
import {
  GreenhouseMixingTanks,
  type GreenhouseTankInfo,
  type HumanMixingState,
} from "./GreenhouseMixingTanks";
import { GreenhouseFertigationDetail } from "./GreenhouseFertigationDetail";
import { FertigationScheduleManager } from "./FertigationScheduleManager";
import { FertigationTransferTable } from "./FertigationTransferTable";
import { MixingCycleAnalysisModal } from "./MixingCycleAnalysisModal";
import { FertigationMixingLogContainer } from "./FertigationMixingLogContainer";

const EMPTY_OCCURRENCES_LIST: any[] = [];
const EMPTY_DELIVERIES_LIST: any[] = [];

interface FertigationQueueDashboardProps {
  queue?: FertigationSchedule[];
  complexId?: string;
  selectedGhId?: string;
  currentGhId?: string;
  onOpenCreate?: () => void;
  className?: string;
}

function FertigationQueueDashboardComponent({
  queue,
  complexId = "",
  selectedGhId,
  currentGhId,
  onOpenCreate,
  className = "",
}: FertigationQueueDashboardProps) {
  const dbVersion = useDbVersion();
  const clock = useDeviceClock();
  const currentMinutes = Math.floor(clock.secondsSinceMidnight / 60);
  const toast = useToast();
  const effectiveGhId = selectedGhId || currentGhId;
  const effectiveComplexId =
    complexId || (effectiveGhId ? greenhouseService.get(effectiveGhId)?.complexId || "" : "") || complexService.list()[0]?.id || "";

  const navigate = useNavigate();
  const handleCreate = onOpenCreate || (() => {
    const targetComplex = effectiveComplexId || complexService.list()[0]?.id || "";
    navigate(`/schedule?complex=${targetComplex}${effectiveGhId ? `&gh=${effectiveGhId}` : ""}`);
  });

  const [liveStatus, setLiveStatus] = useState<any>(null);
  const [liveQueue, setLiveQueue] = useState<any[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [offline, setOffline] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [actionInProgress, setActionInProgress] = useState<string | null>(null);
  const [dismissedJobIds, setDismissedJobIds] = useState<Set<string>>(() => {
    try {
      const saved = localStorage.getItem("agrotech_dismissed_job_ids");
      return saved ? new Set(JSON.parse(saved)) : new Set();
    } catch {
      return new Set();
    }
  });

  const handleNavigateCalibration = (componentId?: string) => {
    navigate(`/calibration${componentId ? `?componentId=${encodeURIComponent(componentId)}` : ""}`);
  };

  const handleDismissError = (jobId: string) => {
    setDismissedJobIds((prev) => {
      const next = new Set(prev);
      next.add(jobId);
      try {
        localStorage.setItem("agrotech_dismissed_job_ids", JSON.stringify([...next]));
      } catch {}
      return next;
    });
    toast("Catatan kendala disingkirkan dari tampilan.", "info");
  };


  // Poll authoritative ESP32 fertigation status & queue every 3s (non-overlapping)
  const inFlightRef = useRef(false);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);
  const [isAwaitingQueueSync, setIsAwaitingQueueSync] = useState(false);
  const [syncCountdown, setSyncCountdown] = useState(15);
  const countdownIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const hasTriggeredRemoteRef = useRef(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);

  // Cycle Timing Analysis Modal State — stores target identity & snapshot
  const [cycleAnalysisModalOpen, setCycleAnalysisModalOpen] = useState(false);
  const [selectedAnalysisRef, setSelectedAnalysisRef] = useState<{
    ghId?: string;
    scheduleId?: string;
    batchId?: string;
    occurrenceId?: string;
    cycleKey?: string;
    source?: "ACTIVE_JOB" | "MIXING_TANK" | "SCHEDULE_ROW";
    snapshot?: any;
  } | null>(null);

  const handleOpenActiveJobAnalysis = (job?: DosingQueueJob | null) => {
    const targetJob = job || activeJob;
    if (targetJob) {
      const activeBatchId = (targetJob as any).batchId || targetJob.id;
      const activeOccId = (targetJob as any).occurrenceId;
      setSelectedAnalysisRef({
        ghId: targetJob.ghId,
        scheduleId: targetJob.scheduleId,
        batchId: activeBatchId,
        occurrenceId: activeOccId,
        cycleKey: activeBatchId || targetJob.id,
        source: "ACTIVE_JOB",
        snapshot: {
          targetWaterMl: targetJob.targetWaterMl,
          dosingAml: targetJob.dosingAml,
          dosingBml: targetJob.dosingBml,
          postMixDurationSec: targetJob.mixingDurationSec,
          recipeName: targetJob.recipeName,
          batchId: activeBatchId,
          occurrenceId: activeOccId,
          scheduleId: targetJob.scheduleId,
          isActive: true,
          currentPhase: liveStatus?.currentPhase || liveStatus?.mixingPhase || fwState,
          actualWaterMl: liveStatus?.actualWaterMl ?? liveStatus?.rawWaterActualMl ?? 0,
          rawWaterPulses: liveStatus?.rawWaterPulses ?? 0,
          flowRateLpm: liveStatus?.flowRateLpm ?? 0,
          flowRateMlSec: liveStatus?.flowRateMlSec ?? 0,
          elapsedSec: liveStatus?.runtimeSec ?? liveStatus?.elapsedSec,
        },
      });
      setCycleAnalysisModalOpen(true);
    }
  };

  const handleOpenTankAnalysis = (tank: GreenhouseTankInfo) => {
    const isReady = tank.status === "Ready for fertigation" || tank.mixingTankState === "READY_TO_FERTIGATE";
    const isDelivering = tank.status === "Fertigation in progress";
    const isMixing =
      tank.status === "Mixing" ||
      tank.status === "Preparing water" ||
      tank.status === "Dosing nutrients" ||
      tank.mixingTankState === "FILLING";
    const isBusy = isMixing || isDelivering;
    const isComplete = tank.status === "Completed" || isReady;
    const targetMl = (tank.targetWaterL || tank.measuredVolumeL || 0) * 1000;
    const actualMl = tank.measuredVolumeL ? tank.measuredVolumeL * 1000 : 0;

    setSelectedAnalysisRef({
      ghId: tank.ghId,
      scheduleId: tank.lifecycle?.config.scheduleId ?? undefined,
      batchId: tank.readyBatchId ?? tank.lifecycle?.config.batchId ?? undefined,
      occurrenceId: tank.readyOccurrenceId ?? tank.lifecycle?.config.occurrenceId ?? undefined,
      cycleKey: tank.readyBatchId || tank.readyOccurrenceId || `tank-${tank.ghId}`,
      source: "MIXING_TANK",
      snapshot: {
        targetWaterMl: targetMl > 0 ? targetMl : (tank.lifecycle?.config.targetWaterMl ?? 0),
        dosingAml: tank.lifecycle?.config.dosingAml ?? 0,
        dosingBml: tank.lifecycle?.config.dosingBml ?? 0,
        postMixDurationSec: tank.lifecycle?.config.postMixDurationSec ?? 0,
        thresholdPercent: tank.lifecycle?.config.thresholdPercent ?? 20,
        recipeName: tank.recipeName || tank.lifecycle?.config.recipeName,
        actualWaterMl: actualMl > 0 ? actualMl : (tank.lifecycle?.config.actualWaterMl ?? 0),
        volumeMeasured: Boolean(tank.measuredVolumeL && tank.measuredVolumeL > 0) || Boolean(tank.lifecycle?.config.volumeMeasured),
        actualDurationSec: tank.lifecycle?.config.actualDurationSec,
        currentPhase: isReady ? "MIX_READY" : isDelivering ? "DELIVERING" : isMixing ? "MIXING" : "IDLE",
        isActive: isBusy,
        isComplete: isComplete,
      },
    });
    setCycleAnalysisModalOpen(true);
  };

  useEffect(() => {
    return () => {
      if (countdownIntervalRef.current) {
        clearInterval(countdownIntervalRef.current);
        countdownIntervalRef.current = null;
      }
    };
  }, []);

  const fetchStatus = async (isManual = false) => {
    if (inFlightRef.current && !isManual) return;
    if (!isMountedRef.current && !isManual) return;
    inFlightRef.current = true;
    if (isManual) {
      setRefreshing(true);
      hasTriggeredRemoteRef.current = false;
      if (countdownIntervalRef.current) {
        clearInterval(countdownIntervalRef.current);
        countdownIntervalRef.current = null;
      }
      setIsAwaitingQueueSync(false);
    }
    try {
      // Authoritative queuedBatches extraction helper (direct or enveloped)
      const extractBatches = (resVal: any): any[] => {
        if (!resVal) return [];
        if (Array.isArray(resVal.queuedBatches)) return resVal.queuedBatches;
        if (Array.isArray(resVal.data?.queuedBatches)) return resVal.data.queuedBatches;
        if (Array.isArray(resVal.payload?.queuedBatches)) return resVal.payload.queuedBatches;
        return [];
      };

      // Query status first. Standard ESP32 firmware attaches queuedBatches directly in status.
      let stVal: any = null;
      let qBatches: any[] = [];

      try {
        const statusData = await fertigationService.getAuthoritativeFertigationStatus();
        if (statusData && isMountedRef.current) {
          stVal = statusData;
          setLiveStatus(stVal);
          setOffline(false);
          qBatches = extractBatches(statusData);
        }
      } catch (stErr) {
        if (!isManual) console.debug("[FertigationQueueDashboard] status poll notice:", stErr);
      }

      // If status did not return queued batches, query /fertigation/queue sequentially (never in parallel)
      if (qBatches.length === 0 && isMountedRef.current) {
        try {
          const queueData = await esp32Client.getFertigationQueue();
          if (queueData && isMountedRef.current) {
            qBatches = extractBatches(queueData);
          }
        } catch (qErr) {
          if (!isManual) console.debug("[FertigationQueueDashboard] queue poll notice:", qErr);
        }
      }

      if (isMountedRef.current) {
        setLiveQueue(qBatches);

        if (countdownIntervalRef.current) {
          clearInterval(countdownIntervalRef.current);
          countdownIntervalRef.current = null;
        }
        setIsAwaitingQueueSync(false);
        setSyncCountdown(0);
      }
    } catch {
      if (isMountedRef.current) setOffline(true);
    } finally {
      inFlightRef.current = false;
      if (isMountedRef.current) {
        setLoading(false);
        if (isManual) setRefreshing(false);
      }
    }
  };

  const handleTriggerQueueSync = async () => {
    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    hasTriggeredRemoteRef.current = true;
    setIsAwaitingQueueSync(true);
    setSyncCountdown(0);

    try {
      try {
        await esp32Client.triggerDailySchedules();
      } catch (triggerErr) {
        console.warn("[FertigationQueueDashboard] trigger sync notice:", triggerErr);
      }
      await fetchStatus(true);
      toast("Antrean peracikan berhasil disinkronkan dengan ESP32", "success");
    } catch {
      toast("Gagal menyinkronkan antrean peracikan", "error");
    } finally {
      setIsAwaitingQueueSync(false);
    }
  };

  useEffect(() => {
    isMountedRef.current = true;

    const scheduleNext = () => {
      if (!isMountedRef.current) return;
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      pollTimerRef.current = setTimeout(() => {
        void pollCycle();
      }, 3000);
    };

    const pollCycle = async () => {
      if (!isMountedRef.current) return;
      try {
        await fetchStatus(false);
      } finally {
        if (isMountedRef.current) {
          scheduleNext();
        }
      }
    };

    void pollCycle();

    return () => {
      isMountedRef.current = false;
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [effectiveComplexId]);

  // Greenhouses belonging to active complex
  const complex = complexService.get(effectiveComplexId) || complexService.list()[0];
  const ghs = useMemo(() => {
    return complex ? greenhouseService.byComplex(complex.id) : [];
  }, [complex]);

  // All schedules in this complex
  const allSchedules = useMemo(() => {
    return ghs.flatMap((g) => scheduleService.fertigationForGh(g.id));
  }, [ghs, dbVersion]);

  // Active firmware state
  const fwStateRaw = (liveStatus?.runtimeState || liveStatus?.state || liveStatus?.phase || "IDLE").toUpperCase();
  const fwState = fwStateRaw.replace(/^FERT_STATE_/, "");

  // Helper: Synchronize & resolve authoritative dosing nutrient targets from schedule & recipe (zero 50L/80L hardcode)
  const resolveDosingTargets = (
    sched: FertigationSchedule | undefined,
    gh: Greenhouse | undefined,
    fallbackWaterL = 0,
    sourceItem?: any
  ) => {
    const activeRecipeId = sched?.recipeId || sourceItem?.recipeId || sourceItem?.recipe_id;
    const recipe =
      gh?.recipes?.find(
        (r) => r.id === activeRecipeId || r.name.toLowerCase() === (activeRecipeId || "").toLowerCase()
      ) ||
      (activeRecipeId ? recipeService.get(activeRecipeId) : undefined);

    const targetWaterL =
      sourceItem?.targetWaterL ||
      sourceItem?.waterL ||
      (sourceItem?.targetWaterMl ? sourceItem.targetWaterMl / 1000 : undefined) ||
      (sourceItem?.rawWaterTargetMl ? sourceItem.rawWaterTargetMl / 1000 : undefined) ||
      sched?.targetWaterL ||
      recipe?.waterL ||
      fallbackWaterL;

    let chA = 0;
    if (sourceItem?.dosingAml && sourceItem.dosingAml > 0) {
      chA = sourceItem.dosingAml;
    } else if (sourceItem?.dosing_a_ml && sourceItem.dosing_a_ml > 0) {
      chA = sourceItem.dosing_a_ml;
    } else if (sourceItem?.channels?.[0]?.requestedMl && sourceItem.channels[0].requestedMl > 0) {
      chA = sourceItem.channels[0].requestedMl;
    } else if (sourceItem?.mixingPool?.channels?.[0]?.targetVolumeMl && sourceItem.mixingPool.channels[0].targetVolumeMl > 0) {
      chA = sourceItem.mixingPool.channels[0].targetVolumeMl;
    } else if (sched?.dosingAml && sched.dosingAml > 0) {
      chA = sched.dosingAml;
    } else if (sched?.dosingChannels?.[0]?.requestedMl && sched.dosingChannels[0].requestedMl > 0) {
      chA = sched.dosingChannels[0].requestedMl;
    } else if (recipe?.dosingAml && recipe.dosingAml > 0) {
      chA = recipe.dosingAml;
    } else if (recipe?.dosingChannels?.[0]?.requestedMl && recipe.dosingChannels[0].requestedMl > 0) {
      chA = recipe.dosingChannels[0].requestedMl;
    }

    let chB = 0;
    if (sourceItem?.dosingBml && sourceItem.dosingBml > 0) {
      chB = sourceItem.dosingBml;
    } else if (sourceItem?.dosing_b_ml && sourceItem.dosing_b_ml > 0) {
      chB = sourceItem.dosing_b_ml;
    } else if (sourceItem?.channels?.[1]?.requestedMl && sourceItem.channels[1].requestedMl > 0) {
      chB = sourceItem.channels[1].requestedMl;
    } else if (sourceItem?.mixingPool?.channels?.[1]?.targetVolumeMl && sourceItem.mixingPool.channels[1].targetVolumeMl > 0) {
      chB = sourceItem.mixingPool.channels[1].targetVolumeMl;
    } else if (sched?.dosingBml && sched.dosingBml > 0) {
      chB = sched.dosingBml;
    } else if (sched?.dosingChannels?.[1]?.requestedMl && sched.dosingChannels[1].requestedMl > 0) {
      chB = sched.dosingChannels[1].requestedMl;
    } else if (recipe?.dosingBml && recipe.dosingBml > 0) {
      chB = recipe.dosingBml;
    } else if (recipe?.dosingChannels?.[1]?.requestedMl && recipe.dosingChannels[1].requestedMl > 0) {
      chB = recipe.dosingChannels[1].requestedMl;
    }

    return {
      targetWaterL,
      dosingAml: chA,
      dosingBml: chB,
      recipeName: recipe?.name || (sched?.recipeId ? sched.recipeId : "Data belum tersedia"),
    };
  };

  // -------------------------------------------------------------------------
  // Construct Upcoming FIFO Jobs & Blocked Diagnostic Jobs (Section 6 Spec)
  // -------------------------------------------------------------------------
  const { livingQueuedJobs, blockedJobs, awaitingDecisionJobs } = useMemo(() => {
    const living: DosingQueueJob[] = [];
    const blocked: DosingQueueJob[] = [];
    const awaiting: DosingQueueJob[] = [];
    const seenGhOrSched = new Set<string>();

    // 1. Primary source: Filter queued batches from authoritative liveQueue (queuedBatches from ESP32)
    if (Array.isArray(liveQueue) && liveQueue.length > 0) {
      liveQueue.forEach((q, idx) => {
        const targetGhId = q.ghId || q.gh_id;
        const schedId = q.scheduleId || q.schedule_id;
        const gh = greenhouseService.get(targetGhId);
        const ghIndex = ghs.findIndex((g) => g.id === targetGhId);
        const ghCode = gh?.code || `GH-${String((ghIndex >= 0 ? ghIndex : 0) + 1).padStart(2, "0")}`;
        const ghName = formatGreenhouseName(gh, ghIndex >= 0 ? ghIndex : 0);

        const sched = allSchedules.find((s) => s.id === schedId);
        const dosingInfo = resolveDosingTargets(sched, gh, 0, q);

        const isFailed = q.status === "FAILED" || q.state === 3 || q.status === "BLOCKED" || Boolean(q.errorCode);
        const isDispatched = q.status === "DISPATCHED" || q.state === 1;
        const jobId = q.queueId || q.queue_id || `q-${idx}`;

        const item: DosingQueueJob = {
          id: jobId,
          scheduleId: schedId,
          ghId: targetGhId,
          ghCode,
          ghName,
          jobTitle: sched?.name || "Peracikan Nutrisi Terjadwal",
          recipeName: dosingInfo.recipeName,
          targetWaterL: dosingInfo.targetWaterL,
          targetWaterMl: dosingInfo.targetWaterL * 1000,
          dosingAml: dosingInfo.dosingAml,
          dosingBml: dosingInfo.dosingBml,
          mixingDurationSec: 0,
          scheduledTimeStr: sched?.time || "Dalam Antrean",
          queuePosition: living.length + 1,
          status: isFailed ? (q.status === "BLOCKED" ? "BLOCKED" : "FAILED") : isDispatched ? "DISPATCHED" : "PENDING_FIFO",
          statusLabel: isFailed
            ? (q.status === "BLOCKED" ? "Terblokir" : "Gagal Dieksekusi")
            : isDispatched
            ? "Terkirim · Menunggu Konfirmasi Hardware"
            : (living.length === 0 ? "Antrean #1 · Siap Diracik" : `Antrean #${living.length + 1}`),
          steps: [],
          errorCode: q.errorCode || (isFailed ? (q.status === "BLOCKED" ? "EQUIPMENT_NOT_READY" : "DISPATCH_REJECTED") : undefined),
          affectedComponent: q.affectedComponent || undefined,
        };

        if (isFailed) {
          if (!dismissedJobIds.has(jobId)) {
            blocked.push(item);
          }
        } else if (q.status === "PENDING" || q.status === "DISPATCHED" || q.state === 0 || q.state === 1) {
          seenGhOrSched.add(`${targetGhId}_${schedId}`);
          item.queuePosition = living.length + 1;
          item.statusLabel = isDispatched
            ? "Terkirim · Menunggu Konfirmasi Hardware"
            : (living.length === 0 ? "Antrean #1 · Siap Diracik" : `Antrean #${living.length + 1}`);
          living.push(item);
        }
      });
    }

    // 2. Secondary source: Ingest today occurrences currently in PREPARING or WAITING_BATCH state
    const occurrences: any[] = Array.isArray(liveStatus?.todaySchedule) ? liveStatus.todaySchedule : [];
    occurrences.forEach((o, idx) => {
      const targetGhId = o.gh_id || o.ghId;
      const schedId = o.schedule_id || o.scheduleId;
      const key = `${targetGhId}_${schedId}`;
      const occId = o.occurrenceId || o.occurrence_id || `occ-${idx}`;

      const gh = greenhouseService.get(targetGhId);
      const ghIndex = ghs.findIndex((g) => g.id === targetGhId);
      const ghCode = gh?.code || `GH-${String((ghIndex >= 0 ? ghIndex : 0) + 1).padStart(2, "0")}`;
      const ghName = formatGreenhouseName(gh, ghIndex >= 0 ? ghIndex : 0);

      const sched = allSchedules.find((s) => s.id === schedId);
      if (!sched) return;
      const dosingInfo = resolveDosingTargets(sched, gh, 0, o);

      const isAwaitingDecision =
        o.state === "AWAITING_DECISION" ||
        o.status === "AWAITING_DECISION" ||
        o.errorCode === "MISSED_AWAITING_DECISION";
      const isFailedOcc = !isAwaitingDecision && (o.state === "FAILED" || o.status === "FAILED" || Boolean(o.errorCode));

      if (isAwaitingDecision) {
        awaiting.push({
          id: occId,
          scheduleId: schedId,
          ghId: targetGhId,
          ghCode,
          ghName,
          jobTitle: sched?.name || "Jadwal Fertigasi Terlewat",
          recipeName: dosingInfo.recipeName,
          targetWaterL: dosingInfo.targetWaterL,
          targetWaterMl: dosingInfo.targetWaterL * 1000,
          dosingAml: dosingInfo.dosingAml,
          dosingBml: dosingInfo.dosingBml,
          mixingDurationSec: 0,
          scheduledTimeStr: sched?.time || "Terjadwal",
          queuePosition: 0,
          status: "AWAITING_DECISION",
          statusLabel: "Menunggu Keputusan Operator",
          steps: [],
          errorCode: o.errorCode || "MISSED_AWAITING_DECISION",
          affectedComponent: o.affectedComponent || undefined,
        });
      } else if (isFailedOcc) {
        if (!dismissedJobIds.has(occId) && !blocked.some((b) => b.scheduleId === schedId)) {
          const isStale = Boolean(o.scheduledTimestamp && (o.scheduledTimestamp * 1000 < Date.now()));
          const resolvedErrorCode = o.errorCode || (isStale ? "SCHEDULE_MISSED_STALE" : "DISPATCH_REJECTED");
          blocked.push({
            id: occId,
            scheduleId: schedId,
            ghId: targetGhId,
            ghCode,
            ghName,
            jobTitle: sched?.name || "Jadwal Fertigasi",
            recipeName: dosingInfo.recipeName,
            targetWaterL: dosingInfo.targetWaterL,
            targetWaterMl: dosingInfo.targetWaterL * 1000,
            dosingAml: dosingInfo.dosingAml,
            dosingBml: dosingInfo.dosingBml,
            mixingDurationSec: 0,
            scheduledTimeStr: sched?.time || "Terjadwal",
            queuePosition: 0,
            status: "FAILED",
            statusLabel: isStale ? "Jadwal Terlewat" : "Gagal Dieksekusi",
            steps: [],
            errorCode: resolvedErrorCode,
            affectedComponent: o.affectedComponent || undefined,
          });
        }
      } else if (
        (o.state === "PREPARING" || o.state === "WAITING_BATCH" || o.status === "PREPARING" || o.status === "WAITING_BATCH") &&
        !seenGhOrSched.has(key)
      ) {
        seenGhOrSched.add(key);
        living.push({
          id: occId,
          scheduleId: schedId,
          ghId: targetGhId,
          ghCode,
          ghName,
          jobTitle: sched?.name || "Persiapan Peracikan Dosing",
          recipeName: dosingInfo.recipeName,
          targetWaterL: dosingInfo.targetWaterL,
          targetWaterMl: dosingInfo.targetWaterL * 1000,
          dosingAml: dosingInfo.dosingAml,
          dosingBml: dosingInfo.dosingBml,
          mixingDurationSec: 0,
          scheduledTimeStr: sched?.time || "Siap Diracik",
          queuePosition: living.length + 1,
          status: "PENDING_FIFO",
          statusLabel: living.length === 0 ? "Antrean #1 · Siap Diracik" : `Antrean #${living.length + 1}`,
          steps: [],
        });
      }
    });

    return { livingQueuedJobs: living, blockedJobs: blocked, awaitingDecisionJobs: awaiting };
  }, [liveQueue, liveStatus, allSchedules, ghs, dismissedJobIds]);

  // -------------------------------------------------------------------------
  // Construct Active Dosing Queue Job with 4 Authoritative Phases (Section 5)
  // -------------------------------------------------------------------------
  const activeJob: DosingQueueJob | null = useMemo(() => {
    const isHardwareBusy =
      liveStatus &&
      fwState !== "IDLE" &&
      fwState !== "COMPLETE" &&
      fwState !== "FAULTED" &&
      fwState !== "ABORTED";

    if (isHardwareBusy) {
      const targetGhId = liveStatus.ghId || liveStatus.targetGhId || ghs.at(0)?.id || "";
      const gh = greenhouseService.get(targetGhId);
      const ghIndex = ghs.findIndex((g) => g.id === targetGhId);
      const ghCode = gh?.code || `GH-${String((ghIndex >= 0 ? ghIndex : 0) + 1).padStart(2, "0")}`;
      const ghName = formatGreenhouseName(gh, ghIndex >= 0 ? ghIndex : 0);

      const ghSchedules = allSchedules.filter((s) => s.ghId === targetGhId);
      const activeBatchId = liveStatus.batchId || liveStatus.runId || "";
      const activeOcc = (liveStatus.todaySchedule || []).find(
        (o: any) =>
          (activeBatchId && (o.batchId === activeBatchId || o.batch_id === activeBatchId)) ||
          o.status === "DISTRIBUTING" ||
          o.status === "MIXING"
      );
      const activeDelivery = (liveStatus.activeDeliveries || []).find(
        (d: any) =>
          (activeBatchId && (d.batchId === activeBatchId || d.batch_id === activeBatchId)) ||
          d.status === "DISTRIBUTING"
      );
      const schedId =
        liveStatus.scheduleId ||
        activeDelivery?.scheduleId ||
        activeOcc?.scheduleId ||
        "";
      const sched = allSchedules.find((s) => s.id === schedId);

      const lifecycle = deriveFourMixingFertigationPhases({
        ghId: targetGhId,
        gh,
        schedules: ghSchedules,
        selectedScheduleId: schedId || undefined,
        liveStatus,
        todaySchedule: Array.isArray(liveStatus?.todaySchedule) ? liveStatus.todaySchedule : [],
        activeDeliveries: Array.isArray(liveStatus?.activeDeliveries) ? liveStatus.activeDeliveries : [],
        queuedBatches: liveQueue,
        currentMinutes,
        currentDate: clock.date,
      });

      const targetWaterL = lifecycle.config.targetWaterL;
      const chA = lifecycle.config.dosingAml;
      const chB = lifecycle.config.dosingBml;

      const steps: OperationalStep[] = lifecycle.phases.map((ph) => ({
        stepNumber: ph.phaseNumber,
        name: ph.title,
        description: ph.primaryMetric,
        status:
          ph.status === "ACTIVE"
            ? "RUNNING"
            : ph.status === "COMPLETED"
            ? "COMPLETED"
            : ph.status === "FAILED"
            ? "FAILED"
            : ph.status === "CANCELLED"
            ? "CANCELLED"
            : "WAITING",
        details: ph.secondaryDetail,
        progressPct: ph.progressPct,
      }));

      return {
        id: activeBatchId || activeDelivery?.batchId || activeOcc?.batchId || "active-batch",
        scheduleId: schedId || lifecycle.config.scheduleId,
        ghId: targetGhId,
        ghCode,
        ghName,
        jobTitle: sched?.name || "Peracikan Nutrisi Terjadwal",
        recipeName: lifecycle.config.recipeName || "Formula Nutrisi",
        targetWaterL: targetWaterL ?? 0,
        targetWaterMl: lifecycle.config.targetWaterMl,
        dosingAml: chA,
        dosingBml: chB,
        mixingDurationSec: lifecycle.config.postMixDurationSec,
        scheduledTimeStr: lifecycle.config.fertigationTimeStr || sched?.time || "Sekarang",
        queuePosition: 0,
        status: fwState === "MIX_READY" ? ("READY" as any) : "ACTIVE",
        phase: fwState === "MIX_READY" ? "READY" : (fwState === "DELIVERING" ? "DISTRIBUTING" : "MIXING"),
        statusLabel: fwState === "MIX_READY" ? "Siap Disalurkan" : "Sedang Berjalan",
        steps,
        batchId: activeBatchId || activeDelivery?.batchId || activeOcc?.batchId,
        occurrenceId: activeDelivery?.occurrenceId || activeOcc?.occurrenceId,
      };
    }

    return null;
  }, [liveStatus, fwState, ghs, allSchedules, liveQueue, currentMinutes, clock.date]);

  // FIFO Queued Jobs rendered in the list:
  // If top job was promoted to activeJob, only show subsequent jobs in the queue list!
  const queuedJobs = useMemo(() => {
    if (activeJob && livingQueuedJobs.length > 0 && activeJob.id === livingQueuedJobs[0].id) {
      return livingQueuedJobs.slice(1);
    }
    return livingQueuedJobs;
  }, [activeJob, livingQueuedJobs]);

  // Reactive Cycle Analysis Target — always reflects latest schedule / batch / liveStatus!
  const resolvedAnalysisData = useMemo(() => {
    const targetGhId = selectedAnalysisRef?.ghId || effectiveGhId || activeJob?.ghId || ghs[0]?.id || "";
    if (!targetGhId) return null;
    const gh = greenhouseService.get(targetGhId);
    const ghIdx = ghs.findIndex((g) => g.id === targetGhId);
    const ghDisplayName = formatGreenhouseName(gh, ghIdx >= 0 ? ghIdx : 0);
    const ghCode = gh?.code || ghDisplayName;
    const ghSchedules = allSchedules.filter((s) => s.ghId === targetGhId);
    const cfg = resolveAuthoritativeCycleConfig({
      ghId: targetGhId,
      gh,
      schedules: ghSchedules,
      selectedScheduleId: selectedAnalysisRef?.scheduleId,
      batchId: selectedAnalysisRef?.batchId,
      occurrenceId: selectedAnalysisRef?.occurrenceId,
      cycleKey: selectedAnalysisRef?.cycleKey,
      source: selectedAnalysisRef?.source,
      snapshot: selectedAnalysisRef?.snapshot,
      liveStatus,
      todaySchedule: Array.isArray(liveStatus?.todaySchedule) ? liveStatus.todaySchedule : [],
      activeDeliveries: Array.isArray(liveStatus?.activeDeliveries) ? liveStatus.activeDeliveries : [],
      queuedBatches: liveQueue,
      currentMinutes,
      currentDate: clock.date,
    });
    return {
      ghId: targetGhId,
      ghName: ghCode === ghDisplayName ? ghDisplayName : `${ghCode} (${ghDisplayName})`,
      config: cfg,
    };
  }, [selectedAnalysisRef, effectiveGhId, activeJob, ghs, allSchedules, liveStatus, liveQueue, currentMinutes, clock.date]);

  // Reactive detection of active mixing or water transfer for Cycle Timing Analysis Modal
  const isHardwareActive = Boolean(
    liveStatus &&
    (
      liveStatus.state === "MIXING" || liveStatus.phase === "MIXING" ||
      fwState === "MIXING" || fwState === "DOSING" || fwState === "FILLING" ||
      fwState === "PRECHECK" || fwState === "FINAL_MIXING" || fwState === "POST_MIX" ||
      fwState === "PAUSED" || fwState === "RECOVERY_HOLD" ||
      fwState === "DELIVERING" || fwState === "DISTRIBUTING" || fwState === "WATER_TRANSFER"
    )
  );

  const isModalTargetActive = Boolean(
    selectedAnalysisRef?.snapshot?.isActive ||
    (
      isHardwareActive &&
      resolvedAnalysisData &&
      (
        resolvedAnalysisData.ghId === liveStatus?.ghId ||
        (activeJob && activeJob.ghId === resolvedAnalysisData.ghId)
      )
    )
  );

  const modalBatchId =
    resolvedAnalysisData?.config.batchId ||
    selectedAnalysisRef?.batchId ||
    selectedAnalysisRef?.snapshot?.batchId ||
    (isModalTargetActive ? liveStatus?.batchId : undefined) ||
    null;

  const modalOccurrenceId =
    resolvedAnalysisData?.config.occurrenceId ||
    selectedAnalysisRef?.occurrenceId ||
    selectedAnalysisRef?.snapshot?.occurrenceId ||
    (isModalTargetActive ? liveStatus?.occurrenceId : undefined) ||
    null;

  const modalCycleKey = selectedAnalysisRef?.cycleKey || modalBatchId || modalOccurrenceId || null;

  const modalCurrentPhase = isModalTargetActive
    ? (liveStatus?.currentPhase || liveStatus?.mixingPhase || fwState || selectedAnalysisRef?.snapshot?.currentPhase || "MIXING")
    : (selectedAnalysisRef?.snapshot?.currentPhase || (resolvedAnalysisData?.config.actualDurationSec ? "COMPLETE" : "IDLE"));

  const modalActualWaterMl = isModalTargetActive
    ? (liveStatus?.actualWaterMl ?? liveStatus?.rawWaterActualMl ?? selectedAnalysisRef?.snapshot?.actualWaterMl ?? 0)
    : (selectedAnalysisRef?.snapshot?.actualWaterMl ?? (resolvedAnalysisData?.config.volumeMeasured ? (resolvedAnalysisData.config.actualWaterMl ?? 0) : 0));

  const modalRawWaterPulses = isModalTargetActive
    ? (liveStatus?.rawWaterPulses ?? selectedAnalysisRef?.snapshot?.rawWaterPulses ?? 0)
    : (selectedAnalysisRef?.snapshot?.rawWaterPulses ?? 0);

  const modalFlowRateLpm = isModalTargetActive ? (liveStatus?.flowRateLpm ?? selectedAnalysisRef?.snapshot?.flowRateLpm ?? 0) : 0;
  const modalFlowRateMlSec = isModalTargetActive ? (liveStatus?.flowRateMlSec ?? selectedAnalysisRef?.snapshot?.flowRateMlSec ?? 0) : 0;

  const modalElapsedSec = isModalTargetActive
    ? (typeof liveStatus?.runtimeSec === "number" && liveStatus.runtimeSec > 0
        ? liveStatus.runtimeSec
        : typeof liveStatus?.elapsedSec === "number" && liveStatus.elapsedSec > 0
        ? liveStatus.elapsedSec
        : selectedAnalysisRef?.snapshot?.elapsedSec ?? (liveStatus?.startEpoch ? Math.max(0, Math.round(Date.now() / 1000 - liveStatus.startEpoch)) : undefined))
    : undefined;

  // -------------------------------------------------------------------------
  // Construct Next Scheduled Operation (Section 5 & 8)
  // -------------------------------------------------------------------------
  const nextScheduledOp: NextScheduledOperation | null = useMemo(() => {
    // 1. Check liveStatus.todaySchedule for earliest pending occurrence that is >= current time
    const occurrences: any[] = Array.isArray(liveStatus?.todaySchedule) ? liveStatus.todaySchedule : [];
    const nowSec = Math.floor(Date.now() / 1000);
    const pendingOcc = occurrences
      .filter((o) => (o.state === "PENDING" || o.state === 0) && (o.scheduled_timestamp || o.scheduledTimestamp))
      .filter((o) => (o.scheduled_timestamp || o.scheduledTimestamp) >= nowSec - 60)
      .sort((a, b) => (a.scheduled_timestamp || a.scheduledTimestamp) - (b.scheduled_timestamp || b.scheduledTimestamp))[0];

    if (pendingOcc) {
      const targetGhId = pendingOcc.gh_id || pendingOcc.ghId;
      const gh = greenhouseService.get(targetGhId);
      const ghIndex = ghs.findIndex((g) => g.id === targetGhId);
      const ghName = formatGreenhouseName(gh, ghIndex >= 0 ? ghIndex : 0);
      const sched = allSchedules.find((s) => s.id === (pendingOcc.schedule_id || pendingOcc.scheduleId));
      const timeStr =
        sched?.time ||
        (pendingOcc.scheduled_timestamp
          ? new Date(pendingOcc.scheduled_timestamp * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : "—");

      return {
        ghCode: ghName,
        ghName,
        time: timeStr,
        jobTitle: sched?.name || "Jadwal Penyiraman",
      };
    }

    // 2. Evaluate allSchedules using trigger-aware schedule evaluator
    const upcomingSched = getUpcomingSchedule(allSchedules, clock.date, currentMinutes);

    if (upcomingSched) {
      const gh = greenhouseService.get(upcomingSched.ghId);
      const ghIndex = ghs.findIndex((g) => g.id === upcomingSched.ghId);
      const ghName = formatGreenhouseName(gh, ghIndex >= 0 ? ghIndex : 0);
      const nextRunRes = calculateScheduleNextRun(upcomingSched, clock.date, currentMinutes);
      const displayTime = extractNextScheduleDisplayTime(nextRunRes.nextRun) || upcomingSched.time;

      return {
        ghCode: ghName,
        ghName,
        time: displayTime,
        jobTitle: upcomingSched.name,
      };
    }

    return null;
  }, [liveStatus, allSchedules, ghs, currentMinutes, clock.date]);

  // -------------------------------------------------------------------------
  // Construct Error Information (Section 5 Spec)
  // -------------------------------------------------------------------------
  const errorInfo: DosingErrorInfo | null = useMemo(() => {
    if (fwState === "FAULTED" || fwState === "ABORTED" || fwState === "INTERRUPTED") {
      const targetGhId = liveStatus.ghId || liveStatus.targetGhId || ghs.at(0)?.id || "";
      const gh = greenhouseService.get(targetGhId);
      const ghIndex = ghs.findIndex((g) => g.id === targetGhId);
      const ghCode = gh?.code || `GH-${String((ghIndex >= 0 ? ghIndex : 0) + 1).padStart(2, "0")}`;

      return {
        ghCode,
        operation: liveStatus.activeChannel ? `Injeksi Nutrisi Stok ${liveStatus.activeChannel}` : fwState,
        message: liveStatus.errorMessage || liveStatus.message || "Proses terhenti secara aman oleh sistem keamanan hardware.",
      };
    }
    return null;
  }, [liveStatus, fwState, ghs]);

  // -------------------------------------------------------------------------
  // Construct Independent Greenhouse Mixing Tanks (Section 7 Spec)
  // -------------------------------------------------------------------------
  const mixingTanks: GreenhouseTankInfo[] = useMemo(() => {
    return ghs.map((gh, idx) => {
      const displayName = formatGreenhouseName(gh, idx);
      const ghCode = displayName;
      const technicalId = gh.id;
      const tankName = `${displayName} Mixing Tank`;

      const isTargetActive = activeJob?.ghId === gh.id;
      const ghDeliveries: any[] = Array.isArray(liveStatus?.activeDeliveries) ? liveStatus.activeDeliveries : [];
      const ghDeliveryActive = ghDeliveries.find(
        (d) =>
          (d.ghId || d.gh_id || "").toLowerCase() === gh.id.toLowerCase() &&
          (d.state === "DELIVERING" || d.status === "DISTRIBUTING" || Boolean(d.transferActive) || d.state === 1)
      );
      const hasDelivery =
        Boolean(ghDeliveryActive) ||
        (liveStatus?.state === "DELIVERING" && (!activeJob?.ghId || activeJob?.ghId === gh.id));

      const scheds = allSchedules.filter((s) => s.ghId === gh.id);
      const fertScheds = scheds.filter((s) => s.kind !== "mixing" && s.action !== "MIXING");
      const effectiveScheds = fertScheds.length > 0 ? fertScheds : scheds;
      const enabledScheds = effectiveScheds.filter((s) => s.enabled);
      const upcomingSched = getUpcomingSchedule(effectiveScheds, clock.date, currentMinutes);
      const nextSched = upcomingSched;
      const occurrences: any[] = Array.isArray(liveStatus?.todaySchedule) ? liveStatus.todaySchedule : [];
      const nextRunRes = nextSched
        ? calculateScheduleNextRun(
            nextSched,
            clock.date,
            currentMinutes,
            scheds.find((p) => p.id === nextSched.linkedScheduleId),
            occurrences,
            activeJob,
            ghDeliveries
          )
        : null;
      const displayNextTime = nextRunRes ? extractNextScheduleDisplayTime(nextRunRes.nextRun) : nextSched?.time || null;
      const capacityL = gh.telemetry?.tankCapacityL || 300;

      const isTankPhysicallyDry = Boolean(liveStatus?.isDry || (liveStatus?.floatLowerOk === false));

      const ghDeliveryReadySlot = ghDeliveries.find((d) => {
        if ((d.ghId || d.gh_id || "").toLowerCase() !== gh.id.toLowerCase()) return false;
        if (isTankPhysicallyDry) return false;
        const st = String(d.state || d.status || "").toUpperCase();
        if (st !== "READY" && st !== "READY_TO_SEND") return false;
        const slotSchedId = d.scheduleId || d.schedule_id;
        if (slotSchedId) {
          const isSlotAlreadyCompleted = occurrences.some(
            (o) =>
              (o.schedule_id === slotSchedId || o.scheduleId === slotSchedId) &&
              (o.status === "COMPLETED" || o.state === "COMPLETED" || o.state === 5)
          );
          if (isSlotAlreadyCompleted) return false;
          if (nextSched?.id && slotSchedId !== nextSched.id && slotSchedId !== nextSched.linkedScheduleId) {
            return false;
          }
        }
        return true;
      });
      const ghDeliveryReady = Boolean(ghDeliveryReadySlot);

      // Check occurrences for this GH (separate FERTIGATION vs MIXING occurrences)
      const ghFertOccurrences = occurrences.filter(
        (o) =>
          (o.gh_id || o.ghId || "").toLowerCase() === gh.id.toLowerCase() &&
          String(o.action || "FERTIGATION").toUpperCase() !== "MIXING"
      );
      const ghOccReady = ghFertOccurrences.find((o) => {
        if (isTankPhysicallyDry) return false;
        const st = String(o.state || o.status || "").toUpperCase();
        if (st !== "READY_TO_SEND" && o.state !== 3) return false;
        const occSchedId = o.schedule_id || o.scheduleId;
        if (nextSched?.id && occSchedId && occSchedId !== nextSched.id && occSchedId !== nextSched.linkedScheduleId) {
          return false;
        }
        return true;
      });
      const ghOccCompleted = ghFertOccurrences.filter(
        (o) => o.state === "COMPLETED" || o.status === "COMPLETED" || o.state === 5
      );
      const ghOccFailed = occurrences.filter(
        (o) =>
          (o.gh_id || o.ghId || "").toLowerCase() === gh.id.toLowerCase() &&
          (o.state === "FAILED" || o.status === "FAILED" || o.state === 4)
      );

      // Check if queued in FIFO queue
      const queueItem = liveQueue.find(
        (q) => (q.ghId || q.gh_id || "").toLowerCase() === gh.id.toLowerCase() && (q.status === "PENDING" || q.state === 0)
      );
      const queuePosition = queueItem ? liveQueue.indexOf(queueItem) + 1 : null;

      // Authoritative schedule for this tank:
      // Priority: Active delivery -> Ready delivery slot -> Ready occurrence -> Active job -> Queue item -> Upcoming schedule
      const authoritativeSchedId =
        ghDeliveryActive?.scheduleId ||
        ghDeliveryActive?.schedule_id ||
        ghDeliveryReadySlot?.scheduleId ||
        ghDeliveryReadySlot?.schedule_id ||
        ghOccReady?.schedule_id ||
        ghOccReady?.scheduleId ||
        (isTargetActive ? activeJob?.scheduleId : undefined) ||
        queueItem?.scheduleId ||
        queueItem?.schedule_id ||
        nextSched?.id ||
        null;

      // Derive 4-phase authoritative lifecycle for this GH
      const lifecycle = deriveFourMixingFertigationPhases({
        ghId: gh.id,
        gh,
        scheduleId: authoritativeSchedId,
        selectedScheduleId: authoritativeSchedId,
        schedules: scheds,
        liveStatus,
        todaySchedule: occurrences,
        activeDeliveries: ghDeliveries,
        queuedBatches: liveQueue,
        currentMinutes,
        currentDate: clock.date,
      });

      let status: HumanMixingState = "Standby";
      let statusTone: GreenhouseTankInfo["statusTone"] = "slate";
      let statusDesc = "Siaga — belum ada proses aktif";
      let canDeliverNow = false;
      let canPreMixNow = true;
      let isActionDisabled = false;
      let actionDisabledReason: string | undefined = undefined;

      let timingLabel = "Status";
      let timingValue = "Siaga";

      if (hasDelivery || lifecycle.activePhaseIndex === 4) {
        status = "Fertigation in progress";
        statusTone = "purple";
        statusDesc = "Pompa distribusi sedang menyiram larutan ke tanaman";
        timingLabel = "Penyiraman";
        timingValue = "Pompa Aktif Menyiram";
        canPreMixNow = false;
        isActionDisabled = true;
        actionDisabledReason = "Penyiraman sedang berlangsung";
      } else if (
        !isTankPhysicallyDry &&
        (ghOccReady || ghDeliveryReady || lifecycle.activePhaseIndex === 3 || (isTargetActive && (fwState === "MIX_READY" || fwState === "READY_TO_SEND")))
      ) {
        status = "Ready for fertigation";
        statusTone = "emerald";
        statusDesc = lifecycle.config.fertigationTimeStr
          ? `Batch siap di tangki • Menunggu jadwal fertigasi ${lifecycle.config.fertigationTimeStr}`
          : "Larutan homogen & siap dialirkan ke dripper";
        timingLabel = "Waiting for Fertigate";
        timingValue = lifecycle.config.fertigationTimeStr
          ? `Menunggu ${lifecycle.config.fertigationTimeStr}`
          : "Siap Dialirkan Sekarang";
        canDeliverNow = true;
        canPreMixNow = false;
      } else if (isTargetActive || lifecycle.activePhaseIndex === 1 || lifecycle.activePhaseIndex === 2) {
        if (lifecycle.activePhaseIndex === 2 || fwState === "DOSING") {
          status = "Dosing nutrients";
          statusTone = "cyan";
          statusDesc = "Dosing nutrisi A & B + agitasi pencampur sedang berlangsung";
        } else if (fwState === "FINAL_MIXING") {
          status = "Mixing";
          statusTone = "cyan";
          statusDesc = "Pengadukan & homogenisasi larutan di tangki";
        } else {
          status = "Preparing water";
          statusTone = "blue";
          statusDesc = "Mengisi air baku ke tangki batch sesuai target jadwal";
        }
        timingLabel = "Status Operasi";
        timingValue = "Sedang Berjalan";
        canPreMixNow = false;
        isActionDisabled = true;
        actionDisabledReason = "Peracikan batch sedang berjalan";
      } else if (queueItem) {
        status = "Waiting in queue";
        statusTone = "amber";
        statusDesc = `Menunggu giliran di Unit Dosing Sentral (Urutan #${queuePosition})`;
        timingLabel = "Posisi Antrean";
        timingValue = `Urutan #${queuePosition} di Central`;
        canPreMixNow = false;
        isActionDisabled = true;
        actionDisabledReason = "Sudah terdaftar dalam antrean dosing";
      } else if (lifecycle.isCycleFailed) {
        status = "Failed";
        statusTone = "rose";
        statusDesc = lifecycle.failureReason || "Siklus mengalami kegagalan / dihentikan aman";
        timingLabel = "Status Siklus";
        timingValue = "Gagal / Terhenti";
        canPreMixNow = true;
        isActionDisabled = false;
      } else if (displayNextTime) {
        status = "Waiting for schedule";
        statusTone = "slate";
        statusDesc = `Standby menunggu jadwal berikutnya (Pukul ${displayNextTime})`;
        timingLabel = "Jadwal Mulai";
        timingValue = `Pukul ${displayNextTime}`;
        canPreMixNow = false;
        isActionDisabled = true;
        actionDisabledReason = `Otomatis dijadwalkan pukul ${displayNextTime}`;
      } else if (ghOccCompleted.length > 0 || lifecycle.isCycleCompleted) {
        status = "Completed";
        statusTone = "emerald";
        statusDesc = "Semua siklus fertigasi hari ini telah selesai";
        timingLabel = "Status Siklus";
        timingValue = "Selesai Hari Ini";
        canPreMixNow = false;
        isActionDisabled = true;
        actionDisabledReason = "Semua siklus fertigasi hari ini telah selesai";
      } else if (ghOccFailed.length > 0) {
        status = "Failed";
        statusTone = "rose";
        statusDesc = "Siklus fertigasi sebelumnya mengalami kegagalan / dihentikan aman";
        timingLabel = "Status Siklus";
        timingValue = "Gagal / Terhenti";
        canPreMixNow = true;
        isActionDisabled = false;
      } else {
        status = "Standby";
        statusTone = "slate";
        statusDesc = enabledScheds.length > 0
          ? "Jadwal hari ini sudah terlewat"
          : scheds.length > 0
          ? "Semua jadwal nonaktif"
          : "Siaga — belum ada jadwal";
        timingLabel = "Status";
        timingValue = enabledScheds.length > 0 ? "Siaga" : "Nonaktif";
        canPreMixNow = false;
        isActionDisabled = true;
        actionDisabledReason = enabledScheds.length === 0 ? "Semua jadwal dinonaktifkan" : "Tidak ada jadwal aktif untuk di-premix";
      }

      // Volume calculation & sensor availability check — strictly NO hardcoded 50 L or 80 L!
      const isDry = Boolean(liveStatus?.isDry || (liveStatus?.floatLowerOk === false));
      const floatLowerOk = liveStatus?.floatLowerOk !== undefined ? liveStatus.floatLowerOk : !isDry;
      const rawWaterPulses = liveStatus?.rawWaterPulses ?? liveStatus?.mixingTank?.rawWaterPulses ?? 0;
      const targetWaterL: number =
        lifecycle.config.hasValidTarget && lifecycle.config.targetWaterL !== null
          ? lifecycle.config.targetWaterL
          : 0;
      const targetLabelStr = targetWaterL > 0 ? `${targetWaterL} L` : "Data belum tersedia";
      const isSensorAvailable = true;

      let measuredVolumeL: number | null = null;
      let volumeDisplayLabel = "Volume Tangki Batch";
      let volumeDisplayValue = `Target: ${targetLabelStr}`;
      let levelPct = 0;

      if (hasDelivery && ghDeliveryActive) {
        const delivMl = Number(ghDeliveryActive.deliveredVolumeMl ?? ghDeliveryActive.actualWaterMl ?? 0);
        const tgtMl = Number(ghDeliveryActive.targetVolumeMl ?? targetWaterL * 1000);
        if (ghDeliveryActive.volumeMeasured && delivMl > 0) {
          const delivL = Number((delivMl / 1000).toFixed(1));
          measuredVolumeL = Math.max(0, Number(((tgtMl - delivMl) / 1000).toFixed(1)));
          levelPct = tgtMl > 0 ? Math.min(100, Math.round((delivMl / tgtMl) * 100)) : 0;
          volumeDisplayLabel = "Terkirim ke GH (Flow Meter)";
          volumeDisplayValue = `${delivL} / ${(tgtMl / 1000).toFixed(1)} L terkirim`;
        } else {
          measuredVolumeL = targetWaterL > 0 ? targetWaterL : null;
          levelPct = 50;
          volumeDisplayLabel = "Penyaluran Aktif";
          volumeDisplayValue = targetWaterL > 0 ? `Mengirim batch ${targetWaterL} L` : "Transfer larutan aktif";
        }
      } else if (isTargetActive) {
        const liveMl = liveStatus?.actualWaterMl ?? liveStatus?.rawWaterActualMl ?? 0;
        const actualWaterL = Number((liveMl / 1000).toFixed(1));
        measuredVolumeL = actualWaterL;
        levelPct = targetWaterL > 0 ? Math.min(100, (actualWaterL / targetWaterL) * 100) : 0;
        volumeDisplayLabel = "Volume Terisi (Flow Meter ZJ-B1)";
        volumeDisplayValue = targetWaterL > 0 ? `${actualWaterL} / ${targetWaterL} L` : `${actualWaterL} L terukur`;
      } else if (status === "Ready for fertigation" && !isDry) {
        const readyL =
          lifecycle.config.volumeMeasured && (lifecycle.config.actualWaterMl ?? 0) > 0
            ? Number(((lifecycle.config.actualWaterMl || 0) / 1000).toFixed(1))
            : targetWaterL;
        measuredVolumeL = readyL > 0 ? readyL : null;
        levelPct = readyL > 0 ? Math.min(100, (readyL / capacityL) * 100) : 0;
        volumeDisplayLabel = "Volume Larutan Siap";
        volumeDisplayValue = readyL > 0 ? `${readyL} L siap kirim` : "Batch siap kirim";
      } else if (isDry) {
        measuredVolumeL = 0;
        levelPct = 0;
        volumeDisplayLabel = "Volume Tangki (Sensor Float)";
        volumeDisplayValue = `0.0 L (Dasar Kering) • Target: ${targetLabelStr}`;
      } else {
        measuredVolumeL = 0;
        levelPct = 0;
        volumeDisplayLabel = "Volume Tangki Batch";
        volumeDisplayValue = targetWaterL > 0 ? `0.0 L • Target: ${targetWaterL} L` : "Target belum tersedia";
      }

      let mixingTankState: "EMPTY" | "FILLING" | "READY_TO_FERTIGATE" = "EMPTY";
      if (isTankPhysicallyDry) {
        mixingTankState = "EMPTY";
      } else if (hasDelivery || status === "Ready for fertigation" || ghOccReady || ghDeliveryReady || (isTargetActive && (fwState === "MIX_READY" || fwState === "READY_TO_SEND"))) {
        mixingTankState = "READY_TO_FERTIGATE";
      } else if (isTargetActive && (fwState === "FILLING" || fwState === "PRECHECK" || fwState === "DOSING" || fwState === "FINAL_MIXING" || fwState === "MIXING")) {
        mixingTankState = "FILLING";
      } else {
        mixingTankState = "EMPTY";
      }

      const targetScheduleTime: string | null =
        lifecycle.config.fertigationTimeStr ||
        displayNextTime ||
        null;
      const targetScheduleLabel = targetScheduleTime
        ? mixingTankState === "READY_TO_FERTIGATE"
          ? `Larutan Siap untuk Pukul ${targetScheduleTime}`
          : mixingTankState === "FILLING"
          ? `Sedang Diracik untuk Pukul ${targetScheduleTime}`
          : `Untuk Jadwal Pukul ${targetScheduleTime}`
        : null;

      const readyOccurrenceId =
        ghOccReady?.occurrenceId ||
        ghOccReady?.occurrence_id ||
        ghDeliveryReadySlot?.occurrenceId ||
        ghDeliveryReadySlot?.occurrence_id ||
        undefined;
      const readyBatchId =
        ghDeliveryReadySlot?.batchId ||
        ghDeliveryReadySlot?.batch_id ||
        ghOccReady?.batchId ||
        ghOccReady?.batch_id ||
        undefined;

      return {
        ghId: gh.id,
        ghCode,
        displayName,
        technicalId,
        crop: gh.crop,
        tankName,
        status,
        mixingTankState,
        statusTone,
        statusDescription: statusDesc,
        measuredVolumeL,
        targetWaterL: targetWaterL > 0 ? targetWaterL : undefined,
        capacityL,
        levelPct,
        isSensorAvailable,
        volumeDisplayLabel,
        volumeDisplayValue,
        timingLabel,
        timingValue,
        targetScheduleTime,
        targetScheduleLabel,
        queuePosition,
        recipeName: lifecycle.config.recipeName ?? undefined,
        canDeliverNow,
        canPreMixNow,
        isActionDisabled,
        actionDisabledReason,
        readyOccurrenceId,
        readyBatchId,
        floatLowerOk,
        isDry,
        rawWaterPulses,
        lifecycle,
      };
    });
  }, [ghs, activeJob, fwState, liveStatus, liveQueue, allSchedules, currentMinutes, clock.date]);

  // -------------------------------------------------------------------------
  // Construct Complex Overview Summaries (Section 10 Spec)
  // -------------------------------------------------------------------------
  const ghSummaries: GreenhouseFertigationSummary[] = useMemo(() => {
    return ghs.map((gh, idx) => {
      const tank = mixingTanks.find((t) => t.ghId === gh.id);
      const scheds = allSchedules.filter((s) => s.ghId === gh.id);
      const enabledScheds = scheds.filter((s) => s.enabled);
      const upcomingSched = getUpcomingSchedule(scheds, clock.date, currentMinutes);
      const nextSched = upcomingSched;
      const nextRunRes = nextSched ? calculateScheduleNextRun(nextSched, clock.date, currentMinutes) : null;
      const displayNextTime = nextRunRes ? extractNextScheduleDisplayTime(nextRunRes.nextRun) : nextSched?.time || null;
      const displayName = formatGreenhouseName(gh, idx);
      const ghCode = displayName;
      const technicalId = gh.id;

      let status: GreenhouseFertigationSummary["status"] = "STANDBY";
      let statusLabel = "Siaga";
      let statusTone: GreenhouseFertigationSummary["statusTone"] = "slate";
      let statusDesc = "Standby jam operasional";

      if (tank?.status === "Ready for fertigation") {
        status = "READY";
        statusLabel = "Larutan Siap";
        statusTone = "emerald";
        statusDesc = "Larutan nutrisi sudah siap di tangki batch";
      } else if (tank?.status === "Fertigation in progress") {
        status = "DISTRIBUTING";
        statusLabel = "Sedang Menyiram";
        statusTone = "purple";
        statusDesc = "Penyiraman ke tanaman sedang aktif";
      } else if (
        tank?.status === "Mixing" ||
        tank?.status === "Dosing nutrients" ||
        tank?.status === "Preparing water"
      ) {
        status = "MIXING";
        statusLabel = "Sedang Meracik";
        statusTone = "cyan";
        statusDesc = "Peracikan air & nutrisi aktif di central unit";
      } else if (tank?.status === "Waiting in queue") {
        status = "QUEUED";
        statusLabel = "Dalam Antrean";
        statusTone = "amber";
        statusDesc = `Menunggu giliran di Dosing Central (#${tank.queuePosition || 1})`;
      } else if (tank?.status === "Waiting for schedule") {
        status = "WAITING_SCHEDULE";
        statusLabel = "Menunggu Jadwal";
        statusTone = "slate";
        statusDesc = `Menunggu jadwal berikutnya (Pukul ${displayNextTime || "—"})`;
      } else if (tank?.status === "Completed") {
        status = "COMPLETED";
        statusLabel = "Selesai";
        statusTone = "emerald";
        statusDesc = "Semua siklus fertigasi hari ini selesai";
      } else if (tank?.status === "Failed" || tank?.status === "Interrupted") {
        status = "ERROR";
        statusLabel = "Kendala Operasi";
        statusTone = "rose";
        statusDesc = "Peracikan batch gagal atau terhenti";
      }

      const occurrences: any[] = Array.isArray(liveStatus?.todaySchedule) ? liveStatus.todaySchedule : [];
      const ghOccurrences = occurrences.filter((o) => {
        if ((o.gh_id || o.ghId || "").toLowerCase() !== gh.id.toLowerCase()) return false;
        if (String(o.action || "FERTIGATION").toUpperCase() === "MIXING") return false;
        const occSchedId = o.schedule_id || o.scheduleId;
        const isCompleted = o.status === "COMPLETED" || o.state === "COMPLETED" || o.state === 5;
        // If parent schedule was deleted from allSchedules or is disabled, do not count non-completed zombie occurrences
        if (!isCompleted && occSchedId) {
          const parent = allSchedules.find((s) => s.id === occSchedId);
          if (!parent || !parent.enabled) return false;
        }
        return true;
      });

      const ghCompletedOccurrences = ghOccurrences.filter(
        (o) => o.status === "COMPLETED" || o.state === "COMPLETED" || o.state === 5
      );

      const ghFailedOccurrences = ghOccurrences.filter(
        (o) =>
          o.status === "FAILED" ||
          o.state === "FAILED" ||
          o.errorCode === "SKIPPED_BY_OPERATOR" ||
          o.errorCode === "SCHEDULE_MISSED_STALE" ||
          (Boolean(o.errorCode) && o.status !== "COMPLETED" && o.state !== "COMPLETED")
      );

      const fertOnlyEnabled = enabledScheds.filter((s) => s.kind !== "mixing" && s.action !== "MIXING");
      const schedsCompleted = fertOnlyEnabled.filter((s) => s.lastRun && (s.status === "completed" || s.lastRun.includes("Today")));
      const schedsFailed = fertOnlyEnabled.filter((s) => s.status === "failed");

      const cyclesCompletedToday = ghOccurrences.length > 0
        ? ghCompletedOccurrences.length
        : schedsCompleted.length;

      const cyclesFailedToday = ghOccurrences.length > 0
        ? ghFailedOccurrences.length
        : schedsFailed.length;

      const totalCyclesToday = ghOccurrences.length > 0
        ? ghOccurrences.length
        : fertOnlyEnabled.length;

      const cyclesPendingToday = Math.max(0, totalCyclesToday - cyclesCompletedToday - cyclesFailedToday);

      const failedReasons: string[] = [];
      ghFailedOccurrences.forEach((o) => {
        if (o.errorCode) {
          const reasonLabel =
            o.errorCode === "SKIPPED_BY_OPERATOR"
              ? "Dilewati Operator"
              : o.errorCode === "SCHEDULE_MISSED_STALE"
              ? "Jadwal Kedaluwarsa"
              : o.errorCode === "WATCHDOG_TIMEOUT"
              ? "Watchdog Timeout"
              : o.errorCode;
          if (!failedReasons.includes(reasonLabel)) {
            failedReasons.push(reasonLabel);
          }
        }
      });
      if (failedReasons.length === 0 && cyclesFailedToday > 0) {
        failedReasons.push("Gagal Eksekusi");
      }

      const cycleWaterL = nextSched?.targetWaterL || (tank?.targetWaterL ?? gh.recipes?.[0]?.waterL ?? 0);

      let totalDeliveredLitersToday = 0;
      let totalTargetLitersToday = 0;
      let failedLitersToday = 0;

      if (ghOccurrences.length > 0) {
        ghOccurrences.forEach((occ) => {
          const matchedSched = allSchedules.find((s) => s.id === occ.scheduleId);
          const volL = matchedSched?.targetWaterL || cycleWaterL;
          totalTargetLitersToday += volL;

          if (occ.status === "COMPLETED" || occ.state === "COMPLETED" || occ.state === 5) {
            totalDeliveredLitersToday += volL;
          } else if (
            occ.status === "FAILED" ||
            occ.state === "FAILED" ||
            occ.errorCode === "SKIPPED_BY_OPERATOR" ||
            occ.errorCode === "SCHEDULE_MISSED_STALE" ||
            (Boolean(occ.errorCode) && occ.status !== "COMPLETED")
          ) {
            failedLitersToday += volL;
          }
        });
      } else {
        totalTargetLitersToday = totalCyclesToday * cycleWaterL;
        totalDeliveredLitersToday = cyclesCompletedToday * cycleWaterL;
        failedLitersToday = cyclesFailedToday * cycleWaterL;
      }

      return {
        gh,
        ghCode,
        displayName,
        technicalId,
        status,
        statusLabel,
        statusTone,
        statusDesc,
        nextScheduleTime: displayNextTime,
        nextRecipeName: gh.recipes?.find((r) => r.id === nextSched?.recipeId)?.name || (nextSched ? "Nutrisi Standar" : null),
        targetWaterL: tank?.targetWaterL ?? (nextSched?.targetWaterL ?? (totalCyclesToday > 0 && totalTargetLitersToday > 0 ? Math.round(totalTargetLitersToday / totalCyclesToday) : null)),
        cyclesCompletedToday,
        totalCyclesToday,
        cyclesFailedToday,
        cyclesPendingToday,
        totalDeliveredLitersToday,
        totalTargetLitersToday,
        failedLitersToday,
        failedReasons,
        tankLevelPct: tank?.levelPct || 0,
        volumeDisplay: tank?.volumeDisplayValue,
        canPreMix: tank?.canPreMixNow ?? false,
        canDeliver: tank?.canDeliverNow ?? false,
      };
    });
  }, [ghs, mixingTanks, allSchedules, liveStatus, currentMinutes, clock.date]);

  // -------------------------------------------------------------------------
  // Actions: Enqueue Manual, Deliver, Abort, Trigger Daily
  // -------------------------------------------------------------------------
  const handlePreMixGh = async (ghId: string) => {
    setActionInProgress(`premix-${ghId}`);
    try {
      const gh = greenhouseService.get(ghId);
      const recipe = gh?.recipes?.[0];
      const scheds = allSchedules.filter((s) => s.ghId === ghId);
      const upcomingSched = getUpcomingSchedule(scheds.filter((s) => s.enabled), clock.date, currentMinutes);
      const sched = upcomingSched || scheds.find((s) => s.enabled && s.targetWaterL > 0) || scheds.find((s) => s.targetWaterL > 0);
      const targetWater = sched?.targetWaterL || recipe?.waterL || 0;

      if (!recipe) throw new Error("Belum ada resep nutrisi untuk greenhouse ini.");
      if (targetWater <= 0) throw new Error("Target volume air belum diatur pada jadwal maupun resep greenhouse ini.");

      // Check if already in queue or active to prevent duplicate submissions
      const isAlreadyInQueue = liveQueue.some(
        (q) => (q.ghId || q.gh_id) === ghId && (q.status === "PENDING" || q.status === "DISPATCHED" || q.status === "ACTIVE")
      );
      if (isAlreadyInQueue) {
        throw new Error(`${gh?.code || ghId} sudah terdaftar dalam antrean dosing.`);
      }

      await fertigationService.startManual(ghId, recipe.id, targetWater);
      toast(`Peracikan nutrisi untuk ${gh?.code || ghId} berhasil dimasukkan ke antrean!`, "success");
      await fetchStatus(true);
    } catch (err: any) {
      toast(`Gagal menambahkan antrean: ${err?.message || "Kesalahan kontroler"}`, "error");
    } finally {
      setActionInProgress(null);
    }
  };

  const handleDeliverGh = async (ghId: string) => {
    setActionInProgress(`deliver-${ghId}`);
    try {
      await esp32Client.triggerDistribution(ghId, `deliver-${ghId}-${Date.now()}`);
      toast(`Pompa fertigasi (water transfer) berhasil dinyalakan! Pompa sedang berjalan dan akan otomatis berhenti saat air di tangki mixing habis.`, "success");
      await fetchStatus(true);
    } catch (err: any) {
      toast(`Gagal menyalakan pompa fertigasi: ${err?.message || "Kesalahan kontroler"}`, "error");
    } finally {
      setActionInProgress(null);
    }
  };

  const handleDeliverBypassGh = async (ghId: string) => {
    setActionInProgress(`deliver-bypass-${ghId}`);
    try {
      await esp32Client.triggerDistributionBypass(ghId, 300);
      toast(`⚡ Water Transfer (Bypass) berhasil dinyalakan tanpa pengecekan pelampung & batch! Pengaman otomatis 5 menit aktif.`, "success");
      await fetchStatus(true);
    } catch (err: any) {
      toast(`Gagal menyalakan water transfer bypass: ${err?.message || "Kesalahan kontroler"}`, "error");
    } finally {
      setActionInProgress(null);
    }
  };

  const handleAbort = async () => {
    setActionInProgress("abort");
    try {
      const ghId = activeJob?.ghId || effectiveGhId || ghs[0]?.id;
      const batchId = activeJob?.batchId;
      const occurrenceId = activeJob?.occurrenceId || activeJob?.id;
      if (ghId) {
        await fertigationService.stopManual(ghId, batchId, occurrenceId);
      }
      setLiveStatus((prev: any) =>
        prev
          ? {
              ...prev,
              state: "IDLE",
              runtimeState: "IDLE",
              currentPhase: "IDLE",
              recoveryRequired: false,
              recoveryPool: null,
            }
          : prev
      );
      toast("Batch peracikan berhasil dibatalkan. Seluruh pompa dimatikan (OFF).", "warning");
      await fetchStatus(true);
    } catch (err: any) {
      toast(`Gagal membatalkan: ${err?.message || "Kesalahan kontroler"}`, "error");
    } finally {
      setActionInProgress(null);
    }
  };

  /* P2.3-final: keputusan operator Lanjutkan/Lewati untuk jadwal terlewat. */
  const handleOccurrenceDecision = async (occurrenceId: string, decision: "continue" | "skip") => {
    const cleanId = occurrenceId.replace(/^(sched-)+/, "");
    setActionInProgress(`decision-${occurrenceId}`);
    try {
      await esp32Client.decideOccurrence(cleanId, decision);
      toast(
        decision === "continue"
          ? "Jadwal terlewat dilanjutkan sebagai late run."
          : "Jadwal terlewat dilewati secara permanen.",
        decision === "continue" ? "success" : "warning"
      );
      if (decision === "skip") {
        setDismissedJobIds((prev) => new Set([...prev, occurrenceId, cleanId]));
      }
      await fetchStatus(true);
    } catch (err: any) {
      const errMsg = err?.message || "";
      if (decision === "skip" && (errMsg.toLowerCase().includes("not found") || errMsg.includes("404"))) {
        toast("Jadwal terlewat dilewati (sudah tidak aktif di kontroler).", "warning");
        setDismissedJobIds((prev) => new Set([...prev, occurrenceId, cleanId]));
        await fetchStatus(true);
      } else {
        toast(`Gagal memproses keputusan: ${errMsg || "Kesalahan kontroler"}`, "error");
        throw err;
      }
    } finally {
      setActionInProgress(null);
    }
  };

  const handleTriggerDaily = async () => {
    setActionInProgress("trigger-daily");
    try {
      await esp32Client.triggerDailySchedules();
      toast("Jadwal hari ini berhasil dimaterialisasi dan antrean pre-mix dieksekusi!", "success");
      await fetchStatus(true);
    } catch (err: any) {
      toast(`Gagal memicu jadwal: ${err?.message || "Kesalahan kontroler"}`, "error");
    } finally {
      setActionInProgress(null);
    }
  };

  const handleToggleSchedule = async (id: string, enabled: boolean) => {
    setActionInProgress(`toggle-${id}`);
    try {
      await scheduleService.updateFertigation(id, { enabled, status: enabled ? "scheduled" : "disabled" });
      toast(enabled ? "Jadwal diaktifkan" : "Jadwal dinonaktifkan", enabled ? "success" : "info");
      await fetchStatus(true);
    } catch (err: any) {
      toast(`Gagal mengubah jadwal: ${err?.message || "Kesalahan kontroler"}`, "error");
    } finally {
      setActionInProgress(null);
    }
  };

  const handlePauseFertigation = async () => {
    setActionInProgress("pause-fertigation");
    try {
      await fertigationService.pauseFertigation();
      toast("Peracikan dijeda sementara. Seluruh pompa aman (OFF).", "info");
      await fetchStatus(true);
    } catch (err: any) {
      toast(`Gagal menjeda peracikan: ${err?.message || "Kesalahan kontroler"}`, "error");
    } finally {
      setActionInProgress(null);
    }
  };

  const handleResumeFertigation = async () => {
    setActionInProgress("resume-fertigation");
    try {
      await fertigationService.resumeFertigation();
      toast("Proses peracikan dilanjutkan dari titik interupsi secara presisi.", "success");
      await fetchStatus(true);
    } catch (err: any) {
      toast(`Gagal melanjutkan peracikan: ${err?.message || "Kesalahan kontroler"}`, "error");
    } finally {
      setActionInProgress(null);
    }
  };

  const handleDiscardFertigation = async () => {
    setActionInProgress("discard-fertigation");
    try {
      const targetGhId = recoveryPool?.ghId || activeJob?.ghId || effectiveGhId;
      const targetBatchId = recoveryPool?.batchId || activeJob?.batchId;
      const targetOccId = recoveryPool?.occurrenceId || activeJob?.occurrenceId || activeJob?.id;

      await fertigationService.discardFertigation({
        ghId: targetGhId,
        batchId: targetBatchId,
        occurrenceId: targetOccId,
      });
      setLiveStatus((prev: any) =>
        prev
          ? {
              ...prev,
              state: "IDLE",
              runtimeState: "IDLE",
              currentPhase: "IDLE",
              recoveryRequired: false,
              recoveryPool: null,
            }
          : prev
      );
      toast("Batch peracikan berhasil ditolak dan dibuang. Seluruh pompa aman (OFF).", "info");
      await fetchStatus(true);
    } catch (err: any) {
      toast(`Gagal membuang batch interupsi: ${err?.message || "Kesalahan kontroler"}`, "error");
    } finally {
      setActionInProgress(null);
    }
  };

  const [primingResult, setPrimingResult] = useState<{ flowDetected: boolean; message: string; deliveredMl: number; durationMs?: number } | null>(null);

  const handlePrimingTest = async () => {
    setActionInProgress("priming-test");
    setPrimingResult(null);
    try {
      const res = await esp32Client.primingTest(5000);
      setPrimingResult(res);
      if (res?.flowDetected) {
        toast(`Uji aliran sukses: Air mengalir (${res.deliveredMl} mL)`, "success");
      } else {
        toast(res?.message || "Tidak ada aliran terdeteksi!", "error");
      }
    } catch (err: any) {
      toast(`Gagal uji aliran: ${err?.message || "Kesalahan kontroler"}`, "error");
    } finally {
      setActionInProgress(null);
    }
  };

  const isMixingOrDelivering =
    fwState === "FILLING" ||
    fwState === "PRECHECK" ||
    fwState === "DOSING" ||
    fwState === "FINAL_MIXING" ||
    fwState === "MIXING" ||
    fwState === "DELIVERING" ||
    liveStatus?.state === "MIXING" ||
    liveStatus?.state === "FERT_STATE_MIXING" ||
    liveStatus?.state === "DELIVERING" ||
    liveStatus?.state === "FERT_STATE_DELIVERING";

  const isRecoveryRequired = Boolean(
    (liveStatus?.recoveryRequired ||
      fwState === "RECOVERY_HOLD" ||
      liveStatus?.state === "FERT_STATE_RECOVERY_HOLD" ||
      liveStatus?.state === "RECOVERY_HOLD" ||
      liveStatus?.recoveryPool?.isActive) &&
      !isMixingOrDelivering
  );
  const recoveryPool = liveStatus?.recoveryPool;

  const renderRecoveryBanner = () => {
    if (!isRecoveryRequired) return null;

    const remainingWaterMl = recoveryPool?.remainingRawWaterMl ?? (
      (recoveryPool?.targetRawWaterMl ?? 0) > (recoveryPool?.actualRawWaterMl ?? 0)
        ? (recoveryPool.targetRawWaterMl - recoveryPool.actualRawWaterMl)
        : 0
    );

    return (
      <div className="rounded-2xl border-2 border-amber-500/70 bg-gradient-to-br from-amber-950/50 via-[#0e1a2a] to-amber-900/20 p-5 shadow-xl space-y-4">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-400 shadow-[0_0_20px_rgba(245,158,11,0.25)]">
            <Zap className="h-6 w-6 animate-pulse" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-bold tracking-tight text-amber-200">
                Batch Mixing Terhenti (Air Baku Habis / Interupsi - Safe Hold)
              </h3>
              <span className="rounded-full border border-amber-500/50 bg-amber-500/20 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-300">
                Aktuator OFF & Aman
              </span>
            </div>
            <p className="text-xs text-slate-300 mt-1.5 leading-relaxed">
              ESP32 mendeteksi proses peracikan terhenti (aliran air baku habis di tengah jalan atau interupsi sistem).
              Seluruh pompa tertahan mati (Safe OFF) untuk melindungi pompa submersible dari kerusakan dry-run.
              Checkpoint tersimpan di memori non-volatile. Uji aliran pompa, lanjutkan sisa takaran tanpa overdosis, atau batalkan batch ini.
            </p>
          </div>
        </div>

        {/* Catch-Up Water Transfer Transparent Notice */}
        <div className="rounded-xl border border-sky-500/30 bg-sky-950/40 p-3 text-xs text-sky-200 flex items-center gap-2.5">
          <Clock className="h-4 w-4 shrink-0 text-sky-400" />
          <span>
            <strong>Penyaluran Otomatis (Catch-Up):</strong> Begitu sisa batch selesai dilanjutkan, sistem akan langsung mengeksekusi Penyaluran Air Nutrisi (Water Transfer) ke Greenhouse jika waktu jadwal telah terlewat dan belum masuk jadwal berikutnya.
          </span>
        </div>

        {recoveryPool && (
          <div className="rounded-xl border border-amber-500/30 bg-black/40 p-4 space-y-3.5 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-lg bg-slate-900/80 p-2.5 border border-slate-800">
                <span className="text-[10px] text-slate-400 block font-medium">Batch / Target GH:</span>
                <span className="font-semibold text-slate-200 font-mono">
                  {recoveryPool.ghId ? recoveryPool.ghId.toUpperCase() : "CENTRAL"}
                </span>
                <span className="text-[10px] text-slate-400 block font-mono truncate">
                  ID: {recoveryPool.batchId || "—"}
                </span>
              </div>
              <div className="rounded-lg bg-slate-900/80 p-2.5 border border-slate-800">
                <span className="text-[10px] text-slate-400 block font-medium">Fase Terhenti:</span>
                <span className="font-semibold text-amber-300 font-mono">
                  {recoveryPool.currentPhase || "MIXING"}
                </span>
                <span className="text-[10px] text-slate-400 block">
                  Seq #{recoveryPool.sequence ?? 0}
                </span>
              </div>
              <div className="rounded-lg bg-slate-900/80 p-2.5 border border-slate-800">
                <span className="text-[10px] text-slate-400 block font-medium">Sisa Air Baku:</span>
                <span className="font-semibold text-sky-300 font-mono">
                  {(remainingWaterMl / 1000).toFixed(1)} L ({remainingWaterMl} ml)
                </span>
                <span className="text-[10px] text-slate-400 block">
                  Target: {((recoveryPool.targetRawWaterMl || 0) / 1000).toFixed(1)} L
                </span>
              </div>
              <div className="rounded-lg bg-slate-900/80 p-2.5 border border-slate-800">
                <span className="text-[10px] text-slate-400 block font-medium">Pengadukan Akhir:</span>
                <span className="font-semibold text-slate-200 font-mono">
                  {recoveryPool.postMixDurationSec || 0}s
                </span>
                <span className="text-[10px] text-slate-400 block">
                  (Berjalan: {Math.round((recoveryPool.postMixElapsedMs || 0) / 1000)}s)
                </span>
              </div>
            </div>

            {recoveryPool.channels && recoveryPool.channels.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <span className="text-[11px] font-semibold text-slate-300 block">
                  Sisa Dosing Nutrisi per Pompa (Remaining Dosing Math):
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {recoveryPool.channels.map((ch: any) => {
                    const remSec = ((ch.remainingRuntimeMs || 0) / 1000).toFixed(1);
                    return (
                      <div
                        key={ch.componentId}
                        className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
                      >
                        <span className="font-medium text-slate-200">
                          {ch.componentId.toUpperCase()}
                        </span>
                        <div className="text-right">
                          {ch.completed ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
                              <CheckCircle2 className="h-3 w-3" /> Selesai
                            </span>
                          ) : (
                            <span className="text-[11px] font-mono text-amber-300">
                              Sisa: {remSec}s ({ch.remainingRuntimeMs || 0}ms)
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {primingResult && (
          <div className={`rounded-xl p-3 text-xs border ${
            primingResult.flowDetected
              ? "bg-emerald-950/40 border-emerald-500/40 text-emerald-200"
              : "bg-rose-950/40 border-rose-500/40 text-rose-200"
          }`}>
            <p className="font-medium">{primingResult.message}</p>
            {primingResult.flowDetected && (
              <p className="text-[11px] text-emerald-300/80 mt-0.5">
                Aliran terukur: {primingResult.deliveredMl} mL dalam {((primingResult.durationMs ?? 5000) / 1000).toFixed(0)}s.
              </p>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
          <button
            type="button"
            disabled={actionInProgress !== null}
            onClick={handlePrimingTest}
            className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/10 px-3.5 py-2 text-xs font-semibold text-sky-300 transition hover:bg-sky-500/20 active:scale-95 disabled:opacity-50"
            title="Nyalakan pompa submersible selama 5 detik untuk memastikan air mengalir"
          >
            {actionInProgress === "priming-test" ? (
              <>
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                Menguji Pompa (5s)...
              </>
            ) : (
              <>
                <Droplets className="h-3.5 w-3.5" />
                Uji Aliran Air (5 Detik)
              </>
            )}
          </button>
          <button
            type="button"
            disabled={actionInProgress !== null}
            onClick={() => setShowDiscardConfirm(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/20 active:scale-95 disabled:opacity-50"
          >
            {actionInProgress === "discard-fertigation" ? (
              <>
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                Menolak & Membuang...
              </>
            ) : (
              <>
                <Trash2 className="h-3.5 w-3.5" />
                Tolak & Buang Batch
              </>
            )}
          </button>
          <button
            type="button"
            disabled={actionInProgress !== null}
            onClick={handleResumeFertigation}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/50 bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-lg shadow-emerald-950/50 transition hover:bg-emerald-500 active:scale-95 disabled:opacity-50"
          >
            {actionInProgress === "resume-fertigation" ? (
              <>
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                Melanjutkan...
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                Lanjutkan Sisa Batch (Resume)
              </>
            )}
          </button>
        </div>
      </div>
    );
  };

  // -------------------------------------------------------------------------
  // Missed Schedule Awaiting Operator Decision Banner (P2.3-final)
  // -------------------------------------------------------------------------
  const renderAwaitingDecisionBanner = (filterGhId?: string) => {
    const targetJobs = filterGhId
      ? awaitingDecisionJobs.filter((j) => !j.ghId || j.ghId === filterGhId)
      : awaitingDecisionJobs;

    if (targetJobs.length === 0) return null;

    return (
      <div className="rounded-2xl border-2 border-amber-500/60 bg-gradient-to-br from-amber-950/40 via-[#16120b] to-[#0a0f18] p-5 shadow-[0_12px_40px_rgba(245,158,11,0.18)] space-y-4">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-400 shadow-[0_0_20px_rgba(245,158,11,0.25)]">
            <Clock className="h-6 w-6 animate-pulse" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-bold tracking-tight text-amber-200">
                Jadwal Terlewat — Menunggu Keputusan Operator
              </h3>
              <span className="rounded-full border border-amber-500/50 bg-amber-500/20 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-300">
                {targetJobs.length} Jadwal Butuh Konfirmasi
              </span>
            </div>
            <p className="text-xs text-slate-300 mt-1.5 leading-relaxed">
              Waktu pelaksanaan jadwal terlewat saat kontroler tidak aktif atau offline. Kontroler sengaja tidak mengeksekusi otomatis guna mencegah penyiraman di waktu yang keliru. Pilih <strong className="text-emerald-300">Lanjutkan</strong> untuk menjalankan batch susulan sekarang, atau <strong className="text-slate-300">Lewati</strong> untuk mengabaikan secara aman.
            </p>
          </div>
        </div>

        <div className="space-y-2.5">
          {targetJobs.map((j) => (
            <div
              key={j.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-black/50 p-4 backdrop-blur-sm"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="rounded-md border border-amber-500/40 bg-amber-500/20 px-2 py-0.5 text-[11px] font-bold text-amber-300">
                    {j.ghCode} ({j.ghName})
                  </span>
                  <span className="text-sm font-semibold text-white">{j.jobTitle}</span>
                  <span className="rounded bg-amber-950/70 border border-amber-800/60 px-2 py-0.5 text-[10px] font-mono text-amber-300/80">
                    {j.errorCode || "MISSED_AWAITING_DECISION"}
                  </span>
                </div>
                <div className="mt-1.5 text-xs text-slate-300 flex items-center gap-4 flex-wrap">
                  <span>Waktu Terjadwal: <strong className="text-amber-300">{j.scheduledTimeStr}</strong></span>
                  <span>Target Air: <strong className="text-cyan-300">{j.targetWaterL} L</strong></span>
                  <span>Formula: <strong className="text-slate-200">{j.recipeName}</strong></span>
                  {j.dosingAml ? <span>Dosing A/B: <strong className="text-slate-300">{j.dosingAml} / {j.dosingBml} ml</strong></span> : null}
                </div>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => handleOccurrenceDecision(j.id, "continue")}
                  disabled={actionInProgress !== null}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/50 bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-lg shadow-emerald-950/50 transition hover:bg-emerald-500 active:scale-95 disabled:opacity-50"
                >
                  {actionInProgress === `decision-${j.id}` ? (
                    <>
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      Memproses...
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5 fill-current" />
                      Lanjutkan (Late Run)
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => handleOccurrenceDecision(j.id, "skip")}
                  disabled={actionInProgress !== null}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/90 px-3.5 py-2 text-xs font-semibold text-slate-300 transition hover:bg-slate-700 active:scale-95 disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                  Lewati (Skip)
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  };

  // -------------------------------------------------------------------------
  // View Routing: Scoped Greenhouse vs Complex Overview
  // -------------------------------------------------------------------------
  if (effectiveGhId) {
    const gh = greenhouseService.get(effectiveGhId);
    const summary = ghSummaries.find((s) => s.gh.id === effectiveGhId);
    const tank = mixingTanks.find((t) => t.ghId === effectiveGhId);

    if (gh && summary && tank) {
      const ghActiveJob = activeJob?.ghId === gh.id ? activeJob : null;
      const ghQueuedJobs = queuedJobs.filter((q) => q.ghId === gh.id);
      const ghSchedules = allSchedules.filter((s) => s.ghId === gh.id);

      return (
        <div className={`space-y-6 ${className}`}>
          {/* Power Cut Safe Recovery Notice Banner */}
          {renderRecoveryBanner()}

          {/* Missed Schedule Awaiting Decision Banner */}
          {renderAwaitingDecisionBanner(effectiveGhId)}

          {/* Detail Operasi Greenhouse & Monitoring Batch */}
          <GreenhouseFertigationDetail
            gh={gh}
            status={summary.status}
            statusLabel={summary.statusLabel}
            statusTone={summary.statusTone}
            statusDesc={summary.statusDesc}
            currentOperationText={summary.statusDesc}
            nextScheduleTime={summary.nextScheduleTime}
            nextRecipeName={summary.nextRecipeName}
            targetWaterL={summary.targetWaterL}
            cyclesCompletedToday={summary.cyclesCompletedToday}
            totalCyclesToday={summary.totalCyclesToday}
            cyclesFailedToday={summary.cyclesFailedToday}
            cyclesPendingToday={summary.cyclesPendingToday}
            totalDeliveredLitersToday={summary.totalDeliveredLitersToday}
            totalTargetLitersToday={summary.totalTargetLitersToday}
            failedLitersToday={summary.failedLitersToday}
            failedReasons={summary.failedReasons}
            mixingTank={tank}
            activeJob={ghActiveJob}
            queuedJobs={ghQueuedJobs}
            onOpenCreate={handleCreate}
            onPreMix={() => handlePreMixGh(gh.id)}
            onDeliver={() => handleDeliverGh(gh.id)}
            onAbort={handleAbort}
            onPauseActive={handlePauseFertigation}
            onResumeActive={handleResumeFertigation}
            isPaused={isRecoveryRequired}
            onClearReady={() => fetchStatus(true)}
            onOpenCycleAnalysis={() => {
              if (ghActiveJob) {
                handleOpenActiveJobAnalysis(ghActiveJob);
              } else if (tank) {
                handleOpenTankAnalysis(tank);
              }
            }}
            isActionLoading={actionInProgress !== null}
          />


          {/* Fertigation & Transfer Schedules Container */}
          <FertigationTransferTable
            schedules={ghSchedules}
            greenhouses={[gh]}
            complexId={effectiveComplexId}
            complexName={complex?.code || effectiveComplexId || "complex-01"}
            onToggleSchedule={handleToggleSchedule}
            isActionLoading={actionInProgress !== null}
            todaySchedule={liveStatus?.todaySchedule}
            activeJob={activeJob}
            activeDeliveries={liveStatus?.activeDeliveries}
          />

          {/* Log & Riwayat Fertigasi & Mixing (1 Container Terpadu) */}
          <FertigationMixingLogContainer
            complexId={effectiveComplexId}
            complexName={complex?.code || effectiveComplexId || "complex-01"}
            selectedGhId={gh.id}
            greenhouses={[gh]}
            schedules={allSchedules}
            todaySchedule={liveStatus?.todaySchedule || EMPTY_OCCURRENCES_LIST}
            activeDeliveries={liveStatus?.activeDeliveries || EMPTY_DELIVERIES_LIST}
            onOccurrenceDecision={handleOccurrenceDecision}
          />

          {/* Reusable Timing & Cycle Analysis Modal */}
          <MixingCycleAnalysisModal
            open={cycleAnalysisModalOpen}
            onClose={() => setCycleAnalysisModalOpen(false)}
            batchId={modalBatchId}
            occurrenceId={modalOccurrenceId}
            cycleKey={modalCycleKey}
            cycleSource={selectedAnalysisRef?.source}
            batchTitle={resolvedAnalysisData?.ghName ? `Peracikan ${resolvedAnalysisData.ghName}` : "Siklus Peracikan Nutrisi"}
            greenhouseName={resolvedAnalysisData?.ghName}
            recipeName={resolvedAnalysisData?.config.recipeName}
            rawWaterTargetMl={resolvedAnalysisData?.config.targetWaterMl ?? 0}
            dosingAml={resolvedAnalysisData?.config.dosingAml ?? 0}
            dosingBml={resolvedAnalysisData?.config.dosingBml ?? 0}
            thresholdPercent={resolvedAnalysisData?.config.thresholdPercent ?? 20}
            postMixDurationSec={resolvedAnalysisData?.config.postMixDurationSec ?? 0}
            isActive={isModalTargetActive}
            currentPhase={modalCurrentPhase}
            actualWaterMl={modalActualWaterMl}
            rawWaterPulses={modalRawWaterPulses}
            flowRateLpm={modalFlowRateLpm}
            flowRateMlSec={modalFlowRateMlSec}
            actualCompletedDurationSec={resolvedAnalysisData?.config.actualDurationSec ?? undefined}
            elapsedSec={modalElapsedSec}
          />
        </div>
      );
    }
  }

  // -------------------------------------------------------------------------
  // Complex Full Overview View
  // -------------------------------------------------------------------------
  return (
    <section className={`overflow-hidden rounded-2xl border border-slate-800 bg-[#0e1a2a] shadow-[0_18px_55px_rgba(0,0,0,0.24)] ${className}`}>
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 bg-[#0f1d30] px-4 py-4 md:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-violet-400/20 bg-violet-500/12 text-violet-300 shadow-[0_0_15px_rgba(167,139,250,0.15)]">
            <ListOrdered className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2
                className="text-[14px] font-bold tracking-tight text-slate-100 cursor-default"
                title="Alur operasional terintegrasi: Jadwal → Antrean FIFO Dosing Sentral → Tangki Pencampur GH → Irigasi Tanaman"
              >
                Sistem Fertigasi & Antrean Peracikan (Fertigation & Mixing System)
              </h2>
              <span className="rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[10px] font-semibold text-violet-300">
                {complex?.name || "Complex"}
              </span>
            </div>
          </div>
        </div>

        {/* Live Controller Status & Actions */}
        <div className="flex flex-wrap items-center gap-2.5">
          {liveStatus?.dailyTriggerExecuted ? (
            <span
              title="Jadwal hari ini telah di-trigger dan antrean peracikan aktif"
              className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-300"
            >
              <Sparkles className="h-3 w-3 text-sky-400" />
              Otomasi Harian: Aktif
            </span>
          ) : !offline ? (
            <button
              type="button"
              onClick={handleTriggerDaily}
              disabled={actionInProgress === "trigger-daily"}
              title="Materialisasi jadwal hari ini dan mulai peracikan awal sekarang"
              className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-300 transition hover:bg-amber-500/30 active:scale-95 disabled:opacity-50"
            >
              <Play className="h-3 w-3 text-amber-400" />
              {actionInProgress === "trigger-daily" ? "Memproses…" : "Trigger Hari Ini"}
            </button>
          ) : null}

          <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
            offline
              ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
              : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
          }`}>
            <span className={`h-1.5 w-1.5 rounded-full ${offline ? "bg-amber-400" : "bg-emerald-400 animate-pulse"}`} />
            {offline ? "ESP32 Offline (Cache Lokal)" : "ESP32 Telemetri Otoritatif"}
          </span>

          <button
            type="button"
            onClick={() => handleDeliverBypassGh(ghs[0]?.id || "gh1")}
            disabled={actionInProgress !== null}
            title="⚡ Salurkan / Kuras Air langsung tanpa pengecekan pelampung kering & status batch (Manual Bypass Operator). Dilengkapi pengaman otomatis 5 menit."
            className="inline-flex items-center gap-1.5 rounded-full border border-violet-500/50 bg-gradient-to-r from-violet-600/90 to-purple-600/90 px-3 py-1 text-[11px] font-bold text-white shadow-md shadow-purple-950/50 transition hover:from-violet-500 hover:to-purple-500 active:scale-95 disabled:opacity-50"
          >
            <Zap className="h-3 w-3 text-amber-300" />
            {actionInProgress?.startsWith("deliver-bypass") ? "Mentransfer..." : "⚡ Transfer Air (Bypass)"}
          </button>

          <button
            type="button"
            onClick={() => fetchStatus(true)}
            disabled={refreshing}
            title="Refresh status real-time"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-slate-800/60 text-slate-300 transition hover:bg-slate-700 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin text-emerald-400" : ""}`} />
          </button>
        </div>
      </div>

      <div className="p-4 md:p-5 space-y-6">
        {/* Power Cut Safe Recovery Notice Banner */}
        {renderRecoveryBanner()}

        {/* Missed Schedule Awaiting Decision Banner */}
        {renderAwaitingDecisionBanner()}

        {/* 3. Independent Greenhouse Mixing Tanks (Section 7) */}
        <GreenhouseMixingTanks
          tanks={mixingTanks}
          onPreMix={handlePreMixGh}
          onDeliver={handleDeliverGh}
          onDeliverBypass={handleDeliverBypassGh}
          onOpenCycleAnalysis={handleOpenTankAnalysis}
          isActionLoading={actionInProgress !== null}
        />

        {/* Fertigation & Transfer Schedules Container */}
        <FertigationTransferTable
          schedules={allSchedules}
          greenhouses={ghs}
          complexId={effectiveComplexId}
          complexName={complex?.code || effectiveComplexId || "complex-01"}
          onToggleSchedule={handleToggleSchedule}
          isActionLoading={actionInProgress !== null}
          todaySchedule={liveStatus?.todaySchedule}
          activeJob={activeJob}
          activeDeliveries={liveStatus?.activeDeliveries}
        />

        {/* Log & Riwayat Fertigasi & Mixing (1 Container Terpadu) */}
        <FertigationMixingLogContainer
          complexId={effectiveComplexId}
          complexName={complex?.code || effectiveComplexId || "complex-01"}
          greenhouses={ghs}
          schedules={allSchedules}
          todaySchedule={liveStatus?.todaySchedule || EMPTY_OCCURRENCES_LIST}
          activeDeliveries={liveStatus?.activeDeliveries || EMPTY_DELIVERIES_LIST}
          onOccurrenceDecision={handleOccurrenceDecision}
        />

        {/* Reusable Timing & Cycle Analysis Modal */}
        <MixingCycleAnalysisModal
          open={cycleAnalysisModalOpen}
          onClose={() => setCycleAnalysisModalOpen(false)}
          batchId={modalBatchId}
          occurrenceId={modalOccurrenceId}
          cycleKey={modalCycleKey}
          cycleSource={selectedAnalysisRef?.source}
          batchTitle={resolvedAnalysisData?.ghName ? `Peracikan ${resolvedAnalysisData.ghName}` : "Siklus Peracikan Nutrisi"}
          greenhouseName={resolvedAnalysisData?.ghName}
          recipeName={resolvedAnalysisData?.config.recipeName}
          rawWaterTargetMl={resolvedAnalysisData?.config.targetWaterMl ?? 0}
          dosingAml={resolvedAnalysisData?.config.dosingAml ?? 0}
          dosingBml={resolvedAnalysisData?.config.dosingBml ?? 0}
          thresholdPercent={resolvedAnalysisData?.config.thresholdPercent ?? 20}
          postMixDurationSec={resolvedAnalysisData?.config.postMixDurationSec ?? 0}
          isActive={isModalTargetActive}
          currentPhase={modalCurrentPhase}
          actualWaterMl={modalActualWaterMl}
          rawWaterPulses={modalRawWaterPulses}
          flowRateLpm={modalFlowRateLpm}
          flowRateMlSec={modalFlowRateMlSec}
          actualCompletedDurationSec={resolvedAnalysisData?.config.actualDurationSec ?? undefined}
          elapsedSec={modalElapsedSec}
        />

        {/* Discard Interrupted Batch Confirmation Modal */}
        {showDiscardConfirm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-in fade-in duration-200">
            <div className="w-full max-w-md rounded-2xl border border-rose-500/40 bg-[#0e1a2a] p-6 shadow-2xl shadow-black/90 space-y-4">
              <div className="flex items-start gap-3.5">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-400">
                  <Trash2 className="h-6 w-6" />
                </div>
                <div className="flex-1">
                  <h3 className="text-base font-bold text-slate-100">
                    Tolak & Buang Batch Terhenti?
                  </h3>
                  <p className="mt-1 text-xs text-slate-300 leading-relaxed">
                    Batch peracikan nutrisi yang terhenti akan ditolak dan dibuang dari sistem. Sisa takaran tidak akan dilanjutkan dan antrean peracikan untuk batch ini akan dihapus permanen.
                  </p>
                  <p className="mt-1.5 text-[11px] text-slate-400 leading-relaxed">
                    Seluruh pompa tetap dalam kondisi aman (<span className="text-amber-300 font-semibold">Safe OFF</span>) dan checkpoint interupsi akan dihapus.
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowDiscardConfirm(false)}
                  className="rounded-xl border border-slate-700 bg-slate-800/80 px-4 py-2 text-xs font-semibold text-slate-300 transition hover:bg-slate-700 hover:text-white active:scale-95"
                >
                  Kembali
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowDiscardConfirm(false);
                    handleDiscardFertigation();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/50 bg-rose-600 px-4 py-2 text-xs font-bold text-white shadow-md shadow-rose-950/50 transition hover:bg-rose-500 active:scale-95"
                >
                  <Trash2 className="h-4 w-4" />
                  Ya, Tolak & Buang
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export const FertigationQueueDashboard = React.memo(FertigationQueueDashboardComponent);
