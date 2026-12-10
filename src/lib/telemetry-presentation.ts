import type { DailyHistorySlot, TelemetryHistoryResponse, TelemetrySample, TelemetrySnapshot } from "@/lib/api/contracts";
import type { EnvironmentMetric, Greenhouse, SeriesPoint } from "@/lib/types";
import { deviceClock } from "@/lib/device-clock";

type RangeId = "24H" | "7D" | "30D";

const METRIC_DEFS: Array<{ id: EnvironmentMetric["id"]; label: string; unit: string; metricIds: string[] }> = [
  { id: "temperature", label: "Air Temperature", unit: "°C", metricIds: ["TEMPERATURE"] },
  { id: "waterTemperature", label: "Water Temperature", unit: "°C", metricIds: ["TEMPERATURE", "WATER_TEMPERATURE"] },
  { id: "humidity", label: "Humidity", unit: "%", metricIds: ["HUMIDITY"] },
  { id: "light", label: "Light", unit: "klux", metricIds: ["LIGHT"] },
  { id: "tank", label: "Water/Tank Level", unit: "%", metricIds: ["LEVEL"] },
  { id: "fertigation", label: "Fertigation", unit: "L", metricIds: ["FERTIGATION", "FLOW"] },
];

export function formatMetricValue(val: number | string | null | undefined, metricId?: string): string {
  if (val === null || val === undefined || val === "" || val === "–") return "–";
  const num = typeof val === "number" ? val : parseFloat(String(val));
  if (!Number.isFinite(num)) return "–";

  if (metricId === "vpd") {
    return num.toFixed(2);
  }
  if (metricId === "light") {
    return num >= 100 ? Math.round(num).toLocaleString() : num.toFixed(1);
  }
  if (metricId === "tank" || metricId === "fertigation") {
    return num % 1 === 0 ? num.toFixed(0) : num.toFixed(1);
  }
  // Air temperature, Water temperature, Humidity
  return num.toFixed(1);
}

function usable(sample: TelemetrySample): boolean {
  return sample.measurementType === "MEASURED" && sample.quality === "GOOD" && typeof sample.value === "number" && Number.isFinite(sample.value);
}

function valueForMetric(sample: TelemetrySample, metricId: EnvironmentMetric["id"]): number | null {
  if (!usable(sample)) return null;
  const value = sample.value as number;
  return metricId === "light" ? value / 1000 : value;
}

function samplesForMetric(samples: TelemetrySample[], metricId: EnvironmentMetric["id"]): TelemetrySample[] {
  if (metricId === "waterTemperature") {
    return samples.filter((sample) => {
      const cId = String(sample.componentId || "").toLowerCase();
      const mId = String(sample.metricId || "").toUpperCase();
      return (mId === "TEMPERATURE" || mId === "WATER_TEMPERATURE") && (cId.includes("ds18b20") || cId.includes("water") || cId.includes("temp_ds"));
    });
  }
  if (metricId === "temperature") {
    return samples.filter((sample) => {
      const cId = String(sample.componentId || "").toLowerCase();
      const mId = String(sample.metricId || "").toUpperCase();
      if (cId.includes("ds18b20") || cId.includes("water") || cId.includes("temp_ds")) return false;
      return mId === "TEMPERATURE" || mId === "AIR_TEMPERATURE";
    });
  }
  const accepted = new Set(METRIC_DEFS.find((x) => x.id === metricId)?.metricIds ?? []);
  return samples.filter((sample) => accepted.has(String(sample.metricId || "").toUpperCase()));
}

export function sensorForMetric(metricId: EnvironmentMetric["id"] | string): string {
  switch (metricId) {
    case "temperature": return "GY-SHT31";
    case "humidity": return "GY-SHT31";
    case "waterTemperature": return "DS18B20";
    case "light": return "BH1750";
    case "tank": return "Lower Float";
    case "fertigation": return "Distribution Flow";
    case "vpd": return "GY-SHT31 (VPD)";
    default: return "Sensor";
  }
}

function attachDeltasAndMetadata(
  points: SeriesPoint[],
  metricId: EnvironmentMetric["id"],
  dateStr: string
): SeriesPoint[] {
  let prevVal: number | null = null;
  const sensor = sensorForMetric(metricId);
  return points.map((p) => {
    let delta: number | null = null;
    if (typeof p.value === "number" && Number.isFinite(p.value)) {
      if (prevVal !== null) {
        delta = Number((p.value - prevVal).toFixed(2));
      }
      prevVal = p.value;
    }
    return {
      ...p,
      date: p.date || dateStr,
      sensorName: p.sensorName || sensor,
      quality: p.quality || (p.value !== null ? "GOOD" : "UNAVAILABLE"),
      status: p.status || (p.value !== null ? "Valid" : "No sample"),
      delta,
    };
  });
}

export function formatLocalYmd(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function slotValueAndBounds(
  hSlot: DailyHistorySlot | undefined,
  metricId: EnvironmentMetric["id"]
): { val: number | null; min: number | null; max: number | null } {
  if (!hSlot || !hSlot.valid) return { val: null, min: null, max: null };
  if (metricId === "temperature") {
    return {
      val: hSlot.temperatureAirC ?? hSlot.temperatureC ?? null,
      min: hSlot.temperatureAirMinC ?? null,
      max: hSlot.temperatureAirMaxC ?? null,
    };
  }
  if (metricId === "waterTemperature") {
    return {
      val: hSlot.temperatureWaterC ?? null,
      min: hSlot.temperatureWaterMinC ?? null,
      max: hSlot.temperatureWaterMaxC ?? null,
    };
  }
  if (metricId === "humidity") {
    return {
      val: hSlot.humidityPct ?? null,
      min: hSlot.humidityMinPct ?? null,
      max: hSlot.humidityMaxPct ?? null,
    };
  }
  if (metricId === "light") {
    const luxVal = typeof hSlot.lightLux === "number" && Number.isFinite(hSlot.lightLux) ? Number((hSlot.lightLux / 1000).toFixed(2)) : null;
    return { val: luxVal, min: null, max: null };
  }
  if (metricId === "tank") {
    return {
      val: typeof hSlot.waterLevelPct === "number" && Number.isFinite(hSlot.waterLevelPct) ? hSlot.waterLevelPct : null,
      min: null,
      max: null,
    };
  }
  if (metricId === "fertigation") {
    return {
      val: typeof hSlot.totalLiters === "number" && Number.isFinite(hSlot.totalLiters) ? hSlot.totalLiters : null,
      min: null,
      max: null,
    };
  }
  return { val: null, min: null, max: null };
}

/**
 * Fixed 288-slot daily temperature and environmental history model:
 * - 00:00 to 23:59 (1 point / 5 minutes = 288 points / day)
 * - Today: future slots strictly null; past dates: full 288 slots (00:00-23:59) rendered without today's live bleed!
 */
function daily24hPoints(
  samples: TelemetrySample[],
  metricId: EnvironmentMetric["id"],
  dailyHistory?: DailyHistorySlot[],
  deviceDate = deviceClock.getTime(),
  currentValue?: number | null,
  selectedDateYmd?: string
): SeriesPoint[] {
  const todayYmd = formatLocalYmd(deviceDate);
  const effectiveYmd = selectedDateYmd && /^\d{4}-\d{2}-\d{2}$/.test(selectedDateYmd) ? selectedDateYmd : todayYmd;
  const isPastDate = effectiveYmd < todayYmd;
  const currentSlot = isPastDate
    ? 287
    : Math.min(287, Math.max(0, Math.floor((deviceDate.getHours() * 60 + deviceDate.getMinutes()) / 5)));
  const result: SeriesPoint[] = new Array(288);
  const displayDateObj = isPastDate ? new Date(`${effectiveYmd}T12:00:00`) : deviceDate;
  const dateFormatted = displayDateObj.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
  const sensor = sensorForMetric(metricId);

  // 1. If dailyHistory from ESP32 is present (288 pre-aggregated 5-min buckets):
  if (Array.isArray(dailyHistory) && dailyHistory.length === 288) {
    let hasBackendValues = false;
    for (let i = 0; i < 288; i++) {
      const hSlot = dailyHistory[i];
      const { val, min, max } = slotValueAndBounds(hSlot, metricId);
      if (val !== null) hasBackendValues = true;
      const timeStr = hSlot?.time || `${String(Math.floor((i * 5) / 60)).padStart(2, "0")}:${String((i * 5) % 60).padStart(2, "0")}`;
      const allowed = isPastDate || i <= currentSlot;
      result[i] = {
        label: timeStr,
        value: allowed ? val : null,
        min: allowed ? min : null,
        max: allowed ? max : null,
        actuatorMask: allowed ? (hSlot?.actuatorMask ?? 0) : 0,
        slot: i,
        date: dateFormatted,
        isoDate: hSlot?.date || effectiveYmd,
        sensorName: sensor,
        status: !allowed ? "Upcoming" : (val !== null ? "Valid" : "No sample"),
        quality: val !== null ? "GOOD" : "UNAVAILABLE",
      };
    }
    if (!isPastDate && typeof currentValue === "number" && Number.isFinite(currentValue) && (result[currentSlot]?.value === null || result[currentSlot]?.value === undefined)) {
      result[currentSlot] = {
        ...result[currentSlot],
        label: result[currentSlot]?.label || `${String(Math.floor((currentSlot * 5) / 60)).padStart(2, "0")}:${String((currentSlot * 5) % 60).padStart(2, "0")}`,
        value: Number(currentValue.toFixed(1)),
        slot: currentSlot,
        date: dateFormatted,
        isoDate: effectiveYmd,
        sensorName: sensor,
        status: "Valid",
        quality: "GOOD",
      };
      hasBackendValues = true;
    }
    if (hasBackendValues || isPastDate) {
      return attachDeltasAndMetadata(result, metricId, dateFormatted);
    }
  }

  // 2. Aggregate from raw/spooled samples for target date into the 288 5-minute buckets
  const metricSamples = samplesForMetric(samples, metricId).filter(usable);
  const buckets: { sum: number; count: number; min: number; max: number }[] = Array.from(
    { length: 288 },
    () => ({ sum: 0, count: 0, min: Infinity, max: -Infinity })
  );

  for (const s of metricSamples) {
    const sDate = new Date(s.deviceTimestamp);
    if (isNaN(sDate.getTime())) continue;
    if (formatLocalYmd(sDate) !== effectiveYmd) continue;
    const slot = Math.floor((sDate.getHours() * 60 + sDate.getMinutes()) / 5);
    if (slot >= 0 && slot < 288) {
      const v = valueForMetric(s, metricId);
      if (typeof v === "number" && Number.isFinite(v)) {
        buckets[slot].sum += v;
        buckets[slot].count += 1;
        if (v < buckets[slot].min) buckets[slot].min = v;
        if (v > buckets[slot].max) buckets[slot].max = v;
      }
    }
  }

  for (let i = 0; i < 288; i++) {
    const timeStr = `${String(Math.floor((i * 5) / 60)).padStart(2, "0")}:${String((i * 5) % 60).padStart(2, "0")}`;
    const allowed = isPastDate || i <= currentSlot;
    if (!allowed) {
      result[i] = { label: timeStr, value: null, slot: i, date: dateFormatted, isoDate: effectiveYmd, sensorName: sensor, status: "Upcoming", quality: "UNAVAILABLE" };
    } else if (buckets[i].count > 0) {
      result[i] = {
        label: timeStr,
        value: Number((buckets[i].sum / buckets[i].count).toFixed(1)),
        min: Number(buckets[i].min.toFixed(1)),
        max: Number(buckets[i].max.toFixed(1)),
        slot: i,
        date: dateFormatted,
        isoDate: effectiveYmd,
        sensorName: sensor,
        status: "Valid",
        quality: "GOOD",
      };
    } else if (!isPastDate && i === currentSlot && typeof currentValue === "number" && Number.isFinite(currentValue)) {
      result[i] = { label: timeStr, value: Number(currentValue.toFixed(1)), slot: i, date: dateFormatted, isoDate: effectiveYmd, sensorName: sensor, status: "Valid", quality: "GOOD" };
    } else {
      result[i] = { label: timeStr, value: null, slot: i, date: dateFormatted, isoDate: effectiveYmd, sensorName: sensor, status: "No sample", quality: "UNAVAILABLE" };
    }
  }

  return attachDeltasAndMetadata(result, metricId, dateFormatted);
}

function pointsForRange(samples: TelemetrySample[], metricId: EnvironmentMetric["id"], hours: number, currentValue?: number | null): SeriesPoint[] {
  const cutoff = Date.now() - hours * 60 * 60 * 1000;
  const sensor = sensorForMetric(metricId);
  const now = new Date();
  const dateFormatted = now.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
  const pts: SeriesPoint[] = samplesForMetric(samples, metricId)
    .filter((sample) => {
      const time = Date.parse(sample.deviceTimestamp);
      return Number.isFinite(time) && time >= cutoff;
    })
    .filter(usable)
    .map((sample, idx) => {
      const sDate = new Date(sample.deviceTimestamp);
      return {
        label: isNaN(sDate.getTime()) ? `${idx}` : sDate.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }),
        value: valueForMetric(sample, metricId) as number,
        slot: idx,
        timestamp: sample.deviceTimestamp,
        date: isNaN(sDate.getTime()) ? dateFormatted : sDate.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" }),
        sensorName: sensor,
        status: "Valid",
        quality: sample.quality || "GOOD",
      };
    })
    .slice(-200);

  if (pts.length === 0 && typeof currentValue === "number" && Number.isFinite(currentValue)) {
    return [{
      label: "Now",
      value: Number(currentValue.toFixed(1)),
      slot: 0,
      date: dateFormatted,
      sensorName: sensor,
      status: "Valid",
      quality: "GOOD",
    }];
  }
  return attachDeltasAndMetadata(pts, metricId, dateFormatted);
}

function pointsFromSlots(slots: DailyHistorySlot[] | undefined, metricId: EnvironmentMetric["id"]): SeriesPoint[] {
  if (!Array.isArray(slots) || slots.length === 0) return [];
  const sensor = sensorForMetric(metricId);
  const now = new Date();
  const dateFormatted = now.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
  const pts: SeriesPoint[] = slots.map((s, idx) => {
    const { val, min, max } = slotValueAndBounds(s, metricId);
    const isoDate = s.date || (/^\d{4}-\d{2}-\d{2}/.test(s.time || "") ? s.time.slice(0, 10) : undefined);
    const niceDate = isoDate
      ? new Date(`${isoDate}T12:00:00`).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" })
      : dateFormatted;
    return {
      label: s.time || `${idx}`,
      value: val,
      min,
      max,
      actuatorMask: s.actuatorMask ?? 0,
      slot: idx,
      date: niceDate,
      isoDate,
      sensorName: sensor,
      status: val !== null ? "Valid" : "No sample",
      quality: val !== null ? "GOOD" : "UNAVAILABLE",
    };
  });
  return attachDeltasAndMetadata(pts, metricId, dateFormatted);
}

export function currentForMetric(samples: TelemetrySample[], metricId: EnvironmentMetric["id"], currentObj?: TelemetrySnapshot | null): number | null {
  const candidates = samplesForMetric(samples, metricId).filter(usable).sort((a, b) => b.sequence - a.sequence);
  if (candidates.length) return valueForMetric(candidates[0], metricId);
  if (currentObj?.values) {
    if (metricId === "temperature") {
      if (typeof currentObj.values.temperatureAirC === "number") return currentObj.values.temperatureAirC;
      return null;
    }
    if (metricId === "waterTemperature") {
      if (typeof currentObj.values.temperatureWaterC === "number") return currentObj.values.temperatureWaterC;
      if (typeof currentObj.values.waterTemperatureC === "number") return currentObj.values.waterTemperatureC;
    }
    if (metricId === "humidity" && typeof currentObj.values.humidityPct === "number") return currentObj.values.humidityPct;
    if (metricId === "light" && typeof currentObj.values.lightLux === "number") return currentObj.values.lightLux / 1000;
    if (metricId === "tank" && typeof currentObj.values.waterLevelPct === "number") return currentObj.values.waterLevelPct;
    if (metricId === "fertigation" && typeof currentObj.values.totalLiters === "number") return currentObj.values.totalLiters;
  }
  return null;
}

function stats(points: SeriesPoint[], current: number | null): Pick<EnvironmentMetric, "current" | "min" | "max" | "avg"> {
  const validVals = points.map((p) => p.value).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (!validVals.length) return { current, min: null, max: null, avg: null };
  const min = Math.min(...validVals);
  const max = Math.max(...validVals);
  const avg = validVals.reduce((sum, value) => sum + value, 0) / validVals.length;
  return { current, min, max, avg };
}

export function environmentMetrics(
  gh: Greenhouse,
  current?: TelemetrySnapshot | null,
  history?: TelemetryHistoryResponse | null,
  deviceDate = deviceClock.getTime(),
  options?: EnvironmentMetricsOptions
): (EnvironmentMetric & { ranges: Record<RangeId, SeriesPoint[]>; source?: string; stale?: boolean })[] {
  const todayYmd = formatLocalYmd(deviceDate);
  const isPastDate = Boolean(options?.selectedDate && options.selectedDate < todayYmd);

  const historyItemsSamples = Array.isArray((history as any)?.items)
    ? (history as any).items.flatMap((item: any) => item?.samples ?? [])
    : [];

  const samples = [
    ...(history?.samples ?? []),
    ...historyItemsSamples,
    ...(!isPastDate ? (current?.samples ?? []) : []),
  ].filter((sample, index, all) => all.findIndex((x) => x.componentId === sample.componentId && x.sequence === sample.sequence) === index);

  const historyRange = history?.range || "24H";
  const activeRangeKey: RangeId = options?.activeRange ?? (historyRange === "30D" ? "30D" : historyRange === "7D" ? "7D" : "24H");
  const historySlots = history?.dailyHistory;

  const baseMetrics = METRIC_DEFS.map((spec) => {
    const liveCurrentValue = (!isPastDate && current)
      ? currentForMetric(samples.length ? samples : (current.samples ?? []), spec.id, current)
      : null;

    const points24H = daily24hPoints(
      samples,
      spec.id,
      historyRange === "24H" ? historySlots : undefined,
      deviceDate,
      liveCurrentValue,
      options?.selectedDate
    );
    const points7D = (historyRange === "7D" && historySlots && historySlots.length > 0)
      ? pointsFromSlots(historySlots, spec.id)
      : (activeRangeKey === "7D" ? [] : pointsForRange(samples, spec.id, 24 * 7, liveCurrentValue));
    const points30D = (historyRange === "30D" && historySlots && historySlots.length > 0)
      ? pointsFromSlots(historySlots, spec.id)
      : (activeRangeKey === "30D" ? [] : pointsForRange(samples, spec.id, 24 * 30, liveCurrentValue));

    const ranges: Record<RangeId, SeriesPoint[]> = {
      "24H": points24H,
      "7D": points7D,
      "30D": points30D,
    };

    const activeSeries = ranges[activeRangeKey];
    let effectiveCurrent = liveCurrentValue;
    if (effectiveCurrent === null && Array.isArray(activeSeries) && activeSeries.length > 0) {
      for (let i = activeSeries.length - 1; i >= 0; i--) {
        const v = activeSeries[i]?.value;
        if (typeof v === "number" && Number.isFinite(v)) {
          effectiveCurrent = v;
          break;
        }
      }
    }

    const stat = stats(activeSeries, effectiveCurrent);
    return {
      ...spec,
      color:
        spec.id === "temperature"
          ? "#16a34a"
          : spec.id === "waterTemperature"
            ? "#06b6d4"
            : spec.id === "humidity"
              ? "#0ea5e9"
              : spec.id === "light"
                ? "#f59e0b"
                : spec.id === "tank"
                  ? "#6366f1"
                  : "#10b981",
      ...stat,
      points: activeSeries,
      ranges,
      source: (isPastDate ? history?.source : (current?.source ?? history?.source)) ?? "UNAVAILABLE",
      stale: isPastDate ? (history?.stale ?? false) : (current?.stale ?? history?.stale ?? true),
    };
  });

  if (options?.includeVpd) {
    const tempMetric = baseMetrics.find((m) => m.id === "temperature");
    const humMetric = baseMetrics.find((m) => m.id === "humidity");
    if (tempMetric && humMetric) {
      const vpdMetric = deriveVpdEnvironmentMetric(tempMetric, humMetric, options.leafOffsetC, activeRangeKey);
      return [...baseMetrics, vpdMetric];
    }
  }

  return baseMetrics;
}

/** No fabricated fruit growth. Return only persisted observations supplied by the backend. */
export function fruitDevFor(gh: Greenhouse): { label: string; count: number; weight: number }[] {
  return gh.fruitDevSeries ?? [];
}

// ============================================================================
// AGRITECH ANALYTICS: VAPOR PRESSURE DEFICIT (VPD) CORE ENGINE
// Standard: ASABE D497.7 / Tetens Formulation with Transpirational Leaf Offset
// ============================================================================

export interface VpdResult {
  /** Leaf Vapor Pressure Deficit in kPa (accounts for canopy cooling offset, default -2.0°C) */
  vpdLeafKpa: number | null;
  /** Ambient Air Vapor Pressure Deficit in kPa (unadjusted for leaf temperature) */
  vpdAirKpa: number | null;
  /** Agronomic growth stage classification */
  zone: 'danger_low' | 'propagation' | 'vegetative' | 'flowering' | 'danger_high';
  /** Human-readable descriptive label of the microclimate zone */
  zoneLabel: string;
  /** Visual indicator color token (hex format for SVG and CSS styling) */
  zoneColor: string;
  /** Actionable agronomic recommendation for greenhouse climate actuators */
  recommendation: string;
}

/** Standard default leaf canopy temperature depression under active transpiration */
export const DEFAULT_LEAF_OFFSET_C = -2.0;

/**
 * Metadata definition for agronomic VPD target zones.
 */
export const VPD_ZONE_CONFIG: Record<
  VpdResult['zone'],
  {
    min: number;
    max: number;
    label: string;
    color: string;
    recommendation: string;
  }
> = {
  danger_low: {
    min: 0,
    max: 0.40,
    label: "Danger (Low)",
    color: "#38bdf8", // Neon Sky Cyan / Blue
    recommendation: "High mold/fungal risk. Reduce humidity or increase greenhouse ventilation.",
  },
  propagation: {
    min: 0.40,
    max: 0.80,
    label: "Propagation",
    color: "#34d399", // Emerald Light
    recommendation: "Optimal for clones, seedlings, and root system establishment.",
  },
  vegetative: {
    min: 0.80,
    max: 1.20,
    label: "Vegetative",
    color: "#10b981", // Cyber Emerald
    recommendation: "Optimal for healthy canopy growth and strong stomatal conductance.",
  },
  flowering: {
    min: 1.20,
    max: 1.60,
    label: "Flowering/Yield",
    color: "#f59e0b", // Warm Amber
    recommendation: "Optimal for generative flowering and calcium transpirational pull.",
  },
  danger_high: {
    min: 1.60,
    max: 99.0,
    label: "Danger (High)",
    color: "#f43f5e", // Crimson Rose
    recommendation: "Severe transpiration stress. Stomata closing. Mist or humidify canopy.",
  },
};

/**
 * Calculates saturation vapor pressure (VP_sat) in kPa at a given temperature in °C
 * using the standard ASABE D497.7 / Tetens formula:
 * VP_sat(T) = 0.61078 * exp((17.27 * T) / (T + 237.3))
 */
export function calculateSaturationVaporPressure(tempC: number): number {
  if (typeof tempC !== "number" || !Number.isFinite(tempC) || tempC <= -237.3) return NaN;
  return 0.61078 * Math.exp((17.27 * tempC) / (tempC + 237.3));
}

/**
 * Dew Point in Celsius via Magnus-Tetens Equation (FAO-56 standard).
 */
export function calculateDewPoint(
  tempAirC: number | string | null | undefined,
  humidityPct: number | string | null | undefined
): number | null {
  if (tempAirC === null || tempAirC === undefined || tempAirC === "" ||
      humidityPct === null || humidityPct === undefined || humidityPct === "") {
    return null;
  }
  const t = typeof tempAirC === "number" ? tempAirC : parseFloat(String(tempAirC));
  const rh = typeof humidityPct === "number" ? humidityPct : parseFloat(String(humidityPct));
  if (!Number.isFinite(t) || !Number.isFinite(rh) || rh <= 0 || rh > 100) return null;
  const a = 17.27;
  const b = 237.3;
  const alpha = (a * t) / (b + t) + Math.log(rh / 100);
  const dewPoint = (b * alpha) / (a - alpha);
  return Number(dewPoint.toFixed(2));
}

/**
 * Pure client-side derivation of Vapor Pressure Deficit (VPD in kPa)
 * from Air Temperature and Relative Humidity.
 *
 * Adheres strictly to ASABE Standard D497.7 / Tetens formula with leaf canopy
 * offset (defaults to -2.0°C).
 */
export function calculateVpd(
  tempAirC: number | string | null | undefined,
  humidityPct: number | string | null | undefined,
  leafOffsetC: number = DEFAULT_LEAF_OFFSET_C
): VpdResult | null {
  if (tempAirC === null || tempAirC === undefined || tempAirC === "" ||
      humidityPct === null || humidityPct === undefined || humidityPct === "") {
    return null;
  }

  const tAir = typeof tempAirC === "number" ? tempAirC : parseFloat(String(tempAirC));
  const rh = typeof humidityPct === "number" ? humidityPct : parseFloat(String(humidityPct));
  const offset = typeof leafOffsetC === "number" && Number.isFinite(leafOffsetC) ? leafOffsetC : DEFAULT_LEAF_OFFSET_C;

  if (!Number.isFinite(tAir) || !Number.isFinite(rh)) {
    return null;
  }

  // Sensor physical range validation (DHT22 operating limits: -40°C to +80°C, 0% to 100% RH)
  if (tAir < -40 || tAir > 80 || rh < 0 || rh > 100) {
    return null;
  }

  const tLeaf = tAir + offset;
  // Singularity guard against mathematical division by zero in Tetens denominator
  if (tLeaf <= -237.3) {
    return null;
  }

  const vpSatAir = calculateSaturationVaporPressure(tAir);
  const vpAir = vpSatAir * (rh / 100);
  const vpSatLeaf = calculateSaturationVaporPressure(tLeaf);

  // Clamping prevents negative VPD under high humidity condensation conditions
  const rawVpdLeaf = Math.max(0, vpSatLeaf - vpAir);
  const rawVpdAir = Math.max(0, vpSatAir - vpAir);

  // Rounded to standard agronomic display precision (2 decimal places)
  const vpdLeafKpa = Number(rawVpdLeaf.toFixed(2));
  const vpdAirKpa = Number(rawVpdAir.toFixed(2));

  let zone: VpdResult['zone'];
  if (vpdLeafKpa < 0.40) {
    zone = 'danger_low';
  } else if (vpdLeafKpa < 0.80) {
    zone = 'propagation';
  } else if (vpdLeafKpa < 1.20) {
    zone = 'vegetative';
  } else if (vpdLeafKpa <= 1.60) {
    zone = 'flowering';
  } else {
    zone = 'danger_high';
  }

  const config = VPD_ZONE_CONFIG[zone];

  return {
    vpdLeafKpa,
    vpdAirKpa,
    zone,
    zoneLabel: config.label,
    zoneColor: config.color,
    recommendation: config.recommendation,
  };
}

// ============================================================================
// 288-SLOT SERIES SYNCHRONIZATION & PIPELINE INTEGRATION
// ============================================================================

/**
 * Derives a synchronized 288-slot Vapor Pressure Deficit (VPD in kPa) time series
 * from concurrent Air Temperature and Humidity series points.
 */
export function deriveVpdSeries(
  airTempPoints: SeriesPoint[],
  humidityPoints: SeriesPoint[],
  leafOffsetC: number = DEFAULT_LEAF_OFFSET_C
): SeriesPoint[] {
  if (!Array.isArray(airTempPoints) || !Array.isArray(humidityPoints)) {
    return [];
  }

  const n = Math.max(airTempPoints.length, humidityPoints.length);
  const result: SeriesPoint[] = new Array(n);
  let prevVpdVal: number | null = null;

  for (let i = 0; i < n; i++) {
    const tPt = airTempPoints[i];
    const hPt = humidityPoints[i];

    const fallbackLabel = `${String(Math.floor((i * 5) / 60)).padStart(2, "0")}:${String((i * 5) % 60).padStart(2, "0")}`;
    const label = tPt?.label || hPt?.label || fallbackLabel;
    const slot = tPt?.slot ?? hPt?.slot ?? i;
    const date = tPt?.date || hPt?.date || "";
    const timestamp = tPt?.timestamp || hPt?.timestamp;
    const sensorName = "DHT22 (VPD)";

    const isUpcoming = tPt?.status === "Upcoming" || hPt?.status === "Upcoming";

    let value: number | null = null;
    let status = "No sample";
    let quality = "UNAVAILABLE";

    if (isUpcoming) {
      status = "Upcoming";
    } else {
      const tVal = tPt?.value;
      const hVal = hPt?.value;
      const hasValidT = typeof tVal === "number" && Number.isFinite(tVal);
      const hasValidH = typeof hVal === "number" && Number.isFinite(hVal);

      if (hasValidT && hasValidH) {
        const vpd = calculateVpd(tVal, hVal, leafOffsetC);
        if (vpd && vpd.vpdLeafKpa !== null) {
          value = vpd.vpdLeafKpa;
          status = "Valid";
          if (tPt?.quality === "BAD" || hPt?.quality === "BAD") {
            quality = "BAD";
          } else if (tPt?.quality === "UNCERTAIN" || hPt?.quality === "UNCERTAIN") {
            quality = "UNCERTAIN";
          } else {
            quality = "GOOD";
          }
        }
      }
    }

    let delta: number | null = null;
    if (typeof value === "number" && Number.isFinite(value)) {
      if (prevVpdVal !== null) {
        delta = Number((value - prevVpdVal).toFixed(2));
      }
      prevVpdVal = value;
    }

    let minVpd: number | null = null;
    let maxVpd: number | null = null;
    if (!isUpcoming && typeof tPt?.min === "number" && typeof tPt?.max === "number" && typeof hPt?.min === "number" && typeof hPt?.max === "number") {
      // Highest VPD occurs at max Temp + min RH; lowest VPD occurs at min Temp + max RH
      const lo = calculateVpd(tPt.min, hPt.max, leafOffsetC)?.vpdLeafKpa ?? null;
      const hi = calculateVpd(tPt.max, hPt.min, leafOffsetC)?.vpdLeafKpa ?? null;
      if (lo !== null && hi !== null) {
        minVpd = Math.min(lo, hi);
        maxVpd = Math.max(lo, hi);
      }
    }

    result[i] = {
      label,
      value,
      min: minVpd,
      max: maxVpd,
      slot,
      date,
      isoDate: tPt?.isoDate || hPt?.isoDate,
      actuatorMask: tPt?.actuatorMask ?? hPt?.actuatorMask ?? 0,
      timestamp,
      sensorName,
      status,
      quality,
      delta,
    };
  }

  return result;
}

/**
 * Options for configuring environmental metric presentation.
 */
export interface EnvironmentMetricsOptions {
  /** If true, appends the derived Vapor Pressure Deficit (VPD) metric as a 7th metric. Default: false. */
  includeVpd?: boolean;
  /** Canopy leaf temperature depression in °C. Default: -2.0°C. */
  leafOffsetC?: number;
  /** Target date YYYY-MM-DD when inspecting a past day (prevents clipping at today's clock). */
  selectedDate?: string;
  /** Active UI time range so stats and fallback behavior stay aligned with the active view. */
  activeRange?: RangeId;
}

/**
 * Derives a full EnvironmentMetric object for VPD from existing temperature and humidity metrics.
 */
export function deriveVpdEnvironmentMetric(
  airTempMetric: EnvironmentMetric & { ranges: Record<RangeId, SeriesPoint[]>; source?: string; stale?: boolean },
  humidityMetric: EnvironmentMetric & { ranges: Record<RangeId, SeriesPoint[]>; source?: string; stale?: boolean },
  leafOffsetC: number = DEFAULT_LEAF_OFFSET_C,
  activeRange: RangeId = "24H"
): EnvironmentMetric & { ranges: Record<RangeId, SeriesPoint[]>; source?: string; stale?: boolean } {
  const ranges: Record<RangeId, SeriesPoint[]> = {
    "24H": deriveVpdSeries(airTempMetric.ranges["24H"] || [], humidityMetric.ranges["24H"] || [], leafOffsetC),
    "7D": deriveVpdSeries(airTempMetric.ranges["7D"] || [], humidityMetric.ranges["7D"] || [], leafOffsetC),
    "30D": deriveVpdSeries(airTempMetric.ranges["30D"] || [], humidityMetric.ranges["30D"] || [], leafOffsetC),
  };

  let currentVpd = (airTempMetric.current !== null && humidityMetric.current !== null)
    ? calculateVpd(airTempMetric.current, humidityMetric.current, leafOffsetC)?.vpdLeafKpa ?? null
    : null;

  const activeSeries = ranges[activeRange] || ranges["24H"];
  if (currentVpd === null && activeSeries.length > 0) {
    for (let i = activeSeries.length - 1; i >= 0; i--) {
      const v = activeSeries[i]?.value;
      if (typeof v === "number" && Number.isFinite(v)) {
        currentVpd = v;
        break;
      }
    }
  }

  const stat = stats(activeSeries, currentVpd);

  return {
    id: "vpd" as any,
    label: "Vapor Pressure Deficit",
    unit: "kPa",
    color: "#8b5cf6",
    ...stat,
    points: activeSeries,
    ranges,
    source: airTempMetric.source || humidityMetric.source || "UNAVAILABLE",
    stale: Boolean(airTempMetric.stale || humidityMetric.stale),
  };
}

// ============================================================================
// STATISTICAL ENVELOPES & AGRONOMIC TARGET CORRIDORS
// ============================================================================

export interface StatEnvelope {
  upper: (number | null)[];
  center: (number | null)[];
  lower: (number | null)[];
}

export interface TargetBand {
  min: number;
  max: number;
  label: string;
  color?: string;
}

/**
 * GENERIC REFERENCE VALUES for UI guidance corridors only — not crop-specific,
 * not used by any control logic. Verify against the grown crop / growth stage.
 */
export const AGRONOMIC_TARGET_BANDS: Record<string, TargetBand> = {
  temperature: {
    min: 20.0,
    max: 28.0,
    label: "Optimal Air Temp (20–28°C)",
    color: "#16a34a",
  },
  waterTemperature: {
    min: 18.0,
    max: 24.0,
    label: "Optimal Water Temp (18–24°C)",
    color: "#06b6d4",
  },
  humidity: {
    min: 60.0,
    max: 80.0,
    label: "Optimal Humidity (60–80%)",
    color: "#0ea5e9",
  },
  vpd: {
    min: 0.80,
    max: 1.20,
    label: "Optimal Vegetative VPD (0.8–1.2 kPa)",
    color: "#10b981",
  },
  light: {
    min: 10.0,
    max: 45.0,
    label: "Active Photosynthesis (10–45 klux)",
    color: "#f59e0b",
  },
  tank: {
    min: 40.0,
    max: 90.0,
    label: "Safe Operating Buffer (40–90%)",
    color: "#6366f1",
  },
};

/**
 * Calculates rolling statistics envelopes (min, average, max) over a sliding window.
 *
 * @param points - Array of series data points.
 * @param windowSize - Number of slots in the sliding window (default: 12, corresponding to 1 hour in 5-min intervals).
 * @returns StatEnvelope containing upper (max), center (avg), and lower (min) arrays.
 */
export function calculateStatisticalEnvelopes(
  points: SeriesPoint[],
  windowSize = 12
): StatEnvelope {
  if (!Array.isArray(points)) return { upper: [], center: [], lower: [] };
  const len = points.length;
  const upper: (number | null)[] = new Array(len).fill(null);
  const center: (number | null)[] = new Array(len).fill(null);
  const lower: (number | null)[] = new Array(len).fill(null);

  // If points carry true hardware-measured min/max bounds (e.g. 7D/30D firmware rollups), use them directly!
  const hasNativeBounds = points.some(
    (p) => typeof p?.min === "number" && Number.isFinite(p.min) && typeof p?.max === "number" && Number.isFinite(p.max)
  );
  if (hasNativeBounds) {
    for (let i = 0; i < len; i++) {
      const pt = points[i];
      if (!pt || pt.status === "Upcoming" || typeof pt.value !== "number" || !Number.isFinite(pt.value)) continue;
      upper[i] = typeof pt.max === "number" && Number.isFinite(pt.max) ? pt.max : pt.value;
      center[i] = pt.value;
      lower[i] = typeof pt.min === "number" && Number.isFinite(pt.min) ? pt.min : pt.value;
    }
    return { upper, center, lower };
  }

  const win = typeof windowSize === "number" && Number.isFinite(windowSize) && windowSize > 0
    ? Math.floor(windowSize)
    : 12;

  const half = Math.floor(win / 2);

  for (let i = 0; i < len; i++) {
    const pt = points[i];
    if (pt?.status === "Upcoming") {
      upper[i] = null;
      center[i] = null;
      lower[i] = null;
      continue;
    }

    const windowVals: number[] = [];
    const start = Math.max(0, i - half);
    const end = Math.min(len - 1, i + half);

    for (let j = start; j <= end; j++) {
      const v = points[j]?.value;
      if (typeof v === "number" && Number.isFinite(v)) {
        windowVals.push(v);
      }
    }

    if (windowVals.length > 0) {
      const min = Math.min(...windowVals);
      const max = Math.max(...windowVals);
      const sum = windowVals.reduce((acc, cur) => acc + cur, 0);
      const avg = sum / windowVals.length;

      upper[i] = Number(max.toFixed(2));
      center[i] = Number(avg.toFixed(2));
      lower[i] = Number(min.toFixed(2));
    }
  }

  return { upper, center, lower };
}

/**
 * Retrieve the agronomic target band configuration for a given metric.
 */
export function getTargetBand(metricId: string): TargetBand | undefined {
  return AGRONOMIC_TARGET_BANDS[metricId];
}

/**
 * Checks if a telemetry value falls within the target band for that metric.
 * Returns null if the value or target band is undefined/null.
 */
export function isWithinTargetBand(
  value: number | null | undefined,
  metricOrBand: string | TargetBand
): boolean | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const band = typeof metricOrBand === "string" ? AGRONOMIC_TARGET_BANDS[metricOrBand] : metricOrBand;
  if (!band) return null;
  return value >= band.min && value <= band.max;
}

// ============================================================================
// ADVANCED AGRONOMIC MICROCLIMATE ANALYTICS (PURE MATH FROM MEASURED TELEMETRY)
// ============================================================================

export interface MetricStatusEvaluation {
  state: "optimal" | "high" | "low" | "offline" | "neutral";
  label: string;
  shortLabel: string;
  deltaFromBand: number | null;
}

export function evaluateMetricStatus(
  value: number | null | undefined,
  metricId: string,
  unit = ""
): MetricStatusEvaluation {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return { state: "offline", label: "Sensor Standby / Offline", shortLabel: "Standby", deltaFromBand: null };
  }
  const band = AGRONOMIC_TARGET_BANDS[metricId];
  if (!band) {
    return { state: "neutral", label: "Measured live", shortLabel: "Live", deltaFromBand: null };
  }
  if (value < band.min) {
    const diff = Number((band.min - value).toFixed(metricId === "vpd" ? 2 : 1));
    return {
      state: "low",
      label: `Di bawah target (−${diff}${unit})`,
      shortLabel: "Rendah",
      deltaFromBand: -diff,
    };
  }
  if (value > band.max) {
    const diff = Number((value - band.max).toFixed(metricId === "vpd" ? 2 : 1));
    return {
      state: "high",
      label: `Di atas target (+${diff}${unit})`,
      shortLabel: "Tinggi",
      deltaFromBand: diff,
    };
  }
  return { state: "optimal", label: "Optimal dalam zona target", shortLabel: "Optimal", deltaFromBand: 0 };
}

export interface TimeInRangeStats {
  validCount: number;
  optimalPct: number | null;
  highPct: number | null;
  lowPct: number | null;
  optimalMinutes: number;
  stressMinutes: number;
}

/**
 * Computes % of measured slots inside / above / below the agronomic target corridor.
 * Uses 5 minutes per slot for 24H buckets (288 slots/day).
 */
export function computeTimeInRange(
  points: SeriesPoint[] | undefined,
  metricId: string,
  minutesPerSlot = 5
): TimeInRangeStats {
  const band = AGRONOMIC_TARGET_BANDS[metricId];
  if (!Array.isArray(points) || !band) {
    return { validCount: 0, optimalPct: null, highPct: null, lowPct: null, optimalMinutes: 0, stressMinutes: 0 };
  }
  let valid = 0;
  let optimal = 0;
  let high = 0;
  let low = 0;
  for (const p of points) {
    if (p?.status === "Upcoming") continue;
    if (typeof p?.value !== "number" || !Number.isFinite(p.value)) continue;
    valid++;
    if (p.value < band.min) low++;
    else if (p.value > band.max) high++;
    else optimal++;
  }
  if (valid === 0) {
    return { validCount: 0, optimalPct: null, highPct: null, lowPct: null, optimalMinutes: 0, stressMinutes: 0 };
  }
  const optimalPct = Math.round((optimal / valid) * 100);
  const highPct = Math.round((high / valid) * 100);
  const lowPct = Math.max(0, 100 - optimalPct - highPct);
  return {
    validCount: valid,
    optimalPct,
    highPct,
    lowPct,
    optimalMinutes: optimal * minutesPerSlot,
    stressMinutes: (high + low) * minutesPerSlot,
  };
}

export interface DayNightDifStats {
  dayAvgC: number | null;
  nightAvgC: number | null;
  difC: number | null;
  gddBase10: number | null;
  difInterpretation: string;
}

/**
 * Computes Day (06:00-18:00) vs Night (18:00-06:00) temperature differential (DIF)
 * and Growing Degree Days (base 10°C) from 24H 5-min bucket series.
 */
export function computeDayNightDif(tempPoints24h: SeriesPoint[] | undefined): DayNightDifStats {
  if (!Array.isArray(tempPoints24h) || tempPoints24h.length === 0) {
    return { dayAvgC: null, nightAvgC: null, difC: null, gddBase10: null, difInterpretation: "Menunggu data siang & malam" };
  }
  let daySum = 0;
  let dayN = 0;
  let nightSum = 0;
  let nightN = 0;
  let minT = Infinity;
  let maxT = -Infinity;

  for (let i = 0; i < tempPoints24h.length; i++) {
    const p = tempPoints24h[i];
    if (p?.status === "Upcoming" || typeof p?.value !== "number" || !Number.isFinite(p.value)) continue;
    if (p.value < minT) minT = p.value;
    if (p.value > maxT) maxT = p.value;

    let hour = Math.floor((i * 5) / 60);
    const hm = p.label?.match(/(\d{2}):\d{2}/);
    if (hm) {
      hour = parseInt(hm[1], 10);
    }
    if (hour >= 6 && hour < 18) {
      daySum += p.value;
      dayN++;
    } else {
      nightSum += p.value;
      nightN++;
    }
  }

  const dayAvgC = dayN > 0 ? Number((daySum / dayN).toFixed(1)) : null;
  const nightAvgC = nightN > 0 ? Number((nightSum / nightN).toFixed(1)) : null;
  const difC = dayAvgC !== null && nightAvgC !== null ? Number((dayAvgC - nightAvgC).toFixed(1)) : null;
  const gddBase10 = Number.isFinite(minT) && Number.isFinite(maxT)
    ? Number(Math.max(0, (maxT + minT) / 2 - 10).toFixed(1))
    : null;

  let difInterpretation = "Menunggu data siang & malam";
  if (difC !== null) {
    if (difC > 6) difInterpretation = "DIF Tinggi (+): Dorong pemanjangan ruas";
    else if (difC >= 2) difInterpretation = "DIF Positif Seimbang (Ideal)";
    else if (difC >= -1) difInterpretation = "Zero DIF: Pertumbuhan kompak";
    else difInterpretation = "DIF Negatif: Malam lebih hangat dari siang";
  }

  return { dayAvgC, nightAvgC, difC, gddBase10, difInterpretation };
}

/**
 * Computes hourly rate of change (delta/hour) over the latest ~1 hour of 5-min points.
 */
export function computeRatePerHour(points24h: SeriesPoint[] | undefined): number | null {
  if (!Array.isArray(points24h) || points24h.length < 2) return null;
  let lastIdx = -1;
  for (let i = points24h.length - 1; i >= 0; i--) {
    if (points24h[i]?.status !== "Upcoming" && typeof points24h[i]?.value === "number" && Number.isFinite(points24h[i].value as number)) {
      lastIdx = i;
      break;
    }
  }
  if (lastIdx <= 0) return null;
  // Look back between 3 slots (15m) and 12 slots (60m) for a valid earlier point
  let refIdx = -1;
  const targetIdx = Math.max(0, lastIdx - 12);
  for (let i = targetIdx; i <= lastIdx - 3; i++) {
    if (typeof points24h[i]?.value === "number" && Number.isFinite(points24h[i].value as number)) {
      refIdx = i;
      break;
    }
  }
  if (refIdx < 0) return null;
  const dtHours = ((lastIdx - refIdx) * 5) / 60;
  if (dtHours <= 0) return null;
  const dv = (points24h[lastIdx].value as number) - (points24h[refIdx].value as number);
  return Number((dv / dtHours).toFixed(1));
}

/**
 * Computes Daily Light Integral (mol/m²/day) from 24H 5-min klux buckets.
 * Uses standard sunlight PAR approximation: 1 klux ≈ 18.5 µmol/m²/s.
 */
export function computeDliMol(lightPoints24h: SeriesPoint[] | undefined): number | null {
  if (!Array.isArray(lightPoints24h) || lightPoints24h.length === 0) return null;
  let valid = 0;
  let totalMol = 0;
  for (const p of lightPoints24h) {
    if (p?.status === "Upcoming" || typeof p?.value !== "number" || !Number.isFinite(p.value)) continue;
    valid++;
    const ppfd = Math.max(0, p.value) * 18.5; // µmol/m²/s
    totalMol += (ppfd * 300) / 1_000_000; // 5-min = 300 s
  }
  if (valid === 0) return null;
  return Number(totalMol.toFixed(2));
}

/**
 * Returns a smoothed (rolling average) copy of a SeriesPoint array without mutating upcoming/null slots.
 */
export function smoothSeriesPoints(points: SeriesPoint[], windowSlots = 12): SeriesPoint[] {
  if (!Array.isArray(points) || points.length === 0) return points;
  const half = Math.max(1, Math.floor(windowSlots / 2));
  return points.map((pt, idx) => {
    if (pt.status === "Upcoming" || pt.value === null || !Number.isFinite(pt.value)) {
      return pt;
    }
    let sum = 0;
    let count = 0;
    const start = Math.max(0, idx - half);
    const end = Math.min(points.length - 1, idx + half);
    for (let j = start; j <= end; j++) {
      const v = points[j]?.value;
      if (points[j]?.status !== "Upcoming" && typeof v === "number" && Number.isFinite(v)) {
        sum += v;
        count++;
      }
    }
    return count > 0 ? { ...pt, value: Number((sum / count).toFixed(2)) } : pt;
  });
}

/**
 * Exports current environmental telemetry series to a downloadable CSV file.
 */
export function downloadEnvironmentalCsv(params: {
  ghCode: string;
  range: string;
  selectedDate?: string;
  tempPoints: SeriesPoint[];
  humPoints: SeriesPoint[];
  waterTempPoints: SeriesPoint[];
  lightPoints: SeriesPoint[];
  vpdPoints: SeriesPoint[];
}): number {
  const { ghCode, range, selectedDate, tempPoints, humPoints, waterTempPoints, lightPoints, vpdPoints } = params;
  const len = Math.max(tempPoints.length, humPoints.length, waterTempPoints.length, lightPoints.length, vpdPoints.length);
  const rows: string[] = [
    "Slot,Time,Date,Air_Temp_C,Humidity_Pct,Leaf_VPD_kPa,Dew_Point_C,Water_Temp_C,Light_klux",
  ];
  let exported = 0;
  for (let i = 0; i < len; i++) {
    const tPt = tempPoints[i];
    const hPt = humPoints[i];
    const wPt = waterTempPoints[i];
    const lPt = lightPoints[i];
    const vPt = vpdPoints[i];
    if (
      tPt?.value == null &&
      hPt?.value == null &&
      wPt?.value == null &&
      lPt?.value == null &&
      vPt?.value == null
    ) {
      continue;
    }
    const label = tPt?.label || hPt?.label || wPt?.label || lPt?.label || String(i);
    const dateStr = (tPt?.date || hPt?.date || selectedDate || new Date().toISOString().slice(0, 10)).replace(/,/g, "");
    const dp = tPt?.value != null && hPt?.value != null ? calculateDewPoint(tPt.value, hPt.value) : null;
    rows.push([
      i,
      `"${label}"`,
      `"${dateStr}"`,
      tPt?.value != null ? tPt.value.toFixed(2) : "",
      hPt?.value != null ? hPt.value.toFixed(1) : "",
      vPt?.value != null ? vPt.value.toFixed(2) : "",
      dp != null ? dp.toFixed(1) : "",
      wPt?.value != null ? wPt.value.toFixed(2) : "",
      lPt?.value != null ? lPt.value.toFixed(2) : "",
    ].join(","));
    exported++;
  }
  const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const stamp = selectedDate || new Date().toISOString().slice(0, 10);
  link.href = url;
  link.download = `agrotech-${ghCode.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-env-${range}-${stamp}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return exported;
}

export interface SeriesExtremes {
  minVal: number | null;
  minTime: string | null;
  maxVal: number | null;
  maxTime: string | null;
  validCount: number;
}

/**
 * Finds the min and max measured values along with the exact timestamp label when each occurred.
 */
export function findSeriesExtremes(points: SeriesPoint[] | undefined): SeriesExtremes {
  if (!Array.isArray(points) || points.length === 0) {
    return { minVal: null, minTime: null, maxVal: null, maxTime: null, validCount: 0 };
  }
  let minVal = Infinity;
  let minTime: string | null = null;
  let maxVal = -Infinity;
  let maxTime: string | null = null;
  let validCount = 0;

  for (const p of points) {
    if (p?.status === "Upcoming" || typeof p?.value !== "number" || !Number.isFinite(p.value)) continue;
    validCount++;
    if (p.value < minVal) {
      minVal = p.value;
      minTime = p.label || null;
    }
    if (p.value > maxVal) {
      maxVal = p.value;
      maxTime = p.label || null;
    }
  }
  if (validCount === 0) {
    return { minVal: null, minTime: null, maxVal: null, maxTime: null, validCount: 0 };
  }
  return { minVal, minTime, maxVal, maxTime, validCount };
}

/**
 * Slices a 288-slot (5-min) 24H series to the most recent N hours up to the latest valid slot
 * (or current device slot), preserving original timestamps and re-indexing slots 0..k for crisp rendering.
 */
export function sliceRecentHoursWindow(points: SeriesPoint[], hours: 3 | 6 | 12 | 24): SeriesPoint[] {
  if (!Array.isArray(points) || points.length !== 288 || hours === 24) return points;
  const windowSlots = hours * 12; // 12 slots per hour (5-min buckets)
  let endSlot = -1;
  for (let i = points.length - 1; i >= 0; i--) {
    if (points[i]?.status !== "Upcoming" && typeof points[i]?.value === "number" && Number.isFinite(points[i].value as number)) {
      endSlot = i;
      break;
    }
  }
  if (endSlot < 0) {
    const now = deviceClock.getTime();
    endSlot = Math.min(287, Math.max(windowSlots - 1, Math.floor((now.getHours() * 60 + now.getMinutes()) / 5)));
  }
  const startSlot = Math.max(0, endSlot - windowSlots + 1);
  return points.slice(startSlot, endSlot + 1).map((p, idx) => ({ ...p, slot: idx }));
}
