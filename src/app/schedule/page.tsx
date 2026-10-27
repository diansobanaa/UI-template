"use client";

import { Suspense, useEffect, useState, memo, type ComponentType, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  Droplets,
  Fan,
  FlaskConical,
  Lightbulb,
  ListOrdered,
  MonitorCog,
  Pencil,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Trash2,
  Waves,
  WifiOff,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { ComplexSwitcher } from "@/components/layout/bits";
import { IconButton } from "@/components/ui/primitives";
import { ConfirmDialog } from "@/components/ui/overlay";
import { TodayScheduleTimeline } from "@/components/timeline";
import { AddFertigationDrawer } from "@/components/schedule/AddFertigationDrawer";
import { AddWellPumpDrawer } from "@/components/schedule/AddWellPumpDrawer";
import { AddFanScheduleDrawer } from "@/components/schedule/AddFanScheduleDrawer";
import { AddLightingScheduleDrawer } from "@/components/schedule/AddLightingScheduleDrawer";
import { WellPumpControlCard } from "@/components/WellPumpControlCard";
import { useToast } from "@/components/ui/toast";
import { complexService, fertigationService, greenhouseService, scheduleService } from "@/lib/services";
import { useDbVersion } from "@/lib/useDb";
import { errorMessage } from "@/lib/errors";
import { SYSTEM_NOW, formatGreenhouseName } from "@/lib/format";
import type { FanSchedule, FertigationSchedule, LightingSchedule, ScheduleActivationState, ScheduleBlockedReason, ScheduleStatus, WellPumpSchedule } from "@/lib/types";
import { complexRealtimeState } from "@/lib/realtime";
import { LiveStatus } from "@/components/ui/LiveStatus";
import { TopologyCapabilityPanel, type GreenhouseTopologyState } from "@/components/ui/TopologyCapabilityPanel";
import { calculateCapabilities } from "@/lib/runtime/topology-engine";
import { esp32Client } from "@/lib/api/esp32-client";
import { isDirectEsp32Enabled, isPythonBackendEnabled } from "@/lib/api/backend-client";
import { PythonClient } from "@/lib/api/python-client";
import { FertigationQueueDashboard } from "@/components/fertigation/FertigationQueueDashboard";
import { FertigationTransferTable } from "@/components/fertigation/FertigationTransferTable";
import { buildFertigationPairedRows, calculateWaterTransferNextRun } from "@/lib/fertigationPairedRows";
import { useDeviceClock } from "@/lib/device-clock";

export default function SchedulePage() {
  return (
    <Suspense fallback={null}>
      <ScheduleContent />
    </Suspense>
  );
}

export function ScheduleContent({
  embedded = false,
  selectedComplexId,
  selectedGreenhouseId,
  hideFertigationTab = false,
  defaultTab,
}: {
  embedded?: boolean;
  selectedComplexId?: string;
  selectedGreenhouseId?: string;
  hideFertigationTab?: boolean;
  defaultTab?: "fertigation" | "pump" | "fan" | "lighting" | "hardware" | "all";
}) {
  const dbVersion = useDbVersion(); // re-render on authoritative operational-state changes
  const [params] = useSearchParams();
  const toast = useToast();

  const complexes = complexService.list();
  const rawComplexId = (selectedComplexId ?? params.get("complex") ?? "").trim();
  const complex = (rawComplexId ? complexes.find((c) => c.id === rawComplexId) : null) ?? complexes.at(0);
  if (!complex) {
    return (
      <ScheduleFrame embedded={embedded} complexId="">
        <div className="flex min-h-[50vh] flex-col items-center justify-center rounded-2xl border border-slate-800 bg-[#0e1a2a] p-8 text-center">
          <Clock className="mb-3 h-10 w-10 text-slate-500" />
          <h2 className="text-lg font-semibold text-slate-200">Belum ada Complex terdaftar</h2>
          <p className="mt-1 text-sm text-slate-400">Silakan tambahkan atau konfigurasikan complex terlebih dahulu.</p>
        </div>
      </ScheduleFrame>
    );
  }
  const ghs = greenhouseService.byComplex(complex.id);
  const scopedGhId = selectedGreenhouseId ?? params.get("gh") ?? "";
  const gh = scopedGhId ? greenhouseService.get(scopedGhId) : undefined;
  const scheduleGreenhouses = scopedGhId ? (gh ? [gh] : []) : ghs;
  const realtimeState = complexRealtimeState(complex, ghs);

  const targetGhForFert = gh || ghs[0];
  const clock = useDeviceClock();
  const openFertigationCreate = () => {
    if (!targetGhForFert) { toast("Select a greenhouse before creating a fertigation schedule.", "error"); return; }
    setEditFert(null); setFertOpen(true);
  };
  const openFanCreate = () => {
    if (!gh) { toast("Select a greenhouse before creating a fan schedule.", "error"); return; }
    setEditFan(null); setFanOpen(true);
  };
  const openLightingCreate = () => {
    if (!gh && !ghs[0]) { toast("Select a greenhouse before creating a lighting schedule.", "error"); return; }
    setEditLighting(null); setLightingOpen(true);
  };

  // Minute-aligned clock reference (avoids 1000ms re-render churn in ScheduleContent)
  const [currentMinutes, setCurrentMinutes] = useState(() => {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  });
  useEffect(() => {
    const interval = setInterval(() => {
      const now = new Date();
      setCurrentMinutes(now.getHours() * 60 + now.getMinutes());
    }, 30000);
    return () => clearInterval(interval);
  }, []);

  const [activeTab, setActiveTab] = useState<"fertigation" | "pump" | "fan" | "lighting" | "hardware" | "all">(
    defaultTab || (hideFertigationTab ? "fan" : "fertigation")
  );
  const [fertOpen, setFertOpen] = useState(false);
  const [pumpOpen, setPumpOpen] = useState(false);
  const [fanOpen, setFanOpen] = useState(false);
  const [lightingOpen, setLightingOpen] = useState(false);
  const [editFert, setEditFert] = useState<FertigationSchedule | null>(null);
  const [editPump, setEditPump] = useState<WellPumpSchedule | null>(null);
  const [editFan, setEditFan] = useState<FanSchedule | null>(null);
  const [editLighting, setEditLighting] = useState<LightingSchedule | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ kind: "fert" | "pump" | "fan" | "light"; id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [topologyStates, setTopologyStates] = useState<GreenhouseTopologyState[] | null>(null);
  const [topologyLoading, setTopologyLoading] = useState(false);
  const [topologyError, setTopologyError] = useState<string | undefined>(undefined);
  const [dosingComponents, setDosingComponents] = useState<Array<{ componentId: string; name: string; channel?: string; calibrationId?: string; calibrationVersion?: number }>>([]);

  useEffect(() => {
    let cancelled = false;
    async function loadDosingComponents() {
      try {
        const inventory = isDirectEsp32Enabled()
          ? await esp32Client.getInventory()
          : isPythonBackendEnabled()
            ? await new PythonClient().getInventory(complex?.id || "")
            : null;
        if (!inventory || !Array.isArray(inventory.components)) {
          if (!cancelled) setDosingComponents([]);
          return;
        }
        const components = inventory.components
          .filter((c) => ["COMMISSIONED", "ENABLED"].includes(c.lifecycleState))
          .filter((c) => /DOSING/i.test(`${c.role ?? ""} ${c.supportedTypeId ?? ""} ${c.name ?? ""}`))
          .slice(0, 7)
          .map((c) => ({
            componentId: c.componentId,
            name: c.name,
            channel: c.parameters?.channel != null ? String(c.parameters.channel) : undefined,
            calibrationId: typeof c.parameters?.calibrationReference === "string" ? c.parameters.calibrationReference : undefined,
            calibrationVersion: typeof c.parameters?.calibrationVersion === "number" ? c.parameters.calibrationVersion : undefined,
          }));
        if (!cancelled) setDosingComponents(components);
      } catch {
        if (!cancelled) setDosingComponents([]);
      }
    }
    loadDosingComponents();
    return () => { cancelled = true; };
  }, [complex?.id]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;

    async function loadSchedules() {
      if (cancelled || inFlight || !complex?.id || (typeof document !== "undefined" && document.visibilityState === "hidden")) {
        return;
      }
      inFlight = true;
      try {
        await scheduleService.refreshSchedulesFromEsp32(complex.id);
      } catch (err) {
        console.warn("[ScheduleContent] Authoritative ESP32 schedule fetch failed:", err);
      } finally {
        inFlight = false;
        if (!cancelled) timer = setTimeout(() => void loadSchedules(), 5000);
      }
    }

    void loadSchedules();

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void loadSchedules(), 0);
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [complex?.id]);

  useEffect(() => {
    let cancelled = false;
    async function loadTopology() {
      if (!isDirectEsp32Enabled()) {
        setTopologyStates(null);
        setTopologyError("ESP32 topology is not connected in this environment.");
        return;
      }
      setTopologyLoading(true);
      setTopologyError(undefined);
      try {
        const configuration = await esp32Client.getConfiguration();
        const capabilities = calculateCapabilities(configuration);
        if (!cancelled) {
          const states = Object.values(capabilities.byGh) as GreenhouseTopologyState[];
          setTopologyStates(states.filter((state) => state.ghId && ghs.some((g) => g.id === state.ghId || g.code === state.ghId)));
        }
      } catch (error) {
        if (!cancelled) {
          setTopologyStates(null);
          setTopologyError(errorMessage(error));
        }
      } finally {
        if (!cancelled) setTopologyLoading(false);
      }
    }
    void loadTopology();
    return () => { cancelled = true; };
  }, [complex.id, ghs.map((g) => g.id).join(",")]);

  const fertSchedules = scheduleGreenhouses.flatMap((greenhouse) => scheduleService.fertigationForGh(greenhouse.id));
  const wellPumps = scheduleService.wellPumpForComplex(complex.id);
  const fanSchedules = scheduleGreenhouses.flatMap((greenhouse) => scheduleService.fanForGh(greenhouse.id));
  const lightingSchedules = scheduleGreenhouses.flatMap((greenhouse) => scheduleService.lightingForGh(greenhouse.id));
  const waterTransfers = scheduleService.waterTransferForComplex(complex.id);

  // Queue = pending mixing entries for this GH
  const queue = fertSchedules.filter((s) => s.status === "scheduled" && s.activationState !== "BLOCKED");
  const blockedSchedules = fertSchedules.filter((s) => s.status === "blocked" || s.activationState === "BLOCKED");

  /* ---------------------------- mutations ---------------------------- */

  const handleFertSubmit = async (input: Omit<FertigationSchedule, "id">, initial: FertigationSchedule | null) => {
    if (initial) {
      await scheduleService.updateFertigation(initial.id, input);
      toast(`Fertigation schedule "${input.name}" updated`, "success");
    } else {
      await scheduleService.createFertigation(input);
      toast(`Fertigation schedule "${input.name}" created`, "success");
    }
    setFertOpen(false);
  };

  const handlePumpSubmit = async (input: Omit<WellPumpSchedule, "id">, initial: WellPumpSchedule | null) => {
    if (initial) {
      await scheduleService.updateWellPump(initial.id, input);
      toast(`Well pump schedule "${input.task}" updated`, "success");
    } else {
      await scheduleService.createWellPump(input);
      toast(`Well pump schedule "${input.task}" created`, "success");
    }
    setPumpOpen(false);
  };

  const handleFanSubmit = async (input: Omit<FanSchedule, "id">, initial: FanSchedule | null) => {
    if (initial) {
      await scheduleService.updateFan(initial.id, input);
      toast("Fan schedule updated", "success");
    } else {
      await scheduleService.createFan(input);
      toast("Fan schedule created", "success");
    }
    setFanOpen(false);
  };

  const handleLightingSubmit = async (input: Omit<LightingSchedule, "id">, initial: LightingSchedule | null) => {
    if (initial) {
      await scheduleService.updateLighting(initial.id, input);
      toast(`Lighting schedule "${input.name}" updated`, "success");
    } else {
      await scheduleService.createLighting(input);
      toast(`Lighting schedule "${input.name}" created`, "success");
    }
    setLightingOpen(false);
  };

  const handleToggle = async (
    kind: "fert" | "pump" | "fan" | "light",
    id: string,
    v: boolean,
    label: string
  ) => {
    setTogglingId(id);
    try {
      if (kind === "fert") await scheduleService.updateFertigation(id, { enabled: v, status: v ? "scheduled" : "disabled" });
      if (kind === "pump") await scheduleService.updateWellPump(id, { enabled: v, status: v ? "scheduled" : "disabled" });
      if (kind === "fan") await scheduleService.updateFan(id, { enabled: v, status: v ? "scheduled" : "disabled" });
      if (kind === "light") await scheduleService.updateLighting(id, { enabled: v, status: v ? "scheduled" : "disabled" });
      toast(v ? `${label} enabled` : `${label} disabled`, v ? "success" : "info");
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = async () => {
    const target = deleteTarget;
    if (!target) return;
    setDeleteTarget(null);
    setDeleting(true);
    try {
      if (target.kind === "fert") await scheduleService.deleteFertigation(target.id);
      if (target.kind === "pump") await scheduleService.deleteWellPump(target.id);
      if (target.kind === "fan") await scheduleService.deleteFan(target.id);
      if (target.kind === "light") await scheduleService.deleteLighting(target.id);
      toast(`Schedule "${target.name}" deleted`, "info");
    } catch (e) {
      // nothing was removed — the schedule stays in the table
      toast(errorMessage(e), "error");
    } finally {
      setDeleting(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      await scheduleService.refreshSchedulesFromEsp32(complex.id);
      await fertigationService.syncEsp32(complex.id);
      toast("ESP32 synchronized successfully", "success");
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setSyncing(false);
    }
  };

  const radarState: "filling" | "full" = wellPumps[0]?.radar ?? "filling";

  return (
    <ScheduleFrame embedded={embedded} complexId={complex.id}>
      {/* Context / top meta */}
      {!embedded && (
        <div className="mb-5 flex flex-wrap items-end gap-3">
          <ComplexSwitcher complexId={complex.id} complexes={complexes} />
          <div className="ml-auto flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/35 px-3 py-2 text-[11px] text-slate-400 shadow-[0_8px_24px_rgba(0,0,0,0.16)]">
            <Clock className="h-3.5 w-3.5 text-slate-500" />
            <span>{SYSTEM_NOW.label}</span>
            <span className="text-slate-600">•</span>
            <span className="font-semibold text-slate-300">{SYSTEM_NOW.time}</span>
          </div>
        </div>
      )}

      {/* Page title */}
      {!embedded && (
        <div className="mb-5 flex flex-wrap items-end gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-[25px] font-bold tracking-[-0.025em] text-slate-50">Schedule &amp; Timer</h1>
              <LiveStatus state={realtimeState} label={`${complex.code} schedule data`} />
            </div>
            <p className="mt-1 text-[12px] leading-5 text-slate-500">
              <span className="font-medium text-slate-300">{complex.code}</span> — operational schedules across {ghs.length} greenhouses
            </p>
          </div>
        </div>
      )}

      {/* Active problem notifications & warnings */}
      {complex.emergencyStopped && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-red-500/30 bg-red-950/40 p-4 text-red-200 shadow-lg">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-400" />
          <div>
            <div className="text-sm font-bold text-red-300">Emergency Stop (E-STOP) Aktif</div>
            <div className="mt-0.5 text-xs text-red-300/80">Semua eksekusi jadwal fertigation dan pompa ditangguhkan sementara sampai status E-STOP di-reset dari Dashboard.</div>
          </div>
        </div>
      )}

      {!complex.esp32.online && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-rose-500/30 bg-rose-950/40 p-4 text-rose-200 shadow-lg">
          <WifiOff className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
          <div>
            <div className="text-sm font-bold text-rose-300">ESP32 Controller Sedang Offline</div>
            <div className="mt-0.5 text-xs text-rose-300/80">Jadwal yang ditampilkan menggunakan data cache terakhir. Sinkronisasi otomatis akan berlanjut begitu ESP32 kembali terhubung.</div>
          </div>
        </div>
      )}

      {!hideFertigationTab && blockedSchedules.length > 0 && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-950/40 p-4 text-amber-200 shadow-lg">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
          <div className="min-w-0">
            <div className="text-sm font-bold text-amber-300">
              {blockedSchedules.length} Jadwal Fertigasi Tertahan (Blocked)
            </div>
            <div className="mt-1 space-y-1 text-xs text-amber-300/80">
              {blockedSchedules.map((s) => (
                <div key={s.id} className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-amber-200">{s.name} ({greenhouseService.get(s.ghId)?.code ?? s.ghId}):</span>
                  <span>{s.blockedReasons?.[0]?.message || "Komponen hardware belum lengkap atau tangki pencampuran belum terhubung."}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Category Navigation Tabs: Eliminates vertical stacking and duplicate schedules/queues */}
      <div className="mb-5 flex flex-wrap items-center gap-2 border-b border-slate-800/80 pb-3">
        {[
          { id: "fertigation" as const, label: "Jadwal Fertigasi", icon: Droplets, count: fertSchedules.filter((s) => s.enabled).length },
          { id: "fan" as const, label: "Kipas Sirkulasi (Fan)", icon: Fan, count: fanSchedules.filter((s) => s.enabled).length },
          { id: "lighting" as const, label: "Pencahayaan (Lighting)", icon: Lightbulb, count: lightingSchedules.filter((s) => s.enabled).length },
          { id: "pump" as const, label: "Pompa Air Baku (Sumur)", icon: Waves, count: wellPumps.filter((s) => s.enabled).length },
          { id: "hardware" as const, label: "Hardware & ESP32", icon: MonitorCog },
          { id: "all" as const, label: "Semua Jadwal", icon: ListOrdered },
        ]
          .filter((tab) => !hideFertigationTab || tab.id !== "fertigation")
          .map((tab) => {
          const isActive = activeTab === tab.id;
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                isActive
                  ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 shadow-sm"
                  : "bg-slate-900/60 text-slate-400 border border-slate-800 hover:bg-slate-800/80 hover:text-slate-200"
              }`}
            >
              <Icon className={`h-4 w-4 ${isActive ? "text-cyan-400" : "text-slate-500"}`} />
              <span>{tab.label}</span>
              {typeof tab.count === "number" && (
                <span
                  className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold ${
                    isActive ? "bg-cyan-500/30 text-cyan-200" : "bg-slate-800 text-slate-400"
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* ---------------- Tab 1: Jadwal Fertigasi (Default Focus) ---------------- */}
      {activeTab === "fertigation" && (
        <div className="space-y-5">
          {/* Today's timeline (Strictly Fertigasi & Mixing) */}
          <TodayScheduleTimeline
            key={`timeline-fert-${targetGhForFert?.id || gh?.id || "default"}-${dbVersion}`}
            mode="gh"
            complexId={complex.id}
            greenhouseId={targetGhForFert?.id || gh?.id}
            selectedCategory="fertigation"
          />

          {/* Unified Real-time Complex Dosing Queue, Mixing Tanks & Fertigation, Mixing & Transfer Schedules */}
          {!embedded ? (
            <FertigationQueueDashboard
              queue={queue}
              complexId={complex.id}
              selectedGhId={gh?.id}
              onOpenCreate={openFertigationCreate}
            />
          ) : (
            <FertigationTransferTable
              schedules={fertSchedules}
              greenhouses={scheduleGreenhouses}
              complexId={complex.id}
              complexName={complex.code}
              todaySchedule={scheduleService.getLatestFertigationRuntimeSnapshot().todaySchedule}
              activeJob={scheduleService.getLatestFertigationRuntimeSnapshot().activeJob}
              activeDeliveries={scheduleService.getLatestFertigationRuntimeSnapshot().activeDeliveries}
              onToggleSchedule={(id, v) => handleToggle("fert", id, v, "Jadwal Fertigasi")}
            />
          )}
        </div>
      )}

      {/* ---------------- Tab 2: Pompa Air Baku (Sumur) ---------------- */}
      {activeTab === "pump" && (
        <div className="space-y-5">
          <TodayScheduleTimeline
            key={`timeline-pump-${complex.id}-${dbVersion}`}
            mode="schedule"
            complexId={complex.id}
            greenhouseId={gh?.id}
            selectedCategory="pump"
          />
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <div className="xl:col-span-2">
            <DarkSectionCard
              title={`Well Pump Schedule — ${complex.code}`}
              icon={Waves}
              iconTone="sky"
              subtitle="Complex-level: fills the shared raw water tank"
              action={
                <ActionButton tone="cyan" onClick={() => { setEditPump(null); setPumpOpen(true); }}>
                  <Plus className="h-3.5 w-3.5" /> Add Well Pump Schedule
                </ActionButton>
              }
            >
              <ScheduleTable
                rows={wellPumps.map((s) => ({
                  id: s.id,
                  name: s.task,
                  greenhouse: "Complex",
                  time: s.time,
                  trigger: s.trigger || "time",
                  endTime: s.endTime,
                  repeat: s.trigger === "interval" && s.intervalMin ? `Tiap ${s.intervalMin}m` : s.repeat,
                  detail: `${s.durationSec ? (s.durationSec < 60 ? `${s.durationSec}s` : `${Math.round(s.durationSec / 60)} min`) : (s.durationMin < 1 ? `${Math.round(s.durationMin * 60)}s` : `${s.durationMin} min`)} run${s.trigger === 'interval' && s.intervalMin ? ` • Window: ${s.time}–${s.endTime || '...'}` : ''}`,
                  lastRun: s.lastRun,
                  nextRun: s.nextRun,
                  enabled: s.enabled,
                  status: s.status,
                  activationState: s.activationState,
                  blockedReasons: s.blockedReasons,
                }))}
                accent="sky"
                addLabel="Add Well Pump Schedule"
                onAdd={() => { setEditPump(null); setPumpOpen(true); }}
                onToggle={(id, v) => handleToggle("pump", id, v, "Well pump schedule")}
                onEdit={(id) => { setEditPump(wellPumps.find((s) => s.id === id) ?? null); setPumpOpen(true); }}
                onDelete={(id, name) => setDeleteTarget({ kind: "pump", id, name })}
                togglingId={togglingId}
              />
            </DarkSectionCard>
          </div>

          <WellPumpControlCard complexId={complex.id} dark={true} />
        </div>
        </div>
      )}

      {/* ---------------- Tab 3: Kipas Sirkulasi (Fan) ---------------- */}
      {activeTab === "fan" && (
        <div className="space-y-5">
          <TodayScheduleTimeline
            key={`timeline-fan-${gh?.id || "all"}-${dbVersion}`}
            mode="schedule"
            complexId={complex.id}
            greenhouseId={gh?.id}
            selectedCategory="fan"
          />
          <DarkSectionCard
            title={`Fan Schedules — ${complex.code}`}
            icon={Fan}
            iconTone="green"
            subtitle="Greenhouse-level schedules"
            action={
              <ActionButton tone="green" onClick={openFanCreate}>
                <Plus className="h-3.5 w-3.5" /> Add Fan Schedule
              </ActionButton>
            }
          >
            <ScheduleTable
              rows={fanSchedules.map((s) => ({
                id: s.id,
                name: s.mode === "time" ? `Fan — ${s.time}` : "Fan — Temperature",
                greenhouse: greenhouseService.get(s.ghId)?.code ?? "–",
                time: s.mode === "time" ? s.time : "Auto",
                trigger: s.mode === "time" ? "time" : "sensor-temp",
                repeat: s.mode === "time" ? s.repeat : `ON > ${s.onAboveC}°C / OFF < ${s.offBelowC}°C`,
                detail: s.mode === "time" ? `${s.durationMin} min run` : "Hysteresis control",
                lastRun: s.lastRun,
                nextRun: s.nextRun,
                enabled: s.enabled,
                status: s.status,
                activationState: s.activationState,
                blockedReasons: s.blockedReasons,
              }))}
              accent="green"
              addLabel="Add Fan Schedule"
              onAdd={() => { setEditFan(null); setFanOpen(true); }}
              onToggle={(id, v) => handleToggle("fan", id, v, "Fan schedule")}
              onEdit={(id) => { setEditFan(fanSchedules.find((s) => s.id === id) ?? null); setFanOpen(true); }}
              onDelete={(id, name) => setDeleteTarget({ kind: "fan", id, name })}
              togglingId={togglingId}
            />
          </DarkSectionCard>
        </div>
      )}

      {/* ---------------- Tab 4: Pencahayaan (Lighting - Dedicated OFF-only) ---------------- */}
      {activeTab === "lighting" && (
        <div className="space-y-5">
          <TodayScheduleTimeline
            key={`timeline-lighting-${gh?.id || "all"}-${dbVersion}`}
            mode="schedule"
            complexId={complex.id}
            greenhouseId={gh?.id}
            selectedCategory="lighting"
          />
          <DarkSectionCard
            title={`Lighting Schedules (OFF-Only) — ${complex.code}`}
            icon={Lightbulb}
            iconTone="violet"
            subtitle="Dedicated Greenhouse Lighting Schedules • Automatic turn-off only (No scheduled ON)"
            action={
              <ActionButton tone="slate" onClick={openLightingCreate}>
                <Plus className="h-3.5 w-3.5" /> Add OFF Schedule
              </ActionButton>
            }
          >
            <ScheduleTable
              rows={lightingSchedules.map((s) => ({
                id: s.id,
                name: s.name || `Light OFF — ${s.time}`,
                greenhouse: greenhouseService.get(s.ghId)?.code ?? "–",
                time: s.time,
                repeat: s.repeat,
                detail: "Discrete OFF Action (Manual ON Only)",
                lastRun: s.lastRun,
                nextRun: s.nextRun,
                enabled: s.enabled,
                status: s.status,
                activationState: s.activationState,
                blockedReasons: s.blockedReasons,
              }))}
              accent="sky"
              addLabel="Add Lighting OFF Schedule"
              onAdd={openLightingCreate}
              onToggle={(id, v) => handleToggle("light", id, v, "Lighting schedule")}
              onEdit={(id) => {
                const s = lightingSchedules.find((item) => item.id === id);
                if (s) {
                  setEditLighting(s);
                  setLightingOpen(true);
                }
              }}
              onDelete={(id, name) => setDeleteTarget({ kind: "light", id, name })}
              togglingId={togglingId}
            />
          </DarkSectionCard>
        </div>
      )}

      {/* ---------------- Tab 5: Hardware & ESP32 ---------------- */}
      {activeTab === "hardware" && (
        <div className="space-y-5">
          <TopologyCapabilityPanel states={topologyStates} loading={topologyLoading} unavailableReason={topologyError} />

          <DarkSectionCard
            title="ESP32 Configuration"
            icon={MonitorCog}
            iconTone="slate"
            action={
              <ActionButton tone="slate" onClick={handleSync} disabled={syncing}>
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
                {syncing ? "Synchronizing…" : "Sync Now"}
              </ActionButton>
            }
          >
            <div className="space-y-1.5 text-[12px]">
              {[
                ["Device", `ESP32-S3 • ${complex.code}`],
                ["Status", complex.esp32.online ? "ONLINE" : "OFFLINE"],
                ["Last Sync", complex.esp32.lastSync],
                ["Configuration Version", `v${complex.esp32.configVersion}`],
                ["ESP32 Config Version", `v${complex.esp32.esp32ConfigVersion}`],
                ["Synchronization", complex.esp32.synchronized ? "SYNCHRONIZED" : "PENDING"],
              ].map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-4 rounded-lg border border-slate-800/70 bg-slate-950/25 px-3.5 py-2.5">
                  <span className="text-slate-500">{k}</span>
                  <span className="text-right font-semibold text-slate-200">{v}</span>
                </div>
              ))}
            </div>
          </DarkSectionCard>
        </div>
      )}

      {/* ---------------- Tab 5: Semua Jadwal (Overview Tab) ---------------- */}
      {activeTab === "all" && (
        <div className="space-y-5">
          {/* Summary Metric Cards */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[
              { label: "Fertigation Schedules", value: fertSchedules.filter((s) => s.enabled).length, icon: Droplets, tone: "blue", spark: 0 },
              { label: "Well Pump Schedules", value: wellPumps.filter((s) => s.enabled).length, icon: Waves, tone: "cyan", spark: 1 },
              { label: "Fan Schedules", value: fanSchedules.filter((s) => s.enabled).length, icon: Fan, tone: "green", spark: 2 },
              { label: "Queue (pending today)", value: queue.length, icon: ListOrdered, tone: "violet", spark: 3 },
            ].map((s) => {
              const tones = {
                blue: { glow: "from-blue-500/18 via-blue-500/5 to-transparent", icon: "border-blue-400/20 bg-blue-500/12 text-blue-300", line: "text-blue-300" },
                cyan: { glow: "from-cyan-500/18 via-cyan-500/5 to-transparent", icon: "border-cyan-400/20 bg-cyan-500/12 text-cyan-300", line: "text-cyan-300" },
                green: { glow: "from-emerald-500/18 via-emerald-500/5 to-transparent", icon: "border-emerald-400/20 bg-emerald-500/12 text-emerald-300", line: "text-emerald-300" },
                violet: { glow: "from-violet-500/18 via-violet-500/5 to-transparent", icon: "border-violet-400/20 bg-violet-500/12 text-violet-300", line: "text-violet-300" },
              }[s.tone as "blue" | "cyan" | "green" | "violet"];
              return (
                <div key={s.label} className="relative overflow-hidden rounded-xl border border-slate-800/90 bg-[#0e1a2a]/95 px-4 py-3.5 shadow-[0_14px_40px_rgba(0,0,0,0.18)]">
                  <div className={`pointer-events-none absolute inset-0 bg-gradient-to-br ${tones.glow}`} />
                  <div className="relative flex items-center gap-3">
                    <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${tones.icon}`}>
                      <s.icon className="h-[18px] w-[18px]" strokeWidth={1.9} />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[23px] font-bold leading-none tracking-tight text-slate-50">{s.value}</div>
                      <div className="mt-1 text-[11px] font-medium text-slate-400">{s.label}</div>
                    </div>
                    <div className={`ml-auto ${tones.line}`}>
                      <MiniSparkline offset={s.spark} />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Today's timeline */}
          <TodayScheduleTimeline
            key={`timeline-all-${scopedGhId || "complex"}-${dbVersion}`}
            mode={scopedGhId ? "gh" : "complex"}
            complexId={complex.id}
            greenhouseId={gh?.id}
            selectedCategory="all"
          />

          {/* Fertigation & Transfer Schedules */}
          <DarkSectionCard
            title={`Jadwal Fertigasi & Mixing — ${complex.code}`}
            icon={Droplets}
            iconTone="blue"
            subtitle="Daftar jadwal fertigasi (distribusi nutrisi), mixing & transfer air baku"
            action={
              <div className="flex gap-2">
                <ActionButton tone="violet" onClick={() => { toast("Form Water Transfer belum diimplementasikan", "info"); }}>
                  <Plus className="h-3.5 w-3.5" /> Add Water Transfer
                </ActionButton>
                <ActionButton tone="blue" onClick={openFertigationCreate}>
                  <Plus className="h-3.5 w-3.5" /> Add Fertigation Schedule
                </ActionButton>
              </div>
            }
          >
            <ScheduleTable
              rows={[
                ...buildFertigationPairedRows(
                  fertSchedules,
                  scheduleGreenhouses,
                  currentMinutes,
                  clock.date,
                  scheduleService.getLatestFertigationRuntimeSnapshot().todaySchedule,
                  scheduleService.getLatestFertigationRuntimeSnapshot().activeJob,
                  scheduleService.getLatestFertigationRuntimeSnapshot().activeDeliveries
                ),
                ...waterTransfers.map((s) => ({
                  id: s.id,
                  name: s.name,
                  greenhouse: "Complex",
                  time: s.time,
                  repeat: s.repeat,
                  detail: `Transfer: ${s.durationMin} min`,
                  lastRun: s.lastRun,
                  nextRun: s.nextRun || calculateWaterTransferNextRun(s, clock.date, currentMinutes),
                  enabled: s.enabled,
                  status: s.status === "running" ? "scheduled" : s.status,
                  activationState: s.activationState,
                  blockedReasons: s.blockedReasons,
                  type: "water-transfer" as const,
                })),
              ]}
              addLabel="Add Fertigation Schedule"
              onAdd={() => { setEditFert(null); setFertOpen(true); }}
              onToggle={(id, v) => handleToggle("fert", id, v, "Schedule")}
              onEdit={(id) => {
                let target = fertSchedules.find((s) => s.id === id);
                if (target && (target.kind === "mixing" || target.action === "MIXING") && target.linkedScheduleId) {
                  const fertPartner = fertSchedules.find((s) => s.id === target!.linkedScheduleId);
                  if (fertPartner) target = fertPartner;
                }
                if (!target) {
                  target = fertSchedules.find((s) => s.linkedScheduleId === id && s.kind !== "mixing");
                }
                if (target) { setEditFert(target); setFertOpen(true); }
              }}
              onDelete={(id, name) => setDeleteTarget({ kind: "fert", id, name })}
              togglingId={togglingId}
            />
          </DarkSectionCard>

          {/* Well pump grid */}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
            <div className="xl:col-span-2">
              <DarkSectionCard
                title={`Well Pump Schedule — ${complex.code}`}
                icon={Waves}
                iconTone="sky"
                subtitle="Complex-level: fills the shared raw water tank"
                action={
                  <ActionButton tone="cyan" onClick={() => { setEditPump(null); setPumpOpen(true); }}>
                    <Plus className="h-3.5 w-3.5" /> Add Well Pump Schedule
                  </ActionButton>
                }
              >
                <ScheduleTable
                  rows={wellPumps.map((s) => ({
                    id: s.id,
                    name: s.task,
                    greenhouse: "Complex",
                    time: s.time,
                    repeat: s.trigger === "interval" && s.intervalMin ? `Tiap ${s.intervalMin}m` : s.repeat,
                    detail: `${s.durationSec ? (s.durationSec < 60 ? `${s.durationSec}s` : `${Math.round(s.durationSec / 60)} min`) : (s.durationMin < 1 ? `${Math.round(s.durationMin * 60)}s` : `${s.durationMin} min`)} run${s.trigger === 'interval' && s.intervalMin ? ` • Window: ${s.time}–${s.endTime || '...'}` : ''}`,
                    lastRun: s.lastRun,
                    nextRun: s.nextRun,
                    enabled: s.enabled,
                    status: s.status,
                    activationState: s.activationState,
                    blockedReasons: s.blockedReasons,
                  }))}
                  accent="sky"
                  addLabel="Add Well Pump Schedule"
                  onAdd={() => { setEditPump(null); setPumpOpen(true); }}
                  onToggle={(id, v) => handleToggle("pump", id, v, "Well pump schedule")}
                  onEdit={(id) => { setEditPump(wellPumps.find((s) => s.id === id) ?? null); setPumpOpen(true); }}
                  onDelete={(id, name) => setDeleteTarget({ kind: "pump", id, name })}
                  togglingId={togglingId}
                />
              </DarkSectionCard>
            </div>

            <WellPumpControlCard complexId={complex.id} dark={true} />
          </div>

          {/* Fan schedules */}
          <DarkSectionCard
            title={`Fan Schedules — ${complex.code}`}
            icon={Fan}
            iconTone="green"
            subtitle="Greenhouse-level schedules"
            action={
              <ActionButton tone="green" onClick={openFanCreate}>
                <Plus className="h-3.5 w-3.5" /> Add Fan Schedule
              </ActionButton>
            }
          >
            <ScheduleTable
              rows={fanSchedules.map((s) => ({
                id: s.id,
                name: s.mode === "time" ? `Fan — ${s.time}` : "Fan — Temperature",
                greenhouse: greenhouseService.get(s.ghId)?.code ?? "–",
                time: s.mode === "time" ? s.time : "Auto",
                repeat: s.mode === "time" ? s.repeat : `ON > ${s.onAboveC}°C / OFF < ${s.offBelowC}°C`,
                detail: s.mode === "time" ? `${s.durationMin} min run` : "Hysteresis control",
                lastRun: s.lastRun,
                nextRun: s.nextRun,
                enabled: s.enabled,
                status: s.status,
                activationState: s.activationState,
                blockedReasons: s.blockedReasons,
              }))}
              accent="green"
              addLabel="Add Fan Schedule"
              onAdd={() => { setEditFan(null); setFanOpen(true); }}
              onToggle={(id, v) => handleToggle("fan", id, v, "Fan schedule")}
              onEdit={(id) => { setEditFan(fanSchedules.find((s) => s.id === id) ?? null); setFanOpen(true); }}
              onDelete={(id, name) => setDeleteTarget({ kind: "fan", id, name })}
              togglingId={togglingId}
            />
          </DarkSectionCard>

          {/* ESP32 Config */}
          <DarkSectionCard
            title="ESP32 Configuration"
            icon={MonitorCog}
            iconTone="slate"
            action={
              <ActionButton tone="slate" onClick={handleSync} disabled={syncing}>
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
                {syncing ? "Synchronizing…" : "Sync Now"}
              </ActionButton>
            }
          >
            <div className="space-y-1.5 text-[12px]">
              {[
                ["Device", `ESP32-S3 • ${complex.code}`],
                ["Status", complex.esp32.online ? "ONLINE" : "OFFLINE"],
                ["Last Sync", complex.esp32.lastSync],
                ["Configuration Version", `v${complex.esp32.configVersion}`],
                ["ESP32 Config Version", `v${complex.esp32.esp32ConfigVersion}`],
                ["Synchronization", complex.esp32.synchronized ? "SYNCHRONIZED" : "PENDING"],
              ].map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-4 rounded-lg border border-slate-800/70 bg-slate-950/25 px-3.5 py-2.5">
                  <span className="text-slate-500">{k}</span>
                  <span className="text-right font-semibold text-slate-200">{v}</span>
                </div>
              ))}
            </div>
          </DarkSectionCard>
        </div>
      )}

      {/* Drawers */}
      {targetGhForFert && <AddFertigationDrawer
        open={fertOpen}
        onClose={() => setFertOpen(false)}
        ghId={targetGhForFert.id}
        ghCode={targetGhForFert.code}
        recipes={targetGhForFert.recipes}
        dosingComponents={dosingComponents}
        initial={editFert}
        tankCapacityL={targetGhForFert.telemetry.tankCapacityL}
        onSubmit={handleFertSubmit}
      />}
      <AddWellPumpDrawer
        open={pumpOpen}
        onClose={() => setPumpOpen(false)}
        complexId={complex.id}
        complexCode={complex.code}
        initial={editPump}
        onSubmit={handlePumpSubmit}
      />
      {gh && <AddFanScheduleDrawer
        open={fanOpen}
        onClose={() => setFanOpen(false)}
        ghId={gh.id}
        ghCode={gh.code}
        initial={editFan}
        onSubmit={handleFanSubmit}
      />}
      {(gh || ghs[0]) && <AddLightingScheduleDrawer
        open={lightingOpen}
        onClose={() => setLightingOpen(false)}
        ghId={(gh || ghs[0]).id}
        ghCode={(gh || ghs[0]).code}
        initial={editLighting}
        onSubmit={handleLightingSubmit}
      />}

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => { if (!deleting) setDeleteTarget(null); }}
        onConfirm={handleDelete}
        loading={deleting}
        title="Delete schedule"
        message={`Are you sure you want to delete "${deleteTarget?.name}"? This cannot be undone.`}
        confirmLabel="Delete"
        danger
      />
    </ScheduleFrame>
  );
}

type ScheduleTimelineEvent = {
  id: string;
  time: string;
  greenhouse: string;
  type: "fertigation" | "fan" | "pump" | "water-transfer";
  title: string;
  sub: string;
  durationMin: number;
  status: "completed" | "running" | "waiting" | "scheduled" | "missed" | "failed" | "cancelled" | "blocked";
  occurrenceIndex?: number;
  totalOccurrences?: number;
};

function parseClock(time: string) {
  const [h, m] = time.split(":").map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : 0;
}

function statusAccent(status: ScheduleTimelineEvent["status"]) {
  if (status === "completed") return "border-emerald-400/25 bg-emerald-500/10";
  if (status === "running") return "border-blue-400/45 bg-blue-500/15 shadow-[0_0_28px_rgba(59,130,246,0.2)]";
  if (status === "waiting") return "border-amber-400/35 bg-amber-500/12";
  if (status === "missed") return "border-red-400/30 bg-red-500/10";
  if (status === "failed") return "border-rose-400/35 bg-rose-500/15";
  if (status === "cancelled") return "border-slate-500/35 bg-slate-700/25";
  if (status === "blocked") return "border-amber-400/35 bg-amber-500/10 border-dashed text-amber-200";
  return "border-blue-400/25 bg-blue-500/10";
}

function eventIcon(type: ScheduleTimelineEvent["type"]) {
  if (type === "fan") return <Fan className="h-3.5 w-3.5 text-emerald-300" />;
  if (type === "pump") return <Waves className="h-3.5 w-3.5 text-cyan-300" />;
  if (type === "water-transfer") return <RefreshCw className="h-3.5 w-3.5 text-indigo-300" />;
  return <Droplets className="h-3.5 w-3.5 text-blue-300" />;
}

function MiniSparkline({ offset = 0 }: { offset?: number }) {
  const d = `M2 25 C 16 ${25 - (offset % 5)} 22 8 38 ${15 - (offset % 4)} S 56 24 70 10 S 90 14 98 4`;
  return (
    <svg viewBox="0 0 100 30" className="h-8 w-24 shrink-0 opacity-80" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

function DarkSectionCard({
  title,
  icon: Icon,
  iconTone = "blue",
  subtitle,
  action,
  children,
}: {
  title: string;
  icon: ComponentType<{ className?: string }>;
  iconTone?: string;
  subtitle?: string;
  action?: React.ReactNode;
  children: ReactNode;
}) {
  const tones: Record<string, string> = {
    blue: "border-blue-400/15 bg-blue-500/10 text-blue-300",
    sky: "border-cyan-400/15 bg-cyan-500/10 text-cyan-300",
    green: "border-emerald-400/15 bg-emerald-500/10 text-emerald-300",
    violet: "border-violet-400/15 bg-violet-500/10 text-violet-300",
    slate: "border-slate-700 bg-slate-800/70 text-slate-200",
  };
  return (
    <section className="overflow-hidden rounded-2xl border border-slate-800 bg-[#0e1a2a] shadow-[0_18px_55px_rgba(0,0,0,0.22)]">
      <div className="flex items-start justify-between gap-4 border-b border-slate-800 bg-[#0f1d30] px-4 py-4 md:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${tones[iconTone] ?? tones.blue}`}>
            <Icon className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-slate-100">{title}</h2>
            {subtitle && <p className="mt-0.5 text-[11px] text-slate-500">{subtitle}</p>}
          </div>
        </div>
        {action}
      </div>
      <div className="p-4 md:p-5">{children}</div>
    </section>
  );
}



function ScheduleFrame({ embedded, complexId, children }: { embedded: boolean; complexId: string; children: ReactNode }) {
  if (embedded) {
    return <div className="w-full text-slate-100">{children}</div>;
  }
  return (
    <AppShell complexId={complexId}>
      <div className="min-h-screen bg-[#07121f] text-slate-100 [background-image:radial-gradient(circle_at_top_right,rgba(37,99,235,0.12),transparent_28%),radial-gradient(circle_at_75%_85%,rgba(16,185,129,0.05),transparent_22%)]">
        <div className="mx-auto max-w-[1680px] px-3 py-4 sm:px-4 md:px-6 md:py-5">
          {children}
        </div>
      </div>
    </AppShell>
  );
}

/* ------------------------- schedule table ------------------------- */

interface Row {
  id: string;
  scheduleId?: string;
  name: string;
  greenhouse: string;
  time: string | undefined;
  trigger?: string;
  endTime?: string;
  date?: string;
  repeat: string;
  detail: string;
  lastRun: string | null;
  nextRun: string | null;
  enabled: boolean;
  status: FertigationSchedule["status"];
  statusReason?: string;
  activationState?: ScheduleActivationState;
  blockedReasons?: ScheduleBlockedReason[];
  type?: "fertigation" | "fan" | "pump" | "water-transfer";
  kind?: string;
  targetFertigationTime?: string;
  mixingTime?: string;
  mixingLeadTimeMinutes?: number;
  sortKey?: string;
}

const ScheduleTable = memo(function ScheduleTable({
  rows,
  accent = "blue",
  addLabel,
  onAdd,
  onToggle,
  onEdit,
  onDelete,
  togglingId,
}: {
  rows: Row[];
  accent?: "blue" | "sky" | "green";
  addLabel: string;
  onAdd: () => void;
  onToggle: (id: string, v: boolean) => void;
  onEdit: (id: string) => void;
  onDelete: (id: string, name: string) => void;
  togglingId: string | null;
}) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "enabled" | "disabled">("all");

  const filtered = rows
    .filter((r) => r.name.toLowerCase().includes(query.trim().toLowerCase()))
    .filter((r) => (statusFilter === "all" ? true : statusFilter === "enabled" ? r.enabled : !r.enabled))
    .sort((a, b) => {
      if (a.sortKey && b.sortKey) return a.sortKey.localeCompare(b.sortKey);
      return (a.time ?? "").localeCompare(b.time ?? "");
    });

  const accentClasses = {
    blue: "border-blue-400/20 bg-blue-500/10 text-blue-300",
    sky: "border-cyan-400/20 bg-cyan-500/10 text-cyan-300",
    green: "border-emerald-400/20 bg-emerald-500/10 text-emerald-300",
  }[accent];

  return (
    <div>
      {rows.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2.5">
          <div className="relative w-56">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search schedules…"
              className="h-10 w-full rounded-lg border border-slate-700/90 bg-[#0a1524] px-3 pl-8.5 text-[12px] font-medium text-slate-200 outline-none transition placeholder:text-slate-600 hover:border-slate-600 focus:border-blue-500/50 focus:ring-2 focus:ring-blue-500/10"
            />
          </div>
          <div className="relative">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
              className="h-10 w-40 appearance-none rounded-lg border border-slate-700/90 bg-[#0a1524] px-3.5 pr-9 text-[12px] font-medium text-slate-200 outline-none transition hover:border-slate-600 focus:border-blue-500/50 focus:ring-2 focus:ring-blue-500/10"
            >
              <option value="all">All statuses</option>
              <option value="enabled">Enabled</option>
              <option value="disabled">Disabled</option>
            </select>
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-500">⌄</span>
          </div>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 bg-[#0a1524]/80 px-4 py-7 text-center">
          <p className="text-[13px] font-medium text-slate-500">
            {rows.length === 0 ? `No ${addLabel.toLowerCase().replace(/^add /, "").replace(/ schedule$/, "")} schedules configured.` : "No schedules match your search or filter."}
          </p>
          {rows.length === 0 ? (
            <ActionButton tone="slate" size="sm" className="mt-3" onClick={onAdd}>
              <Plus className="h-3.5 w-3.5" /> {addLabel}
            </ActionButton>
          ) : (
            <button
              type="button"
              className="mt-3 rounded-lg border border-slate-800 bg-[#0d1929] px-3 py-2 text-[11px] font-semibold text-slate-400 transition hover:border-slate-700 hover:bg-slate-800/70 hover:text-slate-200"
              onClick={() => { setQuery(""); setStatusFilter("all"); }}
            >
              Clear filters
            </button>
          )}
        </div>
      ) : (
        <div className="scroll-thin overflow-x-auto">
          <table className="w-full min-w-[960px] text-[12px]">
            <thead>
              <tr className="border-b border-slate-800/90 text-left text-[9px] uppercase tracking-[0.14em] text-slate-600">
                <th className="pb-2.5 font-semibold">Task</th>
                <th className="pb-2.5 font-semibold">Greenhouse</th>
                <th className="pb-2.5 font-semibold">Trigger / Schedule Time</th>
                <th className="pb-2.5 font-semibold">Repeat</th>
                <th className="pb-2.5 font-semibold">Last Run</th>
                <th className="pb-2.5 font-semibold">Next Run</th>
                <th className="pb-2.5 font-semibold">Status</th>
                <th className="pb-2.5 font-semibold">Enabled</th>
                <th className="pb-2.5 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => {
                const isMixing = r.type === "fertigation" && r.kind === "mixing";
                return (
                  <tr
                    key={r.id}
                    className={`border-b border-slate-800/60 transition-colors duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] hover:bg-slate-800/35 last:border-0 ${
                      r.enabled ? "" : "opacity-45"
                    } ${r.type === "water-transfer" ? "bg-indigo-950/15" : isMixing ? "bg-cyan-950/10" : ""}`}
                  >
                    <td className="py-3.5 pr-3">
                      <div className="font-semibold text-slate-100 flex flex-wrap items-center gap-1.5">
                        {r.type === "water-transfer" && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[9px] font-bold text-indigo-300 tracking-wider uppercase">
                            <RefreshCw className="h-2.5 w-2.5 text-indigo-300 shrink-0" /> TRANSFER
                          </span>
                        )}
                        {r.type === "fertigation" && isMixing && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-cyan-500/30 bg-cyan-500/15 px-2 py-0.5 font-mono text-[9px] font-bold text-cyan-300 tracking-wider uppercase">
                            <FlaskConical className="h-2.5 w-2.5 text-cyan-300 stroke-[1.5] shrink-0" /> MIXING
                          </span>
                        )}
                        {r.type === "fertigation" && !isMixing && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 font-mono text-[9px] font-bold text-emerald-300 tracking-wider uppercase">
                            <Droplets className="h-2.5 w-2.5 text-emerald-300 stroke-[1.5] shrink-0" /> FERTIGASI
                          </span>
                        )}
                        <span>{r.name}</span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400">{r.detail}</div>
                      {r.type === "fertigation" && r.mixingTime && (
                        <div className="mt-1 flex items-center gap-1.5 font-mono text-[10px] text-cyan-300/90">
                          <FlaskConical className="h-2.5 w-2.5 text-cyan-400 shrink-0" />
                          Persiapan Central Dosing: <span className="font-bold text-cyan-200">{r.mixingTime}</span>
                          <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1 text-[9px] text-cyan-200">
                            -{r.mixingLeadTimeMinutes || 15}m JIT
                          </span>
                        </div>
                      )}
                      {isMixing && r.targetFertigationTime && (
                        <div className="mt-1 flex items-center gap-1.5 font-mono text-[10px] text-cyan-300/90">
                          <ArrowRight className="h-2.5 w-2.5 text-cyan-400 shrink-0" />
                          Target Fertigasi: <span className="font-bold text-emerald-300">{r.targetFertigationTime}</span>
                          <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1 text-[9px] text-cyan-200">
                            -{r.mixingLeadTimeMinutes || 15}m JIT
                          </span>
                        </div>
                      )}
                      {(r.status === "blocked" || r.activationState === "BLOCKED") && r.blockedReasons && r.blockedReasons.length > 0 && (
                        <div className="mt-1.5 inline-flex items-center gap-1.5 rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                          <span>⚠</span>
                          <span>{r.blockedReasons[0].message}</span>
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 pr-3 font-medium text-slate-300">{r.greenhouse}</td>
                    <td className="py-3.5 pr-3">
                      <div className="flex flex-col gap-1.5 items-start">
                        {r.trigger && (
                          <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9px] font-bold tracking-wider uppercase ${
                            r.trigger === "interval"
                              ? "border-sky-400/30 bg-sky-500/15 text-sky-300"
                              : r.trigger === "days" || r.trigger === "days-of-week"
                              ? "border-purple-400/30 bg-purple-500/15 text-purple-300"
                              : r.trigger === "sensor-temp"
                              ? "border-amber-400/30 bg-amber-500/15 text-amber-300"
                              : "border-emerald-400/30 bg-emerald-500/15 text-emerald-300"
                          }`}>
                            {r.trigger === "interval" && <RefreshCw className="h-2.5 w-2.5 text-sky-300 shrink-0" />}
                            {r.trigger === "interval" ? "INTERVAL" : r.trigger === "sensor-temp" ? "SENSOR TEMP" : r.trigger === "days" || r.trigger === "days-of-week" ? "DAYS" : "SPECIFIC TIME"}
                          </span>
                        )}
                        <span className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[11px] font-bold tracking-tight shadow-sm ${
                          r.type === "water-transfer"
                            ? "border-indigo-400/20 bg-indigo-500/10 text-indigo-300"
                            : isMixing
                            ? "border-cyan-400/25 bg-cyan-500/10 text-cyan-300 shadow-[0_0_10px_rgba(6,182,212,0.1)]"
                            : r.type === "fertigation"
                            ? "border-emerald-400/25 bg-emerald-500/10 text-emerald-300 shadow-[0_0_10px_rgba(16,185,129,0.1)]"
                            : accentClasses
                        }`}>
                          <Clock className="h-3 w-3 stroke-[1.5]" /> {r.time}
                          {r.endTime && r.trigger === "interval" && <span className="text-slate-400 font-normal">s/d {r.endTime}</span>}
                        </span>
                      </div>
                    </td>
                    <td className="py-3.5 pr-3 text-slate-300">{r.repeat}</td>
                    <td className="py-3.5 pr-3 text-slate-500 font-mono text-[11px]">{r.lastRun ?? "–"}</td>
                    <td className="py-3.5 pr-3 font-medium text-slate-300 font-mono text-[11px]">
                      {r.status === "running" && (r.nextRun === "Running now" || r.nextRun?.includes("Running")) ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5 font-semibold text-emerald-300 animate-pulse">
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                          Running now
                        </span>
                      ) : (
                        <div>
                          <div className="font-semibold text-slate-200">{r.nextRun ?? "–"}</div>
                          {r.type === "fertigation" && r.mixingTime && r.nextRun && !r.nextRun.includes("Running") && r.nextRun !== "–" && (
                            <div className="text-[10px] text-cyan-400/80 font-mono mt-0.5">
                              Mix: {r.mixingTime} (-{r.mixingLeadTimeMinutes || 15}m)
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 pr-3">
                      <div className="flex flex-col items-start gap-1">
                        <StatusPill status={r.status === "running" && (!r.nextRun || !r.nextRun.includes("Running")) ? "scheduled" : r.status} />
                        {r.statusReason && (r.status === "waiting" || r.status === "failed" || r.status === "cancelled" || r.status === "missed") && (
                          <span className="max-w-[200px] text-[10px] leading-snug text-slate-400">
                            {r.statusReason}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3.5 pr-3">
                      <ScheduleToggle checked={r.enabled} onChange={(v) => onToggle(r.scheduleId || r.id, v)} disabled={togglingId === (r.scheduleId || r.id)} />
                    </td>
                    <td className="py-3.5">
                      <div className="flex justify-end gap-1">
                        <IconButton aria-label="Edit" title="Edit" onClick={() => onEdit(r.scheduleId || r.id)} className="text-slate-500 hover:bg-blue-500/10 hover:text-blue-300">
                          <Pencil className="h-4 w-4" />
                        </IconButton>
                        <IconButton aria-label="Delete" title="Delete" onClick={() => onDelete(r.scheduleId || r.id, r.name)} className="text-slate-500 hover:bg-red-500/10 hover:text-red-300">
                          <Trash2 className="h-4 w-4" />
                        </IconButton>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
});

function ActionButton({
  children,
  tone = "blue",
  size = "md",
  className = "",
  onClick,
  disabled = false,
}: {
  children: ReactNode;
  tone?: "blue" | "cyan" | "green" | "violet" | "slate";
  size?: "sm" | "md";
  className?: string;
  onClick?: () => void;
  disabled?: boolean;
}) {
  const tones = {
    blue: "border-blue-400/30 bg-gradient-to-r from-blue-600/90 to-blue-500/80 text-blue-50 shadow-[0_8px_24px_rgba(37,99,235,0.22)] hover:border-blue-300/40 hover:from-blue-500 hover:to-blue-400",
    cyan: "border-cyan-400/30 bg-gradient-to-r from-cyan-600/85 to-cyan-500/75 text-cyan-50 shadow-[0_8px_24px_rgba(6,182,212,0.22)] hover:border-cyan-300/40 hover:from-cyan-500 hover:to-cyan-400",
    green: "border-emerald-400/30 bg-gradient-to-r from-emerald-600/85 to-teal-500/75 text-emerald-50 shadow-[0_8px_24px_rgba(16,185,129,0.22)] hover:border-emerald-300/40 hover:from-emerald-500 hover:to-emerald-400",
    violet: "border-violet-400/30 bg-gradient-to-r from-violet-600/85 to-purple-500/75 text-violet-50 shadow-[0_8px_24px_rgba(139,92,246,0.22)] hover:border-violet-300/40 hover:from-violet-500 hover:to-violet-400",
    slate: "border-slate-700 bg-slate-800/60 text-slate-200 hover:bg-slate-700/70 hover:text-white",
  }[tone];
  const sizing = size === "sm" ? "h-9 px-3.5 text-[11px]" : "h-10 px-4 text-[12px]";
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`group inline-flex items-center justify-center gap-2 rounded-full border font-semibold tracking-tight transition-all duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 ${sizing} ${tones} ${className}`}
    >
      {children}
    </button>
  );
}

function StatusPill({ status }: { status: FertigationSchedule["status"] }) {
  const config: Record<FertigationSchedule["status"], string> = {
    completed: "border-emerald-400/20 bg-emerald-500/10 text-emerald-300",
    scheduled: "border-blue-400/20 bg-blue-500/10 text-blue-300",
    running: "border-cyan-400/25 bg-cyan-500/10 text-cyan-300",
    waiting: "border-amber-400/30 bg-amber-500/12 text-amber-200",
    missed: "border-red-400/20 bg-red-500/10 text-red-300",
    failed: "border-rose-400/25 bg-rose-500/15 text-rose-300",
    cancelled: "border-slate-500/30 bg-slate-700/35 text-slate-300",
    disabled: "border-slate-700 bg-slate-800/50 text-slate-500",
    blocked: "border-amber-400/30 bg-amber-500/15 text-amber-300",
    draft: "border-slate-600/30 bg-slate-700/20 text-slate-400",
    invalid: "border-rose-400/30 bg-rose-500/15 text-rose-300",
  };
  const labels: Record<FertigationSchedule["status"], string> = {
    completed: "Completed",
    scheduled: "Scheduled",
    running: "Running",
    waiting: "Waiting for Fertigate",
    missed: "Missed",
    failed: "Failed",
    cancelled: "Cancelled",
    disabled: "Disabled",
    blocked: "Blocked (No Hardware)",
    draft: "Draft",
    invalid: "Invalid",
  };
  const dot: Record<FertigationSchedule["status"], string> = {
    completed: "bg-emerald-400",
    scheduled: "bg-blue-400",
    running: "bg-cyan-300 animate-pulse",
    waiting: "bg-amber-300 animate-pulse",
    missed: "bg-red-400",
    failed: "bg-rose-400",
    cancelled: "bg-slate-400",
    disabled: "bg-slate-500",
    blocked: "bg-amber-400 animate-pulse",
    draft: "bg-slate-400",
    invalid: "bg-rose-400",
  };
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold ${config[status] ?? config.scheduled}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${dot[status] ?? dot.scheduled}`} />
      {labels[status] ?? status}
    </span>
  );
}

function ScheduleToggle({ checked, onChange, disabled = false }: { checked: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={checked ? "Disable schedule" : "Enable schedule"}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-5 w-9 rounded-full border transition ${checked ? "border-blue-400/30 bg-blue-500" : "border-slate-700 bg-slate-800"} disabled:opacity-40`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full shadow-sm transition ${checked ? "left-[18px] bg-white" : "left-0.5 bg-slate-500"}`} />
    </button>
  );
}
