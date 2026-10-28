import type { FertigationSchedule, Greenhouse } from "./types";
import { getUpcomingSchedule } from "./fertigationPairedRows";

export type MixingLifecyclePhaseKey =
  | "RAW_WATER_PREP"
  | "DOSING_INJECTION"
  | "WAITING_FOR_FERTIGATE"
  | "FERTIGATION_DELIVERY";

export type MixingLifecyclePhaseState =
  | "WAITING"
  | "ACTIVE"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";

export interface MixingLifecyclePhaseItem {
  id: MixingLifecyclePhaseKey;
  stepNumber: 1 | 2 | 3 | 4;
  phaseNumber: 1 | 2 | 3 | 4;
  phaseKey: MixingLifecyclePhaseKey;
  name: string;
  title: string;
  state: MixingLifecyclePhaseState;
  status: MixingLifecyclePhaseState;
  statusLabel: string;
  /** Mapped for backwards-compatible step renderers */
  stepStatus: "COMPLETED" | "RUNNING" | "WAITING" | "FAILED" | "CANCELLED";
  description: string;
  primaryMetric: string;
  details?: string;
  secondaryDetail?: string;
  progressPct?: number;
  errorCode?: string;
  failureReason?: string;
}

export interface AuthoritativeCycleConfig {
  ghId: string;
  scheduleId: string | null;
  linkedScheduleId?: string | null;
  scheduleName: string | null;
  occurrenceId: string | null;
  batchId: string | null;
  hasValidTarget: boolean;
  targetWaterMl: number;
  targetWaterL: number | null;
  dosingAml: number;
  dosingBml: number;
  hasValidDosing: boolean;
  thresholdPercent: number;
  thresholdWaterMl: number;
  thresholdWaterL: number | null;
  postMixDurationSec: number;
  recipeName: string | null;
  fertigationTimeStr: string | null;
  mixingTimeStr: string | null;
  actualWaterMl: number;
  volumeMeasured: boolean;
  actualDurationSec?: number;
  source:
    | "LIVE_BATCH"
    | "READY_SLOT"
    | "TODAY_OCCURRENCE"
    | "SCHEDULE_CONFIG"
    | "UNAVAILABLE";
}

export interface FourPhaseLifecycleSummary {
  ghId: string;
  hasActiveOrRecentCycle: boolean;
  overallStage:
    | "IDLE"
    | "RAW_WATER_PREP"
    | "DOSING_INJECTION"
    | "WAITING_FOR_FERTIGATE"
    | "FERTIGATING"
    | "COMPLETED"
    | "PAUSED"
    | "FAILED"
    | "CANCELLED";
  overallHeadline: string;
  activePhaseIndex: 1 | 2 | 3 | 4 | null;
  isCycleFailed: boolean;
  isCycleCompleted: boolean;
  failureReason?: string;
  isCatchUpActive: boolean;
  config: AuthoritativeCycleConfig;
  phases: [
    MixingLifecyclePhaseItem,
    MixingLifecyclePhaseItem,
    MixingLifecyclePhaseItem,
    MixingLifecyclePhaseItem,
  ];
}

export type FourPhaseEvaluation = FourPhaseLifecycleSummary;

function normId(val?: string | null): string {
  return (val || "").trim().toLowerCase();
}

function formatClockFromEpoch(tsSec?: number): string | null {
  if (!tsSec || !Number.isFinite(tsSec) || tsSec <= 0) return null;
  const d = new Date(tsSec * 1000);
  if (Number.isNaN(d.getTime())) return null;
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function isMixingActionOcc(occ: any): boolean {
  const act = String(occ?.action || occ?.scheduleAction || "").toUpperCase();
  if (act === "MIXING") return true;
  if (act === "FERTIGATION") return false;
  const id = String(occ?.occurrenceId || occ?.occurrence_id || occ?.scheduleId || "");
  return id.startsWith("mix-") || id.includes("-mix-") || id.startsWith("occ-mix");
}

function isFertigationActionOcc(occ: any): boolean {
  const act = String(occ?.action || occ?.scheduleAction || "").toUpperCase();
  if (act === "FERTIGATION") return true;
  if (act === "MIXING") return false;
  const id = String(occ?.occurrenceId || occ?.occurrence_id || occ?.scheduleId || "");
  return id.startsWith("fert-") || id.includes("-fert-") || id.startsWith("occ-fert") || !isMixingActionOcc(occ);
}

export function isOperatorCancelledOrSupersededCode(code?: string | null): boolean {
  const c = String(code || "").toUpperCase();
  return (
    c === "SCHEDULE_MISSED_SUPERSEDED" ||
    c === "SCHEDULE_MISSED_STALE" ||
    c === "SKIPPED_BY_OPERATOR" ||
    c === "CANCELLED_BY_OPERATOR" ||
    c === "DISCARDED_BY_OPERATOR" ||
    c === "DISABLED_BY_OPERATOR" ||
    c === "PREEMPTED_BY_MANUAL_EXECUTION"
  );
}

export function humanizeCycleFailureReason(code?: string | null, fallback?: string): string {
  const c = String(code || "").toUpperCase();
  if (!c) return fallback || "Kendala operasional pada kontroler";
  if (c === "SCHEDULE_MISSED_SUPERSEDED") {
    return "Dilewati otomatis karena sudah masuk jadwal siklus yang lebih baru.";
  }
  if (c === "SCHEDULE_MISSED_STALE" || c === "MISSED_AWAITING_DECISION") {
    return "Melewati batas waktu toleransi jadwal tanpa eksekusi.";
  }
  if (c === "SKIPPED_BY_OPERATOR" || c === "CANCELLED_BY_OPERATOR" || c === "DISCARDED_BY_OPERATOR") {
    return "Dibatalkan atau dilewati oleh operator.";
  }
  if (c === "DISABLED_BY_OPERATOR") {
    return "Jadwal dinonaktifkan oleh operator.";
  }
  if (c === "NO_READY_BATCH_AT_DEADLINE") {
    return "Batch larutan belum siap pada batas akhir waktu penyaluran.";
  }
  if (c === "TANK_EMPTY_DRY_RUN" || c === "FERTIGATION_ABORTED_DRY") {
    return "Sensor pelampung bawah mendeteksi tangki kosong (proteksi dry-run aktif).";
  }
  if (c.includes("RAW_WATER") || c.includes("NO_FLOW")) {
    return "Aliran air baku tidak terdeteksi atau waktu pengisian melebihi batas aman.";
  }
  if (c.includes("DOSING")) {
    return "Gagal mengeksekusi pompa dosing nutrisi sesuai takaran.";
  }
  if (c.includes("SAFETY_INTERLOCK") || c.includes("ESTOP")) {
    return "Safety interlock atau Emergency Stop sedang aktif.";
  }
  if (c.includes("TIMEOUT")) {
    return "Waktu eksekusi melebihi batas pengaman (watchdog timeout).";
  }
  return fallback || `Kode kendala: ${c}`;
}

/**
 * Resolves the single authoritative target volume, dosing A/B, threshold, and metadata
 * for a given Greenhouse & optional Schedule without ANY hardcoded 50L / 80L / 20L fallbacks.
 */
export function resolveAuthoritativeCycleConfig(params: {
  ghId?: string | null;
  scheduleId?: string | null;
  selectedScheduleId?: string | null;
  batchId?: string | null;
  occurrenceId?: string | null;
  cycleKey?: string | null;
  source?: string | null;
  snapshot?: any;
  schedules?: FertigationSchedule[];
  greenhouse?: Greenhouse | null;
  gh?: Greenhouse | null;
  liveStatus?: any;
  activeDeliveries?: any[];
  todaySchedule?: any[];
  queuedBatches?: any[];
  currentMinutes?: number;
  currentDate?: Date | string;
}): AuthoritativeCycleConfig {
  const effectiveGh = params.greenhouse ?? params.gh ?? null;
  const ghId = params.ghId || effectiveGh?.id || "";
  const ghNorm = normId(ghId);
  const reqSchedNorm = normId(params.scheduleId ?? params.selectedScheduleId);
  const schedules = params.schedules || [];
  const todaySchedule = Array.isArray(params.todaySchedule) ? params.todaySchedule : [];
  const activeDeliveries = Array.isArray(params.activeDeliveries)
    ? params.activeDeliveries
    : Array.isArray(params.liveStatus?.activeDeliveries)
    ? params.liveStatus.activeDeliveries
    : [];

  // 0. Explicit snapshot precedence (authoritative when opened directly from an active job or tank)
  if (params.snapshot && (params.snapshot.targetWaterMl > 0 || params.snapshot.targetWaterL > 0)) {
    const snap = params.snapshot;
    const targetWaterMl = snap.targetWaterMl || (snap.targetWaterL ? Math.round(snap.targetWaterL * 1000) : 0);
    const targetWaterL = targetWaterMl > 0 ? Number((targetWaterMl / 1000).toFixed(2)) : null;
    const dosingAml = Number(snap.dosingAml ?? 0);
    const dosingBml = Number(snap.dosingBml ?? 0);
    const thresholdPercent = Number(snap.thresholdPercent) > 0 ? Number(snap.thresholdPercent) : 20;
    const thresholdWaterMl = Math.round((targetWaterMl * thresholdPercent) / 100);
    const thresholdWaterL = Number((thresholdWaterMl / 1000).toFixed(2));
    const postMixDurationSec = Math.max(0, Number(snap.postMixDurationSec ?? 0));
    const actualWaterMl = Math.max(0, Number(snap.actualWaterMl ?? 0));
    const volumeMeasured = Boolean(snap.volumeMeasured);
    const actualDurationSec = Number(snap.actualDurationSec) > 0 ? Number(snap.actualDurationSec) : undefined;
    const recipeName = snap.recipeName ?? null;

    return {
      ghId,
      scheduleId: snap.scheduleId || params.scheduleId || params.selectedScheduleId || null,
      scheduleName: snap.scheduleName || snap.recipeName || null,
      occurrenceId: snap.occurrenceId || params.occurrenceId || null,
      batchId: snap.batchId || params.batchId || null,
      hasValidTarget: targetWaterMl > 0,
      targetWaterMl,
      targetWaterL,
      dosingAml,
      dosingBml,
      hasValidDosing: dosingAml > 0 || dosingBml > 0,
      thresholdPercent,
      thresholdWaterMl,
      thresholdWaterL,
      postMixDurationSec,
      recipeName,
      fertigationTimeStr: snap.fertigationTimeStr || null,
      mixingTimeStr: snap.mixingTimeStr || null,
      actualWaterMl,
      volumeMeasured,
      actualDurationSec,
      source: snap.source || "LIVE_BATCH",
    };
  }

  const live = params.liveStatus;
  const fwRuntime = String(live?.runtimeState || live?.currentPhase || live?.state || live?.phase || "IDLE").toUpperCase();
  const isLiveMixingActive =
    fwRuntime === "FILLING" ||
    fwRuntime === "PRECHECK" ||
    fwRuntime === "DOSING" ||
    fwRuntime === "FINAL_MIXING" ||
    fwRuntime === "POST_MIX" ||
    fwRuntime === "MIXING" ||
    fwRuntime === "FERT_STATE_MIXING" ||
    fwRuntime === "PAUSED" ||
    fwRuntime === "RECOVERY_HOLD" ||
    fwRuntime === "FERT_STATE_RECOVERY_HOLD" ||
    Boolean(live?.recoveryRequired);

  const isLiveDeliveryActive =
    fwRuntime === "DELIVERING" ||
    fwRuntime === "DISTRIBUTING" ||
    fwRuntime === "WATER_TRANSFER" ||
    fwRuntime === "TRANSFERRING" ||
    fwRuntime === "FERTIGATING" ||
    String(live?.state || "").toUpperCase() === "DELIVERING" ||
    String(live?.phase || "").toUpperCase() === "DELIVERING";

  const isLiveReady =
    fwRuntime === "MIX_READY" ||
    fwRuntime === "READY_TO_SEND" ||
    fwRuntime === "WAITING_FOR_FERTIGATE" ||
    fwRuntime === "READY";

  const isLiveBatchActive = isLiveMixingActive || isLiveDeliveryActive || isLiveReady;

  const liveMatchesGh =
    Boolean(live) &&
    isLiveBatchActive &&
    (!ghNorm || normId(live?.ghId) === ghNorm || normId(live?.recoveryPool?.ghId) === ghNorm) &&
    (!reqSchedNorm || !live?.scheduleId || normId(live.scheduleId) === reqSchedNorm || !params.source || params.source !== "SCHEDULE_ROW");

  // Match active or ready delivery slot for this GH
  const ghSlots = ghNorm
    ? activeDeliveries.filter(
        (s: any) =>
          s &&
          (s.occupied || s.transferActive || s.state === "READY" || s.state === "READY_TO_SEND" || s.state === "DISTRIBUTING" || s.state === "COMPLETE" || s.state === "FAULTED") &&
          normId(s.ghId || s.gh_id) === ghNorm
      )
    : [];
  const activeOrReadySlot =
    ghSlots.find((s: any) => s.transferActive || s.state === "DISTRIBUTING" || s.status === "DISTRIBUTING") ||
    ghSlots.find((s: any) => s.occupied && (s.state === "READY" || s.state === "READY_TO_SEND" || s.status === "READY" || s.status === "READY_TO_SEND")) ||
    null;

  // Match schedules for this GH
  const ghSchedules = ghNorm ? schedules.filter((s) => normId(s.ghId) === ghNorm) : [];
  let primarySched: FertigationSchedule | undefined;
  if (reqSchedNorm) {
    primarySched =
      ghSchedules.find((s) => normId(s.id) === reqSchedNorm) ||
      ghSchedules.find((s) => normId(s.linkedScheduleId) === reqSchedNorm);
  }
  if (!primarySched && liveMatchesGh && (live?.scheduleId || live?.runId || live?.batchId)) {
    const activeBatchId = live?.batchId || live?.runId;
    const occForActive = todaySchedule.find(
      (o: any) =>
        (activeBatchId && (o.batchId === activeBatchId || o.batch_id === activeBatchId)) ||
        o.status === "DISTRIBUTING" ||
        o.status === "MIXING"
    );
    const resolvedSchedId = live.scheduleId || occForActive?.scheduleId;
    if (resolvedSchedId) {
      const lsNorm = normId(resolvedSchedId);
      primarySched =
        ghSchedules.find((s) => normId(s.id) === lsNorm || normId(s.linkedScheduleId) === lsNorm);
    }
  }
  if (!primarySched && activeOrReadySlot?.scheduleId) {
    const ssNorm = normId(activeOrReadySlot.scheduleId);
    primarySched =
      ghSchedules.find((s) => normId(s.id) === ssNorm || normId(s.linkedScheduleId) === ssNorm);
  }
  if (!primarySched && ghNorm) {
    const ghOccurrences = todaySchedule.filter((o: any) => normId(o.ghId || o.gh_id) === ghNorm);
    const activeOcc = ghOccurrences.find((o: any) => {
      const st = String(o.status || o.state || "").toUpperCase();
      return st === "PREPARING" || st === "READY_TO_SEND" || st === "DISTRIBUTING";
    });
    if (activeOcc?.scheduleId || activeOcc?.schedule_id) {
      const occSchedNorm = normId(activeOcc.scheduleId || activeOcc.schedule_id);
      primarySched = ghSchedules.find(
        (s) => normId(s.id) === occSchedNorm || normId(s.linkedScheduleId) === occSchedNorm
      );
    }
  }
  if (!primarySched && params.currentMinutes !== undefined && params.currentDate) {
    const enabledFert = ghSchedules.filter(
      (s) => s.enabled && s.kind !== "mixing" && s.action !== "MIXING"
    );
    const candidateScheds = enabledFert.length > 0 ? enabledFert : ghSchedules.filter((s) => s.enabled);
    const dateObj = params.currentDate instanceof Date ? params.currentDate : new Date(params.currentDate);
    const upcoming = getUpcomingSchedule(candidateScheds, dateObj, params.currentMinutes);
    if (upcoming) {
      primarySched = upcoming;
    }
  }

  const linkedSched = primarySched?.linkedScheduleId
    ? ghSchedules.find((s) => s.id === primarySched!.linkedScheduleId)
    : ghSchedules.find((s) => s.linkedScheduleId && s.linkedScheduleId === primarySched?.id);

  const fertSched =
    primarySched?.kind === "mixing" || primarySched?.action === "MIXING"
      ? linkedSched || primarySched
      : primarySched;
  const mixSched =
    primarySched?.kind === "mixing" || primarySched?.action === "MIXING"
      ? primarySched
      : linkedSched;

  // Match today's occurrences for this GH / schedule
  const ghOccurrences = ghNorm
    ? todaySchedule.filter((o: any) => normId(o.ghId || o.gh_id) === ghNorm)
    : [];
  const relevantOcc =
    (reqSchedNorm
      ? ghOccurrences.find(
          (o: any) =>
            normId(o.scheduleId || o.schedule_id) === reqSchedNorm ||
            normId(o.pairedScheduleId) === reqSchedNorm
        )
      : null) ||
    ghOccurrences.find((o: any) => {
      const st = String(o.status || o.state || "").toUpperCase();
      return st === "PREPARING" || st === "READY_TO_SEND" || st === "DISTRIBUTING";
    }) ||
    (fertSched
      ? ghOccurrences.find(
          (o: any) =>
            normId(o.scheduleId || o.schedule_id) === normId(fertSched.id) ||
            (mixSched && normId(o.scheduleId || o.schedule_id) === normId(mixSched.id))
        )
      : null) ||
    null;

  // Resolve recipe if referenced
  const recipeRef =
    fertSched?.recipeId ||
    mixSched?.recipeId ||
    relevantOcc?.recipeName ||
    activeOrReadySlot?.scheduleName ||
    "";
  const matchedRecipe = effectiveGh?.recipes?.find(
    (r) =>
      (recipeRef && (normId(r.id) === normId(recipeRef) || normId(r.name) === normId(recipeRef)))
  );

  // Target Water Resolution (strictly authoritative: NO 50L / 80L / 20L fallback!)
  let targetWaterMl = 0;
  let source: AuthoritativeCycleConfig["source"] = "UNAVAILABLE";

  // Notice: If user edited a schedule's targetWaterL while modal is open in standby, schedule config reflects the edit immediately.
  // During an active live batch on hardware, live hardware targetRawWaterMl is authoritative unless schedule was explicitly selected & idle.
  const liveTargetMl = Number(
    live?.targetWaterMl ??
      live?.rawWaterTargetMl ??
      live?.recoveryPool?.targetRawWaterMl ??
      (live?.targetWaterL ? live.targetWaterL * 1000 : 0)
  );
  const slotTargetMl = Number(
    activeOrReadySlot?.deliveryTargetMl ??
      activeOrReadySlot?.delivery_target_ml ??
      (activeOrReadySlot?.targetWaterL ? activeOrReadySlot.targetWaterL * 1000 : 0)
  );
  const schedTargetMl = Number(
    (fertSched?.targetWaterL && fertSched.targetWaterL > 0 ? fertSched.targetWaterL * 1000 : 0) ||
      (mixSched?.targetWaterL && mixSched.targetWaterL > 0 ? mixSched.targetWaterL * 1000 : 0)
  );
  const occTargetMl = Number(
    relevantOcc?.targetWaterMl ??
      (relevantOcc?.targetWaterL && relevantOcc.targetWaterL > 0
        ? relevantOcc.targetWaterL * 1000
        : 0)
  );
  const recipeTargetMl = Number(
    matchedRecipe?.waterL && matchedRecipe.waterL > 0 ? matchedRecipe.waterL * 1000 : 0
  );

  if (reqSchedNorm && schedTargetMl > 0 && !liveMatchesGh) {
    targetWaterMl = Math.round(schedTargetMl);
    source = "SCHEDULE_CONFIG";
  } else if (liveMatchesGh && liveTargetMl > 0) {
    targetWaterMl = Math.round(liveTargetMl);
    source = "LIVE_BATCH";
  } else if (
    activeOrReadySlot &&
    (activeOrReadySlot.occupied || activeOrReadySlot.transferActive) &&
    slotTargetMl > 0 &&
    !reqSchedNorm
  ) {
    targetWaterMl = Math.round(slotTargetMl);
    source = "READY_SLOT";
  } else if (schedTargetMl > 0) {
    targetWaterMl = Math.round(schedTargetMl);
    source = "SCHEDULE_CONFIG";
  } else if (occTargetMl > 0) {
    targetWaterMl = Math.round(occTargetMl);
    source = "TODAY_OCCURRENCE";
  } else if (slotTargetMl > 0) {
    targetWaterMl = Math.round(slotTargetMl);
    source = "READY_SLOT";
  } else if (recipeTargetMl > 0) {
    targetWaterMl = Math.round(recipeTargetMl);
    source = "SCHEDULE_CONFIG";
  }

  const hasValidTarget = Number.isFinite(targetWaterMl) && targetWaterMl > 0;
  const targetWaterL = hasValidTarget ? Number((targetWaterMl / 1000).toFixed(2)) : null;

  // Dosing A & B resolution (strictly configured values, never fabricated from water * 4)
  const liveChA = Number(live?.dosingAml ?? live?.channels?.[0]?.requestedMl ?? live?.recoveryPool?.channels?.[0]?.requestedMl ?? 0);
  const liveChB = Number(live?.dosingBml ?? live?.channels?.[1]?.requestedMl ?? live?.recoveryPool?.channels?.[1]?.requestedMl ?? 0);
  const slotChA = Number(activeOrReadySlot?.dosingAml ?? activeOrReadySlot?.dosing_a_ml ?? 0);
  const slotChB = Number(activeOrReadySlot?.dosingBml ?? activeOrReadySlot?.dosing_b_ml ?? 0);
  const schedChA = Number(
    fertSched?.dosingAml ||
      fertSched?.dosingChannels?.[0]?.requestedMl ||
      mixSched?.dosingAml ||
      mixSched?.dosingChannels?.[0]?.requestedMl ||
      0
  );
  const schedChB = Number(
    fertSched?.dosingBml ||
      fertSched?.dosingChannels?.[1]?.requestedMl ||
      mixSched?.dosingBml ||
      mixSched?.dosingChannels?.[1]?.requestedMl ||
      0
  );
  const occChA = Number(relevantOcc?.dosingAml ?? 0);
  const occChB = Number(relevantOcc?.dosingBml ?? 0);
  const recChA = Number(matchedRecipe?.dosingAml || matchedRecipe?.dosingChannels?.[0]?.requestedMl || 0);
  const recChB = Number(matchedRecipe?.dosingBml || matchedRecipe?.dosingChannels?.[1]?.requestedMl || 0);

  let dosingAml = 0;
  let dosingBml = 0;
  if (reqSchedNorm && (schedChA > 0 || schedChB > 0) && !liveMatchesGh) {
    dosingAml = schedChA;
    dosingBml = schedChB;
  } else if (liveMatchesGh && (liveChA > 0 || liveChB > 0)) {
    dosingAml = liveChA;
    dosingBml = liveChB;
  } else if (activeOrReadySlot && (slotChA > 0 || slotChB > 0) && !reqSchedNorm) {
    dosingAml = slotChA;
    dosingBml = slotChB;
  } else if (schedChA > 0 || schedChB > 0) {
    dosingAml = schedChA;
    dosingBml = schedChB;
  } else if (occChA > 0 || occChB > 0) {
    dosingAml = occChA;
    dosingBml = occChB;
  } else if (recChA > 0 || recChB > 0) {
    dosingAml = recChA;
    dosingBml = recChB;
  }

  const thresholdRaw = Number(
    (liveMatchesGh ? live?.thresholdPercent ?? live?.recoveryPool?.thresholdPercent : undefined) ??
      activeOrReadySlot?.thresholdPercent ??
      relevantOcc?.thresholdPercent ??
      20
  );
  const thresholdPercent =
    Number.isFinite(thresholdRaw) && thresholdRaw > 0 && thresholdRaw <= 100
      ? thresholdRaw
      : 20;
  const thresholdWaterMl = hasValidTarget ? Math.round((targetWaterMl * thresholdPercent) / 100) : 0;
  const thresholdWaterL = hasValidTarget ? Number((thresholdWaterMl / 1000).toFixed(2)) : null;

  const postMixDurationSec = Math.max(
    0,
    Number(
      (liveMatchesGh ? live?.postMixDurationSec ?? live?.recoveryPool?.postMixDurationSec : undefined) ??
        activeOrReadySlot?.postMixDurationSec ??
        relevantOcc?.postMixDurationSec ??
        0
    ) || 0
  );

  const fertigationTimeStr =
    fertSched?.time ||
    mixSched?.targetFertigationTime ||
    formatClockFromEpoch(activeOrReadySlot?.scheduledFertigationTs) ||
    (relevantOcc && isFertigationActionOcc(relevantOcc)
      ? relevantOcc.timeStr || formatClockFromEpoch(relevantOcc.scheduledTimestamp)
      : null) ||
    null;

  const mixingTimeStr =
    mixSched?.time ||
    (relevantOcc && isMixingActionOcc(relevantOcc)
      ? relevantOcc.timeStr || formatClockFromEpoch(relevantOcc.scheduledTimestamp)
      : null) ||
    null;

  const recipeName =
    matchedRecipe?.name ||
    (fertSched?.name ? fertSched.name : null) ||
    activeOrReadySlot?.scheduleName ||
    relevantOcc?.scheduleName ||
    (liveMatchesGh ? live?.recipeName || null : null);

  const actualWaterMl = liveMatchesGh
    ? Number(live?.actualWaterMl ?? live?.rawWaterActualMl ?? live?.recoveryPool?.actualRawWaterMl ?? 0)
    : Number(
        activeOrReadySlot?.transferDeliveredMl ??
          activeOrReadySlot?.actualRawWaterMl ??
          relevantOcc?.deliveredVolumeMl ??
          relevantOcc?.actualWaterMl ??
          0
      );

  const volumeMeasured = liveMatchesGh
    ? Boolean(live?.volumeMeasured ?? (live?.rawWaterPulses > 0 || actualWaterMl > 0))
    : Boolean(
        activeOrReadySlot?.transferVolumeMeasured ??
          activeOrReadySlot?.rawVolumeMeasured ??
          relevantOcc?.volumeMeasured
      );

  const actualDurationSec =
    Number(
      activeOrReadySlot?.mixingDurationSec ??
        relevantOcc?.mixingDurationSec ??
        0
    ) || undefined;

  return {
    ghId,
    scheduleId: fertSched?.id || mixSched?.id || params.scheduleId || null,
    linkedScheduleId: (fertSched as any)?.linkedScheduleId || (mixSched as any)?.linkedScheduleId || null,
    scheduleName: fertSched?.name || mixSched?.name || activeOrReadySlot?.scheduleName || null,
    occurrenceId:
      (liveMatchesGh ? live?.occurrenceId || live?.occurrence_id : null) ||
      activeOrReadySlot?.occurrenceId ||
      activeOrReadySlot?.occurrence_id ||
      relevantOcc?.occurrenceId ||
      relevantOcc?.occurrence_id ||
      null,
    batchId:
      (liveMatchesGh ? live?.batchId || live?.batch_id || live?.recoveryPool?.batchId || live?.recoveryPool?.batch_id : null) ||
      activeOrReadySlot?.batchId ||
      activeOrReadySlot?.batch_id ||
      relevantOcc?.batchId ||
      relevantOcc?.batch_id ||
      null,
    hasValidTarget,
    targetWaterMl,
    targetWaterL,
    dosingAml,
    dosingBml,
    hasValidDosing: dosingAml > 0 || dosingBml > 0,
    thresholdPercent,
    thresholdWaterMl,
    thresholdWaterL,
    postMixDurationSec,
    recipeName,
    fertigationTimeStr,
    mixingTimeStr,
    actualWaterMl: Math.max(0, actualWaterMl),
    volumeMeasured,
    actualDurationSec,
    source,
  };
}

function stateToStepStatus(
  state: MixingLifecyclePhaseState
): "COMPLETED" | "RUNNING" | "WAITING" | "FAILED" | "CANCELLED" {
  if (state === "COMPLETED") return "COMPLETED";
  if (state === "ACTIVE") return "RUNNING";
  if (state === "CANCELLED") return "CANCELLED";
  if (state === "FAILED") return "FAILED";
  return "WAITING";
}

function stateToStatusLabel(state: MixingLifecyclePhaseState): string {
  if (state === "ACTIVE") return "Aktif";
  if (state === "COMPLETED") return "Selesai";
  if (state === "FAILED") return "Gagal";
  if (state === "CANCELLED") return "Dibatalkan";
  return "Menunggu";
}

/**
 * Derives the 4 authoritative mixing & fertigation phases for a Greenhouse:
 * 1. Persiapan Air Baku
 * 2. Dosing Dimasukkan
 * 3. Waiting for Fertigate
 * 4. Fertigasi
 *
 * Strictly driven by firmware state (`liveStatus`, `activeDeliveries`, `todaySchedule`) — never local timers.
 */
export function deriveFourMixingFertigationPhases(params: {
  ghId: string;
  scheduleId?: string | null;
  selectedScheduleId?: string | null;
  schedules?: FertigationSchedule[];
  greenhouse?: Greenhouse | null;
  gh?: Greenhouse | null;
  liveStatus?: any;
  activeDeliveries?: any[];
  todaySchedule?: any[];
  queuedBatches?: any[];
  currentMinutes?: number;
  currentDate?: Date | string;
  currentEpochSec?: number;
}): FourPhaseLifecycleSummary {
  const config = resolveAuthoritativeCycleConfig(params);
  const ghNorm = normId(params.ghId);
  const live = params.liveStatus;
  const todaySchedule = Array.isArray(params.todaySchedule) ? params.todaySchedule : [];
  const activeDeliveries = Array.isArray(params.activeDeliveries)
    ? params.activeDeliveries
    : Array.isArray(live?.activeDeliveries)
    ? live.activeDeliveries
    : [];

  const fwPhase = String(live?.currentPhase || live?.mixingPhase || live?.runtimeState || live?.state || "IDLE").toUpperCase();
  const isRecoveryForGh =
    Boolean(
      live?.recoveryRequired ||
        fwPhase === "RECOVERY_HOLD" ||
        fwPhase === "FERT_STATE_RECOVERY_HOLD" ||
        fwPhase === "PAUSED" ||
        live?.recoveryPool?.isActive
    ) && normId(live?.recoveryPool?.ghId || live?.ghId) === ghNorm;

  const isLiveMixingForGh =
    !isRecoveryForGh &&
    (fwPhase === "PRECHECK" ||
      fwPhase === "FILLING" ||
      fwPhase === "MIXING_PHASE_FILLING_WATER" ||
      fwPhase === "DOSING" ||
      fwPhase === "MIXING_PHASE_DOSING" ||
      fwPhase === "FINAL_MIXING" ||
      fwPhase === "MIXING_PHASE_POST_MIX" ||
      fwPhase === "MIXING" ||
      fwPhase === "FERT_STATE_MIXING") &&
    normId(live?.ghId) === ghNorm;

  const ghSlots = activeDeliveries.filter(
    (s: any) => s && (!ghNorm || normId(s.ghId || s.gh_id) === ghNorm)
  );

  const targetSchedNorm = normId(config.scheduleId);

  // Helper: check if a delivery slot strictly matches the current target cycle
  const slotMatchesCycle = (s: any) => {
    if (!s) return false;
    const sSched = normId(s.scheduleId || s.schedule_id);
    const sOcc = normId(s.occurrenceId || s.occurrence_id);
    const sBatch = normId(s.batchId || s.batch_id);

    // If cycle targets a specific schedule, check direct schedule match
    if (targetSchedNorm) {
      if (sSched && (sSched === targetSchedNorm || (config.linkedScheduleId && sSched === normId(config.linkedScheduleId)))) {
        return true;
      }
      if (config.occurrenceId && sOcc && sOcc === normId(config.occurrenceId)) {
        return true;
      }
      if (config.batchId && sBatch && sBatch === normId(config.batchId)) {
        return true;
      }
      // If the slot has an explicit schedule that differs from target schedule, it's from another cycle!
      if (sSched && sSched !== targetSchedNorm) {
        return false;
      }
      // If slot has an occurrenceId that doesn't match config's occurrence, it's from another cycle!
      if (config.occurrenceId && sOcc && sOcc !== normId(config.occurrenceId)) {
        return false;
      }
      // If target schedule is in the future and slot has no explicit link, do not assume it belongs to future schedule
      return false;
    }

    // If no target schedule was requested, slot matches if it belongs to this GH
    return true;
  };

  const deliveringSlot = ghSlots.find(
    (s: any) =>
      (s.transferActive === true || String(s.state || s.status || "").toUpperCase() === "DISTRIBUTING") &&
      slotMatchesCycle(s)
  );

  const readySlot = ghSlots.find(
    (s: any) =>
      s.occupied !== false &&
      !s.transferActive &&
      (String(s.state || s.status || "").toUpperCase() === "READY_TO_SEND" || String(s.state || s.status || "").toUpperCase() === "READY") &&
      slotMatchesCycle(s)
  );

  const faultedSlot = ghSlots.find(
    (s: any) =>
      (String(s.state || s.status || "").toUpperCase() === "FAULTED" || String(s.state || s.status || "").toUpperCase() === "FAILED" || Boolean(s.fault)) &&
      slotMatchesCycle(s)
  );

  const completedSlot = ghSlots.find(
    (s: any) =>
      (String(s.state || s.status || "").toUpperCase() === "COMPLETE" || String(s.state || s.status || "").toUpperCase() === "COMPLETED") &&
      slotMatchesCycle(s)
  );

  // Pair occurrences for this GH (chronologically most relevant cycle)
  const ghOccs = todaySchedule.filter((o: any) => normId(o.ghId || o.gh_id) === ghNorm);
  const mixOccs = ghOccs.filter(isMixingActionOcc);
  const fertOccs = ghOccs.filter(isFertigationActionOcc);

  // Prioritize occurrences for the active/configured schedule; never fall back to finished occurrences of other cycles
  const activeMixOcc =
    (targetSchedNorm
      ? mixOccs.find(
          (o: any) =>
            normId(o.scheduleId || o.schedule_id) === targetSchedNorm ||
            normId(o.pairedScheduleId) === targetSchedNorm
        )
      : null) ||
    (isLiveMixingForGh || isRecoveryForGh
      ? mixOccs.find((o: any) => String(o.status || o.state).toUpperCase() === "PREPARING")
      : null) ||
    (!targetSchedNorm
      ? mixOccs.find((o: any) => String(o.status || o.state).toUpperCase() === "PREPARING") ||
        mixOccs.filter((o: any) => ["COMPLETED", "FAILED"].includes(String(o.status || o.state).toUpperCase())).at(-1)
      : null) ||
    null;

  const activeFertOcc =
    (targetSchedNorm
      ? fertOccs.find(
          (o: any) =>
            normId(o.scheduleId || o.schedule_id) === targetSchedNorm ||
            normId(o.pairedScheduleId) === targetSchedNorm
        )
      : null) ||
    (Boolean(deliveringSlot)
      ? fertOccs.find((o: any) => String(o.status || o.state).toUpperCase() === "DISTRIBUTING")
      : null) ||
    (activeMixOcc && (String(activeMixOcc.status || activeMixOcc.state).toUpperCase() === "PREPARING" || String(activeMixOcc.status || activeMixOcc.state).toUpperCase() === "COMPLETED")
      ? fertOccs.find(
          (fo: any) =>
            (activeMixOcc.pairedScheduleId && normId(fo.scheduleId || fo.schedule_id) === normId(activeMixOcc.pairedScheduleId)) ||
            (fo.pairedScheduleId && normId(fo.pairedScheduleId) === normId(activeMixOcc.scheduleId || activeMixOcc.schedule_id)) ||
            (activeMixOcc.batchId && fo.batchId && fo.batchId === activeMixOcc.batchId)
        )
      : null) ||
    (!targetSchedNorm
      ? fertOccs.find((o: any) =>
          ["DISTRIBUTING", "READY_TO_SEND", "PREPARING"].includes(String(o.status || o.state).toUpperCase())
        ) ||
        fertOccs.filter((o: any) => ["COMPLETED", "FAILED"].includes(String(o.status || o.state).toUpperCase())).at(-1)
      : null) ||
    null;

  const isLiveDeliveringForGh =
    Boolean(deliveringSlot) ||
    String(activeFertOcc?.status || activeFertOcc?.state || "").toUpperCase() === "DISTRIBUTING" ||
    ((fwPhase === "DELIVERING" || fwPhase === "FERTIGATING" || live?.state === "FERT_STATE_DELIVERING") &&
      normId(live?.ghId) === ghNorm);

  const targetLabel = config.hasValidTarget ? `${config.targetWaterL} L` : "Data belum tersedia";
  const thresholdLabel = config.hasValidTarget
    ? `Threshold ${config.thresholdPercent}% (${config.thresholdWaterL} L)`
    : `Threshold ${config.thresholdPercent}%`;

  const dosTargetText = config.hasValidDosing
    ? `Nutrisi A: ${config.dosingAml} mL • Nutrisi B: ${config.dosingBml} mL`
    : "Target dosing belum dikonfigurasi";

  // Default 4 WAITING phases
  let p1State: MixingLifecyclePhaseState = "WAITING";
  let p1Desc = config.hasValidTarget
    ? `Target air baku: ${targetLabel} • ${thresholdLabel}`
    : "Target air baku belum tersedia pada jadwal aktif";
  let p1Details = thresholdLabel;
  let p1Progress: number | undefined;
  let p1Err: string | undefined;
  let p1Reason: string | undefined;

  let p2State: MixingLifecyclePhaseState = "WAITING";
  let p2Desc = `${dosTargetText} (Agitasi pompa mixing simultan)`;
  let p2Details = config.hasValidDosing ? `A:${config.dosingAml}mL B:${config.dosingBml}mL` : undefined;
  let p2Progress: number | undefined;
  let p2Err: string | undefined;
  let p2Reason: string | undefined;

  let p3State: MixingLifecyclePhaseState = "WAITING";
  let p3Desc = config.fertigationTimeStr
    ? `Menunggu batch siap untuk jadwal fertigasi pukul ${config.fertigationTimeStr}`
    : "Menunggu peracikan selesai sebelum penyaluran";
  let p3Details = config.fertigationTimeStr ? `Jadwal ${config.fertigationTimeStr}` : undefined;

  let p4State: MixingLifecyclePhaseState = "WAITING";
  let p4Desc = config.fertigationTimeStr
    ? `Penyaluran ke tanaman dijadwalkan pukul ${config.fertigationTimeStr}`
    : "Menunggu prasyarat batch siap & waktu penyaluran";
  let p4Details: string | undefined;
  let p4Progress: number | undefined;
  let p4Err: string | undefined;
  let p4Reason: string | undefined;

  let overallStage: FourPhaseLifecycleSummary["overallStage"] = "IDLE";
  let isCatchUpActive = false;

  // ---------------------------------------------------------------------------
  // CASE 1: Live Mixing OR Safe Recovery Hold on this GH
  // ---------------------------------------------------------------------------
  if (isLiveMixingForGh || isRecoveryForGh) {
    const pool = isRecoveryForGh ? live?.recoveryPool : null;
    const actualMl = Math.max(
      0,
      Number(pool?.actualRawWaterMl ?? live?.actualWaterMl ?? live?.rawWaterActualMl ?? 0)
    );
    const actualL = (actualMl / 1000).toFixed(1);
    const hasMeasuredFlow = Boolean(
      live?.volumeMeasured ?? (live?.rawWaterPulses > 0 || actualMl > 0)
    );
    const rawFillPct =
      config.targetWaterMl > 0
        ? Math.min(100, Math.round((actualMl / config.targetWaterMl) * 100))
        : 0;

    const thresholdReached = Boolean(
      live?.thresholdReached ??
        (config.thresholdWaterMl > 0 && actualMl >= config.thresholdWaterMl) ??
        (fwPhase === "DOSING" || fwPhase === "MIXING_PHASE_DOSING" || fwPhase === "FINAL_MIXING" || fwPhase === "MIXING_PHASE_POST_MIX")
    );
    const rawWaterCompleted = Boolean(
      live?.rawWaterCompleted ??
        (config.targetWaterMl > 0 && actualMl >= config.targetWaterMl) ??
        (fwPhase === "FINAL_MIXING" || fwPhase === "MIXING_PHASE_POST_MIX")
    );

    const channels: any[] = Array.isArray(pool?.channels)
      ? pool.channels
      : Array.isArray(live?.channels)
      ? live.channels
      : [];
    const activeChannels = channels.filter((c) => Number(c?.requestedMl ?? 0) > 0);
    const allChannelsDone =
      Boolean(live?.allDosingCompleted) ||
      (activeChannels.length > 0 && activeChannels.every((c) => Boolean(c.completed))) ||
      fwPhase === "FINAL_MIXING" ||
      fwPhase === "MIXING_PHASE_POST_MIX";

    // Compute channel dosing progress if firmware provides runtime/actualMl
    let dosingPct: number | undefined;
    if (activeChannels.length > 0) {
      let totalReq = 0;
      let totalAct = 0;
      for (const ch of activeChannels) {
        const req = Number(ch.requestedMl ?? 0);
        totalReq += req;
        if (ch.completed) {
          totalAct += req;
        } else if (Number(ch.actualMl ?? 0) > 0) {
          totalAct += Math.min(req, Number(ch.actualMl));
        } else if (Number(ch.expectedRuntimeMs ?? 0) > 0 && Number(ch.actualRuntimeMs ?? 0) > 0) {
          totalAct += Math.min(req, (Number(ch.actualRuntimeMs) / Number(ch.expectedRuntimeMs)) * req);
        }
      }
      if (totalReq > 0) {
        dosingPct = Math.min(100, Math.round((totalAct / totalReq) * 100));
      }
    }

    // Phase 1: Persiapan Air Baku
    if (rawWaterCompleted) {
      p1State = "COMPLETED";
      p1Desc = hasMeasuredFlow
        ? `Air baku selesai: ${actualL} L / ${targetLabel} (${thresholdLabel})`
        : `Pengisian air baku selesai (Target: ${targetLabel})`;
      p1Details = hasMeasuredFlow ? `${actualL} / ${targetLabel}` : `Target ${targetLabel}`;
      p1Progress = 100;
    } else {
      p1State = "ACTIVE";
      p1Desc = isRecoveryForGh
        ? `Terjeda aman pada ${actualL} L / ${targetLabel} (${thresholdLabel})`
        : `Mengisi air baku: ${actualL} L / ${targetLabel} • ${thresholdLabel}${thresholdReached ? " (Tercapai)" : ""}`;
      p1Details = config.hasValidTarget ? `${actualL} / ${targetLabel} (${rawFillPct}%)` : `${actualL} L`;
      p1Progress = rawFillPct;
    }

    // Phase 2: Dosing Dimasukkan (simultaneous with mixing pump once threshold reached!)
    const isPostMixRunning =
      fwPhase === "FINAL_MIXING" || fwPhase === "MIXING_PHASE_POST_MIX";
    const dosingStarted =
      thresholdReached ||
      fwPhase === "DOSING" ||
      fwPhase === "MIXING_PHASE_DOSING" ||
      activeChannels.some((c) => Boolean(c.isRunning) || Number(c.actualRuntimeMs ?? 0) > 0);

    if (allChannelsDone && !isPostMixRunning) {
      p2State = "COMPLETED";
      p2Desc = `Dosing selesai (${dosTargetText}) • Agitasi homogen`;
      p2Details = "Dosing tuntas";
      p2Progress = 100;
    } else if (dosingStarted || isPostMixRunning) {
      p2State = "ACTIVE";
      p2Desc = isPostMixRunning
        ? `Dosing selesai (${dosTargetText}) • Pengadukan akhir ${config.postMixDurationSec}s berjalan`
        : `${dosTargetText} • Injeksi simultan bersama pompa mixing${!rawWaterCompleted ? " & pengisian air" : ""}`;
      p2Details =
        dosingPct !== undefined
          ? `Progres Dosing ${dosingPct}%`
          : isRecoveryForGh
          ? "Safe Hold"
          : "Injeksi Aktif";
      p2Progress = isPostMixRunning ? 95 : dosingPct;
    } else {
      p2State = "WAITING";
      p2Desc = `${dosTargetText} • Menunggu air baku mencapai ${thresholdLabel}`;
      p2Details = `Menunggu ${config.thresholdPercent}%`;
    }

    overallStage = isRecoveryForGh
      ? "PAUSED"
      : p2State === "ACTIVE"
      ? "DOSING_INJECTION"
      : "RAW_WATER_PREP";
  }
  // ---------------------------------------------------------------------------
  // CASE 2: Fertigation Water Transfer is ACTUALLY RUNNING for this GH
  // (Must take precedence over READY_TO_SEND so catch-up never stays stuck on Waiting!)
  // ---------------------------------------------------------------------------
  else if (isLiveDeliveringForGh) {
    const nowSec = params.currentEpochSec ?? Math.floor(Date.now() / 1000);
    const schedTs = Number(
      deliveringSlot?.scheduledFertigationTs || activeFertOcc?.scheduledTimestamp || 0
    );
    isCatchUpActive = schedTs > 0 && nowSec > schedTs + 60;

    const rawActualMl = Number(deliveringSlot?.actualRawWaterMl ?? config.actualWaterMl ?? 0);
    const rawMeasured = Boolean(deliveringSlot?.rawVolumeMeasured ?? config.volumeMeasured);
    p1State = "COMPLETED";
    p1Desc =
      rawMeasured && rawActualMl > 0
        ? `Air baku selesai: ${(rawActualMl / 1000).toFixed(1)} L / ${targetLabel}`
        : `Persiapan air baku selesai (Target: ${targetLabel})`;
    p1Details = "Selesai";

    p2State = "COMPLETED";
    p2Desc = `Dosing nutrisi selesai (${dosTargetText})`;
    p2Details = "Selesai";

    p3State = "COMPLETED";
    p3Desc = isCatchUpActive
      ? "Batch siap setelah jadwal tiba • Langsung disalurkan (kebijakan Catch-Up)"
      : "Batch siap & waktu fertigasi tiba • Penyaluran dimulai";
    p3Details = isCatchUpActive ? "Catch-Up Aktif" : "Siap → Kirim";

    const delivMl = Number(deliveringSlot?.transferDeliveredMl ?? 0);
    const delivMeasured = Boolean(deliveringSlot?.transferVolumeMeasured);
    const elapsedSec = Number(deliveringSlot?.transferElapsedSec ?? 0);
    const pumpId = deliveringSlot?.deliveryPumpId || "pump_dist";

    p4State = "ACTIVE";
    p4Desc = delivMeasured && delivMl > 0
      ? `Menyalurkan larutan ke tanaman: ${(delivMl / 1000).toFixed(1)} L terkirim (${pumpId})`
      : `Pompa fertigasi (${pumpId}) aktif menyalurkan larutan ke tanaman${elapsedSec > 0 ? ` (${elapsedSec}s)` : ""}`;
    p4Details = delivMeasured && delivMl > 0 ? `${(delivMl / 1000).toFixed(1)} L terkirim` : "Transfer Aktif";
    if (delivMeasured && config.targetWaterMl > 0) {
      p4Progress = Math.min(100, Math.round((delivMl / config.targetWaterMl) * 100));
    }
    overallStage = "FERTIGATING";
  }
  // ---------------------------------------------------------------------------
  // CASE 3: Batch Mixing Completed & Registered Ready — Waiting for Fertigation Time
  // ---------------------------------------------------------------------------
  else if (
    (readySlot ||
      (String(activeFertOcc?.status || activeFertOcc?.state || "").toUpperCase() === "READY_TO_SEND" &&
        (!targetSchedNorm ||
          normId(activeFertOcc?.scheduleId || activeFertOcc?.schedule_id) === targetSchedNorm ||
          normId(activeFertOcc?.pairedScheduleId) === targetSchedNorm))) &&
    (!live?.isDry && live?.floatLowerOk !== false)
  ) {
    const rawActualMl = Number(readySlot?.actualRawWaterMl ?? config.actualWaterMl ?? 0);
    const rawMeasured = Boolean(readySlot?.rawVolumeMeasured ?? config.volumeMeasured);

    p1State = "COMPLETED";
    p1Desc =
      rawMeasured && rawActualMl > 0
        ? `Air baku siap di tangki: ${(rawActualMl / 1000).toFixed(1)} L / ${targetLabel}`
        : `Air baku siap di tangki (Target: ${targetLabel})`;
    p1Details = "Selesai";

    p2State = "COMPLETED";
    p2Desc = `Dosing nutrisi tuntas (${dosTargetText})`;
    p2Details = "Selesai";

    p3State = "ACTIVE";
    p3Desc = config.fertigationTimeStr
      ? `Batch terdaftar & siap kirim • Menunggu waktu fertigasi pukul ${config.fertigationTimeStr}`
      : "Batch terdaftar & siap kirim • Menunggu pemicu jadwal fertigasi";
    p3Details = config.fertigationTimeStr ? `Tunggu ${config.fertigationTimeStr}` : "Batch Siap";

    p4State = "WAITING";
    p4Desc = config.fertigationTimeStr
      ? `Menunggu jadwal penyaluran pukul ${config.fertigationTimeStr}`
      : "Belum dimulai (menunggu jadwal penyaluran)";
    p4Details = "Menunggu";

    overallStage = "WAITING_FOR_FERTIGATE";
  }
  // ---------------------------------------------------------------------------
  // CASE 4: Terminal Failure / Cancellation or Completed Cycle Today
  // ---------------------------------------------------------------------------
  else {
    const mixStatus = String(activeMixOcc?.status || activeMixOcc?.state || "").toUpperCase();
    const fertStatus = String(activeFertOcc?.status || activeFertOcc?.state || "").toUpperCase();
    const mixErr = activeMixOcc?.errorCode || undefined;
    const fertErr = faultedSlot?.fault || activeFertOcc?.errorCode || undefined;

    if (faultedSlot || (fertStatus === "FAILED" && (mixStatus === "COMPLETED" || Boolean(faultedSlot)))) {
      // Mixing succeeded, but Fertigation transfer failed!
      const isCancelled = isOperatorCancelledOrSupersededCode(fertErr);
      const reason = humanizeCycleFailureReason(fertErr);
      p1State = "COMPLETED";
      p1Desc = `Air baku selesai (Target: ${targetLabel})`;
      p1Details = "Selesai";

      p2State = "COMPLETED";
      p2Desc = `Dosing nutrisi selesai (${dosTargetText})`;
      p2Details = "Selesai";

      p3State = "COMPLETED";
      p3Desc = "Batch telah masuk ke tahap penyaluran";
      p3Details = "Selesai";

      p4State = isCancelled ? "CANCELLED" : "FAILED";
      p4Desc = `${isCancelled ? "Penyaluran dibatalkan" : "Penyaluran gagal"}: ${reason}`;
      p4Details = isCancelled ? "Dibatalkan" : "Gagal";
      p4Err = fertErr;
      p4Reason = reason;
      overallStage = isCancelled ? "CANCELLED" : "FAILED";
    } else if (mixStatus === "FAILED") {
      // Mixing itself failed -> NEVER claim batch ready (Phase 3) or fertigation success (Phase 4)!
      const isCancelled = isOperatorCancelledOrSupersededCode(mixErr);
      const reason = humanizeCycleFailureReason(mixErr);
      const errUpper = String(mixErr || "").toUpperCase();
      const failedAtDosing = errUpper.includes("DOSING");

      if (failedAtDosing) {
        p1State = activeMixOcc?.actualWaterMl >= config.targetWaterMl && config.targetWaterMl > 0 ? "COMPLETED" : "FAILED";
        p2State = isCancelled ? "CANCELLED" : "FAILED";
        p2Desc = `${isCancelled ? "Dosing dibatalkan" : "Dosing gagal"}: ${reason}`;
        p2Details = isCancelled ? "Dibatalkan" : "Gagal";
        p2Err = mixErr;
        p2Reason = reason;
      } else {
        p1State = isCancelled ? "CANCELLED" : "FAILED";
        p1Desc = `${isCancelled ? "Persiapan air baku dibatalkan" : "Persiapan air baku gagal"}: ${reason}`;
        p1Details = isCancelled ? "Dibatalkan" : "Gagal";
        p1Err = mixErr;
        p1Reason = reason;
      }
      p3State = "WAITING";
      p3Desc = "Batch tidak siap karena proses mixing tidak tuntas";
      p4State = fertStatus === "FAILED" ? (isOperatorCancelledOrSupersededCode(fertErr) ? "CANCELLED" : "FAILED") : "WAITING";
      if (fertStatus === "FAILED") {
        p4Desc = `Penyaluran tidak dijalankan: ${humanizeCycleFailureReason(fertErr || mixErr)}`;
        p4Err = fertErr || mixErr;
      }
      overallStage = isCancelled ? "CANCELLED" : "FAILED";
    } else if (fertStatus === "FAILED") {
      const isCancelled = isOperatorCancelledOrSupersededCode(fertErr);
      const reason = humanizeCycleFailureReason(fertErr);
      p4State = isCancelled ? "CANCELLED" : "FAILED";
      p4Desc = `${isCancelled ? "Jadwal dilewati/dibatalkan" : "Fertigasi gagal"}: ${reason}`;
      p4Details = isCancelled ? "Dibatalkan" : "Gagal";
      p4Err = fertErr;
      p4Reason = reason;
      overallStage = isCancelled ? "CANCELLED" : "FAILED";
    } else if (
      completedSlot ||
      (fertStatus === "COMPLETED" &&
        (!targetSchedNorm ||
          normId(activeFertOcc?.scheduleId || activeFertOcc?.schedule_id) === targetSchedNorm ||
          normId(activeFertOcc?.pairedScheduleId) === targetSchedNorm))
    ) {
      const delivMl = Number(
        completedSlot?.transferDeliveredMl ?? activeFertOcc?.deliveredVolumeMl ?? 0
      );
      const delivMeasured = Boolean(
        completedSlot?.transferVolumeMeasured ?? activeFertOcc?.volumeMeasured
      );
      p1State = "COMPLETED";
      p1Desc = `Persiapan air baku selesai (${targetLabel})`;
      p1Details = "Selesai";

      p2State = "COMPLETED";
      p2Desc = `Dosing nutrisi selesai (${dosTargetText})`;
      p2Details = "Selesai";

      p3State = "COMPLETED";
      p3Desc = "Batch telah disalurkan sesuai jadwal";
      p3Details = "Selesai";

      p4State = "COMPLETED";
      p4Desc =
        delivMeasured && delivMl > 0
          ? `Fertigasi tuntas: ${(delivMl / 1000).toFixed(1)} L terukur terkirim ke tanaman`
          : `Fertigasi tuntas ke tanaman (Target batch: ${targetLabel})`;
      p4Details = "Selesai";
      overallStage = "COMPLETED";
    } else if (
      mixStatus === "COMPLETED" &&
      Boolean(activeMixOcc) &&
      (!targetSchedNorm ||
        normId(activeMixOcc?.scheduleId || activeMixOcc?.schedule_id) === targetSchedNorm ||
        normId(activeMixOcc?.pairedScheduleId) === targetSchedNorm) &&
      fertStatus !== "COMPLETED" &&
      fertStatus !== "DISTRIBUTING" &&
      (!live?.isDry && live?.floatLowerOk !== false)
    ) {
      // Mixing occurrence finished and waiting for fertigation occurrence
      p1State = "COMPLETED";
      p1Desc = `Persiapan air baku selesai (${targetLabel})`;
      p1Details = "Selesai";

      p2State = "COMPLETED";
      p2Desc = `Dosing nutrisi selesai (${dosTargetText})`;
      p2Details = "Selesai";

      p3State = "ACTIVE";
      p3Desc = config.fertigationTimeStr
        ? `Batch siap • Menunggu jadwal fertigasi pukul ${config.fertigationTimeStr}`
        : "Batch siap • Menunggu jadwal fertigasi";
      p3Details = config.fertigationTimeStr ? `Tunggu ${config.fertigationTimeStr}` : "Batch Siap";

      overallStage = "WAITING_FOR_FERTIGATE";
    }
  }

  const phases: [
    MixingLifecyclePhaseItem,
    MixingLifecyclePhaseItem,
    MixingLifecyclePhaseItem,
    MixingLifecyclePhaseItem,
  ] = [
    {
      id: "RAW_WATER_PREP",
      stepNumber: 1,
      phaseNumber: 1,
      phaseKey: "RAW_WATER_PREP",
      name: "Persiapan Air Baku",
      title: "Persiapan Air Baku",
      state: p1State,
      status: p1State,
      statusLabel: stateToStatusLabel(p1State),
      stepStatus: stateToStepStatus(p1State),
      description: p1Desc,
      primaryMetric: p1Desc,
      details: p1Details,
      secondaryDetail: p1Reason || p1Details,
      progressPct: p1Progress,
      errorCode: p1Err,
      failureReason: p1Reason,
    },
    {
      id: "DOSING_INJECTION",
      stepNumber: 2,
      phaseNumber: 2,
      phaseKey: "DOSING_INJECTION",
      name: "Dosing Dimasukkan",
      title: "Dosing Dimasukkan",
      state: p2State,
      status: p2State,
      statusLabel: stateToStatusLabel(p2State),
      stepStatus: stateToStepStatus(p2State),
      description: p2Desc,
      primaryMetric: p2Desc,
      details: p2Details,
      secondaryDetail: p2Reason || p2Details,
      progressPct: p2Progress,
      errorCode: p2Err,
      failureReason: p2Reason,
    },
    {
      id: "WAITING_FOR_FERTIGATE",
      stepNumber: 3,
      phaseNumber: 3,
      phaseKey: "WAITING_FOR_FERTIGATE",
      name: "Waiting for Fertigate",
      title: "Waiting for Fertigate",
      state: p3State,
      status: p3State,
      statusLabel: stateToStatusLabel(p3State),
      stepStatus: stateToStepStatus(p3State),
      description: p3Desc,
      primaryMetric: p3Desc,
      details: p3Details,
      secondaryDetail: p3Details,
    },
    {
      id: "FERTIGATION_DELIVERY",
      stepNumber: 4,
      phaseNumber: 4,
      phaseKey: "FERTIGATION_DELIVERY",
      name: "Fertigasi",
      title: "Fertigasi",
      state: p4State,
      status: p4State,
      statusLabel: stateToStatusLabel(p4State),
      stepStatus: stateToStepStatus(p4State),
      description: p4Desc,
      primaryMetric: p4Desc,
      details: p4Details,
      secondaryDetail: p4Reason || p4Details,
      progressPct: p4Progress,
      errorCode: p4Err,
      failureReason: p4Reason,
    },
  ];

  const activePhaseObj = phases.find((ph) => ph.state === "ACTIVE");
  const activePhaseIndex = activePhaseObj ? activePhaseObj.phaseNumber : null;
  const isCycleFailed = overallStage === "FAILED";
  const isCycleCompleted = overallStage === "COMPLETED";
  const failureReason = p4Reason || p2Reason || p1Reason || undefined;

  const overallHeadline =
    overallStage === "RAW_WATER_PREP"
      ? "Fase 1 Aktif — Persiapan Air Baku"
      : overallStage === "DOSING_INJECTION"
      ? "Fase 2 Aktif — Dosing Nutrisi & Agitasi"
      : overallStage === "WAITING_FOR_FERTIGATE"
      ? "Fase 3 Aktif — Waiting for Fertigate"
      : overallStage === "FERTIGATING"
      ? "Fase 4 Aktif — Penyaluran Fertigasi"
      : overallStage === "COMPLETED"
      ? "Siklus Selesai"
      : overallStage === "PAUSED"
      ? "Siklus Terjeda (Menunggu Pemulihan)"
      : overallStage === "FAILED"
      ? "Siklus Gagal"
      : overallStage === "CANCELLED"
      ? "Siklus Dibatalkan / Dilewati"
      : "Standby";

  return {
    ghId: params.ghId,
    hasActiveOrRecentCycle: overallStage !== "IDLE",
    overallStage,
    overallHeadline,
    activePhaseIndex,
    isCycleFailed,
    isCycleCompleted,
    failureReason,
    isCatchUpActive,
    config,
    phases,
  };
}

// ============================================================================
// Pure Operational Log Builder & Deduplicator (Shared with Log Container & Tests)
// ============================================================================

export interface CleanOperationalLogEntry {
  id: string;
  dedupKey: string;
  cycleKey: string;
  occurrenceId?: string;
  batchId?: string;
  timestampMs: number;
  timestamp: string;
  type: "MIXING" | "FERTIGATION";
  outcome: "SUKSES" | "GAGAL" | "TERLEWAT" | "DIBATALKAN";
  ghId: string;
  ghCode: string;
  ghName: string;
  scheduleName: string | null;
  targetWaterL: number | null;
  measuredWaterL: number | null;
  volumeMeasured: boolean;
  dosingAml: number | null;
  dosingBml: number | null;
  ratioTargetAmlPerL: number | null;
  ratioTargetBmlPerL: number | null;
  ratioActualAmlPerL: number | null;
  ratioActualBmlPerL: number | null;
  durationSec: number | null;
  failureStage?: string;
  errorCode?: string;
  failureReason?: string;
  affectedComponent?: string;
  deliveryPumpId?: string;
  isDiagnosticOnly: boolean;
  isSuperseded?: boolean;
  isLatestForGh?: boolean;
  rawCode?: string;
  rawMessage?: string;
  source: "ESP32_EVENT" | "ESP32_OCCURRENCE" | "ESP32_DELIVERY" | "STORED_HISTORY";
}

function parseKvFromMessage(msg?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!msg || typeof msg !== "string") return out;
  const re = /([a-zA-Z0-9_]+)=([^\s\]]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(msg)) !== null) {
    out[m[1]] = m[2];
  }
  return out;
}

function formatTs(tsMs: number): string {
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function resolveFailureStageLabel(type: "MIXING" | "FERTIGATION", errorCode?: string): string {
  const c = String(errorCode || "").toUpperCase();
  if (type === "MIXING") {
    if (c.includes("DOSING")) return "Injeksi Dosing Nutrisi";
    if (c.includes("RAW_WATER") || c.includes("NO_FLOW")) return "Pengisian Air Baku";
    if (c.includes("POST_MIX")) return "Pengadukan Akhir";
    if (c.includes("MISSED") || c.includes("SUPERSEDED")) return "Evaluasi Jadwal Mixing";
    return "Proses Mixing";
  }
  if (c.includes("DRY") || c.includes("EMPTY")) return "Proteksi Pelampung Bawah (Dry-Run)";
  if (c.includes("NO_READY_BATCH")) return "Verifikasi Kesiapan Batch";
  if (c.includes("ACTUATOR") || c.includes("PUMP")) return "Aktuator Pompa Distribusi";
  if (c.includes("TIMEOUT")) return "Batas Waktu Penyaluran";
  if (c.includes("MISSED") || c.includes("SUPERSEDED")) return "Evaluasi Jadwal Fertigasi";
  return "Penyaluran Larutan (Water Transfer)";
}

/**
 * Transforms raw ESP32 events, todaySchedule occurrences, and activeDeliveries into
 * strictly terminal, deduplicated user operational logs + separate developer diagnostic trace.
 */
export function buildCleanOperationalLogs(params: {
  events?: any[];
  todaySchedule?: any[];
  activeDeliveries?: any[];
  schedules?: FertigationSchedule[];
  greenhouses?: Array<{ id: string; code?: string; name?: string; recipes?: any[] }>;
  resetCutoffMs?: number;
  nowMs?: number;
}): {
  operationalLogs: CleanOperationalLogEntry[];
  historyLogs: CleanOperationalLogEntry[];
  diagnosticLogs: Array<{ id: string; timestampMs: number; timestamp: string; ghId: string; category: string; code: string; cycleKey: string; message: string }>;
} {
  const events = Array.isArray(params.events) ? params.events : [];
  const todaySchedule = Array.isArray(params.todaySchedule) ? params.todaySchedule : [];
  const activeDeliveries = Array.isArray(params.activeDeliveries) ? params.activeDeliveries : [];
  const schedules = params.schedules || [];
  const greenhouses = params.greenhouses || [];
  const cutoff = params.resetCutoffMs ?? 0;
  const nowMs = params.nowMs ?? Date.now();

  const diagnosticLogs: Array<{ id: string; timestampMs: number; timestamp: string; ghId: string; category: string; code: string; cycleKey: string; message: string }> = [];
  const byDedupKey = new Map<string, CleanOperationalLogEntry>();

  const findGh = (rawGhId?: string) => {
    const n = normId(rawGhId);
    const g = greenhouses.find(
      (x) => normId(x.id) === n || normId(x.code) === n
    );
    return {
      ghId: g?.id || rawGhId || "",
      ghCode: g?.code || rawGhId || "GH",
      ghName: g?.name || g?.code || rawGhId || "Greenhouse",
    };
  };

  const findSched = (schedId?: string, ghId?: string, type?: "MIXING" | "FERTIGATION") => {
    const sNorm = normId(schedId);
    if (sNorm) {
      const exact = schedules.find((s) => normId(s.id) === sNorm || normId(s.linkedScheduleId) === sNorm);
      if (exact) return exact;
    }
    if (ghId) {
      const ghNormId = normId(ghId);
      return schedules.find(
        (s) =>
          normId(s.ghId) === ghNormId &&
          (type === "MIXING"
            ? s.kind === "mixing" || s.action === "MIXING" || s.enabled
            : s.kind !== "mixing" && s.action !== "MIXING")
      );
    }
    return undefined;
  };

  const upsertOperationalEntry = (entry: CleanOperationalLogEntry, priority: number) => {
    const existing = byDedupKey.get(entry.dedupKey) as (CleanOperationalLogEntry & { _p?: number }) | undefined;
    if (!existing) {
      (entry as any)._p = priority;
      byDedupKey.set(entry.dedupKey, entry);
      return;
    }
    // Merge measured telemetry fields from higher-fidelity source without creating a duplicate log!
    const merged: CleanOperationalLogEntry & { _p?: number } =
      priority >= (existing._p ?? 0)
        ? { ...existing, ...entry, _p: priority }
        : { ...entry, ...existing, _p: existing._p };

    merged.volumeMeasured = Boolean(existing.volumeMeasured || entry.volumeMeasured);
    merged.measuredWaterL =
      entry.volumeMeasured && entry.measuredWaterL !== null
        ? entry.measuredWaterL
        : existing.volumeMeasured && existing.measuredWaterL !== null
        ? existing.measuredWaterL
        : null;
    merged.targetWaterL = entry.targetWaterL ?? existing.targetWaterL;
    merged.dosingAml = entry.dosingAml ?? existing.dosingAml;
    merged.dosingBml = entry.dosingBml ?? existing.dosingBml;
    merged.durationSec = entry.durationSec ?? existing.durationSec;

    if (merged.volumeMeasured && merged.measuredWaterL && merged.measuredWaterL > 0) {
      merged.ratioActualAmlPerL =
        merged.dosingAml !== null ? Number((merged.dosingAml / merged.measuredWaterL).toFixed(2)) : null;
      merged.ratioActualBmlPerL =
        merged.dosingBml !== null ? Number((merged.dosingBml / merged.measuredWaterL).toFixed(2)) : null;
    }
    byDedupKey.set(entry.dedupKey, merged);
  };

  // Canonical cycle key builder so ESP32_EVENT, ESP32_OCCURRENCE, and ESP32_DELIVERY
  // for the SAME cycle collapse into a SINGLE operational summary per (GH, type, cycle)!
  const makeCycleIdentity = (opts: {
    ghId: string;
    type: "MIXING" | "FERTIGATION";
    batchId?: string | null;
    occurrenceId?: string | null;
    scheduleId?: string | null;
    timestampMs: number;
  }): string => {
    const ghKey = normId(opts.ghId) || "gh";
    if (opts.batchId && opts.batchId !== "NONE" && opts.batchId !== "IDLE") {
      return `${ghKey}:${opts.type}:batch:${normId(opts.batchId)}`;
    }
    if (opts.occurrenceId) {
      // Strip sched- prefix & mix/fert prefix to normalize occurrence identity per phase
      const cleanOcc = normId(opts.occurrenceId).replace(/^(sched-)+/, "");
      return `${ghKey}:${opts.type}:occ:${cleanOcc}`;
    }
    // Bucket by 15-minute window + scheduleId when event lacks batchId/occurrenceId
    const bucket = Math.floor(opts.timestampMs / 900000);
    return `${ghKey}:${opts.type}:win:${normId(opts.scheduleId) || "manual"}:${bucket}`;
  };

  // Build lookup map from batchId <-> occurrenceId across events, todaySchedule & activeDeliveries
  const occToBatch = new Map<string, string>();
  events.forEach((evt: any) => {
    const kv = parseKvFromMessage(String(evt?.message || ""));
    const oid = normId(evt?.occurrenceId || kv.occ).replace(/^(sched-)+/, "");
    const bid = evt?.batchId || kv.batch;
    if (oid && bid && bid !== "NONE" && bid !== "IDLE") occToBatch.set(oid, String(bid));
  });
  todaySchedule.forEach((o: any) => {
    const oid = normId(o?.occurrenceId || o?.occurrence_id).replace(/^(sched-)+/, "");
    const bid = o?.batchId || o?.batch_id;
    if (oid && bid) occToBatch.set(oid, String(bid));
  });
  activeDeliveries.forEach((s: any) => {
    const oid = normId(s?.occurrenceId || s?.occurrence_id).replace(/^(sched-)+/, "");
    const bid = s?.batchId || s?.batch_id;
    if (oid && bid) occToBatch.set(oid, String(bid));
  });

  // 1. Process Today's Occurrences (Strictly TERMINAL outcomes or AWAITING_DECISION)
  todaySchedule.forEach((occ: any, idx: number) => {
    const state = String(occ?.status || occ?.state || "").toUpperCase();
    const isCompleted = state === "COMPLETED";
    const isFailed = state === "FAILED";
    const isAwaiting = state === "AWAITING_DECISION" || occ?.errorCode === "MISSED_AWAITING_DECISION";

    // Filter out PENDING, WAITING_BATCH, PREPARING, READY_TO_SEND, DISTRIBUTING!
    // Never declare success just because schedule time arrived or status became active!
    if (!isCompleted && !isFailed && !isAwaiting) return;

    const tsMs = occ?.scheduledTimestamp ? Number(occ.scheduledTimestamp) * 1000 : nowMs - idx * 1000;
    if (tsMs <= cutoff || tsMs > nowMs + 120000) return;

    const opType: "MIXING" | "FERTIGATION" = isMixingActionOcc(occ) ? "MIXING" : "FERTIGATION";
    const { ghId, ghCode, ghName } = findGh(occ?.ghId || occ?.gh_id);
    const occId = String(occ?.occurrenceId || occ?.occurrence_id || `occ-${idx}`);
    const cleanOccId = normId(occId).replace(/^(sched-)+/, "");
    const batchId = occ?.batchId || occToBatch.get(cleanOccId) || undefined;
    const sched = findSched(occ?.scheduleId || occ?.schedule_id, ghId, opType);

    const targetMl = Number(
      occ?.targetWaterMl ||
        (occ?.targetWaterL && occ.targetWaterL > 0 ? occ.targetWaterL * 1000 : 0) ||
        (sched?.targetWaterL && sched.targetWaterL > 0 ? sched.targetWaterL * 1000 : 0)
    );
    const targetWaterL = targetMl > 0 ? Number((targetMl / 1000).toFixed(2)) : null;

    const volMeasured = Boolean(occ?.volumeMeasured);
    const rawMeasuredMl =
      opType === "FERTIGATION"
        ? Number(occ?.deliveredVolumeMl ?? 0)
        : Number(occ?.actualWaterMl ?? 0);
    const measuredWaterL =
      volMeasured && rawMeasuredMl > 0 ? Number((rawMeasuredMl / 1000).toFixed(2)) : null;

    const dosARaw =
      opType === "MIXING"
        ? Number(occ?.dosingAml || sched?.dosingAml || sched?.dosingChannels?.[0]?.requestedMl || 0)
        : 0;
    const dosBRaw =
      opType === "MIXING"
        ? Number(occ?.dosingBml || sched?.dosingBml || sched?.dosingChannels?.[1]?.requestedMl || 0)
        : 0;
    const dosingAml = opType === "MIXING" && dosARaw > 0 ? dosARaw : null;
    const dosingBml = opType === "MIXING" && dosBRaw > 0 ? dosBRaw : null;

    const ratioTargetA =
      targetWaterL && targetWaterL > 0 && dosingAml !== null
        ? Number((dosingAml / targetWaterL).toFixed(2))
        : null;
    const ratioTargetB =
      targetWaterL && targetWaterL > 0 && dosingBml !== null
        ? Number((dosingBml / targetWaterL).toFixed(2))
        : null;
    const ratioActualA =
      measuredWaterL && measuredWaterL > 0 && dosingAml !== null
        ? Number((dosingAml / measuredWaterL).toFixed(2))
        : null;
    const ratioActualB =
      measuredWaterL && measuredWaterL > 0 && dosingBml !== null
        ? Number((dosingBml / measuredWaterL).toFixed(2))
        : null;

    const errCode = occ?.errorCode || (isAwaiting ? "MISSED_AWAITING_DECISION" : undefined);
    const isCancelled = isFailed && isOperatorCancelledOrSupersededCode(errCode);

    // Suppress redundant paired-fertility skip noise if it was superseded or operator-disabled?
    // Keep DIBATALKAN concise if superseded/cancelled, or GAGAL if real failure.
    const outcome: CleanOperationalLogEntry["outcome"] = isCompleted
      ? "SUKSES"
      : isAwaiting
      ? "TERLEWAT"
      : isCancelled
      ? "DIBATALKAN"
      : "GAGAL";

    const durationRaw =
      opType === "MIXING"
        ? Number(occ?.mixingDurationSec ?? 0)
        : Number(occ?.fertigationDurationSec ?? 0);

    const cycleKey = batchId || occId;
    const dedupKey = makeCycleIdentity({
      ghId,
      type: opType,
      batchId,
      occurrenceId: occId,
      scheduleId: occ?.scheduleId,
      timestampMs: tsMs,
    });

    upsertOperationalEntry(
      {
        id: `sched-${occId}`,
        dedupKey,
        cycleKey,
        occurrenceId: occId,
        batchId,
        timestampMs: tsMs,
        timestamp: formatTs(tsMs),
        type: opType,
        outcome,
        ghId,
        ghCode,
        ghName,
        scheduleName: occ?.scheduleName || sched?.name || null,
        targetWaterL,
        measuredWaterL,
        volumeMeasured: volMeasured,
        dosingAml,
        dosingBml,
        ratioTargetAmlPerL: ratioTargetA,
        ratioTargetBmlPerL: ratioTargetB,
        ratioActualAmlPerL: ratioActualA,
        ratioActualBmlPerL: ratioActualB,
        durationSec: durationRaw > 0 ? durationRaw : null,
        failureStage: outcome === "GAGAL" || outcome === "DIBATALKAN" ? resolveFailureStageLabel(opType, errCode) : undefined,
        errorCode: errCode,
        failureReason: errCode ? humanizeCycleFailureReason(errCode) : undefined,
        affectedComponent: occ?.affectedComponent || undefined,
        deliveryPumpId: opType === "FERTIGATION" ? occ?.deliveryPumpId || "pump_dist" : undefined,
        isDiagnosticOnly: false,
        source: "ESP32_OCCURRENCE",
      },
      2
    );
  });

  // 2. Process Delivery Slots (Strictly COMPLETE or FAULTED — NEVER READY_TO_SEND or DISTRIBUTING!)
  activeDeliveries.forEach((slot: any, idx: number) => {
    const st = String(slot?.state || slot?.status || "").toUpperCase();
    const isDone = st === "COMPLETE" || st === "COMPLETED";
    const isFailed = st === "FAULTED" || st === "FAILED" || Boolean(slot?.fault);
    if (!isDone && !isFailed) return;

    const tsMs = Number(slot?.completedAtMs || slot?.completed_at_ms || nowMs);
    if (tsMs <= cutoff || tsMs > nowMs + 120000) return;

    const { ghId, ghCode, ghName } = findGh(slot?.ghId || slot?.gh_id);
    const occId = slot?.occurrenceId || slot?.occurrence_id || undefined;
    const cleanOccId = occId ? normId(occId).replace(/^(sched-)+/, "") : "";
    const batchId = slot?.batchId || slot?.batch_id || (cleanOccId ? occToBatch.get(cleanOccId) : undefined);
    const sched = findSched(slot?.scheduleId, ghId, "FERTIGATION");

    const targetMl = Number(
      slot?.deliveryTargetMl ||
        slot?.delivery_target_ml ||
        (sched?.targetWaterL && sched.targetWaterL > 0 ? sched.targetWaterL * 1000 : 0)
    );
    const targetWaterL = targetMl > 0 ? Number((targetMl / 1000).toFixed(2)) : null;
    const volMeasured = Boolean(slot?.transferVolumeMeasured);
    const delivMl = Number(slot?.transferDeliveredMl ?? 0);
    const measuredWaterL = volMeasured && delivMl > 0 ? Number((delivMl / 1000).toFixed(2)) : null;

    const errCode = slot?.fault || (isFailed ? "DELIVERY_FAULT" : undefined);
    const isCancelled = isFailed && isOperatorCancelledOrSupersededCode(errCode);
    const outcome: CleanOperationalLogEntry["outcome"] = isDone
      ? "SUKSES"
      : isCancelled
      ? "DIBATALKAN"
      : "GAGAL";

    const dedupKey = makeCycleIdentity({
      ghId,
      type: "FERTIGATION",
      batchId,
      occurrenceId: occId,
      scheduleId: slot?.scheduleId,
      timestampMs: tsMs,
    });

    upsertOperationalEntry(
      {
        id: `dlv-${occId || batchId || idx}`,
        dedupKey,
        cycleKey: batchId || occId || `slot-${idx}`,
        occurrenceId: occId,
        batchId,
        timestampMs: tsMs,
        timestamp: formatTs(tsMs),
        type: "FERTIGATION",
        outcome,
        ghId,
        ghCode,
        ghName,
        scheduleName: slot?.scheduleName || sched?.name || null,
        targetWaterL,
        measuredWaterL,
        volumeMeasured: volMeasured,
        dosingAml: null,
        dosingBml: null,
        ratioTargetAmlPerL: null,
        ratioTargetBmlPerL: null,
        ratioActualAmlPerL: null,
        ratioActualBmlPerL: null,
        durationSec: Number(slot?.transferElapsedSec ?? 0) > 0 ? Number(slot.transferElapsedSec) : null,
        failureStage: isFailed ? resolveFailureStageLabel("FERTIGATION", errCode) : undefined,
        errorCode: errCode,
        failureReason: errCode ? humanizeCycleFailureReason(errCode) : undefined,
        affectedComponent: slot?.deliveryPumpId || "pump_dist",
        deliveryPumpId: slot?.deliveryPumpId || "pump_dist",
        isDiagnosticOnly: false,
        source: "ESP32_DELIVERY",
      },
      3
    );
  });

  // 3. Process ESP32 System Events (Separating Developer Diagnostics from Terminal Operational Outcomes)
  events.forEach((evt: any, idx: number) => {
    const category = String(evt?.category || "").toUpperCase();
    const code = String(evt?.code || "").toUpperCase();
    const msg = String(evt?.message || "");
    const kv = parseKvFromMessage(msg);
    const rawTs = evt?.deviceTimestamp || evt?.at || evt?.timestamp;
    const tsMs = rawTs ? new Date(rawTs).getTime() : nowMs - idx * 500;
    if (tsMs <= cutoff || Number.isNaN(tsMs)) return;

    const msgGhMatch = /\[(gh-[a-zA-Z0-9_-]+)\]/.exec(msg);
    const rawGh = evt?.ghId || evt?.greenhouseId || kv.gh || msgGhMatch?.[1] || "";
    const { ghId, ghCode, ghName } = findGh(rawGh);
    const occId = evt?.occurrenceId || kv.occ || undefined;
    const cleanOccId = occId ? normId(occId).replace(/^(sched-)+/, "") : "";
    const msgBatchMatch = /batch=([^\s\]]+)/.exec(msg);
    const batchId = evt?.batchId || kv.batch || msgBatchMatch?.[1] || evt?.commandId || (cleanOccId ? occToBatch.get(cleanOccId) : undefined);
    const cycleKey = kv.cycle || batchId || occId || `evt-${idx}`;

    // Developer diagnostic trace (actuator starts/stops, polling, scheduler internal markers)
    const isDiagCategory =
      category === "MIXING_DIAG" ||
      category === "FERTIGATION_DIAG" ||
      category === "SCHEDULER" ||
      code.startsWith("START_") ||
      code.startsWith("STOP_") ||
      code === "FERTIGATION_STARTED" ||
      code === "MIXING_STARTED" ||
      code === "MARKER_UPDATED";

    if (isDiagCategory) {
      diagnosticLogs.push({
        id: evt?.eventId || evt?.id || `diag-${code}-${tsMs}-${idx}`,
        timestampMs: tsMs,
        timestamp: formatTs(tsMs),
        ghId,
        category: category || "DIAG",
        code,
        cycleKey: String(cycleKey),
        message: msg || code,
      });
      return;
    }

    const isFailed =
      evt?.level === "ERROR" ||
      evt?.level === "CRITICAL" ||
      code.includes("FAILED") ||
      code.includes("FAULT") ||
      code.includes("ABORTED") ||
      code.includes("TIMEOUT");

    const isMixingSuccess =
      code === "MIXING_COMPLETED" ||
      code === "MIXING_FINISHED" ||
      code === "BATCH_COMPLETE" ||
      code === "MIX_COMPLETE";
    const isMixingFailure =
      isFailed && (category === "MIXING" || code.includes("MIX") || code.includes("RAW_WATER") || code.includes("DOSING"));

    const isFertSuccess =
      code === "FERTIGATION_COMPLETED" ||
      code === "FERTIGATION_FINISHED" ||
      code === "WATER_TRANSFER_FINISHED" ||
      code === "DELIVERY_COMPLETE";
    const isFertFailure =
      isFailed &&
      !isMixingFailure &&
      (category === "FERTIGATION" ||
        code.includes("FERTIGATION") ||
        code.includes("DELIVER") ||
        code.includes("WATER_TRANSFER") ||
        code.includes("ABORTED_DRY"));

    if (!isMixingSuccess && !isMixingFailure && !isFertSuccess && !isFertFailure) {
      return;
    }

    const opType: "MIXING" | "FERTIGATION" =
      isMixingSuccess || isMixingFailure ? "MIXING" : "FERTIGATION";
    const sched = findSched(evt?.scheduleId || kv.sched, ghId, opType);

    const targetMl = Number(
      evt?.targetWaterMl ||
        kv.target_ml ||
        (evt?.targetWaterL ? evt.targetWaterL * 1000 : 0) ||
        (sched?.targetWaterL && sched.targetWaterL > 0 ? sched.targetWaterL * 1000 : 0)
    );
    const targetWaterL = targetMl > 0 ? Number((targetMl / 1000).toFixed(2)) : null;

    const volMeasured =
      evt?.volumeMeasured !== undefined
        ? Boolean(evt.volumeMeasured)
        : kv.measured === "1" || kv.measured === "true";
    const actualMl = Number(
      evt?.deliveredVolumeMl ??
        evt?.actualWaterMl ??
        kv.delivered_ml ??
        kv.actual_ml ??
        0
    );
    const measuredWaterL =
      volMeasured && actualMl > 0 ? Number((actualMl / 1000).toFixed(2)) : null;

    const dosARaw =
      opType === "MIXING"
        ? Number(evt?.dosingAml ?? kv.dosing_a_ml ?? sched?.dosingAml ?? 0)
        : 0;
    const dosBRaw =
      opType === "MIXING"
        ? Number(evt?.dosingBml ?? kv.dosing_b_ml ?? sched?.dosingBml ?? 0)
        : 0;
    const dosingAml = opType === "MIXING" && dosARaw > 0 ? dosARaw : null;
    const dosingBml = opType === "MIXING" && dosBRaw > 0 ? dosBRaw : null;

    const durationNum = Number(evt?.durationSec ?? kv.duration_s ?? 0);
    const errCode = isFailed ? (kv.reason || evt?.errorCode || code) : undefined;
    const isCancelled = isFailed && isOperatorCancelledOrSupersededCode(errCode);
    const outcome: CleanOperationalLogEntry["outcome"] = !isFailed
      ? "SUKSES"
      : isCancelled
      ? "DIBATALKAN"
      : "GAGAL";

    const dedupKey = makeCycleIdentity({
      ghId,
      type: opType,
      batchId,
      occurrenceId: occId,
      scheduleId: evt?.scheduleId || sched?.id,
      timestampMs: tsMs,
    });

    upsertOperationalEntry(
      {
        id: evt?.eventId || evt?.id || `evt-${code}-${tsMs}`,
        dedupKey,
        cycleKey: String(cycleKey),
        occurrenceId: occId,
        batchId,
        timestampMs: tsMs,
        timestamp: formatTs(tsMs),
        type: opType,
        outcome,
        ghId,
        ghCode,
        ghName,
        scheduleName: sched?.name || null,
        targetWaterL,
        measuredWaterL,
        volumeMeasured: volMeasured,
        dosingAml,
        dosingBml,
        ratioTargetAmlPerL:
          targetWaterL && targetWaterL > 0 && dosingAml !== null
            ? Number((dosingAml / targetWaterL).toFixed(2))
            : null,
        ratioTargetBmlPerL:
          targetWaterL && targetWaterL > 0 && dosingBml !== null
            ? Number((dosingBml / targetWaterL).toFixed(2))
            : null,
        ratioActualAmlPerL:
          measuredWaterL && measuredWaterL > 0 && dosingAml !== null
            ? Number((dosingAml / measuredWaterL).toFixed(2))
            : null,
        ratioActualBmlPerL:
          measuredWaterL && measuredWaterL > 0 && dosingBml !== null
            ? Number((dosingBml / measuredWaterL).toFixed(2))
            : null,
        durationSec: durationNum > 0 ? durationNum : null,
        failureStage: isFailed ? resolveFailureStageLabel(opType, errCode) : undefined,
        errorCode: errCode,
        failureReason: isFailed ? humanizeCycleFailureReason(errCode, msg) : undefined,
        affectedComponent: evt?.componentId || undefined,
        deliveryPumpId: opType === "FERTIGATION" ? kv.pump || "pump_dist" : undefined,
        isDiagnosticOnly: false,
        rawCode: code,
        rawMessage: msg,
        source: "ESP32_EVENT",
      },
      4
    );
  });

  const historyLogs = Array.from(byDedupKey.values())
    .map((item) => {
      const copy = { ...item };
      delete (copy as any)._p;
      return copy;
    })
    .sort((a, b) => b.timestampMs - a.timestampMs);

  // Group by (normId(ghId) + ":" + type) to identify the single latest execution
  const latestByGhType = new Map<string, CleanOperationalLogEntry>();
  historyLogs.forEach((item) => {
    const k = `${normId(item.ghId)}:${item.type}`;
    if (!latestByGhType.has(k)) {
      latestByGhType.set(k, item);
      item.isLatestForGh = true;
      item.isSuperseded = false;
    } else {
      item.isLatestForGh = false;
      item.isSuperseded = true;
    }
  });

  // Operational logs: ONLY active/awaiting_decision cycles or the latest execution per (gh, type)
  // Older superseded occurrences (e.g. earlier failed runs when a newer cycle already ran) do NOT clutter operational summary
  const operationalLogs = historyLogs.filter((item) => {
    // Keep pending decisions for operator action
    if (item.outcome === "TERLEWAT") return true;
    // Only latest execution per greenhouse & operation type
    return item.isLatestForGh === true;
  });

  diagnosticLogs.sort((a, b) => b.timestampMs - a.timestampMs);

  return { operationalLogs, historyLogs, diagnosticLogs };
}
