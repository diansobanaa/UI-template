import type { FertigationSchedule, TriggerType, WellPumpSchedule } from "./types";

const DAY_OPTIONS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Resolves the active UI trigger mode for a Fertigation schedule.
 * Modes: "specific-time" | "days-of-week" | "interval" | "specific-date"
 */
export function resolveFertigationTrigger(
  initial?: Partial<FertigationSchedule> | Record<string, unknown> | null
): TriggerType {
  if (!initial) return "specific-time";

  const rawTrigger = (initial as any).trigger;
  const triggerTypeStr = typeof rawTrigger === "string"
    ? rawTrigger.toLowerCase()
    : (rawTrigger && typeof rawTrigger === "object" && typeof rawTrigger.type === "string"
      ? rawTrigger.type.toLowerCase()
      : "");

  const repeatStr = typeof initial.repeat === "string" ? initial.repeat.toLowerCase() : "";
  const intervalMin = (initial as any).intervalMin;
  const intervalHours = (initial as any).intervalHours;

  // 1. INTERVAL: explicit interval trigger, interval in repeat, or intervalMin/Hours > 0
  if (
    triggerTypeStr === "interval" ||
    triggerTypeStr.includes("interval") ||
    repeatStr === "interval" ||
    repeatStr.includes("interval") ||
    (intervalMin != null && Number(intervalMin) > 0) ||
    (intervalHours != null && Number(intervalHours) > 0)
  ) {
    return "interval";
  }

  // 2. SPECIFIC DATE: date trigger, once trigger, or date present with once repeat
  if (
    triggerTypeStr === "specific-date" ||
    triggerTypeStr.includes("date") ||
    triggerTypeStr === "once" ||
    (Boolean((initial as any).date && String((initial as any).date).trim()) && (repeatStr === "once" || triggerTypeStr === "once"))
  ) {
    return "specific-date";
  }

  // 3. DAYS OF WEEK: explicit days trigger, repeat with comma, or explicit days list
  if (
    triggerTypeStr === "days-of-week" ||
    triggerTypeStr.includes("days") ||
    triggerTypeStr.includes("week")
  ) {
    return "days-of-week";
  }
  const hasCommaDays = typeof initial.repeat === "string" && initial.repeat.includes(",");
  const isCustomDay = typeof initial.repeat === "string" && DAY_OPTIONS.includes(initial.repeat);
  const hasExplicitDays = Array.isArray((initial as any).days) && (initial as any).days.length > 0;
  if (hasCommaDays || isCustomDay || hasExplicitDays) {
    return "days-of-week";
  }

  // 4. SPECIFIC TIME (Default for time/daily schedules)
  return "specific-time";
}

/**
 * Resolves the active UI trigger mode for a Well Pump schedule.
 * Modes: "time" | "days" | "interval"
 */
export function resolveWellPumpTrigger(
  initial?: Partial<WellPumpSchedule> | Record<string, unknown> | null
): "time" | "days" | "interval" {
  if (!initial) return "time";

  const rawTrigger = (initial as any).trigger;
  const triggerTypeStr = typeof rawTrigger === "string"
    ? rawTrigger.toLowerCase()
    : (rawTrigger && typeof rawTrigger === "object" && typeof rawTrigger.type === "string"
      ? rawTrigger.type.toLowerCase()
      : "");

  const repeatStr = typeof initial.repeat === "string" ? initial.repeat.toLowerCase() : "";
  const intervalMin = (initial as any).intervalMin;

  // 1. INTERVAL: explicit interval trigger, interval in repeat, or intervalMin > 0
  if (
    triggerTypeStr === "interval" ||
    triggerTypeStr.includes("interval") ||
    repeatStr === "interval" ||
    repeatStr.includes("interval") ||
    (intervalMin != null && Number(intervalMin) > 0)
  ) {
    return "interval";
  }

  // 2. DAYS: explicit days trigger, days array with items, or repeat with comma / single day
  if (
    triggerTypeStr === "days" ||
    triggerTypeStr.includes("days") ||
    triggerTypeStr.includes("week") ||
    (Array.isArray((initial as any).days) && (initial as any).days.length > 0) ||
    (typeof initial.repeat === "string" && initial.repeat.includes(",")) ||
    (typeof initial.repeat === "string" && DAY_OPTIONS.includes(initial.repeat))
  ) {
    return "days";
  }

  // 3. TIME (Default)
  return "time";
}
