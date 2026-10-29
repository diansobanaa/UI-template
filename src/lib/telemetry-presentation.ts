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

function sensorForMetric(metricId: EnvironmentMetric["id"]): string {
  switch (metricId) {
    case "temperature": return "DHT22";
    case "humidity": return "DHT22";
    case "waterTemperature": return "DS18B20";
    case "light": return "BH1750";
    case "tank": return "Ultrasonic Level";
    case "fertigation": return "Distribution Flow";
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

/**
 * Fixed 288-slot daily temperature and environmental history model:
 * - 00:00 to 23:59 (1 point / 5 minutes = 288 points / day)
 * - Past slots: representative value
 * - Current slot: latest valid bucket
 * - Future slots: strictly null (NOT 0°C, NOT previous temperature)
 * - Curve and shaded fill in AreaChart stop at latest available data point
 */
function daily24hPoints(
  samples: TelemetrySample[],
  metricId: EnvironmentMetric["id"],
  dailyHistory?: DailyHistorySlot[],
  deviceDate = deviceClock.getTime(),
  currentValue?: number | null
): SeriesPoint[] {
  const currentSlot = Math.min(287, Math.max(0, Math.floor((deviceDate.getHours() * 60 + deviceDate.getMinutes()) / 5)));
  const result: SeriesPoint[] = new Array(288);
  const dateFormatted = deviceDate.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
  const sensor = sensorForMetric(metricId);

  // 1. If dailyHistory from ESP32 is present (288 pre-aggregated 5-min buckets):
  if (Array.isArray(dailyHistory) && dailyHistory.length === 288) {
    let hasBackendValues = false;
    for (let i = 0; i < 288; i++) {
      const hSlot = dailyHistory[i];
      let val: number | null = null;
      if (hSlot && hSlot.valid) {
        if (metricId === "temperature") {
          val = hSlot.temperatureAirC ?? hSlot.temperatureC ?? null;
        } else if (metricId === "waterTemperature") {
          val = hSlot.temperatureWaterC ?? null;
        } else if (metricId === "humidity") {
          val = hSlot.humidityPct ?? null;
        }
      }
      if (val !== null) hasBackendValues = true;
      const timeStr = hSlot?.time || `${String(Math.floor((i * 5) / 60)).padStart(2, "0")}:${String((i * 5) % 60).padStart(2, "0")}`;
      result[i] = {
        label: timeStr,
        value: i <= currentSlot ? val : null,
        slot: i,
        date: dateFormatted,
        sensorName: sensor,
        status: i > currentSlot ? "Upcoming" : (val !== null ? "Valid" : "No sample"),
        quality: val !== null ? "GOOD" : "UNAVAILABLE",
      };
    }
    if (typeof currentValue === "number" && Number.isFinite(currentValue) && (result[currentSlot]?.value === null || result[currentSlot]?.value === undefined)) {
      result[currentSlot] = {
        label: result[currentSlot]?.label || `${String(Math.floor((currentSlot * 5) / 60)).padStart(2, "0")}:${String((currentSlot * 5) % 60).padStart(2, "0")}`,
        value: Number(currentValue.toFixed(1)),
        slot: currentSlot,
        date: dateFormatted,
        sensorName: sensor,
        status: "Valid",
        quality: "GOOD",
      };
      hasBackendValues = true;
    }
    if (hasBackendValues && (metricId === "temperature" || metricId === "waterTemperature" || metricId === "humidity")) {
      return attachDeltasAndMetadata(result, metricId, dateFormatted);
    }
  }

  // 2. Aggregate from raw/spooled samples for today into the 288 5-minute buckets
  const metricSamples = samplesForMetric(samples, metricId).filter(usable);
  const todayStr = deviceDate.toISOString().slice(0, 10);
  const buckets: { sum: number; count: number }[] = Array.from({ length: 288 }, () => ({ sum: 0, count: 0 }));

  for (const s of metricSamples) {
    const sDate = new Date(s.deviceTimestamp);
    if (isNaN(sDate.getTime())) continue;
    if (sDate.toISOString().slice(0, 10) !== todayStr && sDate.toDateString() !== deviceDate.toDateString()) continue;
    const slot = Math.floor((sDate.getHours() * 60 + sDate.getMinutes()) / 5);
    if (slot >= 0 && slot < 288) {
      const v = valueForMetric(s, metricId);
      if (typeof v === "number" && Number.isFinite(v)) {
        buckets[slot].sum += v;
        buckets[slot].count += 1;
      }
    }
  }

  for (let i = 0; i < 288; i++) {
    const timeStr = `${String(Math.floor((i * 5) / 60)).padStart(2, "0")}:${String((i * 5) % 60).padStart(2, "0")}`;
    if (i > currentSlot) {
      // Future slots must contain null (never 0°C or previous value)
      result[i] = { label: timeStr, value: null, slot: i, date: dateFormatted, sensorName: sensor, status: "Upcoming", quality: "UNAVAILABLE" };
    } else if (buckets[i].count > 0) {
      result[i] = { label: timeStr, value: Number((buckets[i].sum / buckets[i].count).toFixed(1)), slot: i, date: dateFormatted, sensorName: sensor, status: "Valid", quality: "GOOD" };
    } else if (i === currentSlot && typeof currentValue === "number" && Number.isFinite(currentValue)) {
      result[i] = { label: timeStr, value: Number(currentValue.toFixed(1)), slot: i, date: dateFormatted, sensorName: sensor, status: "Valid", quality: "GOOD" };
    } else {
      result[i] = { label: timeStr, value: null, slot: i, date: dateFormatted, sensorName: sensor, status: "No sample", quality: "UNAVAILABLE" };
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
    let val: number | null = null;
    if (s.valid) {
      if (metricId === "temperature") val = s.temperatureAirC ?? s.temperatureC ?? null;
      else if (metricId === "waterTemperature") val = s.temperatureWaterC ?? null;
      else if (metricId === "humidity") val = s.humidityPct ?? null;
    }
    return {
      label: s.time || `${idx}`,
      value: val,
      slot: idx,
      date: dateFormatted,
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
  deviceDate = deviceClock.getTime()
): (EnvironmentMetric & { ranges: Record<RangeId, SeriesPoint[]>; source?: string; stale?: boolean })[] {
  const samples = [
    ...(history?.samples ?? []),
    ...(current?.samples ?? []),
  ].filter((sample, index, all) => all.findIndex((x) => x.componentId === sample.componentId && x.sequence === sample.sequence) === index);

  const historyRange = history?.range || "24H";
  const historySlots = history?.dailyHistory;

  return METRIC_DEFS.map((spec) => {
    const currentValue = current ? currentForMetric(samples.length ? samples : (current.samples ?? []), spec.id, current) : null;

    const points24H = daily24hPoints(samples, spec.id, historyRange === "24H" ? historySlots : undefined, deviceDate, currentValue);
    const points7D = (historyRange === "7D" && historySlots && historySlots.length > 0)
      ? pointsFromSlots(historySlots, spec.id)
      : pointsForRange(samples, spec.id, 24 * 7, currentValue);
    const points30D = (historyRange === "30D" && historySlots && historySlots.length > 0)
      ? pointsFromSlots(historySlots, spec.id)
      : pointsForRange(samples, spec.id, 24 * 30, currentValue);

    const ranges: Record<RangeId, SeriesPoint[]> = {
      "24H": points24H,
      "7D": points7D,
      "30D": points30D,
    };

    const activeRangeKey: RangeId = historyRange === "30D" ? "30D" : historyRange === "7D" ? "7D" : "24H";
    const stat = stats(ranges[activeRangeKey], currentValue);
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
      points: ranges[activeRangeKey],
      ranges,
      source: current?.source ?? history?.source ?? "UNAVAILABLE",
      stale: current?.stale ?? history?.stale ?? true,
    };
  });
}

/** No fabricated fruit growth. Return only persisted observations supplied by the backend. */
export function fruitDevFor(gh: Greenhouse): { label: string; count: number; weight: number }[] {
  return gh.fruitDevSeries ?? [];
}
