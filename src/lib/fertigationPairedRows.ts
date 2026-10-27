import type {
  FertigationSchedule,
  Greenhouse,
  ScheduleActivationState,
  ScheduleBlockedReason,
  TriggerType,
} from "./types";
import { formatGreenhouseName } from "./format";

export interface FertigationPairedRow {
  id: string;
  scheduleId: string;
  name: string;
  baseName: string;
  greenhouse: string;
  ghId?: string;
  time: string;
  trigger?: TriggerType;
  endTime?: string;
  date?: string;
  intervalMin?: number;
  intervalHours?: number;
  repeat: string;
  detail: string;
  targetWaterL?: number | null;
  dosingAml?: number;
  dosingBml?: number;
  lastRun: string | null;
  nextRun: string | null;
  enabled: boolean;
  status: FertigationSchedule["status"];
  statusReason?: string;
  activationState?: ScheduleActivationState;
  blockedReasons?: ScheduleBlockedReason[];
  type: "fertigation";
  kind: "fertigation" | "mixing";
  targetFertigationTime?: string;
  mixingTime?: string;
  mixingLeadTimeMinutes?: number;
  nextMixRun?: string;
  realOccurrenceState?: string;
  mixingCompleted?: boolean;
  fertigationCompleted?: boolean;
  mixingOccurrenceId?: string;
  fertigationOccurrenceId?: string;
  sortKey: string;
  pairedRowRole: "fertigation" | "mixing";
  rawSchedule?: FertigationSchedule;
}

/** Helper: parse HH:MM to minutes from midnight (0-1439) */
export function parseTimeToMinutes(t?: string): number {
  if (!t || !t.includes(":")) return 360;
  const [h, m] = t.split(":").map(Number);
  return (((h || 0) * 60 + (m || 0)) % 1440 + 1440) % 1440;
}

/** Helper: format minutes from midnight to HH:MM */
export function formatMinutesToTime(m: number): string {
  const norm = ((m % 1440) + 1440) % 1440;
  const h = Math.floor(norm / 60);
  const min = norm % 60;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** Helper: subtract minutes with 24h wrapping */
export function subtractMinutes(timeStr: string, minutesToSubtract: number): string {
  const cur = parseTimeToMinutes(timeStr);
  return formatMinutesToTime(cur - minutesToSubtract);
}

/** Helper: add minutes with 24h wrapping */
export function addMinutes(timeStr: string, minutesToAdd: number): string {
  const cur = parseTimeToMinutes(timeStr);
  return formatMinutesToTime(cur + minutesToAdd);
}

/** Helper: clean all repeated [Fertigasi] or [Mixing] prefixes */
export function stripPrefixes(name?: string): string {
  if (!name) return "";
  return name.replace(/^(\[(Fertigasi|Mixing)\]\s*)+/gi, "").trim();
}

const DAY_MAP: Record<string, number> = {
  sun: 0, sunday: 0, minggu: 0,
  mon: 1, monday: 1, senin: 1,
  tue: 2, tuesday: 2, selasa: 2,
  wed: 3, wednesday: 3, rabu: 3,
  thu: 4, thursday: 4, kamis: 4,
  fri: 5, friday: 5, jumat: 5, "jum'at": 5,
  sat: 6, saturday: 6, sabtu: 6,
};
const DAY_NAMES_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function isSameDayRunLabel(lastRun: string | null | undefined, todayIso: string): boolean {
  if (!lastRun) return false;
  return (
    lastRun.includes("Today") ||
    lastRun.includes("Hari ini") ||
    lastRun.startsWith(todayIso)
  );
}

export function humanizeScheduleErrorCode(errorCode?: string | null, isMixingStage = false): string {
  const code = String(errorCode || "").trim().toUpperCase();
  if (!code) {
    return isMixingStage
      ? "Kegagalan pada tahap peracikan nutrisi (mixing)"
      : "Kegagalan eksekusi penyaluran fertigasi";
  }
  switch (code) {
    case "SCHEDULE_MISSED_SUPERSEDED":
      return "Dilewati: digantikan oleh jadwal siklus yang lebih baru";
    case "SKIPPED_BY_OPERATOR":
      return "Dilewati oleh operator saat pemulihan";
    case "CANCELLED_BY_OPERATOR":
    case "DISCARDED_BY_OPERATOR":
      return "Dibatalkan / batch dibuang oleh operator";
    case "DISABLED_BY_OPERATOR":
      return "Jadwal dinonaktifkan oleh operator";
    case "SCHEDULE_MISSED_STALE":
      return "Melewati batas jendela waktu eksekusi (cutoff)";
    case "MISSED_AWAITING_DECISION":
      return "Terlewat saat pemadaman — menunggu keputusan operator";
    case "NO_READY_BATCH_AT_DEADLINE":
      return "Tidak ada batch larutan siap kirim hingga batas waktu fertigasi";
    case "RAW_WATER_ZERO_FLOW":
    case "RAW_WATER_TIMEOUT":
    case "RAW_WATER_NO_FLOW":
      return "Aliran air baku tidak terdeteksi / timeout pengisian";
    case "DOSING_PUMP_FAULT":
    case "DOSING_TIMEOUT":
      return "Gangguan pompa dosing nutrisi";
    case "TANK_EMPTY_DRY_RUN":
    case "FERTIGATION_ABORTED_DRY":
      return "Proteksi dry-run aktif (level tangki habis / kosong)";
    case "FERTIGATION_ACTUATOR_FAULT":
      return "Gangguan aktuator pompa/valve distribusi fertigasi";
    case "FERTIGATION_TIMEOUT":
      return "Penyaluran fertigasi melebihi batas durasi maksimum";
    case "SAFETY_INTERLOCK_ACTIVE":
      return "Dihentikan oleh safety interlock sistem";
    case "WATCHDOG_TIMEOUT":
      return "Terputus akibat reset / watchdog pengaman";
    default:
      return isMixingStage ? `Gagal mixing (${code})` : `Gagal fertigasi (${code})`;
  }
}

function classifyOccurrenceFailure(
  occ: any,
  isMixingStage: boolean
): { status: "missed" | "failed" | "cancelled"; reason: string } | null {
  if (!occ) return null;
  const st = String(occ.status || occ.state || "").toUpperCase();
  const errCode = String(occ.errorCode || occ.error_code || "").trim().toUpperCase();

  if (st === "AWAITING_DECISION" || errCode === "MISSED_AWAITING_DECISION") {
    return {
      status: "missed",
      reason: humanizeScheduleErrorCode("MISSED_AWAITING_DECISION", isMixingStage),
    };
  }

  if (st === "CANCELLED" || st === "SKIPPED") {
    return {
      status: "cancelled",
      reason: humanizeScheduleErrorCode(errCode || "CANCELLED_BY_OPERATOR", isMixingStage),
    };
  }

  if (st !== "FAILED" && st !== "MISSED") return null;

  if (
    errCode === "SCHEDULE_MISSED_SUPERSEDED" ||
    errCode === "SKIPPED_BY_OPERATOR" ||
    errCode === "CANCELLED_BY_OPERATOR" ||
    errCode === "DISCARDED_BY_OPERATOR" ||
    errCode === "DISABLED_BY_OPERATOR"
  ) {
    return {
      status: "cancelled",
      reason: humanizeScheduleErrorCode(errCode, isMixingStage),
    };
  }

  if (st === "MISSED" || errCode === "SCHEDULE_MISSED_STALE") {
    return {
      status: "missed",
      reason: humanizeScheduleErrorCode(errCode || "SCHEDULE_MISSED_STALE", isMixingStage),
    };
  }

  return {
    status: "failed",
    reason: humanizeScheduleErrorCode(errCode, isMixingStage),
  };
}

export interface ScheduleNextRunResult {
  nextRun: string;
  isPast: boolean;
  status: FertigationSchedule["status"];
  statusReason?: string;
  isEnabled: boolean;
  nextExecutionMinutes?: number;
  mixingLeadTimeMinutes?: number;
  mixingTime?: string;
  nextMixRun?: string;
  phase?: "mixing" | "waiting" | "distribution" | "idle";
  realOccurrenceState?: string;
  realCompletedTimestamp?: string;
  mixingCompleted?: boolean;
  fertigationCompleted?: boolean;
  mixingOccurrenceId?: string;
  fertigationOccurrenceId?: string;
}

function getOccMinutes(o: any): number | null {
  if (typeof o?.scheduledTimestamp === "number" && o.scheduledTimestamp > 0) {
    const d = new Date(o.scheduledTimestamp * 1000);
    return d.getHours() * 60 + d.getMinutes();
  }
  if (typeof o?.time === "string" && o.time.includes(":")) {
    return parseTimeToMinutes(o.time);
  }
  return null;
}

function formatOccTime(o: any, fallbackTime: string): string {
  if (typeof o?.scheduledTimestamp === "number" && o.scheduledTimestamp > 0) {
    const d = new Date(o.scheduledTimestamp * 1000);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  if (typeof o?.time === "string" && o.time.includes(":")) {
    return o.time;
  }
  return fallbackTime;
}

/**
 * Calculates authoritative, trigger-aware next run timing & status for any fertigation schedule.
 * Strictly separates MIXING vs FERTIGATION occurrence states so:
 * - Completed schedules NEVER revert to MISSED on subsequent re-evaluations.
 * - Mixing completion NEVER masquerades as Fertigation completion (shows WAITING until transfer completes).
 * - Actively executing processes (including catch-up runs >60m after target) NEVER become MISSED.
 * - MISSED, FAILED, CANCELLED (including superseded cycles), COMPLETED, RUNNING, and WAITING remain distinct.
 */
export function calculateScheduleNextRun(
  schedule: FertigationSchedule,
  currentDate: Date = new Date(),
  currentMinutes?: number,
  partnerSchedule?: FertigationSchedule,
  todaySchedule?: any[],
  activeJob?: any,
  activeDeliveries?: any[]
): ScheduleNextRunResult {
  const isEnabled = schedule.enabled;
  if (!isEnabled) {
    return { nextRun: "–", isPast: false, status: "disabled", isEnabled: false };
  }

  const scheduleIsMixing =
    schedule.kind === "mixing" ||
    schedule.action === "MIXING" ||
    schedule.name?.toLowerCase().includes("[mixing]");
  const partnerIsMixing =
    partnerSchedule &&
    (partnerSchedule.kind === "mixing" ||
      partnerSchedule.action === "MIXING" ||
      partnerSchedule.name?.toLowerCase().includes("[mixing]"));

  const fertSched = scheduleIsMixing ? partnerSchedule : schedule;
  const mixSched = scheduleIsMixing ? schedule : partnerIsMixing ? partnerSchedule : undefined;

  const fertSchedId = fertSched?.id || (!scheduleIsMixing ? schedule.id : schedule.linkedScheduleId);
  const mixSchedId = mixSched?.id || (scheduleIsMixing ? schedule.id : schedule.linkedScheduleId);

  const timeStr = fertSched?.time || schedule.targetFertigationTime || schedule.time || partnerSchedule?.time || "06:00";
  const leadMinutes = schedule.mixingLeadTimeMinutes || partnerSchedule?.mixingLeadTimeMinutes || 15;
  const mixTime = mixSched?.time || subtractMinutes(timeStr, leadMinutes);
  const schedMins = parseTimeToMinutes(timeStr);
  const mixMins = parseTimeToMinutes(mixTime);
  const curMins =
    typeof currentMinutes === "number"
      ? currentMinutes
      : currentDate.getHours() * 60 + currentDate.getMinutes();

  const todayIso = toIsoDate(currentDate);
  const tomorrowDate = new Date(currentDate.getTime() + 86400000);
  const tomorrowIso = toIsoDate(tomorrowDate);
  const curDayOfWeek = currentDate.getDay();

  const ghIdNorm = (schedule.ghId || partnerSchedule?.ghId || "").toLowerCase();
  const trigger = schedule.trigger || partnerSchedule?.trigger || "specific-time";

  // Separate FERTIGATION occurrences vs MIXING occurrences on ESP32 todaySchedule
  const occList = Array.isArray(todaySchedule) ? todaySchedule.filter(Boolean) : [];

  const matchingFertOccs = occList.filter((o) => {
    const oSchedId = o.scheduleId || o.schedule_id;
    const oAction = String(o.action || "").toUpperCase();
    if (oAction === "MIXING") return false;
    if (fertSchedId && oSchedId === fertSchedId) return true;
    if (!oSchedId && ghIdNorm && String(o.ghId || o.gh_id || "").toLowerCase() === ghIdNorm && (!oAction || oAction === "FERTIGATION")) {
      const om = getOccMinutes(o);
      if (om !== null && Math.abs(om - schedMins) <= 10) return true;
    }
    return false;
  });

  const matchingMixOccs = occList.filter((o) => {
    const oSchedId = o.scheduleId || o.schedule_id;
    const oAction = String(o.action || "").toUpperCase();
    if (mixSchedId && oSchedId === mixSchedId) return true;
    if (!oSchedId && ghIdNorm && String(o.ghId || o.gh_id || "").toLowerCase() === ghIdNorm && oAction === "MIXING") {
      const om = getOccMinutes(o);
      if (om !== null && Math.abs(om - mixMins) <= Math.max(15, leadMinutes)) return true;
    }
    return false;
  });

  // For single-shot daily/weekly/date schedules there is 0 or 1 occurrence; for interval schedules,
  // prefer an actively running/waiting occurrence first, otherwise the latest occurrence <= curMins + 2 or earliest upcoming.
  const pickPrimaryOcc = (candidates: any[], refMins: number) => {
    if (candidates.length === 0) return undefined;
    if (candidates.length === 1) return candidates[0];
    const active = candidates.find((o) => {
      const st = String(o.status || o.state || "").toUpperCase();
      return st === "DISTRIBUTING" || st === "PREPARING" || st === "MIXING" || st === "READY_TO_SEND" || st === "AWAITING_DECISION";
    });
    if (active) return active;
    if (trigger === "interval") {
      const pastOrNow = candidates
        .filter((o) => {
          const om = getOccMinutes(o);
          return om !== null && om <= curMins + 2;
        })
        .sort((a, b) => (getOccMinutes(b) ?? 0) - (getOccMinutes(a) ?? 0));
      if (pastOrNow.length > 0) return pastOrNow[0];
    }
    return candidates
      .slice()
      .sort((a, b) => Math.abs((getOccMinutes(a) ?? refMins) - refMins) - Math.abs((getOccMinutes(b) ?? refMins) - refMins))[0];
  };

  const fertOcc = pickPrimaryOcc(matchingFertOccs, schedMins);
  const mixOcc = pickPrimaryOcc(matchingMixOccs, mixMins);

  const fertOccState = String(fertOcc?.status || fertOcc?.state || "").toUpperCase();
  const mixOccState = String(mixOcc?.status || mixOcc?.state || "").toUpperCase();
  const fertOccId = fertOcc?.occurrenceId || fertOcc?.occurrence_id;
  const mixOccId = mixOcc?.occurrenceId || mixOcc?.occurrence_id;

  // Match active/completed delivery slot from fertigation_mgr (/api/v1/fertigation/status -> activeDeliveries)
  // Authoritative match: occurrenceId, batchId, or scheduleId. Never wildcard-match by GH ID alone.
  const deliveries = Array.isArray(activeDeliveries) ? activeDeliveries.filter(Boolean) : [];
  const matchedDelivery = deliveries.find((d) => {
    if (fertOccId && (d.occurrenceId === fertOccId || d.occurrence_id === fertOccId)) return true;
    if (fertOcc?.batchId && (d.batchId === fertOcc.batchId || d.batch_id === fertOcc.batchId)) return true;
    const dSchedId = d.scheduleId || d.schedule_id;
    if (fertSchedId && dSchedId === fertSchedId) return true;
    if (mixSchedId && dSchedId === mixSchedId) return true;
    // Strictly ONLY match by GH timestamp if delivery slot has NO scheduleId and NO occurrenceId assigned
    if (!dSchedId && !d.occurrenceId && !d.occurrence_id) {
      const dGh = String(d.ghId || d.gh_id || "").toLowerCase();
      if (ghIdNorm && dGh === ghIdNorm) {
        if (typeof d.scheduledFertigationTs === "number" && d.scheduledFertigationTs > 0) {
          const dm = getOccMinutes({ scheduledTimestamp: d.scheduledFertigationTs });
          if (dm !== null && Math.abs(dm - schedMins) <= 15) return true;
        }
      }
    }
    return false;
  });

  const deliveryState = String(matchedDelivery?.state || matchedDelivery?.status || "").toUpperCase();
  const transferActive = Boolean(matchedDelivery?.transferActive);

  // Match live activeJob strictly
  const isMatchingActiveJob = Boolean(
    activeJob &&
      (activeJob.status === "ACTIVE" ||
        activeJob.status === "RUNNING" ||
        activeJob.phase === "DISTRIBUTING" ||
        activeJob.phase === "MIXING" ||
        activeJob.phase === "PREPARING") &&
      activeJob.status !== "READY" &&
      activeJob.phase !== "READY" &&
      activeJob.statusLabel !== "Siap Disalurkan" &&
      ((activeJob.occurrenceId && (activeJob.occurrenceId === fertOccId || activeJob.occurrenceId === mixOccId)) ||
        (activeJob.scheduleId &&
          (activeJob.scheduleId === schedule.id ||
            (fertSchedId && activeJob.scheduleId === fertSchedId) ||
            (mixSchedId && activeJob.scheduleId === mixSchedId))) ||
        (!activeJob.scheduleId &&
          !activeJob.occurrenceId &&
          activeJob.ghId &&
          ghIdNorm &&
          String(activeJob.ghId).toLowerCase() === ghIdNorm &&
          activeJob.scheduledTimeStr === timeStr))
  );

  const isWithinDistributionWindow =
    curMins >= schedMins - 2 && curMins <= schedMins + Math.max(60, (schedule.recoveryWindowH || 2) * 60);
  const isWithinMixingWindow =
    curMins >= mixMins - Math.max(30, leadMinutes) &&
    curMins <= schedMins + Math.max(60, (schedule.recoveryWindowH || 2) * 60);

  // 1. Live Running Status — never mark an actively running mixing or catch-up transfer as MISSED!
  const isDistributingActive = Boolean(
    ((matchedDelivery && (deliveryState === "DELIVERING" || transferActive)) ||
      fertOccState === "DISTRIBUTING" ||
      (isMatchingActiveJob &&
        (activeJob?.phase === "DISTRIBUTING" || activeJob?.status === "DISTRIBUTING"))) &&
      isWithinDistributionWindow
  );

  const isMixingActive = Boolean(
    !isDistributingActive &&
      ((mixOccState === "MIXING" ||
        fertOccState === "MIXING" ||
        (isMatchingActiveJob &&
          (activeJob?.phase === "MIXING" || activeJob?.status === "MIXING"))) &&
        isWithinMixingWindow)
  );

  if (isDistributingActive || isMixingActive) {
    const activePhase = isDistributingActive ? "distribution" : "mixing";
    return {
      nextRun: "Running now",
      isPast: false,
      status: "running",
      statusReason: isDistributingActive
        ? "Sedang menyalurkan larutan fertigasi ke GH"
        : "Sedang meracik nutrisi (Mixing)",
      isEnabled: true,
      mixingLeadTimeMinutes: leadMinutes,
      mixingTime: mixTime,
      nextMixRun: isMixingActive ? "Running now" : `Today ${mixTime}`,
      phase: activePhase,
      realOccurrenceState: isDistributingActive
        ? fertOccState || "DISTRIBUTING"
        : mixOccState || fertOccState || "PREPARING",
      mixingCompleted: isDistributingActive,
      fertigationCompleted: false,
      mixingOccurrenceId: mixOccId,
      fertigationOccurrenceId: fertOccId,
    };
  }

  // 2. Authoritative completion flags — strictly separated between MIXING and FERTIGATION!
  const fertigationCompleted = scheduleIsMixing && !fertSched
    ? false
    : Boolean(
        fertOccState === "COMPLETED" ||
          deliveryState === "COMPLETED" ||
          (fertSched?.status === "completed" && fertOccState !== "PENDING" && fertOccState !== "READY_TO_SEND") ||
          isSameDayRunLabel(fertSched?.lastRun, todayIso)
      );

  const mixingCompleted = Boolean(
    fertigationCompleted ||
      mixOccState === "COMPLETED" ||
      fertOccState === "READY_TO_SEND" ||
      Boolean(fertOcc?.batchId) ||
      deliveryState === "READY" ||
      deliveryState === "READY_TO_SEND" ||
      deliveryState === "QUEUED" ||
      (mixSched?.status === "completed" && mixOccState !== "PENDING") ||
      isSameDayRunLabel(mixSched?.lastRun, todayIso)
  );

  let realCompletedTimestamp: string | undefined = undefined;
  if (fertigationCompleted) {
    if (fertOcc) {
      realCompletedTimestamp = `Today ${formatOccTime(fertOcc, timeStr)}`;
    } else if (fertSched?.lastRun && isSameDayRunLabel(fertSched.lastRun, todayIso)) {
      realCompletedTimestamp = fertSched.lastRun;
    } else {
      realCompletedTimestamp = `Today ${timeStr}`;
    }
  } else if (scheduleIsMixing && !fertSched && mixingCompleted) {
    realCompletedTimestamp = `Today ${formatOccTime(mixOcc, mixTime)}`;
  }

  // 3. Explicit terminal failure / cancellation / recovery decision on today's occurrence
  const fertFailure = !fertigationCompleted ? classifyOccurrenceFailure(fertOcc, false) : null;
  const mixFailure = !mixingCompleted && !fertigationCompleted ? classifyOccurrenceFailure(mixOcc, true) : null;
  const activeFailure = fertFailure || mixFailure;

  if (fertOccState === "AWAITING_DECISION" || mixOccState === "AWAITING_DECISION") {
    return {
      nextRun: "Menunggu Keputusan",
      isPast: true,
      status: "missed",
      statusReason: humanizeScheduleErrorCode("MISSED_AWAITING_DECISION", mixOccState === "AWAITING_DECISION"),
      isEnabled: true,
      mixingLeadTimeMinutes: leadMinutes,
      mixingTime: mixTime,
      realOccurrenceState: "AWAITING_DECISION",
      mixingCompleted,
      fertigationCompleted: false,
      mixingOccurrenceId: mixOccId,
      fertigationOccurrenceId: fertOccId,
    };
  }

  // 4. Waiting for Fertigate (Phase 3): Mixing succeeded & batch is ready, waiting for fertigation transfer!
  const hasReadyBatchWaiting = Boolean(
    !fertigationCompleted &&
      !fertFailure &&
      (fertOccState === "READY_TO_SEND" ||
        (fertOccState === "DISTRIBUTING" && curMins < schedMins - 2) ||
        deliveryState === "READY" ||
        deliveryState === "READY_TO_SEND" ||
        deliveryState === "QUEUED" ||
        (mixingCompleted &&
          (!fertOcc || fertOccState === "PENDING" || fertOccState === "QUEUED" || fertOccState === "WAITING_BATCH" || fertOccState === "PREPARING") &&
          curMins <= schedMins + Math.max(60, (schedule.recoveryWindowH || 2) * 60)))
  );

  if (hasReadyBatchWaiting && !(scheduleIsMixing && !fertSched)) {
    const isReadyEarly = fertOccState === "DISTRIBUTING" || fertOccState === "READY_TO_SEND" || deliveryState === "READY_TO_SEND";
    const suffix = isReadyEarly || curMins >= schedMins ? " (Siap Kirim)" : "";
    const hasPairedMix = Boolean(partnerSchedule || mixSched || schedule.linkedScheduleId);
    return {
      nextRun: `Today ${timeStr}${suffix}`,
      nextMixRun: `Selesai (${mixTime})`,
      isPast: false,
      status: hasPairedMix && mixingCompleted ? "waiting" : "scheduled",
      statusReason:
        curMins >= schedMins
          ? `Batch siap di tangki • Menunggu giliran kirim (${timeStr})`
          : `Mixing selesai • Menunggu jadwal fertigasi ${timeStr}`,
      isEnabled: true,
      nextExecutionMinutes: schedMins,
      mixingLeadTimeMinutes: leadMinutes,
      mixingTime: mixTime,
      phase: "waiting",
      realOccurrenceState: fertOccState || deliveryState || "READY_TO_SEND",
      mixingCompleted: true,
      fertigationCompleted: false,
      mixingOccurrenceId: mixOccId,
      fertigationOccurrenceId: fertOccId,
    };
  }

  // 5. Pending Occurrence queued on ESP32 today (not yet mixed, not failed/cancelled)
  const isPendingToday = Boolean(
    !fertigationCompleted &&
      !activeFailure &&
      ((fertOcc && (fertOccState === "PENDING" || fertOccState === "QUEUED" || fertOccState === "WAITING_BATCH" || fertOccState === "PREPARING")) ||
        (mixOcc && (mixOccState === "PENDING" || mixOccState === "QUEUED" || mixOccState === "PREPARING")))
  );

  const isEffectiveCompleted = scheduleIsMixing && !fertSched ? mixingCompleted : fertigationCompleted;

  // Helper to resolve past-cycle terminal status without EVER turning COMPLETED into MISSED
  const resolvePastTerminalStatus = (): {
    status: FertigationSchedule["status"];
    reason?: string;
  } => {
    if (isEffectiveCompleted) {
      return { status: "completed" };
    }
    if (activeFailure) {
      return { status: activeFailure.status, reason: activeFailure.reason };
    }
    if (schedule.status === "cancelled" || partnerSchedule?.status === "cancelled") {
      return { status: "cancelled", reason: "Jadwal dibatalkan" };
    }
    if (schedule.status === "failed" || (!fertSched && mixSched?.status === "failed")) {
      return { status: "failed", reason: "Eksekusi jadwal gagal" };
    }
    return {
      status: "missed",
      reason: mixingCompleted
        ? "Mixing selesai, tetapi penyaluran fertigasi melewati batas waktu eksekusi"
        : "Melewati waktu terjadwal tanpa eksekusi",
    };
  };

  const repeat = schedule.repeat || partnerSchedule?.repeat || "Every Day";
  const isOnlyToday = Boolean(
    schedule.onlyToday ||
      partnerSchedule?.onlyToday ||
      repeat === "Once" ||
      (repeat as any) === "Hari Ini Saja"
  );

  // -------------------------------------------------------------
  // 1. TRIGGER: INTERVAL (e.g. Every N hours / minutes from startTime)
  // -------------------------------------------------------------
  if (trigger === "interval") {
    const stepMin = Math.max(
      1,
      schedule.intervalMin ??
        (schedule.intervalHours
          ? Math.round(schedule.intervalHours * 60)
          : partnerSchedule?.intervalMin ??
            (partnerSchedule?.intervalHours ? Math.round(partnerSchedule.intervalHours * 60) : 240))
    );
    const startMin = schedMins;
    const endMin = schedule.endTime ? parseTimeToMinutes(schedule.endTime) : 1439;

    const slots: number[] = [];
    for (let m = startMin; m <= endMin; m += stepMin) {
      slots.push(m);
    }

    if (isPendingToday) {
      const occMin = getOccMinutes(fertOcc) ?? schedMins;
      const activeSlot = slots.find((s) => Math.abs(s - occMin) < stepMin) ?? occMin;
      const slotStr = formatMinutesToTime(activeSlot);
      const slotMixStr = subtractMinutes(slotStr, leadMinutes);
      return {
        nextRun: curMins > activeSlot ? `Today ${slotStr} (Antre)` : `Today ${slotStr}`,
        nextMixRun: `Today ${slotMixStr}`,
        isPast: false,
        status: "scheduled",
        isEnabled: true,
        nextExecutionMinutes: activeSlot,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: slotMixStr,
        realOccurrenceState: fertOccState || mixOccState,
        mixingCompleted,
        fertigationCompleted,
        mixingOccurrenceId: mixOccId,
        fertigationOccurrenceId: fertOccId,
      };
    }

    const nextSlot = slots.find((s) => s > curMins);
    if (nextSlot != null) {
      const slotTimeStr = formatMinutesToTime(nextSlot);
      const slotMixStr = subtractMinutes(slotTimeStr, leadMinutes);
      // If an earlier slot today failed/missed/completed, preserve its timestamp/status context when appropriate
      const latestPastSlot = [...slots].reverse().find((s) => s <= curMins);
      let intervalStatus: FertigationSchedule["status"] = "scheduled";
      let intervalReason: string | undefined = undefined;
      if (latestPastSlot !== undefined && activeFailure) {
        intervalStatus = activeFailure.status;
        intervalReason = activeFailure.reason;
      }
      return {
        nextRun: `Today ${slotTimeStr}`,
        nextMixRun: `Today ${slotMixStr}`,
        isPast: false,
        status: intervalStatus,
        statusReason: intervalReason,
        isEnabled: true,
        nextExecutionMinutes: nextSlot,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: slotMixStr,
        realOccurrenceState: fertOccState,
        realCompletedTimestamp,
        mixingCompleted,
        fertigationCompleted,
        mixingOccurrenceId: mixOccId,
        fertigationOccurrenceId: fertOccId,
      };
    }

    // All today's interval slots have passed -> Wrap to tomorrow's first slot
    const tomorrowStartStr = formatMinutesToTime(startMin);
    const tomorrowMixStr = subtractMinutes(tomorrowStartStr, leadMinutes);
    const pastOutcome = resolvePastTerminalStatus();
    return {
      nextRun: `Tomorrow ${tomorrowStartStr}`,
      nextMixRun: `Tomorrow ${tomorrowMixStr}`,
      isPast: true,
      status: pastOutcome.status,
      statusReason: pastOutcome.reason,
      isEnabled: true,
      mixingLeadTimeMinutes: leadMinutes,
      mixingTime: tomorrowMixStr,
      realOccurrenceState: fertOccState,
      realCompletedTimestamp,
      mixingCompleted,
      fertigationCompleted,
      mixingOccurrenceId: mixOccId,
      fertigationOccurrenceId: fertOccId,
    };
  }

  // -------------------------------------------------------------
  // 2. TRIGGER: SPECIFIC DATE (Calendar Date YYYY-MM-DD)
  // -------------------------------------------------------------
  if (trigger === "specific-date") {
    const targetDate = schedule.date || partnerSchedule?.date || todayIso;
    if (targetDate === todayIso) {
      if (isPendingToday) {
        const queueSuffix = curMins > schedMins ? " (Antre)" : "";
        return {
          nextRun: `Today ${timeStr}${queueSuffix}`,
          nextMixRun: `Today ${mixTime}`,
          isPast: false,
          status: "scheduled",
          isEnabled: true,
          nextExecutionMinutes: schedMins,
          mixingLeadTimeMinutes: leadMinutes,
          mixingTime: mixTime,
          realOccurrenceState: fertOccState || mixOccState,
          mixingCompleted,
          fertigationCompleted,
          mixingOccurrenceId: mixOccId,
          fertigationOccurrenceId: fertOccId,
        };
      }
      if (schedMins > curMins && !isEffectiveCompleted && !activeFailure) {
        return {
          nextRun: `Today ${timeStr}`,
          nextMixRun: `Today ${mixTime}`,
          isPast: false,
          status: "scheduled",
          isEnabled: true,
          nextExecutionMinutes: schedMins,
          mixingLeadTimeMinutes: leadMinutes,
          mixingTime: mixTime,
          realOccurrenceState: fertOccState,
          mixingCompleted,
          fertigationCompleted,
          mixingOccurrenceId: mixOccId,
          fertigationOccurrenceId: fertOccId,
        };
      }
      const pastOutcome = resolvePastTerminalStatus();
      return {
        nextRun: pastOutcome.status === "completed" ? "Completed" : "–",
        isPast: true,
        status: pastOutcome.status,
        statusReason: pastOutcome.reason,
        isEnabled: true,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: mixTime,
        realOccurrenceState: fertOccState,
        realCompletedTimestamp,
        mixingCompleted,
        fertigationCompleted,
        mixingOccurrenceId: mixOccId,
        fertigationOccurrenceId: fertOccId,
      };
    } else if (targetDate === tomorrowIso) {
      return {
        nextRun: `Tomorrow ${timeStr}`,
        nextMixRun: `Tomorrow ${mixTime}`,
        isPast: false,
        status: "scheduled",
        isEnabled: true,
        nextExecutionMinutes: schedMins,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: mixTime,
      };
    } else if (targetDate > todayIso) {
      return {
        nextRun: `${targetDate} ${timeStr}`,
        nextMixRun: `${targetDate} ${mixTime}`,
        isPast: false,
        status: "scheduled",
        isEnabled: true,
        nextExecutionMinutes: schedMins,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: mixTime,
      };
    } else {
      const wasCompletedOnTargetDate = Boolean(
        schedule.status === "completed" ||
          (fertSched?.lastRun && fertSched.lastRun.length > 0)
      );
      return {
        nextRun: wasCompletedOnTargetDate ? "Completed" : "–",
        isPast: true,
        status: wasCompletedOnTargetDate ? "completed" : "missed",
        statusReason: wasCompletedOnTargetDate ? undefined : "Tanggal eksekusi telah lewat tanpa penyelesaian",
        isEnabled: true,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: mixTime,
        realOccurrenceState: fertOccState,
        realCompletedTimestamp,
      };
    }
  }

  // -------------------------------------------------------------
  // 3. TRIGGER: DAYS OF WEEK (or custom days in repeat)
  // -------------------------------------------------------------
  const parseTargetDays = (repeatStr: string): number[] => {
    const rawTokens = repeatStr.toLowerCase().split(/[,/ ]+/).map((t) => t.trim()).filter(Boolean);
    const daysFound: number[] = [];
    for (const t of rawTokens) {
      if (DAY_MAP[t] !== undefined && !daysFound.includes(DAY_MAP[t])) {
        daysFound.push(DAY_MAP[t]);
      }
    }
    return daysFound;
  };

  const isDaysOfWeekTrigger = trigger === "days-of-week";
  const customDays = isDaysOfWeekTrigger ? parseTargetDays(repeat) : [];
  const hasCustomDays = customDays.length > 0;

  if (isDaysOfWeekTrigger || hasCustomDays) {
    const targetDays = hasCustomDays ? customDays : [1, 3, 5];

    for (let offset = 0; offset <= 6; offset++) {
      const checkDay = (curDayOfWeek + offset) % 7;
      if (targetDays.includes(checkDay)) {
        if (offset === 0) {
          if (isPendingToday) {
            const queueSuffix = curMins > schedMins ? " (Antre)" : "";
            return {
              nextRun: `Today ${timeStr}${queueSuffix}`,
              nextMixRun: `Today ${mixTime}`,
              isPast: false,
              status: "scheduled",
              isEnabled: true,
              nextExecutionMinutes: schedMins,
              mixingLeadTimeMinutes: leadMinutes,
              mixingTime: mixTime,
              realOccurrenceState: fertOccState || mixOccState,
              mixingCompleted,
              fertigationCompleted,
              mixingOccurrenceId: mixOccId,
              fertigationOccurrenceId: fertOccId,
            };
          }
          if (schedMins > curMins && !isEffectiveCompleted && !activeFailure) {
            return {
              nextRun: `Today ${timeStr}`,
              nextMixRun: `Today ${mixTime}`,
              isPast: false,
              status: "scheduled",
              isEnabled: true,
              nextExecutionMinutes: schedMins,
              mixingLeadTimeMinutes: leadMinutes,
              mixingTime: mixTime,
              realOccurrenceState: fertOccState,
              mixingCompleted,
              fertigationCompleted,
              mixingOccurrenceId: mixOccId,
              fertigationOccurrenceId: fertOccId,
            };
          }
        } else {
          const wasPastToday = targetDays.includes(curDayOfWeek) && (schedMins <= curMins || isEffectiveCompleted || Boolean(activeFailure));
          const pastOutcome = wasPastToday ? resolvePastTerminalStatus() : { status: "scheduled" as const, reason: undefined };
          const dayLabel = offset === 1 ? "Tomorrow" : DAY_NAMES_SHORT[checkDay];
          return {
            nextRun: `${dayLabel} ${timeStr}`,
            nextMixRun: `${dayLabel} ${mixTime}`,
            isPast: wasPastToday,
            status: pastOutcome.status,
            statusReason: pastOutcome.reason,
            isEnabled: true,
            mixingLeadTimeMinutes: leadMinutes,
            mixingTime: mixTime,
            realOccurrenceState: fertOccState,
            realCompletedTimestamp,
            mixingCompleted,
            fertigationCompleted,
            mixingOccurrenceId: mixOccId,
            fertigationOccurrenceId: fertOccId,
          };
        }
      }
    }

    return {
      nextRun: `${DAY_NAMES_SHORT[targetDays[0]]} ${timeStr}`,
      nextMixRun: `${DAY_NAMES_SHORT[targetDays[0]]} ${mixTime}`,
      isPast: true,
      status: "scheduled",
      isEnabled: true,
      mixingLeadTimeMinutes: leadMinutes,
      mixingTime: mixTime,
      realOccurrenceState: fertOccState,
      realCompletedTimestamp,
    };
  }

  // -------------------------------------------------------------
  // 4. TRIGGER: SPECIFIC TIME (Daily, Weekdays, Weekends, Once)
  // -------------------------------------------------------------
  const isPast = schedMins <= curMins || isEffectiveCompleted || Boolean(activeFailure);

  if (isPendingToday) {
    const queueSuffix = curMins > schedMins ? " (Antre)" : "";
    return {
      nextRun: `Today ${timeStr}${queueSuffix}`,
      nextMixRun: `Today ${mixTime}`,
      isPast: false,
      status: "scheduled",
      isEnabled: true,
      nextExecutionMinutes: schedMins,
      mixingLeadTimeMinutes: leadMinutes,
      mixingTime: mixTime,
      realOccurrenceState: fertOccState || mixOccState,
      mixingCompleted,
      fertigationCompleted,
      mixingOccurrenceId: mixOccId,
      fertigationOccurrenceId: fertOccId,
    };
  }

  if (isOnlyToday) {
    if (!isPast) {
      return {
        nextRun: `Today ${timeStr}`,
        nextMixRun: `Today ${mixTime}`,
        isPast: false,
        status: "scheduled",
        isEnabled: true,
        nextExecutionMinutes: schedMins,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: mixTime,
        realOccurrenceState: fertOccState,
      };
    }
    const pastOutcome = resolvePastTerminalStatus();
    return {
      nextRun: pastOutcome.status === "completed" ? "Completed" : "–",
      isPast: true,
      status: pastOutcome.status,
      statusReason: pastOutcome.reason,
      isEnabled: true,
      mixingLeadTimeMinutes: leadMinutes,
      mixingTime: mixTime,
      realOccurrenceState: fertOccState,
      realCompletedTimestamp,
      mixingCompleted,
      fertigationCompleted,
      mixingOccurrenceId: mixOccId,
      fertigationOccurrenceId: fertOccId,
    };
  }

  if (repeat === "Every Weekday") {
    const isWeekdayToday = curDayOfWeek >= 1 && curDayOfWeek <= 5;
    if (isWeekdayToday) {
      if (!isPast) {
        return {
          nextRun: `Today ${timeStr}`,
          nextMixRun: `Today ${mixTime}`,
          isPast: false,
          status: "scheduled",
          isEnabled: true,
          nextExecutionMinutes: schedMins,
          mixingLeadTimeMinutes: leadMinutes,
          mixingTime: mixTime,
          realOccurrenceState: fertOccState,
        };
      }
      const pastOutcome = resolvePastTerminalStatus();
      const nextLabel = curDayOfWeek === 5 ? "Mon" : "Tomorrow";
      return {
        nextRun: `${nextLabel} ${timeStr}`,
        nextMixRun: `${nextLabel} ${mixTime}`,
        isPast: true,
        status: pastOutcome.status,
        statusReason: pastOutcome.reason,
        isEnabled: true,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: mixTime,
        realOccurrenceState: fertOccState,
        realCompletedTimestamp,
        mixingCompleted,
        fertigationCompleted,
        mixingOccurrenceId: mixOccId,
        fertigationOccurrenceId: fertOccId,
      };
    } else {
      const nextLabel = curDayOfWeek === 0 ? "Tomorrow" : "Mon";
      return {
        nextRun: `${nextLabel} ${timeStr}`,
        nextMixRun: `${nextLabel} ${mixTime}`,
        isPast: false,
        status: "scheduled",
        isEnabled: true,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: mixTime,
      };
    }
  }

  if (repeat === "Every Weekend") {
    const isWeekendToday = curDayOfWeek === 0 || curDayOfWeek === 6;
    if (isWeekendToday) {
      if (!isPast) {
        return {
          nextRun: `Today ${timeStr}`,
          nextMixRun: `Today ${mixTime}`,
          isPast: false,
          status: "scheduled",
          isEnabled: true,
          nextExecutionMinutes: schedMins,
          mixingLeadTimeMinutes: leadMinutes,
          mixingTime: mixTime,
          realOccurrenceState: fertOccState,
        };
      }
      const pastOutcome = resolvePastTerminalStatus();
      const nextLabel = curDayOfWeek === 6 ? "Tomorrow" : "Sat";
      return {
        nextRun: `${nextLabel} ${timeStr}`,
        nextMixRun: `${nextLabel} ${mixTime}`,
        isPast: true,
        status: pastOutcome.status,
        statusReason: pastOutcome.reason,
        isEnabled: true,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: mixTime,
        realOccurrenceState: fertOccState,
        realCompletedTimestamp,
        mixingCompleted,
        fertigationCompleted,
        mixingOccurrenceId: mixOccId,
        fertigationOccurrenceId: fertOccId,
      };
    } else {
      const nextLabel = curDayOfWeek === 5 ? "Tomorrow" : "Sat";
      return {
        nextRun: `${nextLabel} ${timeStr}`,
        nextMixRun: `${nextLabel} ${mixTime}`,
        isPast: false,
        status: "scheduled",
        isEnabled: true,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: mixTime,
      };
    }
  }

  // Default: "Every Day"
  if (!isPast) {
    return {
      nextRun: `Today ${timeStr}`,
      nextMixRun: `Today ${mixTime}`,
      isPast: false,
      status: "scheduled",
      isEnabled: true,
      nextExecutionMinutes: schedMins,
      mixingLeadTimeMinutes: leadMinutes,
      mixingTime: mixTime,
      realOccurrenceState: fertOccState,
    };
  }

  const pastOutcome = resolvePastTerminalStatus();
  return {
    nextRun: `Tomorrow ${timeStr}`,
    nextMixRun: `Tomorrow ${mixTime}`,
    isPast: true,
    status: pastOutcome.status,
    statusReason: pastOutcome.reason,
    isEnabled: true,
    mixingLeadTimeMinutes: leadMinutes,
    mixingTime: mixTime,
    realOccurrenceState: fertOccState,
    realCompletedTimestamp,
    mixingCompleted,
    fertigationCompleted,
    mixingOccurrenceId: mixOccId,
    fertigationOccurrenceId: fertOccId,
  };
}

/**
 * Calculates next run string for Water Transfer schedules.
 */
export function calculateWaterTransferNextRun(
  transfer: { time?: string; repeat?: string; enabled: boolean },
  currentDate: Date = new Date(),
  currentMinutes?: number
): string {
  if (!transfer.enabled || !transfer.time) return "–";
  const curMins =
    typeof currentMinutes === "number"
      ? currentMinutes
      : currentDate.getHours() * 60 + currentDate.getMinutes();
  const schedMins = parseTimeToMinutes(transfer.time);
  if (schedMins > curMins) {
    return `Today ${transfer.time}`;
  }
  return `Tomorrow ${transfer.time}`;
}

/**
 * Helper to select the earliest upcoming schedule across a list of schedules,
 * taking into account intervals, specific dates, and days of week.
 */
export function getUpcomingSchedule(
  schedules: FertigationSchedule[],
  currentDate: Date = new Date(),
  currentMinutes?: number
): FertigationSchedule | null {
  const curMins =
    typeof currentMinutes === "number"
      ? currentMinutes
      : currentDate.getHours() * 60 + currentDate.getMinutes();
  const enabledSchedules = schedules.filter((s) => s.enabled && s.time && s.time !== "--:--");
  if (enabledSchedules.length === 0) return null;

  const candidates: Array<{ sched: FertigationSchedule; nextMin: number }> = [];

  for (const s of enabledSchedules) {
    const res = calculateScheduleNextRun(s, currentDate, curMins);
    if (res.nextRun === "Running now") {
      candidates.push({ sched: s, nextMin: curMins - 1 });
    } else if (res.nextRun.startsWith("Today")) {
      const timePart = res.nextRun.replace("Today", "").replace(/\(.*\)/, "").trim();
      const m = parseTimeToMinutes(timePart);
      candidates.push({ sched: s, nextMin: m });
    } else if (res.nextRun.startsWith("Tomorrow")) {
      const timePart = res.nextRun.replace("Tomorrow", "").trim();
      const m = parseTimeToMinutes(timePart) + 1440;
      candidates.push({ sched: s, nextMin: m });
    } else if (res.nextRun !== "–" && res.nextRun !== "Completed" && res.nextRun !== "Menunggu Keputusan") {
      const timePart = res.nextRun.split(" ").slice(-1)[0];
      const m = parseTimeToMinutes(timePart) + 2880;
      candidates.push({ sched: s, nextMin: m });
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.nextMin - b.nextMin);
  return candidates[0].sched;
}

/**
 * Extracts a concise display time string from a nextRun string.
 * e.g. "Today 06:00" -> "06:00", "Tomorrow 06:00" -> "Tomorrow 06:00", "–" -> null.
 */
export function extractNextScheduleDisplayTime(nextRunStr?: string | null): string | null {
  if (!nextRunStr || nextRunStr === "–" || nextRunStr === "Completed" || nextRunStr === "Disabled") return null;
  if (nextRunStr.startsWith("Today ")) return nextRunStr.replace("Today ", "").trim();
  return nextRunStr.trim();
}

/**
 * Builds unified fertigation rows for the schedule table.
 * Each fertigation schedule is represented by 1 cohesive paired row,
 * while strictly separating mixing vs fertigation completion, active waiting state,
 * and terminal outcomes (COMPLETED, WAITING, RUNNING, MISSED, FAILED, CANCELLED).
 */
export function buildFertigationPairedRows(
  schedules: FertigationSchedule[],
  greenhouses: Greenhouse[],
  currentMinutes: number,
  currentDate: Date = new Date(),
  todaySchedule?: any[],
  activeJob?: any,
  activeDeliveries?: any[]
): FertigationPairedRow[] {
  if (!schedules || schedules.length === 0) return [];

  const visited = new Set<string>();
  const rows: FertigationPairedRow[] = [];

  for (const s of schedules) {
    if (visited.has(s.id)) continue;

    let partner: FertigationSchedule | undefined;
    if (s.linkedScheduleId) {
      partner = schedules.find((p) => p.id === s.linkedScheduleId);
    }
    if (!partner) {
      const cleanName = stripPrefixes(s.name).toLowerCase();
      partner = schedules.find(
        (p) =>
          p.id !== s.id &&
          !visited.has(p.id) &&
          p.ghId === s.ghId &&
          stripPrefixes(p.name).toLowerCase() === cleanName
      );
    }

    let fertSched: FertigationSchedule | undefined;
    let mixSched: FertigationSchedule | undefined;

    if (partner) {
      visited.add(s.id);
      visited.add(partner.id);
      const sIsMix = s.kind === "mixing" || s.action === "MIXING" || s.name.toLowerCase().includes("[mixing]");
      const pIsMix = partner.kind === "mixing" || partner.action === "MIXING" || partner.name.toLowerCase().includes("[mixing]");
      if (sIsMix) {
        mixSched = s;
        fertSched = partner;
      } else if (pIsMix) {
        fertSched = s;
        mixSched = partner;
      } else {
        const sMin = parseTimeToMinutes(s.time);
        const pMin = parseTimeToMinutes(partner.time);
        if (sMin < pMin) {
          mixSched = s;
          fertSched = partner;
        } else {
          fertSched = s;
          mixSched = partner;
        }
      }
    } else {
      visited.add(s.id);
      const isMix = s.kind === "mixing" || s.action === "MIXING" || s.name.toLowerCase().includes("[mixing]");
      if (isMix) {
        mixSched = s;
      } else {
        fertSched = s;
      }
    }

    const primarySched = fertSched || mixSched!;
    const rawCleanName = stripPrefixes(primarySched.name) || "Jadwal Fertigasi";
    const leadMinutes = primarySched.mixingLeadTimeMinutes || mixSched?.mixingLeadTimeMinutes || 15;

    let fertTime = fertSched?.time;
    if (!fertTime) {
      fertTime = mixSched?.targetFertigationTime || (mixSched?.time ? addMinutes(mixSched.time, leadMinutes) : "06:00");
    }

    let mixTime = mixSched?.time;
    if (!mixTime) {
      mixTime = subtractMinutes(fertTime, leadMinutes);
    }

    const ghObj = greenhouses.find((g) => g.id === primarySched.ghId);
    const ghIdx = greenhouses.findIndex((g) => g.id === primarySched.ghId);
    const ghName = formatGreenhouseName(ghObj, ghIdx >= 0 ? ghIdx : 0);

    const partnerSched = fertSched === primarySched ? mixSched : fertSched;
    const schedForCalc: FertigationSchedule = {
      ...primarySched,
      ...(fertSched || {}),
      time: fertTime,
      mixingLeadTimeMinutes: leadMinutes,
    };
    const fertRun = calculateScheduleNextRun(
      schedForCalc,
      currentDate,
      currentMinutes,
      partnerSched,
      todaySchedule,
      activeJob,
      activeDeliveries
    );

    const rawTargetWater = Number(
      fertSched?.targetWaterL || mixSched?.targetWaterL || primarySched.targetWaterL || 0
    );
    const waterLabel = rawTargetWater > 0 ? `${rawTargetWater} L` : "Target belum diatur";
    const dosingA =
      fertSched?.dosingAml ||
      mixSched?.dosingAml ||
      primarySched.dosingAml ||
      primarySched.dosingChannels?.[0]?.requestedMl ||
      0;
    const dosingB =
      fertSched?.dosingBml ||
      mixSched?.dosingBml ||
      primarySched.dosingBml ||
      primarySched.dosingChannels?.[1]?.requestedMl ||
      0;
    const formulaDetail = `${waterLabel} • A ${dosingA} mL / B ${dosingB} mL`;

    // Resolve real lastRun timestamp ONLY when fertigation itself completed (or standalone mixing completed)
    let lastRunDisplay = fertSched ? fertSched.lastRun : primarySched.lastRun;
    if (fertRun.status === "completed" || fertRun.fertigationCompleted) {
      if (fertRun.realCompletedTimestamp) {
        lastRunDisplay = fertRun.realCompletedTimestamp;
      } else if (!lastRunDisplay || (!lastRunDisplay.includes("Today") && !lastRunDisplay.includes("Hari ini"))) {
        lastRunDisplay = `Today ${fertTime}`;
      }
    }

    const isBlocked =
      fertSched?.status === "blocked" ||
      primarySched.status === "blocked" ||
      fertSched?.activationState === "BLOCKED" ||
      primarySched.activationState === "BLOCKED";

    const resolvedStatus: FertigationSchedule["status"] =
      fertRun.status === "running" && (fertRun.nextRun === "Running now" || fertRun.nextRun?.includes("Running"))
        ? "running"
        : isBlocked && fertRun.status !== "completed"
        ? "blocked"
        : fertRun.status === "running"
        ? "scheduled"
        : fertRun.status;

    const fertRow: FertigationPairedRow = {
      id: fertSched?.id || primarySched.id,
      scheduleId: fertSched?.id || primarySched.id,
      name: rawCleanName,
      baseName: rawCleanName,
      greenhouse: ghName,
      ghId: primarySched.ghId,
      time: fertTime,
      trigger: primarySched.trigger || "specific-time",
      endTime: primarySched.endTime,
      date: primarySched.date,
      intervalMin: primarySched.intervalMin,
      intervalHours: primarySched.intervalHours,
      repeat:
        primarySched.trigger === "interval"
          ? (() => {
              const mins =
                primarySched.intervalMin ??
                (primarySched.intervalHours ? Math.round(primarySched.intervalHours * 60) : 240);
              const h = Math.floor(mins / 60);
              const m = mins % 60;
              const parts = [h > 0 ? `${h} Jam` : "", m > 0 ? `${m} Menit` : ""].filter(Boolean);
              return `Tiap ${parts.join(" ") || `${mins} Menit`}`;
            })()
          : primarySched.repeat || "Every Day",
      detail: `Distribusi Nutrisi • ${formulaDetail}`,
      targetWaterL: rawTargetWater > 0 ? rawTargetWater : null,
      dosingAml: dosingA,
      dosingBml: dosingB,
      lastRun: lastRunDisplay || null,
      nextRun: fertRun.nextRun,
      nextMixRun: fertRun.nextMixRun,
      enabled: fertRun.isEnabled,
      status: resolvedStatus,
      statusReason: fertRun.statusReason,
      activationState: fertSched?.activationState || primarySched.activationState,
      blockedReasons: fertSched?.blockedReasons || primarySched.blockedReasons,
      type: "fertigation",
      kind: "fertigation",
      targetFertigationTime: fertTime,
      mixingTime: mixTime,
      mixingLeadTimeMinutes: leadMinutes,
      sortKey: `${fertTime}_1_fert`,
      pairedRowRole: "fertigation",
      rawSchedule: fertSched || primarySched,
      realOccurrenceState: fertRun.realOccurrenceState,
      mixingCompleted: fertRun.mixingCompleted,
      fertigationCompleted: fertRun.fertigationCompleted,
      mixingOccurrenceId: fertRun.mixingOccurrenceId,
      fertigationOccurrenceId: fertRun.fertigationOccurrenceId,
    };

    rows.push(fertRow);
  }

  return rows.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
}
