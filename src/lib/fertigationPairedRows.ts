import type {
  FertigationSchedule,
  Greenhouse,
  ScheduleActivationState,
  ScheduleBlockedReason,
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
  mixingLeadTimeMinutes?: number;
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

/**
 * Builds exactly 2 paired rows for every fertigation schedule:
 *  a. Baris Fertigasi (distribution time, emerald badge FERTIGASI)
 *  b. Baris Mixing (central dosing preparation time, cyan badge MIXING)
 */
export function buildFertigationPairedRows(
  schedules: FertigationSchedule[],
  greenhouses: Greenhouse[],
  currentMinutes: number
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
    } else {
      // Check heuristic matching: e.g. [Fertigasi] X and [Mixing] X with same ghId
      const cleanName = s.name.replace(/^\[(Fertigasi|Mixing)\]\s*/i, "").trim().toLowerCase();
      partner = schedules.find(
        (p) =>
          p.id !== s.id &&
          !visited.has(p.id) &&
          p.ghId === s.ghId &&
          p.name.replace(/^\[(Fertigasi|Mixing)\]\s*/i, "").trim().toLowerCase() === cleanName &&
          ((s.kind === "mixing" && p.kind !== "mixing") || (s.kind !== "mixing" && p.kind === "mixing"))
      );
    }

    let fertSched: FertigationSchedule | undefined;
    let mixSched: FertigationSchedule | undefined;

    if (partner) {
      visited.add(s.id);
      visited.add(partner.id);
      if (s.kind === "mixing") {
        mixSched = s;
        fertSched = partner;
      } else {
        fertSched = s;
        mixSched = partner;
      }
    } else {
      visited.add(s.id);
      if (s.kind === "mixing") {
        mixSched = s;
      } else {
        fertSched = s;
      }
    }

    const primarySched = fertSched || mixSched!;
    const rawCleanName = primarySched.name.replace(/^\[(Fertigasi|Mixing)\]\s*/i, "").trim() || "Jadwal Fertigasi";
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

    // Timing & status calculations
    const calcRunStatus = (timeStr: string, schedObj?: FertigationSchedule) => {
      const schedMins = parseTimeToMinutes(timeStr);
      const isPast = schedMins < currentMinutes;
      const isMissed = isPast && (!schedObj?.lastRun || !schedObj.lastRun.includes("Today"));
      const isEnabled = schedObj ? schedObj.enabled : primarySched.enabled;

      const status: FertigationSchedule["status"] = !isEnabled
        ? "disabled"
        : isMissed
        ? "missed"
        : (schedObj?.status || primarySched.status || "scheduled");

      const nextRun = !isEnabled
        ? "Disabled"
        : isPast
        ? `Tomorrow ${timeStr}`
        : `Today ${timeStr}`;

      return { status, nextRun, isEnabled };
    };

    const fertRun = calcRunStatus(fertTime, fertSched);
    const mixRun = calcRunStatus(mixTime, mixSched);

    const targetWater = primarySched.targetWaterL || 80;
    const dosingA = primarySched.dosingAml || primarySched.dosingChannels?.[0]?.requestedMl || 0;
    const dosingB = primarySched.dosingBml || primarySched.dosingChannels?.[1]?.requestedMl || 0;
    const formulaDetail = `${targetWater} L • A ${dosingA}ml / B ${dosingB}ml`;

    // 1. Row a: Baris Fertigasi (Distribution row)
    const fertRow: FertigationPairedRow = {
      id: fertSched?.id || `fert-${primarySched.id}`,
      scheduleId: fertSched?.id || primarySched.id,
      name: `[Fertigasi] ${rawCleanName}`,
      baseName: rawCleanName,
      greenhouse: ghName,
      ghId: primarySched.ghId,
      time: fertTime,
      repeat: primarySched.repeat || "Every Day",
      detail: `Distribusi Nutrisi • ${formulaDetail}`,
      lastRun: fertSched?.lastRun || null,
      nextRun: fertRun.nextRun,
      enabled: fertRun.isEnabled,
      status: fertRun.status,
      activationState: fertSched?.activationState || primarySched.activationState,
      blockedReasons: fertSched?.blockedReasons || primarySched.blockedReasons,
      type: "fertigation",
      kind: "fertigation",
      targetFertigationTime: fertTime,
      mixingLeadTimeMinutes: leadMinutes,
      sortKey: `${fertTime}_1_fert`,
      pairedRowRole: "fertigation",
      rawSchedule: fertSched || primarySched,
    };

    // 2. Row b: Baris Mixing (Central Dosing preparation row)
    const mixRow: FertigationPairedRow = {
      id: mixSched?.id || `mix-${primarySched.id}`,
      scheduleId: fertSched?.id || primarySched.id,
      name: `[Mixing] ${rawCleanName}`,
      baseName: rawCleanName,
      greenhouse: ghName,
      ghId: primarySched.ghId,
      time: mixTime,
      repeat: primarySched.repeat || "Every Day",
      detail: `Persiapan Central Dosing • JIT -${leadMinutes}m • Target Fertigasi: ${fertTime}`,
      lastRun: mixSched?.lastRun || null,
      nextRun: mixRun.nextRun,
      enabled: mixRun.isEnabled,
      status: mixRun.status,
      activationState: mixSched?.activationState || primarySched.activationState,
      blockedReasons: mixSched?.blockedReasons || primarySched.blockedReasons,
      type: "fertigation",
      kind: "mixing",
      targetFertigationTime: fertTime,
      mixingLeadTimeMinutes: leadMinutes,
      sortKey: `${fertTime}_2_mix`,
      pairedRowRole: "mixing",
      rawSchedule: mixSched || primarySched,
    };

    // Push both paired rows (Baris a: Fertigasi, Baris b: Mixing)
    rows.push(fertRow);
    rows.push(mixRow);
  }

  // Sort by sortKey (so for each fertigation time: row a Fertigasi is followed immediately by row b Mixing)
  return rows.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
}
