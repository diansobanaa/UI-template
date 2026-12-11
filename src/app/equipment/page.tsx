import { useState, useEffect, Suspense, useCallback } from "react";
import { Cpu, Lock, RefreshCw, Sprout } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { AppShell, PageTitleBlock } from "@/components/layout/AppShell";
import { complexService, greenhouseService } from "@/lib/services";
import { useDbVersion } from "@/lib/useDb";
import {
  CANONICAL_HARDWARE_MODULES,
  HardwareModuleEntry,
  HardwareModuleGroupId,
} from "@/lib/data/gpioPinMap";
import { esp32Client } from "@/lib/api/esp32-client";
import { telemetryStreamManager } from "@/lib/api/telemetry-stream";
import { EquipmentConnectionBanner } from "@/components/ui/equipment/EquipmentConnectionBanner";
import { ComplexSwitcher } from "@/components/layout/bits";

export default function EquipmentPage() {
  return (
    <Suspense fallback={null}>
      <EquipmentContent />
    </Suspense>
  );
}

interface LiveBadge {
  label: string;
  tone: "ok" | "active" | "warn" | "idle";
}

function resolveLiveBadge(
  entry: HardwareModuleEntry,
  status: Record<string, any> | null
): LiveBadge | null {
  if (!entry.statusKey || !status) return null;
  const actuators = status.actuators ?? {};
  const sensors = status.sensors ?? {};

  switch (entry.statusKey) {
    case "wellPump":
    case "mixingPump":
    case "ghLighting":
    case "blowerFan":
    case "rawSubmersible":
    case "dosingA":
    case "dosingB":
    case "buzzer":
    case "distPump":
    case "distPumpGh2":
    case "valveGh1":
    case "valveGh2": {
      const val = actuators[entry.statusKey];
      if (typeof val !== "boolean") return null;
      return val
        ? { label: "ON", tone: "active" }
        : { label: "OFF", tone: "idle" };
    }
    case "floatLowerOk":
    case "floatLowerGh2Ok": {
      const ok = sensors[entry.statusKey];
      if (typeof ok !== "boolean") return null;
      return ok
        ? { label: "AIR OK", tone: "ok" }
        : { label: "DRY / KOSONG", tone: "warn" };
    }
    case "tamperLoopOk": {
      const ok = sensors.tamperLoopOk;
      if (typeof ok !== "boolean") return null;
      return ok
        ? { label: "INTACT", tone: "ok" }
        : { label: "OPEN!", tone: "warn" };
    }
    case "sht31Gh1": {
      const t = sensors.temperatureAirC ?? sensors.temperatureC;
      const h = sensors.humidityPct;
      if (typeof t === "number" && typeof h === "number") {
        return { label: `${t.toFixed(1)}°C · ${h.toFixed(0)}%`, tone: "ok" };
      }
      return { label: "STANDBY", tone: "idle" };
    }
    case "sht31Gh2": {
      const t = sensors.temperatureAirGh2C;
      const h = sensors.humidityGh2Pct;
      if (typeof t === "number" && typeof h === "number") {
        return { label: `${t.toFixed(1)}°C · ${h.toFixed(0)}%`, tone: "ok" };
      }
      return { label: "STANDBY", tone: "idle" };
    }
    case "ds18b20": {
      const t = sensors.temperatureWaterC;
      if (typeof t === "number") {
        return { label: `${t.toFixed(1)}°C`, tone: "ok" };
      }
      return { label: "OFFLINE", tone: "idle" };
    }
    case "bh1750": {
      const lux = sensors.lightLux;
      if (typeof lux === "number") {
        return { label: `${lux.toFixed(0)} lx`, tone: "ok" };
      }
      return { label: "OFFLINE", tone: "idle" };
    }
    case "flowRaw": {
      const lpm = sensors.flowRawZjb1Lpm;
      if (typeof lpm === "number") {
        return { label: `${lpm.toFixed(1)} L/m`, tone: lpm > 0 ? "active" : "idle" };
      }
      return null;
    }
    case "pcf8574": {
      const avail = actuators.pcf8574?.available;
      if (typeof avail !== "boolean") return null;
      return avail
        ? { label: "ONLINE (0x20)", tone: "ok" }
        : { label: "OFFLINE", tone: "warn" };
    }
    default:
      return null;
  }
}

const BADGE_CLASS: Record<LiveBadge["tone"], string> = {
  ok: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  active: "border-cyan-500/30 bg-cyan-500/10 text-cyan-300",
  warn: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  idle: "border-slate-700 bg-slate-800/70 text-slate-400",
};

const CATEGORY_LABEL: Record<HardwareModuleEntry["category"], string> = {
  ACTUATOR: "Aktuator",
  SENSOR: "Sensor",
  BUS_SYSTEM: "Bus & Sistem",
};

function EquipmentContent() {
  useDbVersion();
  const [params] = useSearchParams();
  const availableComplexes = complexService.list();
  const rawComplexId = (params.get("complex") ?? "").trim();
  const activeComplex =
    (rawComplexId ? availableComplexes.find((c) => c.id === rawComplexId) : null) ??
    availableComplexes[0];
  const complexId = activeComplex?.id ?? "complex-01";
  const ghs = complexId ? greenhouseService.byComplex(complexId) : [];

  const [liveStatus, setLiveStatus] = useState<Record<string, any> | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadLiveStatus = useCallback(async () => {
    setRefreshing(true);
    try {
      const st = await esp32Client.getStatus();
      setLiveStatus((st as any)?.data ?? (st as any) ?? null);
    } catch {
      setLiveStatus(null);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadLiveStatus();
    const timer = window.setInterval(loadLiveStatus, 10000);
    const unsubWs = telemetryStreamManager.subscribe((batch) => {
      const latest = batch?.samples?.[batch.samples.length - 1] as any;
      if (latest?.actuators) {
        setLiveStatus((prev) =>
          prev
            ? { ...prev, actuators: { ...(prev.actuators || {}), ...latest.actuators } }
            : { actuators: latest.actuators }
        );
      }
    });
    return () => {
      window.clearInterval(timer);
      unsubWs();
    };
  }, [loadLiveStatus]);

  const gh1 = ghs[0];
  const gh2 = ghs[1];

  const groups: Array<{
    id: HardwareModuleGroupId;
    title: string;
    subtitle: string;
    badge: string;
    badgeTone: "ok" | "idle";
    accent: string;
    icon: "complex" | "gh";
  }> = [
    {
      id: "COMPLEX",
      title: "Modul Complex",
      subtitle: "Infrastruktur bersama (Shared) untuk seluruh Greenhouse pada kontroler ESP32-S3",
      badge: `${CANONICAL_HARDWARE_MODULES.filter((m) => m.group === "COMPLEX").length} Modul`,
      badgeTone: "ok",
      accent: "border-cyan-500/25",
      icon: "complex",
    },
    {
      id: "GH1",
      title: gh1 ? `Modul GH 1 — ${gh1.code}${gh1.crop ? ` (${gh1.crop})` : ""}` : "Modul GH 1",
      subtitle: "Aktuator fertigasi, solenoid inlet (Opsi A), proteksi dry-run, dan sensor iklim Zona 1",
      badge: gh1 ? "Terdaftar & Aktif" : "Standby (Belum Terdaftar)",
      badgeTone: gh1 ? "ok" : "idle",
      accent: "border-emerald-500/25",
      icon: "gh",
    },
    {
      id: "GH2",
      title: gh2 ? `Modul GH 2 — ${gh2.code}${gh2.crop ? ` (${gh2.crop})` : ""}` : "Modul GH 2",
      subtitle: "Aktuator fertigasi, solenoid inlet (Opsi A), proteksi dry-run, dan sensor iklim Zona 2",
      badge: gh2 ? "Terdaftar & Aktif" : "Standby (GH 2 Belum Terdaftar)",
      badgeTone: gh2 ? "ok" : "idle",
      accent: "border-violet-500/25",
      icon: "gh",
    },
  ];

  return (
    <AppShell complexId={complexId}>
      <div className="mx-auto max-w-7xl space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <PageTitleBlock
              title="Hardware & Pin Map"
              subtitle={`Controller: ${activeComplex?.name || activeComplex?.code || complexId} · ${ghs.length} Greenhouse${ghs.length === 1 ? "" : "s"} · Konfigurasi Read-Only`}
            />
          </div>
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300">
              <Lock className="h-3.5 w-3.5 text-slate-400" />
              Read-Only
            </span>
            <button
              type="button"
              onClick={loadLiveStatus}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-600 hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              Refresh Status
            </button>
            <ComplexSwitcher complexId={complexId} complexes={availableComplexes} />
          </div>
        </div>

        <EquipmentConnectionBanner onRehydrate={loadLiveStatus} />

        <div className="space-y-6">
          {groups.map((grp) => {
            const items = CANONICAL_HARDWARE_MODULES.filter((m) => m.group === grp.id);
            return (
              <section
                key={grp.id}
                className={`rounded-xl border ${grp.accent} bg-slate-900/60 overflow-hidden`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-5 py-4">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 rounded-lg border border-slate-700 bg-slate-800 p-2 text-slate-200">
                      {grp.icon === "complex" ? (
                        <Cpu className="h-4 w-4 text-cyan-400" />
                      ) : (
                        <Sprout className="h-4 w-4 text-emerald-400" />
                      )}
                    </div>
                    <div>
                      <h2 className="text-base font-semibold text-slate-100">{grp.title}</h2>
                      <p className="text-xs text-slate-400">{grp.subtitle}</p>
                    </div>
                  </div>
                  <span
                    className={`self-start sm:self-center rounded-full border px-3 py-1 text-xs font-medium ${
                      grp.badgeTone === "ok"
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                        : "border-slate-700 bg-slate-800 text-slate-400"
                    }`}
                  >
                    {grp.badge}
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-800/80 text-[11px] uppercase tracking-wider text-slate-400">
                        <th className="px-5 py-3 font-medium">Modul</th>
                        <th className="px-4 py-3 font-medium">Jenis</th>
                        <th className="px-4 py-3 font-medium">Alamat / Pin</th>
                        <th className="px-4 py-3 font-medium">Interface & Domain</th>
                        <th className="px-4 py-3 font-medium">Status Live</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {items.map((item) => {
                        const badge = resolveLiveBadge(item, liveStatus);
                        return (
                          <tr
                            key={item.id}
                            className="hover:bg-slate-800/30 transition-colors"
                          >
                            <td className="px-5 py-3 align-top">
                              <div className="font-medium text-slate-100">{item.name}</div>
                              <div className="mt-0.5 text-xs text-slate-400">{item.notes}</div>
                            </td>
                            <td className="px-4 py-3 align-top whitespace-nowrap">
                              <span className="rounded-md border border-slate-700/80 bg-slate-800/70 px-2 py-0.5 text-[11px] text-slate-300">
                                {CATEGORY_LABEL[item.category]}
                              </span>
                            </td>
                            <td className="px-4 py-3 align-top whitespace-nowrap">
                              <div className="font-mono text-xs font-semibold text-cyan-300">
                                {item.address}
                              </div>
                              {item.headerPin && (
                                <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                                  Header: {item.headerPin}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3 align-top">
                              <div className="text-xs font-medium text-slate-200">
                                {item.interfaceLabel}
                              </div>
                              <div className="mt-0.5 text-[11px] text-slate-400">
                                {item.logicOrDomain}
                              </div>
                            </td>
                            <td className="px-4 py-3 align-top whitespace-nowrap">
                              {badge ? (
                                <span
                                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium ${BADGE_CLASS[badge.tone]}`}
                                >
                                  {badge.label}
                                </span>
                              ) : (
                                <span className="text-xs text-slate-500">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </AppShell>
  );
}
