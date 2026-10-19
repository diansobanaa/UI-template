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
  lastRun: string | null;
  nextRun: string | null;
  enabled: boolean;
  status: FertigationSchedule["status"];
  activationState?: ScheduleActivationState;
  blockedReasons?: ScheduleBlockedReason[];
  type: "fertigation";
  kind: "fertigation" | "mixing";
  targetFertigationTime?: string;
  mixingTime?: string;
  mixingLeadTimeMinutes?: number;
  nextMixRun?: string;
  realOccurrenceState?: string;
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

export interface ScheduleNextRunResult {
  nextRun: string;
  isPast: boolean;
  status: FertigationSchedule["status"];
  isEnabled: boolean;
  nextExecutionMinutes?: number;
  mixingLeadTimeMinutes?: number;
  mixingTime?: string;
  nextMixRun?: string;
  phase?: "mixing" | "distribution" | "idle";
  realOccurrenceState?: string;
  realCompletedTimestamp?: string;
}

/**
 * Calculates authoritative, trigger-aware next run timing & status for any fertigation schedule.
 * Accurately honors all 4 trigger types from AddFertigationDrawer:
 * 1. "specific-time": Daily, Weekdays, Weekends, Once.
 * 2. "days-of-week": Specific days (e.g. Mon, Wed, Fri).
 * 3. "interval": Every N hours starting from startTime within endTime window.
 * 4. "specific-date": Calendar date (YYYY-MM-DD) single execution.
 * Plus real controller execution state (todaySchedule & activeJob) and JIT mixing lead time.
 */
export function calculateScheduleNextRun(
  schedule: FertigationSchedule,
  currentDate: Date = new Date(),
  currentMinutes?: number,
  partnerSchedule?: FertigationSchedule,
  todaySchedule?: any[],
  activeJob?: any
): ScheduleNextRunResult {
  const isEnabled = schedule.enabled;
  if (!isEnabled) {
    return { nextRun: "–", isPast: false, status: "disabled", isEnabled: false };
  }

  const timeStr = schedule.time || partnerSchedule?.time || "06:00";
  const leadMinutes = schedule.mixingLeadTimeMinutes || partnerSchedule?.mixingLeadTimeMinutes || 15;
  const mixTime = subtractMinutes(timeStr, leadMinutes);
  const schedMins = parseTimeToMinutes(timeStr);
  const mixMins = Math.max(0, schedMins - leadMinutes);
  const curMins =
    typeof currentMinutes === "number"
      ? currentMinutes
      : currentDate.getHours() * 60 + currentDate.getMinutes();

  // Match live controller occurrence from ESP32 todaySchedule if provided
  const matchedOcc = Array.isArray(todaySchedule)
    ? todaySchedule.find((o) => {
        if (!o) return false;
        // 1. Direct Schedule ID match (if timestamp present, must correspond to this schedule within 15 min)
        if (
          (o.scheduleId && (o.scheduleId === schedule.id || (partnerSchedule && o.scheduleId === partnerSchedule.id) || (schedule.linkedScheduleId && o.scheduleId === schedule.linkedScheduleId))) ||
          (o.schedule_id && (o.schedule_id === schedule.id || (partnerSchedule && o.schedule_id === partnerSchedule.id) || (schedule.linkedScheduleId && o.schedule_id === schedule.linkedScheduleId)))
        ) {
          if (typeof o.scheduledTimestamp === "number" && o.scheduledTimestamp > 0) {
            const occDate = new Date(o.scheduledTimestamp * 1000);
            const occMinutes = occDate.getHours() * 60 + occDate.getMinutes();
            if (Math.abs(occMinutes - schedMins) > 15) {
              return false;
            }
          }
          return true;
        }
        // 2. Greenhouse ID + specific scheduled time match within 5 minutes
        if (
          o.ghId &&
          schedule.ghId &&
          o.ghId.toLowerCase() === schedule.ghId.toLowerCase() &&
          typeof o.scheduledTimestamp === "number" &&
          o.scheduledTimestamp > 0
        ) {
          const occDate = new Date(o.scheduledTimestamp * 1000);
          const occMinutes = occDate.getHours() * 60 + occDate.getMinutes();
          return Math.abs(occMinutes - schedMins) < 5;
        }
        return false;
      })
    : undefined;

  const occState = (matchedOcc?.status || matchedOcc?.state || "").toUpperCase();

  // Physical execution window guards:
  // - Distribution cannot physically run before its scheduled minute (with 2m early trigger tolerance), or >60m after.
  // - Mixing cannot physically run before its JIT lead-time window, or after distribution window starts.
  const isWithinDistributionWindow = curMins >= schedMins - 2 && curMins <= schedMins + 60;
  const isWithinMixingWindow = curMins >= mixMins - 5 && curMins <= schedMins + 15;

  // 1. Live Running Status on Physical Actuators
  // Actuators are running ONLY if:
  // a) activeJob is actively executing and specifically matches this schedule within its valid physical time window
  // b) Or controller occurrence state is actively distributing/mixing within its valid physical time window
  // A schedule scheduled in the future (e.g. 15:14 when current time is 01:46) CANNOT be 'Running now'!
  const isMatchingActiveJob = Boolean(
    activeJob &&
      (activeJob.status === "ACTIVE" || activeJob.status === "RUNNING" || activeJob.phase === "DISTRIBUTING" || activeJob.phase === "MIXING") &&
      activeJob.status !== "READY" &&
      activeJob.phase !== "READY" &&
      activeJob.statusLabel !== "Siap Disalurkan" &&
      ((activeJob.scheduleId &&
        (activeJob.scheduleId === schedule.id ||
          (partnerSchedule && activeJob.scheduleId === partnerSchedule.id) ||
          (schedule.linkedScheduleId && activeJob.scheduleId === schedule.linkedScheduleId))) ||
        (activeJob.ghId &&
          schedule.ghId &&
          activeJob.ghId.toLowerCase() === schedule.ghId.toLowerCase() &&
          activeJob.scheduledTimeStr &&
          activeJob.scheduledTimeStr === timeStr))
  );

  const isDistributingActive = Boolean(
    ((isMatchingActiveJob && (activeJob?.phase === "DISTRIBUTING" || activeJob?.status === "DISTRIBUTING")) ||
     occState === "DISTRIBUTING") &&
    isWithinDistributionWindow
  );

  const isMixingActive = Boolean(
    ((isMatchingActiveJob && (activeJob?.phase === "MIXING" || activeJob?.status === "MIXING")) ||
     occState === "MIXING") &&
    isWithinMixingWindow &&
    !isDistributingActive
  );

  const isRunning = isDistributingActive || isMixingActive;

  if (isRunning) {
    return {
      nextRun: "Running now",
      isPast: false,
      status: "running",
      isEnabled: true,
      mixingLeadTimeMinutes: leadMinutes,
      mixingTime: mixTime,
      nextMixRun: "Running now",
      phase: isDistributingActive ? "distribution" : "mixing",
      realOccurrenceState: occState || "RUNNING",
    };
  }

  // 2. Awaiting Operator Decision (Blackout / Recovery Interlock)
  if (occState === "AWAITING_DECISION") {
    return {
      nextRun: "Menunggu Keputusan",
      isPast: true,
      status: "missed",
      isEnabled: true,
      mixingLeadTimeMinutes: leadMinutes,
      mixingTime: mixTime,
      realOccurrenceState: "AWAITING_DECISION",
    };
  }

  // 3. Pending Occurrence queued on ESP32 today (Even if clock is past scheduled minute)
  // If occState is DISTRIBUTING but distribution window hasn't arrived yet (e.g. 15:14 premixed ready in tank),
  // treat honestly as READY_TO_SEND waiting in tank!
  const isPremixReady = occState === "READY_TO_SEND" || (occState === "DISTRIBUTING" && schedMins > curMins);
  const isPendingToday = Boolean(
    matchedOcc &&
    (occState === "PENDING" ||
     occState === "QUEUED" ||
     occState === "PREPARING" ||
     occState === "WAITING_BATCH" ||
     isPremixReady) &&
    occState !== "COMPLETED" &&
    occState !== "FAILED"
  );

  let realCompletedTimestamp: string | undefined = undefined;
  if (matchedOcc && occState === "COMPLETED") {
    if (matchedOcc.scheduledTimestamp) {
      const d = new Date(matchedOcc.scheduledTimestamp * 1000);
      const h = String(d.getHours()).padStart(2, "0");
      const m = String(d.getMinutes()).padStart(2, "0");
      realCompletedTimestamp = `Today ${h}:${m}`;
    } else {
      realCompletedTimestamp = `Today ${timeStr}`;
    }
  }

  const isCompleted = Boolean(
    (matchedOcc && occState === "COMPLETED") ||
    (schedule.lastRun && (schedule.lastRun.includes("Today") || schedule.lastRun.includes("Hari ini"))) ||
    (partnerSchedule?.lastRun && (partnerSchedule.lastRun.includes("Today") || partnerSchedule.lastRun.includes("Hari ini"))) ||
    schedule.status === "completed" ||
    partnerSchedule?.status === "completed"
  );

  const trigger = schedule.trigger || partnerSchedule?.trigger || "specific-time";
  const repeat = schedule.repeat || partnerSchedule?.repeat || "Every Day";
  const isOnlyToday = Boolean(
    schedule.onlyToday ||
    partnerSchedule?.onlyToday ||
    repeat === "Once" ||
    (repeat as any) === "Hari Ini Saja"
  );

  const todayIso = toIsoDate(currentDate);
  const tomorrowDate = new Date(currentDate.getTime() + 86400000);
  const tomorrowIso = toIsoDate(tomorrowDate);
  const curDayOfWeek = currentDate.getDay(); // 0 = Sun ... 6 = Sat

  // -------------------------------------------------------------
  // 1. TRIGGER: INTERVAL (e.g. Every N hours / minutes from startTime)
  // -------------------------------------------------------------
  if (trigger === "interval") {
    const stepMin = Math.max(
      1,
      schedule.intervalMin ??
      (schedule.intervalHours ? Math.round(schedule.intervalHours * 60) : (
        partnerSchedule?.intervalMin ??
        (partnerSchedule?.intervalHours ? Math.round(partnerSchedule.intervalHours * 60) : 240)
      ))
    );
    const intervalH = stepMin / 60;
    const startMin = schedMins;
    const endMin = schedule.endTime ? parseTimeToMinutes(schedule.endTime) : 1439;

    const slots: number[] = [];
    for (let m = startMin; m <= endMin; m += stepMin) {
      slots.push(m);
    }

    // If pending on controller today, honor current slot even if time passed
    if (isPendingToday) {
      const activeSlot = slots.find((s) => Math.abs(s - schedMins) < stepMin) || schedMins;
      return {
        nextRun: curMins > activeSlot ? `Today ${formatMinutesToTime(activeSlot)} (Antre)` : `Today ${formatMinutesToTime(activeSlot)}`,
        nextMixRun: `Today ${subtractMinutes(formatMinutesToTime(activeSlot), leadMinutes)}`,
        isPast: false,
        status: "scheduled",
        isEnabled: true,
        nextExecutionMinutes: activeSlot,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: subtractMinutes(formatMinutesToTime(activeSlot), leadMinutes),
        realOccurrenceState: occState,
      };
    }

    const nextSlot = slots.find((s) => s > curMins);
    if (nextSlot != null) {
      const slotTimeStr = formatMinutesToTime(nextSlot);
      const slotMixStr = subtractMinutes(slotTimeStr, leadMinutes);
      return {
        nextRun: `Today ${slotTimeStr}`,
        nextMixRun: `Today ${slotMixStr}`,
        isPast: false,
        status: "scheduled",
        isEnabled: true,
        nextExecutionMinutes: nextSlot,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: slotMixStr,
        realOccurrenceState: occState,
        realCompletedTimestamp,
      };
    }

    // All today's interval slots have passed -> Wrap to tomorrow's first slot
    const tomorrowStartStr = formatMinutesToTime(startMin);
    const tomorrowMixStr = subtractMinutes(tomorrowStartStr, leadMinutes);
    return {
      nextRun: `Tomorrow ${tomorrowStartStr}`,
      nextMixRun: `Tomorrow ${tomorrowMixStr}`,
      isPast: true,
      status: isCompleted ? "completed" : "missed",
      isEnabled: true,
      mixingLeadTimeMinutes: leadMinutes,
      mixingTime: tomorrowMixStr,
      realOccurrenceState: occState,
      realCompletedTimestamp,
    };
  }

  // -------------------------------------------------------------
  // 2. TRIGGER: SPECIFIC DATE (Calendar Date YYYY-MM-DD)
  // -------------------------------------------------------------
  if (trigger === "specific-date") {
    const targetDate = schedule.date || partnerSchedule?.date || todayIso;
    if (targetDate === todayIso) {
      if (isPendingToday) {
        const queueSuffix = isPremixReady ? " (Siap Kirim)" : curMins > schedMins ? " (Antre)" : "";
        return {
          nextRun: `Today ${timeStr}${queueSuffix}`,
          nextMixRun: `Today ${mixTime}`,
          isPast: false,
          status: "scheduled",
          isEnabled: true,
          nextExecutionMinutes: schedMins,
          mixingLeadTimeMinutes: leadMinutes,
          mixingTime: mixTime,
          realOccurrenceState: occState,
        };
      }
      if (schedMins > curMins) {
        return {
          nextRun: `Today ${timeStr}`,
          nextMixRun: `Today ${mixTime}`,
          isPast: false,
          status: "scheduled",
          isEnabled: true,
          nextExecutionMinutes: schedMins,
          mixingLeadTimeMinutes: leadMinutes,
          mixingTime: mixTime,
          realOccurrenceState: occState,
        };
      }
      return {
        nextRun: isCompleted ? "Completed" : "–",
        isPast: true,
        status: isCompleted ? "completed" : "missed",
        isEnabled: true,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: mixTime,
        realOccurrenceState: occState,
        realCompletedTimestamp,
      };
    } else if (targetDate === tomorrowIso) {
      return {
        nextRun: `Tomorrow ${timeStr}`,
        nextMixRun: `Tomorrow ${mixTime}`,
        isPast: false,
        status: "scheduled",
        isEnabled: true,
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
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: mixTime,
      };
    } else {
      // Past date
      return {
        nextRun: isCompleted ? "Completed" : "–",
        isPast: true,
        status: isCompleted ? "completed" : "missed",
        isEnabled: true,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: mixTime,
        realOccurrenceState: occState,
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
      if (DAY_MAP[t] !== undefined) {
        if (!daysFound.includes(DAY_MAP[t])) daysFound.push(DAY_MAP[t]);
      }
    }
    return daysFound;
  };

  const isDaysOfWeekTrigger = trigger === "days-of-week";
  const customDays = isDaysOfWeekTrigger ? parseTargetDays(repeat) : [];
  const hasCustomDays = customDays.length > 0;

  if (isDaysOfWeekTrigger || hasCustomDays) {
    const targetDays = hasCustomDays ? customDays : [1, 3, 5]; // Default Mon, Wed, Fri

    for (let offset = 0; offset <= 6; offset++) {
      const checkDay = (curDayOfWeek + offset) % 7;
      if (targetDays.includes(checkDay)) {
        if (offset === 0) {
          if (isPendingToday) {
            const queueSuffix = isPremixReady ? " (Siap Kirim)" : curMins > schedMins ? " (Antre)" : "";
            return {
              nextRun: `Today ${timeStr}${queueSuffix}`,
              nextMixRun: `Today ${mixTime}`,
              isPast: false,
              status: "scheduled",
              isEnabled: true,
              nextExecutionMinutes: schedMins,
              mixingLeadTimeMinutes: leadMinutes,
              mixingTime: mixTime,
              realOccurrenceState: occState,
            };
          }
          if (schedMins > curMins) {
            return {
              nextRun: `Today ${timeStr}`,
              nextMixRun: `Today ${mixTime}`,
              isPast: false,
              status: "scheduled",
              isEnabled: true,
              nextExecutionMinutes: schedMins,
              mixingLeadTimeMinutes: leadMinutes,
              mixingTime: mixTime,
              realOccurrenceState: occState,
            };
          }
        } else if (offset === 1) {
          const wasPastToday = targetDays.includes(curDayOfWeek) && schedMins <= curMins;
          return {
            nextRun: `Tomorrow ${timeStr}`,
            nextMixRun: `Tomorrow ${mixTime}`,
            isPast: wasPastToday,
            status: wasPastToday ? (isCompleted ? "completed" : "missed") : "scheduled",
            isEnabled: true,
            mixingLeadTimeMinutes: leadMinutes,
            mixingTime: mixTime,
            realOccurrenceState: occState,
            realCompletedTimestamp,
          };
        } else {
          const wasPastToday = targetDays.includes(curDayOfWeek) && schedMins <= curMins;
          return {
            nextRun: `${DAY_NAMES_SHORT[checkDay]} ${timeStr}`,
            nextMixRun: `${DAY_NAMES_SHORT[checkDay]} ${mixTime}`,
            isPast: wasPastToday,
            status: wasPastToday ? (isCompleted ? "completed" : "missed") : "scheduled",
            isEnabled: true,
            mixingLeadTimeMinutes: leadMinutes,
            mixingTime: mixTime,
            realOccurrenceState: occState,
            realCompletedTimestamp,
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
      realOccurrenceState: occState,
      realCompletedTimestamp,
    };
  }

  // -------------------------------------------------------------
  // 4. TRIGGER: SPECIFIC TIME (Daily, Weekdays, Weekends, Once)
  // -------------------------------------------------------------
  const isPast = schedMins <= curMins;

  if (isPendingToday) {
    const queueSuffix = isPremixReady ? " (Siap Kirim)" : curMins > schedMins ? " (Antre)" : "";
    return {
      nextRun: `Today ${timeStr}${queueSuffix}`,
      nextMixRun: `Today ${mixTime}`,
      isPast: false,
      status: "scheduled",
      isEnabled: true,
      nextExecutionMinutes: schedMins,
      mixingLeadTimeMinutes: leadMinutes,
      mixingTime: mixTime,
      realOccurrenceState: occState,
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
        realOccurrenceState: occState,
      };
    }
    return {
      nextRun: isCompleted ? "Completed" : "–",
      isPast: true,
      status: isCompleted ? "completed" : "missed",
      isEnabled: true,
      mixingLeadTimeMinutes: leadMinutes,
      mixingTime: mixTime,
      realOccurrenceState: occState,
      realCompletedTimestamp,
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
          realOccurrenceState: occState,
        };
      }
      if (curDayOfWeek === 5) {
        // Friday past -> Next Monday
        return {
          nextRun: `Mon ${timeStr}`,
          nextMixRun: `Mon ${mixTime}`,
          isPast: true,
          status: isCompleted ? "completed" : "missed",
          isEnabled: true,
          mixingLeadTimeMinutes: leadMinutes,
          mixingTime: mixTime,
          realOccurrenceState: occState,
          realCompletedTimestamp,
        };
      }
      return {
        nextRun: `Tomorrow ${timeStr}`,
        nextMixRun: `Tomorrow ${mixTime}`,
        isPast: true,
        status: isCompleted ? "completed" : "missed",
        isEnabled: true,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: mixTime,
        realOccurrenceState: occState,
        realCompletedTimestamp,
      };
    } else {
      // Saturday or Sunday
      return {
        nextRun: curDayOfWeek === 0 ? `Tomorrow ${timeStr}` : `Mon ${timeStr}`,
        nextMixRun: curDayOfWeek === 0 ? `Tomorrow ${mixTime}` : `Mon ${mixTime}`,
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
          realOccurrenceState: occState,
        };
      }
      if (curDayOfWeek === 6) {
        // Saturday past -> Sunday
        return {
          nextRun: `Tomorrow ${timeStr}`,
          nextMixRun: `Tomorrow ${mixTime}`,
          isPast: true,
          status: isCompleted ? "completed" : "missed",
          isEnabled: true,
          mixingLeadTimeMinutes: leadMinutes,
          mixingTime: mixTime,
          realOccurrenceState: occState,
          realCompletedTimestamp,
        };
      }
      // Sunday past -> Next Saturday
      return {
        nextRun: `Sat ${timeStr}`,
        nextMixRun: `Sat ${mixTime}`,
        isPast: true,
        status: isCompleted ? "completed" : "missed",
        isEnabled: true,
        mixingLeadTimeMinutes: leadMinutes,
        mixingTime: mixTime,
        realOccurrenceState: occState,
        realCompletedTimestamp,
      };
    } else {
      // Weekdays (Mon-Fri)
      return {
        nextRun: curDayOfWeek === 5 ? `Tomorrow ${timeStr}` : `Sat ${timeStr}`,
        nextMixRun: curDayOfWeek === 5 ? `Tomorrow ${mixTime}` : `Sat ${mixTime}`,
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
      realOccurrenceState: occState,
    };
  }

  return {
    nextRun: `Tomorrow ${timeStr}`,
    nextMixRun: `Tomorrow ${mixTime}`,
    isPast: true,
    status: isCompleted ? "completed" : "missed",
    isEnabled: true,
    mixingLeadTimeMinutes: leadMinutes,
    mixingTime: mixTime,
    realOccurrenceState: occState,
    realCompletedTimestamp,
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
    if (res.nextRun.startsWith("Today")) {
      const timePart = res.nextRun.replace("Today", "").trim();
      const m = parseTimeToMinutes(timePart);
      candidates.push({ sched: s, nextMin: m });
    } else if (res.nextRun.startsWith("Tomorrow")) {
      const timePart = res.nextRun.replace("Tomorrow", "").trim();
      const m = parseTimeToMinutes(timePart) + 1440;
      candidates.push({ sched: s, nextMin: m });
    } else if (res.nextRun !== "–") {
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
 * Each fertigation schedule is represented by exactly 1 row (fertigasi sebagai kesatuan dengan mixing),
 * capturing distribution time, nutrient formula, and JIT Central Dosing preparation info.
 */
export function buildFertigationPairedRows(
  schedules: FertigationSchedule[],
  greenhouses: Greenhouse[],
  currentMinutes: number,
  currentDate: Date = new Date(),
  todaySchedule?: any[],
  activeJob?: any
): FertigationPairedRow[] {
  if (!schedules || schedules.length === 0) return [];

  const visited = new Set<string>();
  const rows: FertigationPairedRow[] = [];

  for (const s of schedules) {
    if (visited.has(s.id)) continue;

    // Check if there is an explicit partner in the array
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

    // Resolve exact times
    let fertTime = fertSched?.time;
    if (!fertTime) {
      fertTime = mixSched?.targetFertigationTime || (mixSched?.time ? addMinutes(mixSched.time, leadMinutes) : "06:00");
    }

    let mixTime = mixSched?.time;
    if (!mixTime) {
      mixTime = subtractMinutes(fertTime, leadMinutes);
    }

    // Greenhouse naming
    const ghObj = greenhouses.find((g) => g.id === primarySched.ghId);
    const ghIdx = greenhouses.findIndex((g) => g.id === primarySched.ghId);
    const ghName = formatGreenhouseName(ghObj, ghIdx >= 0 ? ghIdx : 0);

    // Timing & status calculations via authoritative trigger-aware calculateScheduleNextRun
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
      activeJob
    );

    const targetWater = primarySched.targetWaterL || 80;
    const dosingA = primarySched.dosingAml || primarySched.dosingChannels?.[0]?.requestedMl || 0;
    const dosingB = primarySched.dosingBml || primarySched.dosingChannels?.[1]?.requestedMl || 0;
    const formulaDetail = `${targetWater} L • A ${dosingA}ml / B ${dosingB}ml`;

    // Resolve real lastRun timestamp if completed on ESP32 today
    let lastRunDisplay = fertSched?.lastRun || primarySched.lastRun || null;
    if (fertRun.realOccurrenceState === "COMPLETED" || fertRun.status === "completed") {
      if (fertRun.realCompletedTimestamp) {
        lastRunDisplay = fertRun.realCompletedTimestamp;
      } else if (!lastRunDisplay || (!lastRunDisplay.includes("Today") && !lastRunDisplay.includes("Hari ini"))) {
        lastRunDisplay = `Today ${fertTime}`;
      }
    }

    // Unified Fertigation Row (Kesatuan Fertigasi & Mixing)
    // Only 1 row in the table representing Fertigasi as a cohesive unit with its JIT mixing lead time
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
      repeat: primarySched.trigger === "interval"
        ? (() => {
            const mins = primarySched.intervalMin ?? (primarySched.intervalHours ? Math.round(primarySched.intervalHours * 60) : 240);
            const h = Math.floor(mins / 60);
            const m = mins % 60;
            const parts = [h > 0 ? `${h} Jam` : "", m > 0 ? `${m} Menit` : ""].filter(Boolean);
            return `Tiap ${parts.join(" ") || `${mins} Menit`}`;
          })()
        : (primarySched.repeat || "Every Day"),
      detail: `Distribusi Nutrisi • ${formulaDetail}`,
      lastRun: lastRunDisplay,
      nextRun: fertRun.nextRun,
      nextMixRun: fertRun.nextMixRun,
      enabled: fertRun.isEnabled,
      status:
        fertRun.status === "running" && (fertRun.nextRun === "Running now" || fertRun.nextRun?.includes("Running"))
          ? "running"
          : (fertSched?.status === "blocked" || primarySched.status === "blocked" || fertSched?.activationState === "BLOCKED" || primarySched.activationState === "BLOCKED")
          ? "blocked"
          : (fertRun.status === "running" ? "scheduled" : fertRun.status),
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
    };

    // Single unified row per schedule
    rows.push(fertRow);
  }

  // Sort by time / sortKey
  return rows.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
}
