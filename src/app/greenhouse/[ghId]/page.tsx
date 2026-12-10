"use client";

import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams, useParams } from "react-router-dom";
import {
  Activity,
  Camera,
  Maximize2,
  Apple,
  Beaker,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Droplets,
  FlaskConical,
  History,
  Info,
  Leaf,
  Plus,
  RotateCcw,
  Sprout,
  Settings,
  Sun,
  Thermometer,
  Trash2,
  TrendingDown,
  TrendingUp,
  Waves,
  Wind,
  Wheat,
  Wrench,
  Lightbulb,
  RefreshCw,
  AlertCircle,
  Zap,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { SectionCard, ViewAllButton } from "@/components/ui/cards";
import { Badge, Button, FieldError, Input, Label, Progress, StatusBadge, Textarea } from "@/components/ui/primitives";
import { AreaChart, DualLineChart, Donut, type ActiveOverlaySpec } from "@/components/ui/charts";
import { GreenhouseArt } from "@/components/ui/GreenhouseArt";
import { ConfirmDialog, Modal } from "@/components/ui/overlay";
import { FertigationQueueDashboard } from "@/components/fertigation/FertigationQueueDashboard";
import { GreenhouseTabs, type GreenhouseTabId } from "@/components/greenhouse/GreenhouseTabs";
import { FertigationAlerts, type FertigationAlert } from "@/components/greenhouse/FertigationAlerts";
import { FertigationFab } from "@/components/greenhouse/FertigationFab";
import { SmartDatePicker } from "@/components/greenhouse/SmartDatePicker";
import { ScheduleContent } from "@/app/schedule/page";
import { useToast } from "@/components/ui/toast";
import { SensorRetryBadge } from "@/components/ui/SensorRetryBadge";
import { complexService, cropCycleService, fertigationService, greenhouseService, telemetryService, sensorService } from "@/lib/services";
import { useDbVersion } from "@/lib/useDb";
import { formatIndoDate, processCropCycle } from "@/lib/cropCycleProcessor";
import { errorMessage } from "@/lib/errors";
import { number, required } from "@/lib/validation";
import {
  currentForMetric,
  environmentMetrics,
  formatMetricValue,
  fruitDevFor,
  calculateVpd,
  calculateDewPoint,
  deriveVpdSeries,
  deriveVpdEnvironmentMetric,
  getTargetBand,
  sensorForMetric,
  evaluateMetricStatus,
  computeTimeInRange,
  computeDayNightDif,
  computeRatePerHour,
  computeDliMol,
  smoothSeriesPoints,
  downloadEnvironmentalCsv,
  findSeriesExtremes,
  sliceRecentHoursWindow,
  formatLocalYmd,
  type TargetBand,
} from "@/lib/telemetry-presentation";
import { delta, lux, n } from "@/lib/format";
import { getCropTimelineConfig } from "@/lib/cropTimelineConfig";
import type { RangeId } from "./range-types";
import { greenhouseRealtimeState } from "@/lib/realtime";
import { LiveStatus } from "@/components/ui/LiveStatus";
import type { EnvironmentMetric, Greenhouse, LightingSchedule, SeriesPoint } from "@/lib/types";
import type { TelemetryHistoryResponse, TelemetrySnapshot } from "@/lib/api/contracts";
import { useTelemetryStream, telemetryStreamManager } from "@/lib/api/telemetry-stream";
import { CropCycleModals } from "@/components/ui/CropCycleModals";
import { esp32Client } from "@/lib/api/esp32-client";
import { AddLightingScheduleDrawer } from "@/components/schedule/AddLightingScheduleDrawer";
import { WellPumpControlCard } from "@/components/WellPumpControlCard";
import { scheduleService } from "@/lib/services";
import { refreshOperationalState, updateComplexRuntime } from "@/lib/operational-state";

const RANGE_OPTIONS: { id: RangeId; label: string }[] = [
  { id: "24H", label: "24 Hours" },
  { id: "7D", label: "7 Days" },
  { id: "30D", label: "30 Days" },
];

const METRIC_TABS = [
  { id: "temperature", label: "Air Temperature" },
  { id: "humidity", label: "Humidity" },
  { id: "vpd", label: "Leaf VPD" },
  { id: "waterTemperature", label: "Water Temperature" },
  { id: "light", label: "Light" },
  { id: "tank", label: "Water/Tank Level" },
  { id: "fertigation", label: "Fertigation" },
] as const;

interface CropCycleTimelineProps {
  gh: Greenhouse;
  onRefresh?: () => void;
  className?: string;
  manageOpen?: boolean;
  onManageOpenChange?: (open: boolean) => void;
  display?: "full" | "cards" | "timeline";
}

type TimelinePoint = {
  id: string;
  name: string;
  startHst: number;
  endHst: number;
  note: string;
};

type MaintenancePoint = {
  id: string;
  name: string;
  hst: number;
  category: string;
  note: string;
};

type SavedTimelineConfig = {
  targetHarvestHst: number;
  points: TimelinePoint[];
  maintenance?: MaintenancePoint[];
};


const timelineDateAtHst = (tanggalTanam: string | null | undefined, hstValue: number) => {
  if (!tanggalTanam || !Number.isFinite(hstValue)) return null;
  const date = new Date(`${tanggalTanam}T12:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  date.setDate(date.getDate() + Math.max(0, Math.round(hstValue)));
  return date.toISOString().slice(0, 10);
};

const defaultMaintenancePoints = (): MaintenancePoint[] => [];


export function CropCycleTimeline({
  gh,
  onRefresh,
  className = "",
  manageOpen: controlledManageOpen,
  onManageOpenChange,
  display = "full",
}: CropCycleTimelineProps) {
  const toast = useToast();
  const cycle = gh.cropCycle ?? {
    status: "NO_CYCLE",
    tanggalTanam: null,
    tanggalPolinasi: null,
  };

  const [startNormalOpen, setStartNormalOpen] = useState(false);
  const [startOngoingOpen, setStartOngoingOpen] = useState(false);
  const [polinasiOpen, setPolinasiOpen] = useState(false);
  const [internalManageOpen, setInternalManageOpen] = useState(false);
  const manageOpen = controlledManageOpen ?? internalManageOpen;
  const setManageOpen = (open: boolean) => {
    setInternalManageOpen(open);
    onManageOpenChange?.(open);
  };

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ ghId?: string }>).detail;
      if (detail?.ghId === gh.id) setManageOpen(true);
    };
    window.addEventListener("crop-cycle-open-manage", handler);
    return () => window.removeEventListener("crop-cycle-open-manage", handler);
  }, [gh.id]);
  const [harvestOpen, setHarvestOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const handleStartCycle = async (
    tanggalTanam: string,
    options?: { variety?: string; plantCount?: number; notes?: string }
  ) => {
    try {
      await cropCycleService.startCycle(gh.id, tanggalTanam, options);
      toast(`Siklus tanam dimulai untuk ${gh.code}.`, "success");
      onRefresh?.();
    } catch (err) { toast(errorMessage(err), "error"); throw err; }
  };

  const handleStartOngoingCycle = async (
    tanggalTanam: string,
    options?: { variety?: string; plantCount?: number; tanggalPolinasi?: string; notes?: string }
  ) => {
    try {
      await cropCycleService.startOngoingCycle(gh.id, tanggalTanam, options);
      toast(`Siklus berjalan berhasil disimpan.`, "success");
      onRefresh?.();
    } catch (err) { toast(errorMessage(err), "error"); throw err; }
  };

  const handleRecordPolinasi = async (
    tanggalPolinasi: string,
    options?: { pollinationMethod?: "natural" | "bee" | "manual"; notes?: string }
  ) => {
    try {
      await cropCycleService.recordPolinasi(gh.id, tanggalPolinasi, options);
      toast(`Tanggal polinasi dicatat. HSP aktif.`, "success");
      onRefresh?.();
    } catch (err) { toast(errorMessage(err), "error"); throw err; }
  };

  const handleUpdateTanggalTanam = async (newDate: string) => {
    try {
      await cropCycleService.updateTanggalTanam(gh.id, newDate);
      toast(`Tanggal tanam diperbarui. HST disesuaikan.`, "success");
      onRefresh?.();
    } catch (err) { toast(errorMessage(err), "error"); throw err; }
  };

  const handleUpdateTanggalPolinasi = async (
    newDate: string,
    options?: { pollinationMethod?: "natural" | "bee" | "manual" }
  ) => {
    try {
      await cropCycleService.updateTanggalPolinasi(gh.id, newDate, options);
      toast(`Tanggal polinasi diperbarui. HSP disesuaikan.`, "success");
      onRefresh?.();
    } catch (err) { toast(errorMessage(err), "error"); throw err; }
  };

  const handleUpdateMetadata = async (updates: { variety?: string; plantCount?: number; notes?: string; targetHarvestHst?: number; cropTimelineConfig?: import("@/lib/cropTimelineConfig").CropTimelineConfig }) => {
    try {
      await cropCycleService.updateMetadata(gh.id, updates);
      toast(`Data tanaman diperbarui.`, "success");
      onRefresh?.();
    } catch (err) { toast(errorMessage(err), "error"); throw err; }
  };

  const handleDeleteTanggalPolinasi = async () => {
    try {
      await cropCycleService.deleteTanggalPolinasi(gh.id);
      toast(`Tanggal polinasi dihapus. HSP direset.`, "info");
      onRefresh?.();
    } catch (err) { toast(errorMessage(err), "error"); throw err; }
  };

  const handleResetCycle = async () => {
    try {
      await cropCycleService.resetCycle(gh.id);
      toast(`Siklus tanam dibatalkan.`, "info");
      onRefresh?.();
    } catch (err) { toast(errorMessage(err), "error"); throw err; }
  };

  const handleHarvest = async (options?: {
    harvestDate?: string; yieldKg?: number; grade?: string; notes?: string;
  }) => {
    try {
      await cropCycleService.harvest(gh.id, options);
      toast(`Siklus panen ${gh.code} selesai dicatat.`, "success");
      onRefresh?.();
    } catch (err) { toast(errorMessage(err), "error"); throw err; }
  };

  const metrics = processCropCycle(gh);
  const hst = metrics.hst;
  const hsp = metrics.hsp;

  const [timelineConfig, setTimelineConfig] = useState<SavedTimelineConfig | null>(null);
  useEffect(() => {
    const saved = getCropTimelineConfig(gh);
    if (!saved || !Array.isArray(saved.points) || !saved.points.length || !Number.isFinite(saved.targetHarvestHst)) {
      setTimelineConfig(null);
      return;
    }
    setTimelineConfig({
      targetHarvestHst: Number(saved.targetHarvestHst),
      points: saved.points.map((point) => ({
        ...point,
        startHst: Number(point.startHst),
        endHst: Number(point.endHst),
        note: point.note ?? "",
      })),
      maintenance: Array.isArray(saved.maintenance)
        ? saved.maintenance.map((item) => ({
          ...item,
          hst: Number(item.hst),
          name: String(item.name ?? ""),
          category: String(item.category ?? "Lainnya"),
          note: String(item.note ?? ""),
        })).filter((item) => item.name.trim() && Number.isFinite(item.hst))
        : defaultMaintenancePoints(),
    });
  }, [gh]);

  const phases = useMemo(() => {
    const points = timelineConfig?.points ?? [];
    return [...points].sort((a, b) => a.startHst - b.startHst);
  }, [timelineConfig]);
  const totalHst = Math.max(1, timelineConfig?.targetHarvestHst ?? phases[phases.length - 1]?.endHst ?? 1);
  const currentPhase = phases.find((phase) => hst >= phase.startHst && hst <= phase.endHst) ?? null;
  const hariLagi = timelineConfig ? Math.max(0, totalHst - hst) : null;

  const getVisuals = (id: string, isEnd?: boolean) => {
    if (isEnd) return { color: "text-amber-400", border: "border-amber-400", bg: "bg-amber-400", icon: Wheat, desc: "Target akhir siklus" };
    if (id === "seed") return { color: "text-emerald-400", border: "border-emerald-400", bg: "bg-emerald-400", icon: Sprout, desc: "Awal siklus tanam" };
    if (id === "vegetative") return { color: "text-lime-400", border: "border-lime-400", bg: "bg-lime-400", icon: Leaf, desc: "Pertumbuhan daun dan batang" };
    if (id === "flowering") return { color: "text-pink-400", border: "border-pink-400", bg: "bg-pink-400", icon: Sun, desc: "Mulai muncul bunga" };
    if (id === "fruiting") return { color: "text-teal-400", border: "border-teal-400", bg: "bg-teal-400", icon: Apple, desc: "Fase pertumbuhan buah (46 – 65)" };
    if (id === "ripening") return { color: "text-blue-400", border: "border-blue-400", bg: "bg-blue-400", icon: Apple, desc: "Buah mulai matang" };
    if (id.startsWith("maintenance:")) return { color: "text-amber-300", border: "border-amber-300", bg: "bg-amber-300", icon: Wrench, desc: "Rencana jadwal perawatan" };
    return { color: "text-white", border: "border-white", bg: "bg-[#0b2027]", icon: Sprout, desc: "" };
  };

  const renderPoints = phases.map((p) => ({
    id: p.id,
    name: p.name,
    hst: p.startHst,
    isEnd: false,
    note: p.note,
  }));
  const maintenancePoints = useMemo(() =>
    (timelineConfig?.maintenance ?? defaultMaintenancePoints())
      .filter((item) => Number.isFinite(item.hst) && item.hst >= 0 && item.hst <= totalHst && item.name?.trim())
      .sort((a, b) => a.hst - b.hst),
    [timelineConfig, totalHst],
  );

  const lastPhase = phases[phases.length - 1];
  if (lastPhase) {
    renderPoints.push({
      id: "target_harvest",
      name: "Target Panen",
      hst: totalHst,
      isEnd: true,
      note: "Target akhir siklus",
    });
  }

  const realPos = Math.min(100, Math.max(0, (hst / totalHst) * 100));

  // Layout collision PROJECTION dihitung dari ukuran DOM yang sebenarnya.
  // Tidak ada lebar label / jarak antar titik / jumlah lane yang di-hardcode.
  const projectionLabelRefs = useRef<Array<HTMLDivElement | null>>([]);
  const maintenanceLabelRefs = useRef<Array<HTMLDivElement | null>>([]);
  const [projectionLabelLanes, setProjectionLabelLanes] = useState<number[]>([]);
  const [projectionLabelLaneStep, setProjectionLabelLaneStep] = useState(0);
  const [maintenanceLabelLanes, setMaintenanceLabelLanes] = useState<number[]>([]);
  const [maintenanceLabelLaneStep, setMaintenanceLabelLaneStep] = useState(0);
  type TimelineVisual = {
    color: string;
    border: string;
    bg: string;
    icon: typeof Sprout;
    desc: string;
  };
  const [activeTimelineTooltip, setActiveTimelineTooltip] = useState<{
    kind: "phase" | "projection" | "maintenance" | "real";
    rect: DOMRect;
    point?: { id: string; name: string; hst: number; isEnd?: boolean; note?: string; startHst?: number; endHst?: number };
    phase?: TimelinePoint;
    dateStr?: string;
    visual?: TimelineVisual;
    isTanam?: boolean;
  } | null>(null);

  const showTimelineTooltip = (payload: NonNullable<typeof activeTimelineTooltip>) => {
    setActiveTimelineTooltip(payload);
  };

  const hideTimelineTooltip = () => setActiveTimelineTooltip(null);

  useLayoutEffect(() => {
    const calculateProjectionLanes = () => {
      const measured = renderPoints
        .map((pt, index) => {
          const el = projectionLabelRefs.current[index];
          if (!el) return null;
          const rect = el.getBoundingClientRect();
          return {
            index,
            left: rect.left,
            right: rect.right,
            height: rect.height,
          };
        })
        .filter((item): item is { index: number; left: number; right: number; height: number } => item !== null)
        .sort((a, b) => a.left - b.left);

      if (!measured.length) {
        if (projectionLabelLanes.length) setProjectionLabelLanes([]);
        return;
      }

      const gap = Math.max(8, measured.reduce((sum, item) => sum + item.height, 0) / measured.length * 0.2);
      const laneBottoms: number[] = [];
      const lanes = Array(renderPoints.length).fill(0);

      for (const item of measured) {
        let lane = 0;
        while (laneBottoms[lane] !== undefined && item.left < laneBottoms[lane] + gap) {
          lane += 1;
        }
        lanes[item.index] = lane;
        laneBottoms[lane] = item.right;
      }

      const tallestLabel = Math.max(...measured.map((item) => item.height));
      const laneStep = tallestLabel + gap;

      setProjectionLabelLaneStep((prev) => (Math.abs(prev - laneStep) < 0.5 ? prev : laneStep));
      setProjectionLabelLanes((prev) =>
        prev.length === lanes.length && prev.every((lane, index) => lane === lanes[index]) ? prev : lanes,
      );
    };

    const frame = requestAnimationFrame(calculateProjectionLanes);
    const resizeObserver = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(calculateProjectionLanes)
      : null;

    projectionLabelRefs.current.forEach((el) => el && resizeObserver?.observe(el));
    window.addEventListener("resize", calculateProjectionLanes);

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", calculateProjectionLanes);
    };
  }, [renderPoints, totalHst]);

  useLayoutEffect(() => {
    const calculateMaintenanceLanes = () => {
      const measured = maintenancePoints
        .map((item, index) => {
          const el = maintenanceLabelRefs.current[index];
          if (!el) return null;
          const rect = el.getBoundingClientRect();
          return { index, left: rect.left, right: rect.right, height: rect.height };
        })
        .filter((item): item is { index: number; left: number; right: number; height: number } => item !== null)
        .sort((a, b) => a.left - b.left);
      if (!measured.length) {
        if (maintenanceLabelLanes.length) setMaintenanceLabelLanes([]);
        return;
      }
      const gap = Math.max(8, measured.reduce((sum, item) => sum + item.height, 0) / measured.length * 0.2);
      const laneRightEdges: number[] = [];
      const lanes = Array(maintenancePoints.length).fill(0);
      for (const item of measured) {
        let lane = 0;
        while (laneRightEdges[lane] !== undefined && item.left < laneRightEdges[lane] + gap) lane += 1;
        lanes[item.index] = lane;
        laneRightEdges[lane] = item.right;
      }
      const tallest = Math.max(...measured.map((item) => item.height));
      const laneStep = tallest + gap;
      setMaintenanceLabelLaneStep((prev) => Math.abs(prev - laneStep) < 0.5 ? prev : laneStep);
      setMaintenanceLabelLanes((prev) => prev.length === lanes.length && prev.every((lane, index) => lane === lanes[index]) ? prev : lanes);
    };
    const frame = requestAnimationFrame(calculateMaintenanceLanes);
    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(calculateMaintenanceLanes) : null;
    maintenanceLabelRefs.current.forEach((el) => el && resizeObserver?.observe(el));
    window.addEventListener("resize", calculateMaintenanceLanes);
    return () => {
      cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", calculateMaintenanceLanes);
    };
  }, [maintenancePoints]);

  const maxProjectionLane = projectionLabelLanes.length
    ? Math.max(...projectionLabelLanes)
    : 0;
  const maxMaintenanceLane = maintenanceLabelLanes.length
    ? Math.max(...maintenanceLabelLanes)
    : 0;
  const projectionTopPadding = Math.max(
    96,
    Math.ceil(48 + (maxProjectionLane + 1) * projectionLabelLaneStep),
  );
  const maintenanceBottomPadding = Math.max(
    34,
    Math.ceil(20 + (maxMaintenanceLane + 1) * maintenanceLabelLaneStep),
  );
  const timelineHeight = Math.max(260, 226 + maintenanceBottomPadding);

  const realDate = timelineDateAtHst(cycle.tanggalTanam, hst);
  const realDateStr = realDate ? formatIndoDate(realDate) : "--";
  const ActiveTimelineTooltipIcon = activeTimelineTooltip?.visual?.icon;

  return (
    <div className={`w-full ${className}`}>
      {/* ── STATE 1: NO_CYCLE ── */}
      {cycle.status === "NO_CYCLE" && (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-white/10 bg-[#0b2027]/5 p-6 text-center backdrop-blur-sm">
          <div className="relative mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#0b2027]/10 text-emerald-300 ring-1 ring-white/15">
            <Sprout className="h-7 w-7" />
            <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-[#0b2027] ring-1 ring-emerald-200">
              <Plus className="h-3 w-3 text-emerald-200" />
            </span>
          </div>
          <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-200/70">{gh.code}</div>
          <h3 className="mt-1 text-lg font-bold text-white">Belum Ada Tanaman</h3>
          <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-emerald-100/60">
            Greenhouse belum memiliki siklus aktif. Mulai untuk mengaktifkan HST dan pemantauan nutrisi.
          </p>
          <div className="mt-4 flex flex-col items-center gap-2">
            <Button
              id="btn-mulai-menanam"
              size="sm"
              onClick={() => setStartNormalOpen(true)}
              className="cursor-pointer bg-emerald-400/100 px-5 text-white hover:bg-emerald-600 active:scale-[0.98]"
            >
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              + Mulai Menanam
            </Button>
            <button
              id="link-ongoing-cycle"
              type="button"
              onClick={() => setStartOngoingOpen(true)}
              className="flex cursor-pointer items-center gap-1 text-[11px] text-emerald-200/80 hover:text-white hover:underline"
            >
              <span>Sudah ada tanaman berjalan? Masukkan tanggal tanam</span>
              <ChevronRight className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}

      {/* ── STATE 2: ACTIVE ── */}
      {cycle.status === "ACTIVE" && (
        <div>
          {display !== "timeline" && (
            <>
              {/* ── Header row ── */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#0b2027]/10 text-emerald-300 ring-1 ring-white/15">
                    <Sprout className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-white">{gh.code.toLowerCase()}</span>
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      <span className="rounded-full bg-[#0b2027] px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-800 shadow-sm">
                        Siklus Aktif
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs text-emerald-100/65">
                      {gh.crop} • {n(gh.plants.total)} plants
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    id="btn-kelola-siklus"
                    type="button"
                    onClick={() => setManageOpen(true)}
                    className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-white/20 bg-[#0b2027]/10 px-3.5 py-2 text-xs font-semibold text-white backdrop-blur transition hover:bg-[#0b2027]/20 active:scale-[0.98]"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    Kelola Siklus
                  </button>
                  <button
                    id="btn-hari-panen"
                    type="button"
                    onClick={() => setHarvestOpen(true)}
                    className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-amber-400/40 bg-amber-400/100/20 px-3.5 py-2 text-xs font-bold text-amber-300 backdrop-blur transition hover:bg-amber-400/100/30 active:scale-[0.98]"
                  >
                    <Wheat className="h-3.5 w-3.5" />
                    Hari Panen
                  </button>
                </div>
              </div>

              {/* ── 3 Compact info cards ── */}
              <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {/* TANAM */}
                <div className="relative overflow-hidden rounded-xl border border-emerald-500/25 bg-emerald-900/40 p-3.5 backdrop-blur-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-extrabold tracking-wide text-emerald-300">
                      🌱 TANAM
                    </span>
                    <span className="rounded-full bg-emerald-400/100/25 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                      HST {hst} hari
                    </span>
                  </div>
                  <div className="mt-2 text-base font-bold text-white">
                    {formatIndoDate(cycle.tanggalTanam)}
                  </div>
                  <div className="mt-1 flex items-center gap-1 text-[10px] font-semibold text-emerald-400">
                    <span>↓</span> Umur tanaman aktif
                  </div>
                </div>

                {/* POLINASI */}
                {cycle.tanggalPolinasi ? (
                  <div className="relative overflow-hidden rounded-xl border border-violet-500/25 bg-violet-900/40 p-3.5 backdrop-blur-sm">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-extrabold tracking-wide text-violet-300">
                        🌼 POLINASI
                      </span>
                      <span className="rounded-full bg-violet-400/100/25 px-2 py-0.5 text-[10px] font-bold text-violet-300">
                        HSP {hsp} hari
                      </span>
                    </div>
                    <div className="mt-2 text-base font-bold text-white">
                      {formatIndoDate(cycle.tanggalPolinasi)}
                    </div>
                    <div className="mt-1 flex items-center gap-1 text-[10px] font-semibold text-violet-400">
                      <span>↓</span> Fase pembuahan
                    </div>
                  </div>
                ) : (
                  <div className="relative flex flex-col justify-between overflow-hidden rounded-xl border border-dashed border-violet-500/25 bg-violet-900/20 p-3.5 backdrop-blur-sm">
                    <span className="text-[11px] font-extrabold tracking-wide text-violet-300/70">
                      🌼 POLINASI
                    </span>
                    <p className="mt-2 text-[11px] leading-relaxed text-violet-200/60">
                      Belum dicatat. Catat untuk mengaktifkan HSP.
                    </p>
                    <button
                      id="btn-catat-polinasi"
                      type="button"
                      onClick={() => setPolinasiOpen(true)}
                      className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1 rounded-lg border border-violet-400/30 bg-[#0b2027]/5 py-1 text-[11px] font-bold text-violet-300 transition hover:bg-violet-400/100/15 active:scale-[0.98]"
                    >
                      <Plus className="h-3 w-3" /> Catat Polinasi
                    </button>
                  </div>
                )}

                {/* HARI PANEN */}
                <div className="relative overflow-hidden rounded-xl border border-amber-500/25 bg-amber-900/35 p-3.5 backdrop-blur-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-extrabold tracking-wide text-amber-300">
                      🌾 HARI PANEN
                    </span>
                    <span className="rounded-full bg-amber-400/25 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                      {metrics.harvestBadgeLabel}
                    </span>
                  </div>
                  <div className="mt-2 text-base font-bold text-white">
                    {hariLagi === null ? "Timeline belum dikonfigurasi" : hariLagi > 0 ? `${hariLagi} hari lagi` : "Siap Panen!"}
                  </div>
                  <button
                    type="button"
                    onClick={() => setHarvestOpen(true)}
                    className="mt-1 flex items-center gap-1 text-[10px] font-semibold text-amber-400 transition hover:text-amber-300 cursor-pointer"
                  >
                    <span>↓</span> Tandai hari panen
                  </button>
                </div>
              </div>
            </>
          )}

          {/* ── TIMELINE DENGAN TEKNIK LEVITASI ANTARA PROJECTION & REAL ── */}
          {display !== "cards" && (
            <div className="bg-[#0a251a] border border-emerald-900/50 p-6 shadow-xl pb-0">
              {/* Header + Interactive Tooltip Icon */}
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-bold text-white">
                    Timeline Masa Tanam — {gh.crop}
                  </h2>
                  <div className="group relative z-[100]">
                    <button
                      type="button"
                      className="flex items-center justify-center w-5 h-5 rounded-full bg-emerald-400/100/20 text-emerald-400 hover:bg-emerald-400/100/30 transition-colors cursor-pointer"
                    >
                      <Info className="w-3.5 h-3.5" />
                    </button>
                    {/* Tooltip Cara Membaca & Legend */}
                    <div className="pointer-events-none absolute left-0 top-8 z-[99999] hidden w-[340px] rounded-2xl border border-emerald-500/40 bg-[#072018]/95 p-4 shadow-2xl backdrop-blur-md group-hover:block group-focus-within:block">
                      <div className="flex items-center gap-2 text-emerald-400 font-bold text-xs mb-3">
                        <Info className="w-4 h-4" /> Cara membaca timeline
                      </div>
                      <ul className="text-[11px] text-emerald-100/80 space-y-2 leading-relaxed list-disc pl-4">
                        <li>
                          Titik berwarna solid dengan glow berada di posisi{" "}
                          <b>levitasi atas (REAL)</b>.
                        </li>
                        <li>
                          Titik proyeksi berada di posisi normal di atas/bawah garis
                          timeline.
                        </li>
                        <li>
                          Garis hijau menunjukkan progres aktual, garis putus-putus
                          menunjukkan rencana ke depan.
                        </li>
                        <li>
                          Arah timeline dari kiri ke kanan mengikuti urutan waktu (HST dan
                          tanggal).
                        </li>
                      </ul>
                    </div>
                  </div>
                </div>
                <p className="text-[11px] text-emerald-100/60 hidden sm:block">
                  Arahkan kursor ke titik / nama fase untuk detail
                </p>
              </div>

              {/* Timeline Container - No negative top bounding issues */}
              <div className="relative w-full max-w-full min-w-0 rounded-xl border border-white/5 bg-[#06171f]/50">
                <div className="overflow-x-auto custom-scrollbar">
                  {/* Kontainer Utama Ditinggikan agar elemen di atas garis tidak terpotong */}
                  <div className="relative min-w-[1100px] px-[80px]" style={{ height: `${timelineHeight}px` }}>

                    {/* BASE TRACK (Garis Putus-Putus Rencana) - Posisinya diturunkan ke 160px */}
                    <div className="absolute top-[160px] left-[80px] right-[80px] h-[3px] bg-[#0b2027]/20 border-t-2 border-dashed border-white/30" />

                    {/* WRAPPER KONTEN (Mengikuti batas kiri-kanan track) */}
                    <div className="absolute top-0 bottom-0 left-[80px] right-[80px]">

                      {/* PROGRESS TRACK (Garis Hijau Aktual) */}
                      <div
                        className="absolute top-[160px] left-0 h-[3px] bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.9)] z-10"
                        style={{ width: `${realPos}%` }}
                      />

                      {/* PHASE INTERVAL LABELS (Balok Fase di bawah Garis) */}
                      <div className="absolute top-[172px] left-0 right-0 flex h-[32px] z-0">
                        {phases.map((p) => {
                          const pStartPos = (p.startHst / totalHst) * 100;
                          const pEndHst = Math.min(p.endHst, totalHst);
                          const pEndPos = (pEndHst / totalHst) * 100;
                          const width = pEndPos - pStartPos;
                          if (width <= 0) return null;
                          const vis = getVisuals(p.id);

                          return (
                            <div
                              key={`bar-${p.id}`}
                              className="absolute top-0 bottom-0 px-[1px] z-10 hover:z-[9999]"
                              style={{ left: `${pStartPos}%`, width: `${width}%` }}
                            >
                              <div className="w-full h-full relative bg-[#081f2a]/90 flex flex-col items-center justify-center rounded-md border border-white/5 hover:border-white/20 transition-colors group cursor-pointer">
                                <div className={`absolute top-0 left-0 right-0 h-[2px] ${vis.bg}`} />
                                <div className="text-[10px] font-semibold text-white truncate px-1 max-w-full">
                                  {p.name}
                                </div>
                                <div className="text-[9px] text-white/50 leading-none truncate">
                                  {p.startHst} – {p.endHst}
                                </div>

                                <div
                                  onMouseEnter={(e) => {
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    showTimelineTooltip({ kind: "phase", rect, phase: p, visual: vis });
                                  }}
                                  onMouseLeave={hideTimelineTooltip}
                                  className="absolute inset-0 z-[60]"
                                  aria-hidden="true"
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* PROJECTIONS (Titik & Label Proyeksi Normal) */}
                      {renderPoints.map((pt, i) => {
                        const pos = (pt.hst / totalHst) * 100;
                        const vis = getVisuals(pt.id, pt.isEnd);
                        const dateStr = timelineDateAtHst(cycle.tanggalTanam, pt.hst)
                          ? formatIndoDate(timelineDateAtHst(cycle.tanggalTanam, pt.hst))
                          : "--";
                        const isTanam = pt.hst === 0;

                        // Auto-hide label proyeksi bila HST-nya sangat dekat dengan REAL untuk mencegah tumpukan
                        const isOverlapWithReal = Math.abs(pt.hst - hst) < 2;

                        return (
                          <div key={`pt-${i}`} className="absolute top-0 bottom-0 z-20 hover:z-[9999]" style={{ left: `${pos}%` }}>

                            {/* Label PROJECTION */}
                            <div
                              ref={(el) => { projectionLabelRefs.current[i] = el; }}
                              className={`absolute -translate-x-1/2 flex flex-col items-center whitespace-nowrap transition-opacity duration-200 ${isOverlapWithReal ? "opacity-0 pointer-events-none" : "opacity-100"
                                }`}
                              style={{
                                // Mulai dari atas garis (160px), dikurangi jarak yang aman
                                top: `calc(140px - 36px - ${projectionLabelLanes[i] ?? 0} * ${projectionLabelLaneStep}px)`,
                              }}
                            >
                              <div className={`flex items-center gap-1 text-[10px] font-bold ${vis.color}`}>
                                <vis.icon className="w-3 h-3" />
                                {pt.name}
                              </div>
                              <div className="text-[9.5px] font-medium text-white">{dateStr}</div>
                              <div className="text-[8.5px] text-white/40">HST {pt.hst}</div>
                            </div>

                            {/* Marker Dot Proyeksi (Y=156px) - Sentris dengan Garis */}
                            <div className="absolute top-[156px] -translate-x-1/2 group cursor-pointer">
                              <div className={`w-[11px] h-[11px] rounded-full border-[2.5px] ${vis.border} bg-[#06171f] transition-transform group-hover:scale-150`} />
                              <div
                                onMouseEnter={(e) => {
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  showTimelineTooltip({ kind: "projection", rect, point: pt, dateStr, visual: vis, isTanam });
                                }}
                                onMouseLeave={hideTimelineTooltip}
                                className="absolute -inset-2 z-[60] rounded-full"
                                aria-hidden="true"
                              />
                            </div>
                          </div>
                        );
                      })}

                      {/* MAINTENANCE / PERAWATAN */}
                      {maintenancePoints.map((item, index) => {
                        const pos = (item.hst / totalHst) * 100;
                        const date = timelineDateAtHst(cycle.tanggalTanam, item.hst);
                        const dateStr = date ? formatIndoDate(date) : "--";
                        const maintenanceVisual = getVisuals(`maintenance:${item.id}`);
                        return (
                          <div key={`maintenance-${item.id}`} className="absolute top-0 bottom-0 z-30 hover:z-[9999]" style={{ left: `${pos}%` }}>
                            <div
                              ref={(el) => { maintenanceLabelRefs.current[index] = el; }}
                              className="absolute -translate-x-1/2 flex flex-col items-center whitespace-nowrap"
                              style={{ top: `${214 + (maintenanceLabelLanes[index] ?? 0) * maintenanceLabelLaneStep}px` }}
                            >
                              <div className="flex items-center gap-1 text-[9.5px] font-bold text-amber-300">
                                <Wrench className="h-3 w-3" />
                                {item.name}
                              </div>
                              <div className="text-[8.5px] font-medium text-white/75">HST {item.hst} · {item.category}</div>
                            </div>
                            <div className="absolute top-[210px] -translate-x-1/2 group cursor-pointer">
                              <div className="flex h-4 w-4 rotate-45 items-center justify-center rounded-[4px] border-2 border-amber-300 bg-[#3a2410] shadow-[0_0_12px_rgba(251,191,36,0.45)] transition-transform group-hover:scale-125">
                                <span className="h-1.5 w-1.5 rounded-full bg-amber-200" />
                              </div>
                              <div
                                onMouseEnter={(e) => {
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  showTimelineTooltip({ kind: "maintenance", rect, dateStr, visual: maintenanceVisual, point: { id: item.id, name: item.name, hst: item.hst, isEnd: false, note: item.note } });
                                }}
                                onMouseLeave={hideTimelineTooltip}
                                className="absolute -inset-2 z-[60] rounded-full"
                                aria-label={`${item.name}, HST ${item.hst}`}
                              />
                            </div>
                          </div>
                        );
                      })}

                      {/* REAL (AKTUAL) - MELAYANG LEBIH TINGGI */}
                      <div className="absolute top-0 bottom-0 z-40 hover:z-[9999]" style={{ left: `${realPos}%` }}>
                        {/* Marker Dot Real (Y=153px) - Sentris dengan Garis */}
                        <div className="absolute top-[153px] -translate-x-1/2 group cursor-pointer">

                          {/* LABEL REAL - Mengambang tinggi aman di dalam scroll container */}
                          <div className="absolute bottom-full mb-3 left-1/2 -translate-x-1/2 flex flex-col items-center pointer-events-none">
                            <div className="flex items-center gap-1 text-[11px] font-bold text-emerald-300 bg-[#072018]/95 px-2.5 py-0.5 rounded-md border border-emerald-500/40 whitespace-nowrap shadow-md backdrop-blur-md">
                              <Apple className="w-3.5 h-3.5 text-emerald-400" />
                              {currentPhase?.name || "Aktual"}
                            </div>
                            <div className="text-[10px] font-medium text-white whitespace-nowrap mt-0.5">
                              {realDateStr}
                            </div>

                            {/* Pill Status Mengambang / Levitasi */}
                            <div className="mt-1 bg-[#09352c] border border-emerald-400 px-3 py-0.5 rounded-full text-[9.5px] font-extrabold text-emerald-300 shadow-[0_4px_15px_rgba(16,185,129,0.4)] whitespace-nowrap">
                              REAL · HST {hst}
                            </div>

                            {/* Garis Indikator Penunjuk Ke Titik Timeline */}
                            <div className="w-[1.5px] h-6 bg-gradient-to-b from-emerald-400 to-transparent mt-1" />
                          </div>

                          {/* Elevated Glowing Marker Dot */}
                          <div className="w-[16px] h-[16px] rounded-full border-[3px] border-white bg-emerald-400 shadow-[0_0_0_5px_rgba(52,211,153,0.2),0_0_20px_rgba(52,211,153,1)] transition-transform group-hover:scale-125 -ml-[2.5px] -mt-[2.5px]" />

                          <div
                            onMouseEnter={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              showTimelineTooltip({ kind: "real", rect, dateStr: realDateStr });
                            }}
                            onMouseLeave={hideTimelineTooltip}
                            className="absolute -inset-3 z-[60] rounded-full"
                            aria-hidden="true"
                          />
                        </div>
                      </div>

                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTimelineTooltip &&
            typeof document !== "undefined" &&
            createPortal(
              <div
                role="tooltip"
                className="pointer-events-none fixed z-[2147483646] w-max max-w-[360px] rounded-2xl border border-white/15 bg-[#071a17]/[.98] p-3.5 text-left shadow-[0_18px_50px_rgba(0,0,0,0.55)] backdrop-blur-xl"
                style={{
                  left: Math.min(
                    Math.max(12, activeTimelineTooltip.rect.left + activeTimelineTooltip.rect.width / 2 - 180),
                    window.innerWidth - 372
                  ),
                  top: Math.max(
                    12,
                    activeTimelineTooltip.rect.top - 12
                  ),
                  transform: "translateY(-100%)",
                }}
              >
                {activeTimelineTooltip.kind === "phase" && activeTimelineTooltip.phase && activeTimelineTooltip.visual && (
                  <>
                    <div className={`flex items-center gap-1.5 text-[11px] font-bold mb-1 ${activeTimelineTooltip.visual.color}`}>
                      {ActiveTimelineTooltipIcon && <ActiveTimelineTooltipIcon className="w-3.5 h-3.5" />}
                      {activeTimelineTooltip.phase.name}
                    </div>
                    <div className="text-[10px] text-white/60">
                      HST {activeTimelineTooltip.phase.startHst} – {activeTimelineTooltip.phase.endHst}
                    </div>
                    <div className="text-[9.5px] text-white/80 leading-relaxed border-t border-white/10 pt-1.5 mt-1.5">
                      {activeTimelineTooltip.phase.note || activeTimelineTooltip.visual.desc}
                    </div>
                  </>
                )}

                {activeTimelineTooltip.kind === "projection" && activeTimelineTooltip.point && activeTimelineTooltip.visual && (
                  <>
                    <div className={`flex items-center gap-1.5 text-[11px] font-bold mb-1 ${activeTimelineTooltip.visual.color}`}>
                      {ActiveTimelineTooltipIcon && <ActiveTimelineTooltipIcon className="w-3.5 h-3.5" />}
                      {activeTimelineTooltip.point.name} {!activeTimelineTooltip.isTanam && "(Rencana)"}
                    </div>
                    <div className="text-[11px] font-medium text-white">{activeTimelineTooltip.dateStr}</div>
                    <div className="text-[10px] text-white/50 mb-2">HST {activeTimelineTooltip.point.hst}</div>
                    <div className="text-[10px] text-white/80 leading-relaxed border-t border-white/10 pt-2">
                      {activeTimelineTooltip.point.note || activeTimelineTooltip.visual.desc}
                    </div>
                  </>
                )}

                {activeTimelineTooltip.kind === "maintenance" && activeTimelineTooltip.point && (
                  <>
                    <div className="flex items-center gap-1.5 text-[11px] font-bold mb-1.5 text-amber-300">
                      <Wrench className="w-3.5 h-3.5" />
                      {activeTimelineTooltip.point.name}
                    </div>
                    <div className="text-[11px] font-medium text-white">{activeTimelineTooltip.dateStr}</div>
                    <div className="text-[10px] text-amber-200/70 mb-2">HST {activeTimelineTooltip.point.hst} · Rencana Perawatan</div>
                    <div className="text-[10px] text-white/80 leading-relaxed border-t border-amber-500/20 pt-2">
                      {activeTimelineTooltip.point.note || "Jadwal tindakan perawatan yang direncanakan."}
                    </div>
                  </>
                )}

                {activeTimelineTooltip.kind === "real" && (
                  <>
                    <div className="flex items-center gap-1.5 text-[11px] font-bold mb-1.5 text-emerald-400">
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 border border-white" />
                      Aktual (REAL)
                    </div>
                    <div className="text-[12px] font-bold text-white">{activeTimelineTooltip.dateStr}</div>
                    <div className="text-[10px] text-emerald-200/70 mb-2">HST {hst}</div>
                    <div className="text-[10.5px] text-emerald-100/90 leading-relaxed border-t border-emerald-500/30 pt-2.5">
                      Sedang dalam fase <span className="font-bold text-white">{currentPhase?.name || "Aktif"}</span> {currentPhase ? `(${currentPhase.startHst} – ${currentPhase.endHst})` : ""}
                    </div>
                  </>
                )}
              </div>,
              document.body
            )}
        </div>
      )}

      {/* ── STATE 3: HARVESTED ── */}
      {cycle.status === "HARVESTED" && (
        <div className="rounded-2xl border border-white/10 bg-[#0b2027]/5 p-5 backdrop-blur-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-400/100/20 text-amber-300 ring-1 ring-amber-400/25">
                <Wheat className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-white/60">{gh.code}</span>
                  <span className="rounded-full bg-amber-400/20 px-2.5 py-0.5 text-[11px] font-bold text-amber-300">
                    🌾 Siklus Selesai
                  </span>
                </div>
                <h3 className="text-base font-bold text-white">Panen Terakhir Selesai</h3>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                id="btn-lihat-riwayat"
                type="button"
                onClick={() => setHistoryOpen(true)}
                className="flex items-center gap-1.5 rounded-xl border border-white/20 bg-[#0b2027]/10 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#0b2027]/20"
              >
                <History className="h-3.5 w-3.5" /> Lihat Riwayat
              </button>
              <Button
                id="btn-mulai-siklus-baru"
                size="sm"
                onClick={() => setStartNormalOpen(true)}
                className="bg-emerald-400/100 text-white hover:bg-emerald-600 active:scale-[0.98]"
              >
                <Plus className="mr-1.5 h-3.5 w-3.5" /> + Mulai Siklus Baru
              </Button>
            </div>
          </div>

          {cycle.lastHarvestSummary && (
            <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-900/30 p-2.5">
                <div className="text-[10px] text-emerald-300/70">Tanggal Tanam</div>
                <div className="mt-0.5 font-bold text-white">{formatIndoDate(cycle.lastHarvestSummary.tanggalTanam)}</div>
              </div>
              <div className="rounded-xl border border-violet-500/25 bg-violet-900/30 p-2.5">
                <div className="text-[10px] text-violet-300/70">Tanggal Polinasi</div>
                <div className="mt-0.5 font-bold text-white">{formatIndoDate(cycle.lastHarvestSummary.tanggalPolinasi)}</div>
              </div>
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-900/30 p-2.5">
                <div className="text-[10px] text-emerald-300/70">Total HST Panen</div>
                <div className="mt-0.5 font-bold text-emerald-300">{cycle.lastHarvestSummary.hstAtHarvest} hari</div>
              </div>
              <div className="rounded-xl border border-amber-500/25 bg-amber-900/30 p-2.5">
                <div className="text-[10px] text-amber-300/70">
                  Panen: {formatIndoDate(cycle.lastHarvestSummary.harvestDate)}
                </div>
                <div className="mt-0.5 font-bold text-amber-300">
                  {cycle.lastHarvestSummary.yieldKg ? `${cycle.lastHarvestSummary.yieldKg} kg` : "Tercatat"}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {display !== "timeline" &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="fixed inset-0 z-[2147483647] pointer-events-none">
            <div className="pointer-events-auto">
              <CropCycleModals
                gh={gh}
                startNormalOpen={startNormalOpen}
                onCloseStartNormal={() => setStartNormalOpen(false)}
                startOngoingOpen={startOngoingOpen}
                onCloseStartOngoing={() => setStartOngoingOpen(false)}
                polinasiOpen={polinasiOpen}
                onClosePolinasi={() => setPolinasiOpen(false)}
                manageOpen={manageOpen}
                onCloseManage={() => setManageOpen(false)}
                harvestOpen={harvestOpen}
                onCloseHarvest={() => setHarvestOpen(false)}
                historyOpen={historyOpen}
                onCloseHistory={() => setHistoryOpen(false)}
                onStartCycle={handleStartCycle}
                onStartOngoingCycle={handleStartOngoingCycle}
                onRecordPolinasi={handleRecordPolinasi}
                onUpdateTanggalTanam={handleUpdateTanggalTanam}
                onUpdateTanggalPolinasi={handleUpdateTanggalPolinasi}
                onUpdateMetadata={handleUpdateMetadata}
                onDeleteTanggalPolinasi={handleDeleteTanggalPolinasi}
                onResetCycle={handleResetCycle}
                onHarvest={handleHarvest}
              />
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Agritech Environmental Analytics: Matrix Grid & Microclimate Live Card     */
/* -------------------------------------------------------------------------- */

interface EnvironmentalMatrixGridProps {
  metrics: (EnvironmentMetric & { ranges: Record<RangeId, SeriesPoint[]>; source?: string; stale?: boolean })[];
  range: RangeId;
  telemetrySnapshot?: TelemetrySnapshot | null;
  selectedDate: string;
  complexId: string;
  ghId: string;
  telemetryRetries?: any;
  smoothingMode?: "live" | "avg";
  windowHours?: 3 | 6 | 12 | 24;
  showTargetBand?: boolean;
  showEnvelope?: boolean;
  showActuatorStrip?: boolean;
  layoutMode?: "3col" | "2col" | "1col";
  sharedZoomRange?: [number, number] | null;
  onZoomRangeChange?: (next: [number, number] | null) => void;
  onDrillDownDate?: (isoDate: string) => void;
  events?: Array<{
    time: string;
    title: string;
    type: "fertigation" | "schedule" | "alert" | "system";
    status?: string;
    details?: string;
    waterL?: number;
    recipeName?: string;
  }>;
  activeOnly?: boolean;
  onFocusMetric?: (metricId: (typeof METRIC_TABS)[number]["id"]) => void;
  onInteractionChange?: (active: boolean) => void;
  isBackfilling?: boolean;
}

export function EnvironmentalMatrixGrid({
  metrics,
  range,
  telemetrySnapshot,
  selectedDate,
  complexId,
  ghId,
  telemetryRetries,
  smoothingMode = "live",
  windowHours = 24,
  showTargetBand = true,
  showEnvelope = false,
  showActuatorStrip = true,
  layoutMode = "3col",
  sharedZoomRange = null,
  onZoomRangeChange,
  onDrillDownDate,
  events,
  activeOnly = false,
  onFocusMetric,
  onInteractionChange,
  isBackfilling,
}: EnvironmentalMatrixGridProps) {
  const [sharedHoverSlot, setSharedHoverSlot] = useState<number | null>(null);
  const hoverTimeoutRef = useRef<number | null>(null);
  const scrubberRef = useRef<HTMLDivElement>(null);
  const [scrubberDrag, setScrubberDrag] = useState<{ startX: number; initRange: [number, number] } | null>(null);

  const handleHoverSlotChange = useCallback((slot: number | null) => {
    if (hoverTimeoutRef.current !== null) {
      cancelAnimationFrame(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    if (slot === null) {
      hoverTimeoutRef.current = requestAnimationFrame(() => {
        setSharedHoverSlot(null);
        hoverTimeoutRef.current = null;
      });
    } else {
      setSharedHoverSlot(slot);
    }
  }, []);

  const prepared = useMemo(() => {
    return metrics.map((item) => {
      const rawRange = (item as unknown as { ranges: Record<RangeId, SeriesPoint[]> }).ranges[range] ?? [];
      const sliced = range === "24H" ? sliceRecentHoursWindow(rawRange, windowHours) : rawRange;
      const smoothWin = range === "24H" ? 12 : 3;
      const pts = smoothingMode === "avg" ? smoothSeriesPoints(sliced, smoothWin) : sliced;
      const itemCurrent =
        item.id === "vpd"
          ? item.current ?? null
          : ((telemetrySnapshot ? currentForMetric(telemetrySnapshot.samples ?? [], item.id, telemetrySnapshot) : null) ?? item.current ?? null);
      const visPts = sharedZoomRange
        ? pts.slice(Math.max(0, sharedZoomRange[0]), Math.min(pts.length, sharedZoomRange[1] + 1))
        : pts;
      const extremes = findSeriesExtremes(visPts);
      const tir = computeTimeInRange(visPts, item.id, range === "24H" ? 5 : range === "7D" ? 60 : 480);
      const fullExtremes = findSeriesExtremes(pts);
      const hasData = itemCurrent !== null || fullExtremes.validCount > 0;
      return { item, pts, itemCurrent, extremes, tir, hasData };
    });
  }, [metrics, range, windowHours, smoothingMode, telemetrySnapshot, sharedZoomRange]);

  const visibleCards = useMemo(() => {
    if (!activeOnly) return prepared;
    const filtered = prepared.filter((p) => p.hasData);
    return filtered.length > 0 ? filtered : prepared.slice(0, 3);
  }, [prepared, activeOnly]);

  const refPoints = visibleCards[0]?.pts ?? [];
  const totalSlots = refPoints.length;
  const zStart = sharedZoomRange ? Math.max(0, Math.min(totalSlots - 1, sharedZoomRange[0])) : 0;
  const zEnd = sharedZoomRange ? Math.max(zStart + 1, Math.min(totalSlots - 1, sharedZoomRange[1])) : Math.max(0, totalSlots - 1);
  const isZoomed = Boolean(sharedZoomRange && totalSlots > 1 && (zStart > 0 || zEnd < totalSlots - 1));

  const zoomByFactor = (factor: number) => {
    if (!onZoomRangeChange || totalSlots < 8) return;
    const span = Math.max(1, zEnd - zStart);
    const center = Math.round((zStart + zEnd) / 2);
    const newSpan = Math.round(span * factor);
    if (newSpan >= totalSlots - 1) {
      onZoomRangeChange(null);
      return;
    }
    const clamped = Math.max(6, Math.min(totalSlots - 1, newSpan));
    let nextS = Math.max(0, center - Math.floor(clamped / 2));
    let nextE = nextS + clamped;
    if (nextE > totalSlots - 1) {
      nextE = totalSlots - 1;
      nextS = Math.max(0, nextE - clamped);
    }
    onZoomRangeChange([nextS, nextE]);
  };

  const panByFraction = (frac: number) => {
    if (!onZoomRangeChange || !isZoomed) return;
    const span = zEnd - zStart;
    const delta = Math.round(span * frac);
    let nextS = zStart + delta;
    let nextE = nextS + span;
    if (nextS < 0) {
      nextS = 0;
      nextE = span;
    }
    if (nextE > totalSlots - 1) {
      nextE = totalSlots - 1;
      nextS = Math.max(0, nextE - span);
    }
    onZoomRangeChange([nextS, nextE]);
  };

  useEffect(() => {
    if (!scrubberDrag || !onZoomRangeChange || totalSlots < 2) return;
    const onMove = (e: PointerEvent) => {
      const rect = scrubberRef.current?.getBoundingClientRect();
      if (!rect || !rect.width) return;
      const dxSlots = Math.round(((e.clientX - scrubberDrag.startX) / rect.width) * (totalSlots - 1));
      const span = scrubberDrag.initRange[1] - scrubberDrag.initRange[0];
      let nextS = scrubberDrag.initRange[0] + dxSlots;
      let nextE = nextS + span;
      if (nextS < 0) {
        nextS = 0;
        nextE = span;
      }
      if (nextE > totalSlots - 1) {
        nextE = totalSlots - 1;
        nextS = Math.max(0, nextE - span);
      }
      onZoomRangeChange([nextS, nextE]);
    };
    const onUp = () => setScrubberDrag(null);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [scrubberDrag, onZoomRangeChange, totalSlots]);

  const hoveredTimeLabel = useMemo(() => {
    if (sharedHoverSlot === null) return null;
    for (const c of visibleCards) {
      const pt = c.pts[sharedHoverSlot];
      if (pt?.label) return pt.date ? `${pt.label} · ${pt.date}` : pt.label;
    }
    return null;
  }, [sharedHoverSlot, visibleCards]);

  const gridColsClass =
    layoutMode === "1col"
      ? "grid-cols-1"
      : layoutMode === "2col"
      ? "grid-cols-1 md:grid-cols-2"
      : `grid-cols-1 md:grid-cols-2 ${visibleCards.length <= 2 ? "xl:grid-cols-2" : "xl:grid-cols-3"}`;

  const chartHeightPx = layoutMode === "1col" ? 210 : layoutMode === "2col" ? 185 : 160;

  return (
    <div className="mt-3">
      {/* Master Synchronized Timeline Scrubber & Zoom Bar (Works for 24H, 7D & 30D!) */}
      {totalSlots >= 8 && onZoomRangeChange && (
        <div className="mb-2.5 flex flex-col gap-2 rounded-xl border border-white/10 bg-[#04121b]/95 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
            <div className="flex items-center gap-1.5 font-mono">
              <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-bold ${isZoomed ? "bg-amber-500/20 text-amber-300" : "bg-emerald-500/15 text-emerald-300"}`}>
                {isZoomed ? "ZOOMED" : `FULL ${range}`}
              </span>
              <span className="text-slate-200 font-semibold">
                {refPoints[zStart]?.label || "00:00"} — {refPoints[zEnd]?.label || "23:59"}
              </span>
              <span className="hidden sm:inline text-slate-500">
                · Ctrl+Scroll Zoom · Shift+Scroll Pan · Drag Brush · Dbl-Click Reset{range !== "24H" ? " · Klik Hari → 24H" : ""}
              </span>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => zoomByFactor(0.65)}
                title="Zoom In (atau Ctrl + Scroll Atas)"
                className="grid h-6 w-6 cursor-pointer place-items-center rounded-md border border-white/10 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
              >
                <ZoomIn className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => zoomByFactor(1.5)}
                disabled={!isZoomed}
                title="Zoom Out (atau Ctrl + Scroll Bawah)"
                className={`grid h-6 w-6 place-items-center rounded-md border border-white/10 ${isZoomed ? "cursor-pointer bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white" : "cursor-not-allowed bg-white/[0.02] text-slate-600"}`}
              >
                <ZoomOut className="h-3 w-3" />
              </button>
              {isZoomed && (
                <>
                  <button
                    type="button"
                    onClick={() => panByFraction(-0.35)}
                    title="Geser Lebih Awal"
                    className="grid h-6 w-6 cursor-pointer place-items-center rounded-md border border-white/10 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
                  >
                    <ChevronLeft className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => panByFraction(0.35)}
                    title="Geser Lebih Akhir"
                    className="grid h-6 w-6 cursor-pointer place-items-center rounded-md border border-white/10 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
                  >
                    <ChevronRight className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onZoomRangeChange(null)}
                    className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-amber-400/35 bg-amber-500/15 px-2 font-mono text-[10px] font-bold text-amber-300 hover:bg-amber-500/25"
                  >
                    <RotateCcw className="h-2.5 w-2.5" /> Reset 100%
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Interactive Scrubber Track */}
          <div
            ref={scrubberRef}
            onClick={(e) => {
              if (!isZoomed || scrubberDrag) return;
              const rect = scrubberRef.current?.getBoundingClientRect();
              if (!rect || !rect.width) return;
              const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
              const targetCenter = Math.round(ratio * (totalSlots - 1));
              const span = zEnd - zStart;
              let nextS = Math.max(0, targetCenter - Math.floor(span / 2));
              let nextE = nextS + span;
              if (nextE > totalSlots - 1) {
                nextE = totalSlots - 1;
                nextS = Math.max(0, nextE - span);
              }
              onZoomRangeChange([nextS, nextE]);
            }}
            className="relative h-2.5 w-full cursor-pointer overflow-hidden rounded-full bg-slate-800/90"
            title="Seret jendela hijau untuk menggeser semua grafik Matrix serentak"
          >
            <div
              onPointerDown={(e) => {
                if (!isZoomed) return;
                e.stopPropagation();
                setScrubberDrag({ startX: e.clientX, initRange: [zStart, zEnd] });
              }}
              className={`absolute top-0 bottom-0 rounded-full transition-colors ${
                isZoomed
                  ? "cursor-grab bg-gradient-to-r from-emerald-400 to-teal-300 shadow-[0_0_10px_rgba(52,211,153,0.45)] active:cursor-grabbing"
                  : "bg-emerald-500/35"
              }`}
              style={{
                left: `${(zStart / Math.max(1, totalSlots - 1)) * 100}%`,
                width: `${Math.max(4, ((zEnd - zStart) / Math.max(1, totalSlots - 1)) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Synchronized Crosshair Readout Bar */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#041017]/90 px-3 py-2 font-mono text-[10px]">
        {sharedHoverSlot !== null ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/20 px-2 py-0.5 font-bold text-emerald-300">
              <Clock className="h-3 w-3" />
              {hoveredTimeLabel ?? `Slot #${sharedHoverSlot}`}
            </span>
            {visibleCards.map(({ item, pts }) => {
              const pt = pts[sharedHoverSlot];
              const v = pt?.value ?? null;
              return (
                <span key={`xhair-${item.id}`} className="inline-flex items-center gap-1 text-slate-300">
                  <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: item.color }} />
                  <span className="text-slate-400">{item.label.split(" ")[0]}:</span>
                  <strong className="text-white">{formatMetricValue(v, item.id)}{v !== null ? item.unit : ""}</strong>
                  {typeof pt?.min === "number" && typeof pt?.max === "number" && (
                    <span className="text-[9px] text-slate-500">({formatMetricValue(pt.min, item.id)}–{formatMetricValue(pt.max, item.id)})</span>
                  )}
                </span>
              );
            })}
          </div>
        ) : (
          <span className="text-slate-400">
            ● Synced Crosshair &amp; Zoom aktif — semua kartu Matrix terikat serentak. Arahkan kursor untuk membaca semua sensor, atau gunakan <strong className="text-slate-200">Ctrl+Scroll</strong> untuk zoom presisi.
          </span>
        )}
        <span className="text-[9px] text-slate-500">
          {visibleCards.length}/{prepared.length} grafik · {range === "24H" && windowHours < 24 ? `Last ${windowHours}H` : range}
        </span>
      </div>

      <div className={`grid gap-4 ${gridColsClass}`}>
      {visibleCards.map(({ item, pts: itemPoints, itemCurrent, extremes, tir }) => {
        const displayVal = formatMetricValue(itemCurrent, item.id);
        const evalSt = evaluateMetricStatus(itemCurrent, item.id, item.unit);
        const Icon =
          item.id === "temperature" || item.id === "waterTemperature"
            ? Thermometer
            : item.id === "humidity"
            ? Droplets
            : item.id === "vpd"
            ? Leaf
            : item.id === "light"
            ? Sun
            : item.id === "tank"
            ? Waves
            : Wind;

        const sensorName = sensorForMetric(item.id);
        const targetBand = showTargetBand ? getTargetBand(item.id) : undefined;
        const statusDotClass =
          evalSt.state === "optimal"
            ? "bg-emerald-400"
            : evalSt.state === "high"
            ? "bg-rose-400"
            : evalSt.state === "low"
            ? "bg-sky-400"
            : evalSt.state === "offline"
            ? "bg-slate-600"
            : "bg-emerald-400/70";
        const firstLbl = itemPoints[zStart]?.label || itemPoints[0]?.label || "00:00";
        const midLbl = itemPoints[Math.floor((zStart + zEnd) / 2)]?.label || "12:00";
        const lastLbl = itemPoints[zEnd]?.label || itemPoints[itemPoints.length - 1]?.label || "23:59";

        return (
          <div
            key={`matrix-${item.id}`}
            className="group/card relative rounded-2xl border border-white/10 bg-slate-900/60 p-1.5 shadow-2xl backdrop-blur-md transition-all duration-300 hover:border-emerald-400/30 hover:shadow-[0_0_20px_rgba(16,185,129,0.08)]"
          >
            {/* Specular Top Hairline Reflection */}
            <div className="absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-white/15 to-transparent" />

            {/* Inner Core Enclosure */}
            <div className="flex flex-col justify-between rounded-xl border border-white/5 bg-[#05131b]/95 p-3.5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.06)]">
              {/* Card Header: Icon, Label, Current Reading & Focus Action */}
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ring-1 shadow-sm ${
                      item.id === "temperature"
                        ? "bg-red-500/15 text-red-300 ring-red-400/20"
                        : item.id === "waterTemperature"
                        ? "bg-cyan-500/15 text-cyan-300 ring-cyan-400/20"
                        : item.id === "humidity"
                        ? "bg-blue-500/15 text-blue-300 ring-blue-400/20"
                        : item.id === "vpd"
                        ? "bg-violet-500/15 text-violet-300 ring-violet-400/20"
                        : item.id === "light"
                        ? "bg-amber-500/15 text-amber-300 ring-amber-400/20"
                        : item.id === "tank"
                        ? "bg-indigo-500/15 text-indigo-300 ring-indigo-400/20"
                        : "bg-emerald-500/15 text-emerald-300 ring-emerald-400/20"
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-white tracking-tight">
                      <span className="truncate">{item.label}</span>
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusDotClass}`} title={evalSt.label} />
                      {tir.optimalPct !== null && (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-emerald-300">
                          {tir.optimalPct}% ok
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-400 font-mono truncate">
                      {sensorName} · {evalSt.shortLabel}{isZoomed ? " (Zoom)" : ""}
                    </div>
                  </div>
                </div>

                <div className="flex items-start gap-2 shrink-0">
                  <div className="text-right">
                    <div className="text-lg font-black text-white tracking-tight font-mono leading-none">
                      {displayVal} <span className="text-xs font-medium text-slate-400 font-sans">{item.unit}</span>
                    </div>
                    <div className="mt-1 text-[9px] text-slate-400 font-mono">
                      {extremes.maxVal !== null && extremes.minVal !== null
                        ? `↑${formatMetricValue(extremes.maxVal, item.id)}${extremes.maxTime ? ` @${extremes.maxTime}` : ""} · ↓${formatMetricValue(extremes.minVal, item.id)}`
                        : "Standby"}
                    </div>
                  </div>
                  {onFocusMetric && (
                    <button
                      type="button"
                      onClick={() => onFocusMetric(item.id as (typeof METRIC_TABS)[number]["id"])}
                      title={`Buka ${item.label} di Single Focus`}
                      className="grid h-7 w-7 cursor-pointer place-items-center rounded-lg border border-white/10 bg-white/[0.04] text-slate-400 transition hover:border-emerald-400/40 hover:bg-emerald-500/15 hover:text-emerald-300"
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Synchronized Environmental Area Chart */}
              <div className="mt-2.5" style={{ height: chartHeightPx }}>
                <AreaChart
                  points={itemPoints}
                  color={item.color}
                  height={chartHeightPx}
                  unit={item.unit}
                  metricId={item.id}
                  metricLabel={item.label}
                  sensorName={sensorName}
                  targetBand={targetBand}
                  showEnvelope={showEnvelope}
                  showActuatorStrip={showActuatorStrip}
                  events={events}
                  sharedHoverSlot={sharedHoverSlot}
                  onHoverSlotChange={handleHoverSlotChange}
                  sharedZoomRange={sharedZoomRange}
                  onZoomRangeChange={onZoomRangeChange}
                  hideInternalZoomBar={true}
                  onSlotClick={
                    range !== "24H" && onDrillDownDate
                      ? (_slot, pt) => {
                          if (pt?.isoDate) onDrillDownDate(pt.isoDate);
                        }
                      : undefined
                  }
                  selectedDate={selectedDate}
                  enableTooltip={true}
                  enableZoom={true}
                  onInteractionChange={onInteractionChange}
                  isBackfilling={isBackfilling}
                />
              </div>

              {/* Card Footer: Dynamic Zoomed Timeline Range */}
              <div className="mt-1 flex items-center justify-between border-t border-white/5 pt-1.5 text-[9px] text-slate-500 font-mono">
                <span>{firstLbl}</span>
                <span>{midLbl}</span>
                <span>{lastLbl}</span>
              </div>
            </div>
          </div>
        );
      })}
      </div>
    </div>
  );
}

interface MicroclimateVpdLiveCardProps {
  tempAirC: number | null;
  humidityPct: number | null;
  waterTempC?: number | null;
  source?: string;
  stale?: boolean;
}

export function MicroclimateVpdLiveCard({
  tempAirC,
  humidityPct,
  waterTempC,
  source = "UNAVAILABLE",
  stale = true,
}: MicroclimateVpdLiveCardProps) {
  const vpd = useMemo(() => calculateVpd(tempAirC, humidityPct, -2.0), [tempAirC, humidityPct]);
  const dewPoint = useMemo(() => calculateDewPoint(tempAirC, humidityPct), [tempAirC, humidityPct]);

  // Transpirational health assessment based on growth zone
  const transpirationalHealth = useMemo(() => {
    if (!vpd) return null;
    switch (vpd.zone) {
      case "danger_low":
        return {
          title: "Condensation Risk",
          subtitle: "Transpiration suppressed. Mold & guttation hazard.",
          tone: "text-sky-300",
          badgeBg: "bg-sky-500/20 text-sky-300 ring-sky-400/30",
        };
      case "propagation":
        return {
          title: "Gentle Transpiration",
          subtitle: "Minimal canopy stress. Optimal for clones/seedlings.",
          tone: "text-emerald-300",
          badgeBg: "bg-emerald-500/20 text-emerald-300 ring-emerald-400/30",
        };
      case "vegetative":
        return {
          title: "Optimal Stomatal Pull",
          subtitle: "Balanced sap flow, robust biomass accumulation.",
          tone: "text-emerald-400",
          badgeBg: "bg-emerald-500/25 text-emerald-300 ring-emerald-400/40",
        };
      case "flowering":
        return {
          title: "High Generative Transpiration",
          subtitle: "Strong transpirational pull for calcium & yield.",
          tone: "text-amber-300",
          badgeBg: "bg-amber-500/20 text-amber-300 ring-amber-400/30",
        };
      case "danger_high":
        return {
          title: "Desiccation Stress",
          subtitle: "Severe water deficit. Stomata closing to prevent wilt.",
          tone: "text-rose-400",
          badgeBg: "bg-rose-500/20 text-rose-300 ring-rose-400/30",
        };
    }
  }, [vpd]);

  // 0.0 to 2.0 kPa visual position calculation
  const gaugePercent =
    vpd?.vpdLeafKpa !== null && vpd?.vpdLeafKpa !== undefined
      ? Math.max(0, Math.min(100, (vpd.vpdLeafKpa / 2.0) * 100))
      : null;

  return (
    <div className="mt-4 rounded-2xl border border-white/10 bg-slate-900/60 p-1.5 shadow-2xl backdrop-blur-md">
      {/* Specular Top Hairline Reflection */}
      <div className="absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-white/15 to-transparent" />

      <div className="rounded-xl border border-white/5 bg-[#061822]/95 p-3.5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]">
        {/* Header: Title and Microclimate Zone Badge */}
        <div className="flex items-center justify-between border-b border-white/5 pb-2.5">
          <div className="flex items-center gap-2">
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-400/20">
              <Leaf className="h-4 w-4" />
            </span>
            <div>
              <div className="text-xs font-bold text-white tracking-tight">Microclimate / Leaf VPD</div>
              <div className="text-[9px] text-slate-400 font-mono">Estimated from GY-SHT31 air temp + RH • leaf temp assumed air −2.0°C (no leaf sensor)</div>
            </div>
          </div>

          {vpd && (
            <span
              className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ring-1 shadow-sm ${
                transpirationalHealth?.badgeBg || "bg-emerald-500/20 text-emerald-400 ring-emerald-400/30"
              }`}
            >
              ● {vpd.zoneLabel}
            </span>
          )}
        </div>

        {/* Main Numeric Readouts */}
        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="rounded-lg bg-white/[0.03] p-2.5 border border-white/5">
            <div className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Leaf VPD</div>
            <div className="mt-0.5 flex items-baseline gap-1">
              <span className="text-2xl font-black text-white font-mono">
                {vpd?.vpdLeafKpa !== null && vpd?.vpdLeafKpa !== undefined ? vpd.vpdLeafKpa.toFixed(2) : "–"}
              </span>
              <span className="text-[11px] font-medium text-slate-400">kPa</span>
            </div>
          </div>

          <div className="rounded-lg bg-white/[0.03] p-2.5 border border-white/5">
            <div className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Air VPD / Dew Pt</div>
            <div className="mt-0.5 flex items-baseline gap-1">
              <span className="text-2xl font-black text-slate-200 font-mono">
                {vpd?.vpdAirKpa !== null && vpd?.vpdAirKpa !== undefined ? vpd.vpdAirKpa.toFixed(2) : "–"}
              </span>
              <span className="text-[11px] font-medium text-slate-400">kPa</span>
            </div>
            <div className="text-[9px] text-slate-400 mt-0.5 font-mono">
              Dew: {dewPoint !== null ? `${dewPoint.toFixed(1)}°C` : "–"}
            </div>
          </div>
        </div>

        {/* Agronomic 5-Zone Visual Range Gauge */}
        <div className="mt-3">
          <div className="flex items-center justify-between text-[9px] font-medium text-slate-400 mb-1 font-mono">
            <span>0.0 kPa</span>
            <span className="text-emerald-400 font-bold" title="Generic reference band — verify for your crop and growth stage">Ref. target: 0.8 – 1.2</span>
            <span>2.0+ kPa</span>
          </div>
          <div className="relative h-2 w-full overflow-hidden rounded-full bg-slate-800">
            {/* Multi-Zone Colored Track */}
            <div className="flex h-full w-full">
              <div className="w-[20%] bg-sky-500/70" title="Danger Low (0.0 - 0.4)" />
              <div className="w-[20%] bg-emerald-400/70" title="Propagation (0.4 - 0.8)" />
              <div className="w-[20%] bg-green-500" title="Vegetative (0.8 - 1.2)" />
              <div className="w-[20%] bg-amber-500/80" title="Flowering (1.2 - 1.6)" />
              <div className="w-[20%] bg-rose-500/80" title="Danger High (> 1.6)" />
            </div>
            {/* Needle Indicator */}
            {gaugePercent !== null && (
              <span
                className="absolute top-1/2 h-3.5 w-1.5 -translate-y-1/2 rounded-full border border-white bg-white shadow-[0_0_8px_rgba(255,255,255,0.9)] transition-all duration-300"
                style={{ left: `calc(${gaugePercent}% - 3px)` }}
              />
            )}
          </div>
        </div>

        {/* Transpirational Status & Guidance */}
        {transpirationalHealth && (
          <div className="mt-3 rounded-lg border border-white/5 bg-white/[0.02] p-2 text-[10px]">
            <div className={`font-bold ${transpirationalHealth.tone}`}>
              {transpirationalHealth.title}
            </div>
            <div className="mt-0.5 text-slate-300 leading-relaxed">
              {vpd?.recommendation || transpirationalHealth.subtitle}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function GreenhousePage() {
  return (
    <Suspense fallback={null}>
      <GreenhouseContent />
    </Suspense>
  );
}

function GreenhouseContent() {
  useDbVersion();
  const [params] = useSearchParams();
  const router = useNavigate();
  const { ghId: routeGhId } = useParams<{ ghId: string }>();
  const toast = useToast();

  const [estopOpen, setEstopOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [deleteGhOpen, setDeleteGhOpen] = useState(false);
  const [deletingGh, setDeletingGh] = useState(false);

  const ghId = params.get("gh") ?? routeGhId;
  const gh = ghId ? greenhouseService.get(ghId) : undefined;
  const complexes = complexService.list();
  const queryComplexId = params.get("complex");
  const complex = (queryComplexId ? complexes.find((c) => c.id === queryComplexId) : undefined)
    ?? (gh?.complexId ? complexes.find((c) => c.id === gh.complexId) : undefined)
    ?? (complexes.length > 0 ? complexes[0] : undefined);

  const ghs = complex ? greenhouseService.byComplex(complex.id) : [];
  const idx = Math.max(0, ghs.findIndex((g) => g.id === gh?.id));
  const prevGh = ghs.length > 0 ? ghs[(idx - 1 + ghs.length) % ghs.length] : gh;
  const nextGh = ghs.length > 0 ? ghs[(idx + 1) % ghs.length] : gh;
  const go = (id: string) => router(complex ? `/greenhouse/${id}?complex=${complex.id}` : `/greenhouse/${id}`, { replace: true });

  const [range, setRange] = useState<RangeId>("24H");
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [metric, setMetric] = useState<(typeof METRIC_TABS)[number]["id"]>("temperature");
  const [chartViewMode, setChartViewMode] = useState<"matrix" | "single">("matrix");
  const [chartSmoothingMode, setChartSmoothingMode] = useState<"live" | "avg">("live");
  const [windowHours, setWindowHours] = useState<3 | 6 | 12 | 24>(24);
  const [matrixActiveOnly, setMatrixActiveOnly] = useState<boolean>(true);
  const [matrixLayout, setMatrixLayout] = useState<"3col" | "2col" | "1col">("3col");
  const [sharedZoomRange, setSharedZoomRange] = useState<[number, number] | null>(null);
  const [showActuatorStrip, setShowActuatorStrip] = useState<boolean>(true);
  const [showChartEvents, setShowChartEvents] = useState<boolean>(true);
  const [compareYesterday, setCompareYesterday] = useState<boolean>(false);
  const [yesterdayHistory, setYesterdayHistory] = useState<TelemetryHistoryResponse | null>(null);
  const [yesterdayLoading, setYesterdayLoading] = useState<boolean>(false);
  const [metricCarouselLocked, setMetricCarouselLocked] = useState(true);

  useEffect(() => {
    setSharedZoomRange(null);
  }, [range, windowHours, selectedDate]);
  const [selectedOverlays, setSelectedOverlays] = useState<string[]>([]);
  const [showTargetBand, setShowTargetBand] = useState<boolean>(true);
  const [showConfidenceEnvelope, setShowConfidenceEnvelope] = useState<boolean>(false);
  const [obsOpen, setObsOpen] = useState(false);
  const [obsDeleteTarget, setObsDeleteTarget] = useState<{ observationId: string; plantId: string } | null>(null);
  const [obsDeleting, setObsDeleting] = useState(false);
  const [telemetrySnapshot, setTelemetrySnapshot] = useState<TelemetrySnapshot | null>(() =>
    complex?.id && gh?.id ? (telemetryService.getCachedCurrent(complex.id, gh.id) ?? null) : null
  );
  const [telemetryHistory, setTelemetryHistory] = useState<TelemetryHistoryResponse | null>(() =>
    complex?.id && gh?.id ? (telemetryService.getCachedHistory(complex.id, gh.id, "24H") ?? null) : null
  );

  const todayLocalYmd = formatLocalYmd(new Date());
  const isArchiveDate = Boolean(selectedDate && selectedDate < todayLocalYmd);
  const activeViewRef = useRef<{ range: RangeId; selectedDate: string }>({ range, selectedDate });
  activeViewRef.current = { range, selectedDate };
  const historyReqSeqRef = useRef(0);

  const handleRangeChange = async (newRange: RangeId) => {
    const reqSeq = ++historyReqSeqRef.current;
    setRange(newRange);
    setSelectedDate("");
    setSharedZoomRange(null);
    if (!complex?.id || !gh?.id) return;
    const cached = telemetryService.getCachedHistory(complex.id, gh.id, newRange, "");
    setTelemetryHistory(cached ?? null);
    try {
      const history = await telemetryService.syncHistory(complex.id, gh.id, {
        range: newRange,
        limit: 200,
        force: true,
      });
      if (reqSeq === historyReqSeqRef.current) {
        setTelemetryHistory(history);
      }
    } catch {
      // Keep cached state if available
    }
  };

  const handleDateChange = async (dateStr: string) => {
    const effectiveDate = dateStr && dateStr !== formatLocalYmd(new Date()) ? dateStr : "";
    const cleanDate = effectiveDate ? effectiveDate.replace(/[^0-9]/g, "") : "";
    const reqSeq = ++historyReqSeqRef.current;
    setSelectedDate(effectiveDate);
    setRange("24H");
    setSharedZoomRange(null);
    if (!complex?.id || !gh?.id) return;
    const cached = telemetryService.getCachedHistory(complex.id, gh.id, "24H", cleanDate);
    setTelemetryHistory(cached ?? null);
    try {
      const history = await telemetryService.syncHistory(complex.id, gh.id, {
        range: "24H",
        date: cleanDate || undefined,
        limit: 200,
        force: true,
      });
      if (reqSeq === historyReqSeqRef.current) {
        setTelemetryHistory(history);
      }
    } catch {
      // Keep cached state if available
    }
  };

  useEffect(() => {
    if (!complex?.id || !gh?.id) return;
    const reqSeq = ++historyReqSeqRef.current;
    const cachedCurrent = telemetryService.getCachedCurrent(complex.id, gh.id);
    const cachedHistory = telemetryService.getCachedHistory(complex.id, gh.id, range, selectedDate);
    if (cachedCurrent) setTelemetrySnapshot(cachedCurrent);
    if (cachedHistory) setTelemetryHistory(cachedHistory);

    // Stale-While-Revalidate: cached data is immediately shown above; background refresh updates it

    let cancelled = false;
    const refreshTelemetry = async () => {
      try {
        const [currentRes, historyRes] = await Promise.allSettled([
          telemetryService.syncCurrent(complex.id, gh.id, true),
          telemetryService.syncHistory(complex.id, gh.id, {
            range,
            date: selectedDate ? selectedDate.replace(/[^0-9]/g, "") : undefined,
            limit: 200,
            force: true,
          }),
        ]);
        if (!cancelled) {
          if (currentRes.status === "fulfilled" && currentRes.value) {
            setTelemetrySnapshot(currentRes.value);
          }
          if (historyRes.status === "fulfilled" && historyRes.value && reqSeq === historyReqSeqRef.current) {
            setTelemetryHistory(historyRes.value);
          }
        }
      } catch {
        // Keep cached state if available
      }
    };
    void refreshTelemetry();
    return () => {
      cancelled = true;
    };
  }, [complex?.id, gh?.id]);

  // Active context registration for automatic historical backfill
  useEffect(() => {
    if (!complex?.id || !gh?.id) return;
    if (range === "24H" && !selectedDate) {
      telemetryStreamManager.setActiveContext(complex.id, gh.id, "24H");
    }
  }, [complex?.id, gh?.id, range, selectedDate]);

  // Tab visibility change: backfill missing buckets ONLY when viewing live Today 24H
  useEffect(() => {
    const handleVisibility = () => {
      if (
        document.visibilityState === "visible" &&
        complex?.id &&
        gh?.id &&
        activeViewRef.current.range === "24H" &&
        !activeViewRef.current.selectedDate
      ) {
        void telemetryStreamManager.triggerHistoricalBackfill(complex.id, gh.id, "24H", true);
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [complex?.id, gh?.id]);

  // 5-minute bucket slot tracker: ensures the 24-hour chart only refreshes when the 5-minute bucket changes
  // or when date changes, without recalculating or rebuilding the 288-point chart on every 1s realtime tick.
  const [bucketSlotKey, setBucketSlotKey] = useState<number>(() => Math.floor(Date.now() / 300000));
  useEffect(() => {
    const interval = window.setInterval(() => {
      const currentSlot = Math.floor(Date.now() / 300000);
      setBucketSlotKey((prev) => (prev !== currentSlot ? currentSlot : prev));
    }, 15000); // Check every 15s if we rolled into a new 5-minute bucket
    return () => window.clearInterval(interval);
  }, []);

  // Periodic 24H history sync: continuously fetches newly completed 5-minute buckets from ESP32
  useEffect(() => {
    if (!complex?.id || !gh?.id) return;
    if (range !== "24H" || selectedDate) return;

    let cancelled = false;
    const syncLatestHistory = async () => {
      try {
        const history = await telemetryService.syncHistory(complex.id, gh.id, {
          range: "24H",
          force: true,
          limit: 200,
        });
        if (!cancelled && history) {
          setTelemetryHistory(history);
        }
      } catch {
        // retain existing state on error
      }
    };

    void syncLatestHistory();
    const timer = window.setInterval(syncLatestHistory, 60000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [complex?.id, gh?.id, range, selectedDate, bucketSlotKey]);

  // Realtime WebSocket stream subscription — updates latest telemetry in memory and auto-merges backfill
  const stream = useTelemetryStream(
    () => {
      if (!complex?.id || !gh?.id) return;
      const current = telemetryService.getCachedCurrent(complex.id, gh.id);
      if (current) {
        setTelemetrySnapshot(current);
      }
    },
    (backfilledHistory) => {
      if (
        backfilledHistory &&
        activeViewRef.current.range === "24H" &&
        !activeViewRef.current.selectedDate
      ) {
        setTelemetryHistory(backfilledHistory);
      }
    }
  );

  useEffect(() => {
    if (!gh?.id) return;
    void cropCycleService.syncCycleFromEsp32(gh.id);
  }, [gh?.id]);

  const baseMetrics = useMemo(
    () =>
      gh
        ? environmentMetrics(
            gh,
            isArchiveDate ? null : telemetrySnapshot,
            telemetryHistory,
            undefined,
            { selectedDate, activeRange: range }
          )
        : [],
    [gh, bucketSlotKey, telemetryHistory, telemetrySnapshot?.source, selectedDate, isArchiveDate, range]
  );
  const vpdMetric = useMemo(() => {
    const tM = baseMetrics.find((m) => m.id === "temperature") as any;
    const hM = baseMetrics.find((m) => m.id === "humidity") as any;
    if (!tM || !hM) return null;
    return deriveVpdEnvironmentMetric(tM, hM, -2.0, range);
  }, [baseMetrics, range]);
  const metrics = useMemo(() => {
    if (!vpdMetric) return baseMetrics;
    const list = [...baseMetrics];
    const humIdx = list.findIndex((m) => m.id === "humidity");
    if (humIdx >= 0) {
      list.splice(humIdx + 1, 0, vpdMetric);
    } else {
      list.push(vpdMetric);
    }
    return list;
  }, [baseMetrics, vpdMetric]);

  const active = metrics.find((m) => m.id === metric) ?? metrics[0];
  const rawActivePoints = active ? (active as unknown as { ranges: Record<RangeId, typeof active.points> }).ranges[range] ?? [] : [];
  const slicedActivePoints = useMemo(
    () => (range === "24H" ? sliceRecentHoursWindow(rawActivePoints, windowHours) : rawActivePoints),
    [rawActivePoints, range, windowHours]
  );
  const activePoints = useMemo(
    () => (chartSmoothingMode === "avg" ? smoothSeriesPoints(slicedActivePoints, range === "24H" ? 12 : 3) : slicedActivePoints),
    [slicedActivePoints, chartSmoothingMode, range]
  );
  const activeExtremes = useMemo(() => findSeriesExtremes(activePoints), [activePoints]);

  // Fetch yesterday's 24H telemetry from ESP32 MicroSD when Compare Yesterday is toggled ON
  useEffect(() => {
    if (!compareYesterday || !complex?.id || !gh?.id || range !== "24H") return;
    let cancelled = false;
    const baseDate = selectedDate ? new Date(`${selectedDate}T12:00:00`) : new Date();
    baseDate.setDate(baseDate.getDate() - 1);
    const ymd = formatLocalYmd(baseDate).replace(/[^0-9]/g, "");
    setYesterdayLoading(true);
    telemetryService
      .syncHistory(complex.id, gh.id, { range: "24H", date: ymd, limit: 200, force: false })
      .then((hist) => {
        if (!cancelled) setYesterdayHistory(hist);
      })
      .catch(() => {
        if (!cancelled) setYesterdayHistory(null);
      })
      .finally(() => {
        if (!cancelled) setYesterdayLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [compareYesterday, complex?.id, gh?.id, range, selectedDate]);

  const yesterdayMetrics = useMemo(() => {
    if (!compareYesterday || !gh || !yesterdayHistory) return [];
    const baseDate = selectedDate ? new Date(`${selectedDate}T12:00:00`) : new Date();
    baseDate.setDate(baseDate.getDate() - 1);
    return environmentMetrics(gh, null, yesterdayHistory, undefined, { selectedDate: formatLocalYmd(baseDate) });
  }, [compareYesterday, gh, yesterdayHistory, selectedDate]);

  // Decoupled Realtime Telemetry: In Live mode updates immediately from live RAM (~1s WebSocket);
  // in Archive mode (past date) reads strictly from that archived day's series (never leaks today's live reading).
  const liveAirTempC = useMemo(() => {
    const tM = baseMetrics.find((m) => m.id === "temperature");
    if (isArchiveDate) return tM?.current ?? null;
    return (telemetrySnapshot ? currentForMetric(telemetrySnapshot.samples ?? [], "temperature", telemetrySnapshot) : null) ?? tM?.current ?? gh?.telemetry.temperatureC ?? null;
  }, [telemetrySnapshot, baseMetrics, gh?.telemetry.temperatureC, isArchiveDate]);
  const liveHumidityPct = useMemo(() => {
    const hM = baseMetrics.find((m) => m.id === "humidity");
    if (isArchiveDate) return hM?.current ?? null;
    return (telemetrySnapshot ? currentForMetric(telemetrySnapshot.samples ?? [], "humidity", telemetrySnapshot) : null) ?? hM?.current ?? gh?.telemetry.humidityPct ?? null;
  }, [telemetrySnapshot, baseMetrics, gh?.telemetry.humidityPct, isArchiveDate]);
  const liveVpdObj = useMemo(() => calculateVpd(liveAirTempC, liveHumidityPct, -2.0), [liveAirTempC, liveHumidityPct]);
  const liveDewPointC = useMemo(() => calculateDewPoint(liveAirTempC, liveHumidityPct), [liveAirTempC, liveHumidityPct]);
  const liveDewMarginC = liveAirTempC !== null && liveDewPointC !== null ? Number((liveAirTempC - liveDewPointC).toFixed(1)) : null;

  const activeCurrent = useMemo(() => {
    if (metric === "vpd") return liveVpdObj?.vpdLeafKpa ?? vpdMetric?.current ?? null;
    if (isArchiveDate || !telemetrySnapshot) return active?.current ?? null;
    return currentForMetric(telemetrySnapshot.samples ?? [], metric, telemetrySnapshot) ?? active?.current ?? null;
  }, [telemetrySnapshot, metric, active?.current, liveVpdObj?.vpdLeafKpa, vpdMetric?.current, isArchiveDate]);

  const activeStatusEval = useMemo(
    () => evaluateMetricStatus(activeCurrent, active?.id ?? metric, active?.unit ?? ""),
    [activeCurrent, active?.id, active?.unit, metric]
  );

  // Advanced Agronomic Analytics computed purely from measured telemetry series for the active range/date
  const agronomicIntel = useMemo(() => {
    const tM = baseMetrics.find((m) => m.id === "temperature") as any;
    const hM = baseMetrics.find((m) => m.id === "humidity") as any;
    const lM = baseMetrics.find((m) => m.id === "light") as any;
    const tPts = tM?.ranges?.[range] ?? [];
    const hPts = hM?.ranges?.[range] ?? [];
    const vPts = (vpdMetric as any)?.ranges?.[range] ?? [];
    const t24 = tM?.ranges?.["24H"] ?? [];
    const h24 = hM?.ranges?.["24H"] ?? [];
    const l24 = lM?.ranges?.["24H"] ?? [];
    const minsPerSlot = range === "24H" ? 5 : range === "7D" ? 60 : 480;

    const tempTir = computeTimeInRange(tPts, "temperature", minsPerSlot);
    const humTir = computeTimeInRange(hPts, "humidity", minsPerSlot);
    const vpdTir = computeTimeInRange(vPts, "vpd", minsPerSlot);
    const validScores = [tempTir.optimalPct, humTir.optimalPct, vpdTir.optimalPct].filter((v): v is number => v !== null);
    const overallScore = validScores.length > 0 ? Math.round(validScores.reduce((a, b) => a + b, 0) / validScores.length) : null;

    return {
      tempTir,
      humTir,
      vpdTir,
      overallScore,
      dif: computeDayNightDif(tPts),
      tempRatePerH: range === "24H" ? computeRatePerHour(t24) : null,
      humRatePerH: range === "24H" ? computeRatePerHour(h24) : null,
      dliMol: range === "24H" ? computeDliMol(l24) : null,
    };
  }, [baseMetrics, vpdMetric, range]);

  const handleExportEnvCsv = () => {
    if (!gh) return;
    const tM = baseMetrics.find((m) => m.id === "temperature") as any;
    const hM = baseMetrics.find((m) => m.id === "humidity") as any;
    const wM = baseMetrics.find((m) => m.id === "waterTemperature") as any;
    const lM = baseMetrics.find((m) => m.id === "light") as any;
    const count = downloadEnvironmentalCsv({
      ghCode: gh.code,
      range,
      selectedDate,
      tempPoints: tM?.ranges?.[range] ?? [],
      humPoints: hM?.ranges?.[range] ?? [],
      waterTempPoints: wM?.ranges?.[range] ?? [],
      lightPoints: lM?.ranges?.[range] ?? [],
      vpdPoints: (vpdMetric as any)?.ranges?.[range] ?? [],
    });
    toast(
      count > 0
        ? `Exported ${count} telemetry rows (${range}) to CSV`
        : "No measured telemetry points available to export yet",
      count > 0 ? "success" : "info"
    );
  };

  // Environmental chart carousel:
  // - runs automatically while unlocked
  // - selecting a mini chart locks the main chart on that metric
  // - Reset resumes the carousel from the selected metric
  useEffect(() => {
    if (metricCarouselLocked) return;
    const timer = window.setInterval(() => {
      setMetric((current) => {
        const currentIndex = METRIC_TABS.findIndex((item) => item.id === current);
        return METRIC_TABS[(currentIndex + 1) % METRIC_TABS.length].id;
      });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [metricCarouselLocked]);

  // Agritech Microclimate Overlay Candidates & Combined Telemetry Mode (All 7 Metrics)
  const OVERLAY_CANDIDATES = useMemo(
    () => [
      { id: "temperature", label: "Air Temp", unit: "°C", color: "#16a34a" },
      { id: "humidity", label: "Humidity", unit: "%", color: "#0ea5e9" },
      { id: "vpd", label: "Leaf VPD", unit: "kPa", color: "#8b5cf6" },
      { id: "waterTemperature", label: "Water Temp", unit: "°C", color: "#06b6d4" },
      { id: "light", label: "Light", unit: "klux", color: "#f59e0b" },
      { id: "tank", label: "Tank Level", unit: "%", color: "#6366f1" },
      { id: "fertigation", label: "Fertigation", unit: "L", color: "#10b981" },
    ],
    []
  );

  const [combinedTelemetryMode, setCombinedTelemetryMode] = useState<boolean>(false);

  const availableOverlays = useMemo(
    () => OVERLAY_CANDIDATES.filter((c) => c.id !== metric),
    [OVERLAY_CANDIDATES, metric]
  );

  const tempMetric = metrics.find((m) => m.id === "temperature");
  const waterTempMetric = metrics.find((m) => m.id === "waterTemperature");
  const humMetric = metrics.find((m) => m.id === "humidity");
  const lightMetric = metrics.find((m) => m.id === "light");
  const tankMetric = metrics.find((m) => m.id === "tank");
  const fertMetric = metrics.find((m) => m.id === "fertigation");

  // Metrics that currently have measured samples in the active range
  const measuredMetricIds = useMemo(() => {
    const ids: string[] = [];
    for (const m of metrics) {
      const pts = (m as unknown as { ranges: Record<RangeId, SeriesPoint[]> }).ranges?.[range] ?? [];
      if (pts.some((p) => typeof p.value === "number" && Number.isFinite(p.value)) || m.current !== null) {
        ids.push(m.id);
      }
    }
    return ids;
  }, [metrics, range]);

  const toggleCombinedTelemetry = (forceEnable?: boolean) => {
    const next = forceEnable !== undefined ? forceEnable : !combinedTelemetryMode;
    setMetricCarouselLocked(true);
    if (!next) {
      setCombinedTelemetryMode(false);
      setSelectedOverlays([]);
      return;
    }
    setCombinedTelemetryMode(true);
    // Pick the first measured metric (prefer Air Temp) as primary anchor, and overlay all other measured metrics
    const preferredPrimary = measuredMetricIds.includes("temperature")
      ? "temperature"
      : (measuredMetricIds[0] ?? "temperature");
    const primaryId = (preferredPrimary as (typeof METRIC_TABS)[number]["id"]);
    setMetric(primaryId);
    const others = measuredMetricIds.filter((id) => id !== primaryId);
    // Fallback to core microclimate trio (Humidity + Leaf VPD) if sensors are still warming up
    setSelectedOverlays(others.length > 0 ? others : ["humidity", "vpd"].filter((id) => id !== primaryId));
  };

  const activeOverlays = useMemo<ActiveOverlaySpec[]>(() => {
    if (chartViewMode !== "single" || !active) return [];

    const specs: ActiveOverlaySpec[] = [];
    const primaryUnit = active.unit;
    const smoothWin = range === "24H" ? 12 : 3;
    const prepOverlayPts = (pts: SeriesPoint[]): SeriesPoint[] => {
      const sliced = range === "24H" ? sliceRecentHoursWindow(pts, windowHours) : pts;
      return chartSmoothingMode === "avg" ? smoothSeriesPoints(sliced, smoothWin) : sliced;
    };

    // Compare Yesterday overlay (same axis, amber dashed)
    if (compareYesterday && range === "24H" && yesterdayMetrics.length > 0) {
      let yPts: SeriesPoint[] = [];
      if (active.id === "vpd") {
        const yT = (yesterdayMetrics.find((m) => m.id === "temperature") as any)?.ranges?.["24H"] ?? [];
        const yH = (yesterdayMetrics.find((m) => m.id === "humidity") as any)?.ranges?.["24H"] ?? [];
        yPts = deriveVpdSeries(yT, yH);
      } else {
        yPts = (yesterdayMetrics.find((m) => m.id === active.id) as any)?.ranges?.["24H"] ?? [];
      }
      const preppedY = prepOverlayPts(yPts);
      if (preppedY.some((p) => typeof p.value === "number" && Number.isFinite(p.value))) {
        specs.push({
          metricId: `${active.id}_yesterday`,
          label: `${active.label} (Kemarin)`,
          color: "#f59e0b",
          unit: active.unit,
          useSecondaryAxis: false,
          strokeDasharray: "6 4",
          strokeWidth: 1.8,
          points: preppedY,
        });
      }
    }

    for (const oId of selectedOverlays) {
      if (oId === "temperature" && tempMetric) {
        specs.push({
          metricId: "temperature",
          label: "Air Temp",
          color: "#16a34a",
          unit: "°C",
          useSecondaryAxis: primaryUnit !== "°C",
          strokeDasharray: combinedTelemetryMode ? undefined : "5 3",
          strokeWidth: 2.0,
          points: prepOverlayPts((tempMetric as unknown as { ranges: Record<RangeId, typeof tempMetric.points> }).ranges[range] ?? []),
        });
      } else if (oId === "humidity" && humMetric) {
        specs.push({
          metricId: "humidity",
          label: "Humidity",
          color: "#0ea5e9",
          unit: "%",
          useSecondaryAxis: primaryUnit !== "%",
          strokeDasharray: combinedTelemetryMode ? undefined : "4 3",
          strokeWidth: 2.0,
          points: prepOverlayPts((humMetric as unknown as { ranges: Record<RangeId, typeof humMetric.points> }).ranges[range] ?? []),
        });
      } else if (oId === "waterTemperature" && waterTempMetric) {
        specs.push({
          metricId: "waterTemperature",
          label: "Water Temp",
          color: "#06b6d4",
          unit: "°C",
          useSecondaryAxis: primaryUnit !== "°C",
          strokeDasharray: "5 3",
          strokeWidth: 2.0,
          points: prepOverlayPts((waterTempMetric as unknown as { ranges: Record<RangeId, typeof waterTempMetric.points> }).ranges[range] ?? []),
        });
      } else if (oId === "vpd" && tempMetric && humMetric) {
        const tempPts = (tempMetric as unknown as { ranges: Record<RangeId, typeof tempMetric.points> }).ranges[range] ?? [];
        const humPts = (humMetric as unknown as { ranges: Record<RangeId, typeof humMetric.points> }).ranges[range] ?? [];
        const vpdPts = deriveVpdSeries(tempPts, humPts);
        specs.push({
          metricId: "vpd",
          label: "Leaf VPD",
          color: "#8b5cf6",
          unit: "kPa",
          useSecondaryAxis: primaryUnit !== "kPa",
          strokeDasharray: combinedTelemetryMode ? "6 2" : "3 3",
          strokeWidth: 2.0,
          points: prepOverlayPts(vpdPts),
        });
      } else if (oId === "light" && lightMetric) {
        specs.push({
          metricId: "light",
          label: "Light",
          color: "#f59e0b",
          unit: "klux",
          useSecondaryAxis: primaryUnit !== "klux",
          strokeDasharray: "5 3",
          strokeWidth: 1.9,
          points: prepOverlayPts((lightMetric as unknown as { ranges: Record<RangeId, typeof lightMetric.points> }).ranges[range] ?? []),
        });
      } else if (oId === "tank" && tankMetric) {
        specs.push({
          metricId: "tank",
          label: "Tank Level",
          color: "#6366f1",
          unit: "%",
          useSecondaryAxis: primaryUnit !== "%",
          strokeDasharray: "4 2",
          strokeWidth: 1.9,
          points: prepOverlayPts((tankMetric as unknown as { ranges: Record<RangeId, typeof tankMetric.points> }).ranges[range] ?? []),
        });
      } else if (oId === "fertigation" && fertMetric) {
        specs.push({
          metricId: "fertigation",
          label: "Fertigation",
          color: "#10b981",
          unit: "L",
          useSecondaryAxis: primaryUnit !== "L",
          strokeDasharray: "4 2",
          strokeWidth: 1.9,
          points: prepOverlayPts((fertMetric as unknown as { ranges: Record<RangeId, typeof fertMetric.points> }).ranges[range] ?? []),
        });
      }
    }
    return specs;
  }, [chartViewMode, selectedOverlays, active, tempMetric, humMetric, waterTempMetric, lightMetric, tankMetric, fertMetric, combinedTelemetryMode, range, windowHours, chartSmoothingMode, compareYesterday, yesterdayMetrics]);

  const selectMetric = (id: (typeof METRIC_TABS)[number]["id"]) => {
    setCombinedTelemetryMode(false);
    setMetric(id);
    setSelectedOverlays((prev) => prev.filter((oId) => oId !== id));
    setMetricCarouselLocked(true);
  };

  const resetMetricCarousel = () => {
    setMetricCarouselLocked(false);
  };

  const chartEvents = useMemo(() => {
    const list: Array<{
      time: string;
      title: string;
      type: "fertigation" | "schedule";
      status?: string;
      details?: string;
      waterL?: number;
      recipeName?: string;
    }> = [];
    (gh?.history || []).forEach((h) => {
      list.push({
        time: h.time,
        title: `${h.recipeName || "Fertigation"} (${h.waterL ?? 0}L)`,
        type: "fertigation",
        status: h.result,
        details: `Recipe: ${h.recipeName || "Standard"} • ${h.waterL ?? 0}L • Duration: ${h.durationMin ?? "–"}m`,
        waterL: h.waterL,
        recipeName: h.recipeName,
      });
    });
    (gh?.fertigationSchedules || []).forEach((s) => {
      if (!list.some((it) => it.time === s.time)) {
        list.push({
          time: s.time,
          title: `Schedule: ${s.name}`,
          type: "schedule",
          status: s.status,
          details: `Trigger: ${s.trigger}`,
        });
      }
    });
    return list;
  }, [gh?.history, gh?.fertigationSchedules]);

  const handleResume = async () => {
    if (!complex) return;
    setResuming(true);
    try {
      await fertigationService.resume(complex.id);
      toast(`System resumed — actuators and schedules for ${complex.code} can run again`, "success");
      setResumeOpen(false);
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setResuming(false);
    }
  };

  const handleEmergencyStop = async () => {
    if (!complex || !gh) return;
    setStopping(true);
    try {
      await fertigationService.emergencyStop(complex.id);
      toast(`Emergency stop executed for ${gh.code} — all actuators off until manually resumed`, "warning");
      setEstopOpen(false);
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setStopping(false);
    }
  };

  const [lightingPending, setLightingPending] = useState(false);
  const [lightingDrawerOpen, setLightingDrawerOpen] = useState(false);
  const [editLighting, setEditLighting] = useState<LightingSchedule | null>(null);
  const [blowerPending, setBlowerPending] = useState(false);
  const [activeTab, setActiveTab] = useState<GreenhouseTabId>("fertigasi");
  const [timelineExpanded, setTimelineExpanded] = useState(false);

  // Industry-standard IoT State Sync (Home Assistant / AWS Shadow pattern):
  // 1. Zero HTTP polling: WebSocket pushes any state transition from physical button / schedule.
  // 2. Optimistic UI with immediate command receipt confirmation: no heavy status cascades.
  // 3. Stale guard: timestamp prevents out-of-order stale overwriting.
  type LampReportedState = "ON" | "OFF" | "SYNCING" | "UNKNOWN";
  const lastLightingCmdTimeRef = useRef<number>(0);

  const rawRelayState = gh?.telemetry?.actuators?.lighting ?? gh?.telemetry?.actuators?.ghLighting ?? (complex as any)?.actuators?.lighting ?? (complex as any)?.actuators?.ghLighting;

  const lampReportedState: LampReportedState = (() => {
    if (lightingPending) return "SYNCING";
    if (rawRelayState !== undefined) return rawRelayState ? "ON" : "OFF";
    if (!gh?.online && !complex?.esp32?.online) return "UNKNOWN";
    return "OFF";
  })();

  const confirmedLightingOn = lampReportedState === "ON";
  const confirmedBlowerOn = Boolean(gh?.telemetry?.actuators?.blowerFan);

  const lightingSchedules = useMemo(() => {
    if (!gh) return [];
    return scheduleService.lightingForGh(gh.id);
  }, [gh?.id, gh?.lightingSchedules]);

  const handleLightingToggle = async () => {
    if (lightingPending) return;
    const effectiveComplexId = complex?.id || "complex-01";
    const effectiveGhId = gh?.id || routeGhId || "gh-muii7dtg";
    const target = !confirmedLightingOn;
    lastLightingCmdTimeRef.current = Date.now();
    setLightingPending(true);
    try {
      const res = await esp32Client.setLighting(target, {
        targetGhId: effectiveGhId,
        targetComplexId: effectiveComplexId,
        durationSeconds: target ? 3600 : 0,
      });
      if (res && (res.status === "FAILED" || res.status === "REJECTED" || (res as any).error)) {
        toast(`Gagal mengirim perintah lampu: ${res.message || (res as any).error || res.resultCode}`, "error");
      } else {
        updateComplexRuntime(effectiveComplexId, {
          actuators: { lighting: target, ghLighting: target },
        });
        toast(
          target ? "Lampu greenhouse DINYALAKAN (ON)" : "Lampu greenhouse DIMATIKAN (OFF)",
          target ? "success" : "info"
        );
      }
    } catch (err: any) {
      toast(`Gagal mengirim perintah lampu: ${err?.message || "Kesalahan jaringan"}`, "error");
    } finally {
      setLightingPending(false);
    }
  };

  const [pumpBusy, setPumpBusy] = useState(false);
  const isWellPumpOn = Boolean(complex?.water?.wellPumpOn ?? gh?.telemetry?.actuators?.wellPump);

  const handleWellPumpToggle = async () => {
    if (pumpBusy) return;
    const effectiveComplexId = complex?.id || "complex-01";
    if (complex?.emergencyStopped) {
      toast("Sistem dalam kondisi EMERGENCY STOP — pulihkan sistem terlebih dahulu.", "warning");
      return;
    }
    const target = !isWellPumpOn;
    setPumpBusy(true);
    try {
      await fertigationService.setWellPump(effectiveComplexId, target, 900);
      updateComplexRuntime(effectiveComplexId, {
        actuators: { wellPump: target },
      });
      toast(
        target
          ? "Well Pump ON (15m) — Pompa sumur dinyalakan (radar aktif)"
          : "Well Pump OFF — Pompa sumur dimatikan",
        target ? "success" : "info"
      );
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setPumpBusy(false);
    }
  };

  const handleBlowerToggle = async () => {
    if (blowerPending || !gh || !complex) return;
    const targetState = !confirmedBlowerOn;
    setBlowerPending(true);
    try {
      const res = await esp32Client.setBlower(targetState, {
        targetGhId: gh.id,
        targetComplexId: complex.id,
      });
      if (res && (res as any).error) {
        toast(`Gagal mengubah blower: ${(res as any).error}`, "error");
      } else {
        toast(
          targetState
            ? "Blower dinyalakan (PCF8574 P5 terkonfirmasi)"
            : "Blower dimatikan (PCF8574 P5 terkonfirmasi)",
          "success"
        );
        await refreshOperationalState();
      }
    } catch (err: any) {
      toast(`Gagal mengirim perintah blower: ${err?.message || "Kesalahan jaringan"}`, "error");
    } finally {
      setBlowerPending(false);
    }
  };

  const handleLightingSubmit = async (input: Omit<LightingSchedule, "id">, initial: LightingSchedule | null) => {
    if (initial) {
      await scheduleService.updateLighting(initial.id, input);
      toast(`Jadwal lampu "${input.name}" diperbarui`, "success");
    } else {
      await scheduleService.createLighting(input);
      toast(`Jadwal lampu "${input.name}" dibuat`, "success");
    }
    setLightingDrawerOpen(false);
  };

  const handleLightingToggleEnabled = async (id: string, enabled: boolean) => {
    try {
      await scheduleService.updateLighting(id, { enabled, status: enabled ? "scheduled" : "disabled" });
      toast(enabled ? "Jadwal lampu diaktifkan" : "Jadwal lampu dinonaktifkan", "info");
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };

  const handleLightingDelete = async (id: string, name: string) => {
    try {
      await scheduleService.deleteLighting(id);
      toast(`Jadwal "${name}" dihapus`, "info");
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };

  const handleDeleteCurrentGh = async () => {
    if (!gh) return;
    setDeletingGh(true);
    try {
      await greenhouseService.delete(gh.id);
      toast(`Greenhouse ${gh.code} deleted successfully`, "success");
      setDeleteGhOpen(false);
      router(complex ? `/complex?complex=${complex.id}` : "/complex", { replace: true });
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setDeletingGh(false);
    }
  };

  if (!gh || !complex) {
    return (
      <AppShell complexId={complex?.id}>
        <div className="flex min-h-[65vh] flex-col items-center justify-center p-6 text-center">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0a1c23]/95 p-8 shadow-2xl backdrop-blur-xl ring-1 ring-white/5">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/10 text-red-400 ring-1 ring-red-500/20">
              <Sprout className="h-7 w-7 opacity-60" />
            </div>
            <h2 className="mb-2 text-xl font-bold text-white">Greenhouse Not Found</h2>
            <p className="mb-6 text-sm leading-relaxed text-slate-400">
              The greenhouse you are trying to access ({routeGhId || ghId || "unknown"}) does not exist, has been deleted, or an invalid identifier was provided.
            </p>
            <div className="flex flex-col gap-3">
              <Button
                variant="primary"
                onClick={() => router(complex ? `/complex?complex=${complex.id}` : "/complex")}
                className="w-full"
              >
                Back to Complex Overview
              </Button>
              <Button
                variant="secondary"
                onClick={() => router("/")}
                className="w-full"
              >
                Go to Dashboard
              </Button>
            </div>
          </div>
        </div>
      </AppShell>
    );
  }

  const nextSchedule = gh.fertigationSchedules.find((s) => s.status === "scheduled");

  const fertigationAlerts: FertigationAlert[] = [];
  if (!gh.online) {
    fertigationAlerts.push({
      id: "offline",
      tone: "red",
      title: "Greenhouse offline",
      message: "Tidak terhubung ke controller. Status fertigasi mungkin tidak akurat.",
    });
  }
  if (gh.telemetry.tankPct != null && gh.telemetry.tankPct < 20 && gh.currentRun) {
    fertigationAlerts.push({
      id: "low-tank",
      tone: "amber",
      title: "Level tangki rendah",
      message: `Tangki ${gh.telemetry.tankPct}% — isi ulang sebelum batch selesai.`,
    });
  }
  const fruitSeries = fruitDevFor(gh);
  const observations = fertigationService.observationsForGh(gh.id);

  const handleDeleteObservation = async () => {
    if (!obsDeleteTarget) return;
    setObsDeleting(true);
    try {
      await fertigationService.deleteObservation(obsDeleteTarget.observationId);
      toast(`Observation for ${obsDeleteTarget.plantId} deleted`, "info");
      setObsDeleteTarget(null);
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setObsDeleting(false);
    }
  };

  const tempDeltaClass = (gh.telemetry.tempDeltaC ?? 0) >= 0 ? "text-red-500" : "text-blue-500";
  const TempTrendIcon = (gh.telemetry.tempDeltaC ?? 0) >= 0 ? TrendingUp : TrendingDown;
  const allEquipment = [...(gh.equipment || []), ...(complex?.equipment || [])];
  const findEqStatus = (regex: RegExp, fallback: "OK" | "OFFLINE" = "OFFLINE"): "OK" | "OFFLINE" => {
    const item = allEquipment.find((it) => regex.test(it.name || it.type || it.category || ""));
    return (item?.status as "OK" | "OFFLINE") ?? fallback;
  };

  const complexGhs = greenhouseService.byComplex(complex.id);
  const ghIndex = complexGhs.findIndex((g) => g.id === gh.id);
  const isGh2 = ghIndex === 1;
  const zoneLabel = isGh2 ? "Zona 2 (GH 2)" : "Zona 1 (GH 1)";
  const shtAddr = isGh2 ? "0x45" : "0x44";
  const distPinLabel = isGh2 ? "PCF8574 P2 (IN3)" : "PCF8574 P1 (IN2)";
  const valvePinLabel = isGh2 ? "PCF8574 P7 (IN8)" : "PCF8574 P6 (IN7)";
  const floatPinLabel = isGh2 ? "GPIO 2 (Right-5)" : "GPIO 10 (Left-16)";

  const distPumpActive = Boolean(gh.telemetry?.actuators?.distPump) || gh.fertigationState === "DISTRIBUTING";
  const inletValveOpen = Boolean(gh.telemetry?.actuators?.inletValve);
  const mixingPumpActive = Boolean(gh.telemetry?.actuators?.mixingPump);

  const equipmentCards = [
    {
      name: "Mixing Tank",
      status: (gh.telemetry.tankCapacityL ?? 0) > 0 || findEqStatus(/mixing|tank/i) === "OK" ? "OK" : "OFFLINE",
      detail: `${gh.telemetry.tankPct}% · Float ${floatPinLabel}`,
    },
    {
      name: "Distribution Pump",
      status: distPumpActive ? "OK" : findEqStatus(/dist/i, gh.online ? "OK" : "OFFLINE"),
      detail: distPumpActive ? `Running ON · ${distPinLabel}` : `Standby · ${distPinLabel}`,
    },
    {
      name: "Inlet Solenoid Valve",
      status: inletValveOpen ? "OK" : (gh.online ? "OK" : "OFFLINE"),
      detail: inletValveOpen ? `OPEN (Filling) · ${valvePinLabel}` : `Closed · ${valvePinLabel}`,
    },
    {
      name: "Mixing Pond Pump",
      status: mixingPumpActive ? "OK" : (gh.online ? "OK" : "OFFLINE"),
      detail: mixingPumpActive ? "Active ON · PCF8574 P3 (Shared)" : "Standby · PCF8574 P3 (Shared)",
    },
    {
      name: "Raw Water Source",
      status: findEqStatus(/raw|submersible|well/i, gh.online ? "OK" : "OFFLINE"),
      detail: "Well P0 & Submersible GPIO 4",
    },
    {
      name: "Nutrient Dosing",
      status: findEqStatus(/dosing|nutrient/i, gh.online ? "OK" : "OFFLINE"),
      detail: "Dosing A (GPIO 5) & B (GPIO 6)",
    },
    {
      name: "Temperature Sensor",
      status: gh.telemetry.temperatureC !== null ? "OK" : (isGh2 ? "OFFLINE" : findEqStatus(/temp|sht31|dht|ds18b20/i, "OFFLINE")),
      detail: gh.telemetry.temperatureC !== null
        ? `${gh.telemetry.temperatureC.toFixed(1)} °C · GY-SHT31 ${shtAddr}`
        : `Standby · GY-SHT31 ${shtAddr}`,
    },
    {
      name: "Humidity Sensor",
      status: gh.telemetry.humidityPct !== null ? "OK" : (isGh2 ? "OFFLINE" : findEqStatus(/humid|sht31|dht/i, "OFFLINE")),
      detail: gh.telemetry.humidityPct !== null
        ? `${gh.telemetry.humidityPct}% RH · GY-SHT31 ${shtAddr}`
        : `Standby · GY-SHT31 ${shtAddr}`,
    },
    {
      name: "Blower Fans",
      status: (gh.telemetry?.actuators?.blowerFan ? "OK" : findEqStatus(/fan|blower/i, gh.online ? "OK" : "OFFLINE")) as "OK" | "OFFLINE",
      detail: gh.telemetry?.actuators?.blowerFan ? "Active ON · PCF8574 P5 (IN6)" : "Standby · PCF8574 P5 (IN6)",
    },
    {
      name: "Greenhouse Lighting",
      status: (gh.telemetry?.actuators?.lighting ? "OK" : (gh.online ? "OK" : "OFFLINE")) as "OK" | "OFFLINE",
      detail: gh.telemetry?.actuators?.lighting ? "Active ON · PCF8574 P4 (IN5)" : "Manual ON / Sched OFF · PCF8574 P4",
    },
    {
      name: "Alarm Buzzer",
      status: findEqStatus(/buzzer|alarm/i, gh.online ? "OK" : "OFFLINE"),
      detail: "Safety siren DC (GPIO 15)",
    },
  ];
  const baseRealtimeState = greenhouseRealtimeState(gh);
  const ghRealtimeState = stream.isBackfilling
    ? "backfilling"
    : stream.isReconnecting
    ? "reconnecting"
    : baseRealtimeState;

  // Derived presentation data: no new/fabricated measurements are introduced.
  // These values are calculated only from the existing metric payload and telemetry.
  const activeAvg = active.avg;
  const activeMin = active.min;
  const activeMax = active.max;
  const activePosition =
    activeCurrent !== null && activeMin !== null && activeMax !== null && Number.isFinite(activeMin) && Number.isFinite(activeMax) && activeMax > activeMin
      ? Math.max(0, Math.min(100, ((activeCurrent - activeMin) / (activeMax - activeMin)) * 100))
      : null;
  const activeVsAverage =
    activeCurrent !== null && activeAvg !== null && Number.isFinite(activeAvg)
      ? activeCurrent - activeAvg
      : null;

  return (
    <AppShell complexId={complex.id}>
      <div className="gh-dark-scope min-w-0 w-full max-w-full overflow-x-hidden">
        <style>{`
        .gh-dark-scope {
          --gh-bg: #06141b;
          --gh-panel: #0a1c23;
          --gh-panel-2: #0b222c;
          --gh-line: rgba(255,255,255,.08);
          --gh-muted: #7f969c;
          --gh-text: #f4f8f7;
          --gh-text-2: #c7d5d5;
          color: var(--gh-text);
          font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }
        .gh-dark-scope h1,
        .gh-dark-scope h2,
        .gh-dark-scope h3,
        .gh-dark-scope h4 {
          color: #f7fbfa;
          letter-spacing: -0.018em;
        }
        .gh-dark-scope h1 {
          font-weight: 800;
        }
        .gh-dark-scope h2,
        .gh-dark-scope h3 {
          font-weight: 700;
        }
        .gh-dark-scope p,
        .gh-dark-scope span,
        .gh-dark-scope td,
        .gh-dark-scope th,
        .gh-dark-scope label {
          text-rendering: optimizeLegibility;
        }

        .gh-dark-scope [class~="bg-white"] {
          background-color: var(--gh-panel) !important;
        }
        .gh-dark-scope [class~="bg-slate-50"] {
          background-color: rgba(255,255,255,.025) !important;
        }
        .gh-dark-scope [class~="bg-slate-100"] {
          background-color: var(--gh-panel-2) !important;
        }
        .gh-dark-scope [class~="border-slate-50"],
        .gh-dark-scope [class~="border-slate-100"],
        .gh-dark-scope [class~="border-slate-200"] {
          border-color: var(--gh-line) !important;
        }
        .gh-dark-scope [class~="divide-slate-200"] > :not([hidden]) ~ :not([hidden]) {
          border-color: var(--gh-line) !important;
        }
        .gh-dark-scope [class~="text-slate-900"] { color: #f7fbfa !important; }
        .gh-dark-scope [class~="text-slate-800"] { color: #e6eeee !important; }
        .gh-dark-scope [class~="text-slate-700"] { color: #d3dfdf !important; }
        .gh-dark-scope [class~="text-slate-600"] { color: #bdcdce !important; }
        .gh-dark-scope [class~="text-slate-500"] { color: #8fa4a8 !important; }
        .gh-dark-scope [class~="text-slate-400"] { color: #748c91 !important; }

        .gh-dark-scope input,
        .gh-dark-scope select,
        .gh-dark-scope textarea {
          color: #eef7f5 !important;
          background-color: #0b2027 !important;
          border-color: rgba(255,255,255,.10) !important;
        }
        .gh-dark-scope input::placeholder,
        .gh-dark-scope textarea::placeholder {
          color: #60777c !important;
        }
        .gh-dark-scope input:focus,
        .gh-dark-scope select:focus,
        .gh-dark-scope textarea:focus {
          border-color: rgba(52,211,153,.45) !important;
          box-shadow: 0 0 0 3px rgba(52,211,153,.08) !important;
        }

        .gh-dark-scope [class*="bg-white/"] {
          background-color: rgba(11,32,39,.88) !important;
        }
        .gh-dark-scope [class*="bg-slate-50/"],
        .gh-dark-scope [class*="bg-slate-100/"] {
          background-color: rgba(255,255,255,.025) !important;
        }
        .gh-dark-scope [class*="border-slate-"] {
          border-color: rgba(255,255,255,.08) !important;
        }
        .gh-surface {
          transition: background-color 160ms ease, box-shadow 160ms ease;
        }
        .gh-surface:hover {
          box-shadow: 0 8px 24px rgba(15, 23, 42, 0.035);
        }
      `}</style>
        {/* ---------------- Hero + Environmental — unified edge-to-edge block ---------------- */}
        <div className="w-full max-w-full -mt-1.5 overflow-hidden">
          {/* ---------------- Hero ---------------- */}
          <div className={`relative min-h-[340px] overflow-hidden rounded-t-2xl rounded-b-none border bg-[#173b2e] shadow-[0_12px_34px_rgba(15,23,42,0.12)] ${ghRealtimeState === "live" ? "border-emerald-900/10" : "border-red-300 ring-2 ring-red-100"}`}>
            <div className="absolute inset-0">
              <GreenhouseArt crop={gh.crop} variant="landscape" className="h-full w-full" />
              <div className="absolute inset-0 bg-gradient-to-r from-[#173b2e] via-[#173b2e]/92 from-0% via-45% to-[#173b2e]/25" />
              <div className="absolute inset-0 bg-gradient-to-t from-[#173b2e]/70 via-transparent to-[#173b2e]/15" />
            </div>
            <div className="relative z-10 flex min-h-[340px] flex-col justify-between gap-5 p-4 sm:p-6 lg:flex-row lg:items-center lg:gap-8">
              <div className="min-w-0 w-full text-white lg:max-w-[48%]">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#0b2027]/15 backdrop-blur">
                    <Sprout className="h-6 w-6 text-emerald-300" />
                  </span>
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-emerald-200/90">{complex.code} / {gh.crop}</div>
                    <div className="flex items-center gap-2.5">
                      <h1 className="text-3xl font-bold leading-tight tracking-tight">{gh.code}</h1>
                      {gh.cropCycle?.status === "ACTIVE" && (
                        <span className="rounded-full bg-emerald-400/100 px-2.5 py-0.5 text-[11px] font-extrabold text-white shadow-md shadow-emerald-900/40">
                          Active
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="mt-4 max-w-md border-l border-lime-300/70 pl-3 text-xs leading-relaxed text-emerald-50/80">
                  {gh.cropCycle?.status === "ACTIVE"
                    ? <>Active crop cycle for <span className="font-semibold text-white">{n(gh.plants.total)} {gh.crop.toLowerCase()} plants</span>. Harvest readiness is the next operator checkpoint.</>
                    : gh.cropCycle?.status === "HARVESTED"
                      ? <>Siklus panen selesai. Greenhouse siap memulai siklus tanam berikutnya.</>
                      : <>Greenhouse belum memiliki siklus tanam aktif. Mulai siklus untuk mengaktifkan monitoring.</>}
                </div>
                <div className="mt-4 grid max-w-md grid-cols-3 border-y border-white/15 py-3">
                  <div className="border-r border-white/15 pr-3"><div className="text-[10px] uppercase tracking-[0.14em] text-emerald-200/60">HST</div><div className="mt-1 text-lg font-bold">{gh.telemetry.hstDays} <span className="text-[10px] font-medium text-emerald-100/60">days</span></div></div>
                  <div className="border-r border-white/15 px-3"><div className="text-[10px] uppercase tracking-[0.14em] text-emerald-200/60">HSP</div><div className="mt-1 text-lg font-bold">{gh.telemetry.hspDays ?? "--"} <span className="text-[10px] font-medium text-emerald-100/60">days</span></div></div>
                  <div className="pl-3"><div className="text-[10px] uppercase tracking-[0.14em] text-emerald-200/60">Tank</div><div className="mt-1 text-lg font-bold">{gh.telemetry.tankPct}<span className="text-[10px] font-medium text-emerald-100/60">%</span></div></div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Badge tone="green" pulse>● {gh.online ? "ONLINE" : "OFFLINE"}</Badge>
                  <Badge tone="green">● {gh.health}</Badge>
                  {complexGhs.length > 1 && ghIndex <= 1 && (
                    <Badge tone="blue">{zoneLabel} · SHT31 {shtAddr}</Badge>
                  )}
                  <LiveStatus state={ghRealtimeState} label={`${gh.code} realtime state`} />
                  <span className="text-xs text-slate-200/80">{gh.plants.latestObservation}</span>
                </div>
              </div>

              <div className="flex w-full min-w-0 flex-col gap-4 sm:gap-5 lg:ml-auto lg:max-w-[48%]">
                <div className="flex flex-wrap items-center justify-start sm:justify-end gap-2 sm:gap-2.5">
                  {gh.cropCycle?.status === "ACTIVE" && (
                    <Button
                      variant="secondary"
                      type="button"
                      onClick={() => window.dispatchEvent(new CustomEvent("crop-cycle-open-manage", { detail: { ghId: gh.id } }))}
                      title="Buka Kelola Siklus"
                    >
                      <Clock className="h-4 w-4" /> Kelola Siklus
                    </Button>
                  )}
                  <Button variant="secondary" onClick={() => router(`/schedule?complex=${complex.id}&gh=${gh.id}`)}>
                    <CalendarClock className="h-4 w-4" /> Schedule
                  </Button>
                  <Button variant="secondary" onClick={() => router(`/fertigation?complex=${complex.id}`)}>
                    <Droplets className="h-4 w-4" /> Fertigation
                  </Button>
                  {/* Tombol Akses Cepat Hero: Well Pump */}
                  <Button
                    id="hero-well-pump-toggle"
                    variant="secondary"
                    onClick={handleWellPumpToggle}
                    disabled={pumpBusy || (complex?.emergencyStopped ?? false)}
                    className={
                      isWellPumpOn
                        ? "border-sky-400/50 bg-sky-500/25 text-sky-200 hover:bg-rose-500/20 hover:border-rose-400/50 hover:text-rose-200 shadow-[0_0_15px_rgba(56,189,248,0.25)] font-semibold"
                        : "border-sky-500/30 bg-sky-950/40 text-sky-200 hover:bg-sky-500/20"
                    }
                    title={isWellPumpOn ? "Klik untuk mematikan pompa sumur" : "Klik untuk menyalakan pompa sumur"}
                  >
                    {pumpBusy ? (
                      <RefreshCw className="h-4 w-4 animate-spin text-sky-400" />
                    ) : (
                      <Waves className={`h-4 w-4 ${isWellPumpOn ? "text-sky-300 animate-pulse" : "text-sky-400"}`} />
                    )}
                    <span>{pumpBusy ? "Memproses…" : isWellPumpOn ? "Matikan Well Pump" : "Nyalakan Well Pump"}</span>
                  </Button>
                  {/* Tombol Akses Cepat Hero: Lampu */}
                  <Button
                    id="hero-lighting-toggle"
                    variant="secondary"
                    onClick={handleLightingToggle}
                    disabled={lightingPending || (complex?.emergencyStopped ?? false)}
                    className={
                      lampReportedState === "ON"
                        ? "border-amber-400/50 bg-amber-500/25 text-amber-200 hover:bg-rose-500/20 hover:border-rose-400/50 hover:text-rose-200 shadow-[0_0_15px_rgba(251,191,36,0.25)] font-semibold"
                        : "border-amber-500/30 bg-amber-950/40 text-amber-200 hover:bg-amber-500/20"
                    }
                    title={lampReportedState === "ON" ? "Klik untuk mematikan lampu greenhouse" : "Klik untuk menyalakan lampu greenhouse"}
                  >
                    {lightingPending ? (
                      <RefreshCw className="h-4 w-4 animate-spin text-amber-400" />
                    ) : (
                      <Lightbulb className={`h-4 w-4 ${lampReportedState === "ON" ? "text-amber-300 fill-amber-300 animate-pulse" : "text-amber-400"}`} />
                    )}
                    <span>
                      {lightingPending
                        ? "Sinkronisasi…"
                        : lampReportedState === "ON"
                          ? "Matikan Lampu"
                          : "Nyalakan Lampu"}
                    </span>
                  </Button>
                  {complex.emergencyStopped ? (
                    <Button className="bg-emerald-600 text-white hover:bg-emerald-700" onClick={() => setResumeOpen(true)}>
                      Resume System
                    </Button>
                  ) : (
                    <Button variant="danger" onClick={() => setEstopOpen(true)}>
                      Emergency Stop
                    </Button>
                  )}
                  <Button
                    variant="danger"
                    onClick={() => setDeleteGhOpen(true)}
                    title="Delete Greenhouse"
                    className="bg-red-500/20 text-red-300 border border-red-500/30 hover:bg-red-500/30"
                  >
                    <Trash2 className="h-4 w-4" /> Delete GH
                  </Button>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => prevGh && go(prevGh.id)}
                      aria-label="Previous greenhouse"
                      className="flex h-10 w-9 cursor-pointer items-center justify-center rounded-lg border border-white/25 bg-[#0b2027]/10 text-white backdrop-blur transition hover:bg-[#0b2027]/20"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <span className="rounded-lg bg-[#0b2027]/15 px-3.5 py-2 text-sm font-bold text-white backdrop-blur">
                      {gh.code} of {String(ghs.length).padStart(2, "0")}
                    </span>
                    <button
                      onClick={() => nextGh && go(nextGh.id)}
                      aria-label="Next greenhouse"
                      className="flex h-10 w-9 cursor-pointer items-center justify-center rounded-lg border border-white/25 bg-[#0b2027]/10 text-white backdrop-blur transition hover:bg-[#0b2027]/20"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Crop lifecycle cards */}
                <div className="w-full">
                  <CropCycleTimeline gh={gh} display="cards" className="mb-0" onRefresh={() => cropCycleService.syncCycleFromEsp32(gh.id)} />
                </div>
              </div>
            </div>
          </div>
          {/* ---------------- Crop lifecycle timeline — standalone ---------------- */}
          <GreenhouseTabs active={activeTab} onChange={setActiveTab} />

          {activeTab === "tanaman" && (
            <div className="w-full mt-0">
              {!timelineExpanded ? (
                <button
                  type="button"
                  onClick={() => setTimelineExpanded(true)}
                  className="w-full cursor-pointer rounded-2xl border border-white/10 bg-[#0b2027] p-5 text-left transition hover:border-white/20"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-semibold text-white">Timeline Siklus Tanam</div>
                      <div className="mt-1 text-sm text-slate-400">HST {gh.telemetry.hstDays} hari • Ketuk untuk lihat detail lengkap</div>
                    </div>
                    <span className="text-sm font-semibold text-emerald-300">Lihat →</span>
                  </div>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setTimelineExpanded(false)}
                    className="mb-3 cursor-pointer rounded-lg border border-white/10 bg-white/5 px-4 py-2 text-sm font-semibold text-slate-300 transition hover:bg-white/10"
                  >
                    ← Sembunyikan timeline
                  </button>
                  <CropCycleTimeline gh={gh} display="timeline" onRefresh={() => cropCycleService.syncCycleFromEsp32(gh.id)} />
                </>
              )}
            </div>
          )}

          {/* ---------------- Unified Fertigation Monitoring & Schedules ---------------- */}
          {activeTab === "fertigasi" && (
            <div className="w-full space-y-8">
              <FertigationAlerts alerts={fertigationAlerts} />
              <FertigationQueueDashboard
                complexId={gh.complexId}
                selectedGhId={gh.id}
                onOpenCreate={() => router(`/schedule?complex=${gh.complexId}&gh=${gh.id}`)}
              />

              {/* ---------------- Other Schedules (Kipas, Lampu, Pompa Transfer, Hardware, Semua) ---------------- */}
              <div className="space-y-3 pt-6 border-t border-slate-800/80">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.18em] uppercase text-cyan-400 bg-cyan-500/10 border border-cyan-500/20">
                      Jadwal Otomasi Terpadu
                    </span>
                    <h3 className="mt-1 text-base font-bold text-white">
                      Jadwal Fertigasi, Kipas, Lampu &amp; Pompa — {gh.code}
                    </h3>
                  </div>
                </div>

                <ScheduleContent
                  embedded
                  selectedComplexId={complex.id}
                  selectedGreenhouseId={gh.id}
                  hideFertigationTab={false}
                  defaultTab="fertigation"
                />
              </div>
            </div>
          )}

          {/* ---------------- Charts + plant data ---------------- */}
          {activeTab === "lingkungan" && (
            <div>
              <SectionCard
                title="Environmental Conditions"
                icon={Activity}
                iconTone="green"
                subtitle={
                  selectedDate
                    ? `Mode Arsip • ${selectedDate} (00:00–23:59) • ${gh.code}`
                    : `Real-time monitoring • Measured telemetry from ${gh.code}`
                }
                className="gh-surface overflow-visible !rounded-b-2xl !rounded-t-none !border-x !border-b !border-t-0 !border-emerald-400/30 !bg-[#071c25] !shadow-[0_18px_55px_rgba(2,6,23,0.40)] text-slate-100"
                action={
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex overflow-hidden rounded-xl border border-white/10 bg-black/10 p-0.5">
                      {RANGE_OPTIONS.map((r) => (
                        <button
                          key={r.id}
                          onClick={() => void handleRangeChange(r.id)}
                          className={`cursor-pointer rounded-lg px-3.5 py-2 text-[11px] font-semibold transition ${range === r.id && !selectedDate
                              ? "bg-emerald-400/100 text-white shadow-[0_4px_16px_rgba(16,185,129,.32)]"
                              : "text-slate-300 hover:bg-[#0b2027]/5 hover:text-white"
                            }`}
                        >
                          {r.label}
                        </button>
                      ))}
                    </div>
                    <SmartDatePicker
                      selectedDate={selectedDate}
                      range={range}
                      availableDates={telemetryHistory?.availableDates ?? []}
                      onSelectDate={(ymd) => void handleDateChange(ymd)}
                      onSelectRange={(r) => void handleRangeChange(r)}
                    />
                    <button
                      type="button"
                      onClick={handleExportEnvCsv}
                      title="Export measured environmental telemetry to CSV"
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-3 py-2 text-[11px] font-semibold text-emerald-200 transition hover:border-emerald-400/50 hover:bg-emerald-500/20"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>CSV</span>
                    </button>
                  </div>
                }
              >
                {selectedDate && (
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
                    <div className="flex items-center gap-2 font-mono">
                      <span className="h-2 w-2 rounded-full bg-amber-400" />
                      <span>
                        <strong>Mode Arsip MicroSD:</strong> menampilkan data penuh <strong>{selectedDate} (00:00–23:59)</strong>.
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDateChange("")}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-emerald-400/40 bg-emerald-500/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/30"
                    >
                      <RotateCcw className="h-3 w-3" /> Kembali ke Live Hari Ini
                    </button>
                  </div>
                )}
                {/* Top environmental metric cards — includes first-class Leaf VPD */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
                  {metrics.map((item) => {
                    const itemPoints = (item as unknown as { ranges: Record<RangeId, typeof item.points> }).ranges[range];
                    const itemCurrent = item.id === "vpd" ? (liveVpdObj?.vpdLeafKpa ?? item.current ?? null) : (item.current ?? null);
                    const isWaterTemp = item.id === "waterTemperature";
                    const isFertigation = item.id === "fertigation";
                    const isTank = item.id === "tank";
                    const isVpd = item.id === "vpd";
                    const deltaValue = isArchiveDate
                      ? null
                      : item.id === "temperature"
                        ? gh.telemetry.tempDeltaC
                        : item.id === "humidity"
                          ? gh.telemetry.humidityDeltaPct
                          : null;
                    const iconClass =
                      item.id === "temperature"
                        ? "bg-red-400/100/20 text-red-300 ring-1 ring-red-400/15"
                        : item.id === "waterTemperature"
                          ? "bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-400/15"
                          : item.id === "humidity"
                            ? "bg-blue-400/100/20 text-blue-300 ring-1 ring-blue-400/15"
                            : isVpd
                              ? "bg-violet-500/20 text-violet-300 ring-1 ring-violet-400/20"
                              : item.id === "light"
                                ? "bg-amber-400/100/20 text-amber-300 ring-1 ring-amber-400/15"
                                : item.id === "tank"
                                  ? "bg-indigo-400/20 text-indigo-300 ring-1 ring-indigo-400/15"
                                  : "bg-emerald-400/100/20 text-emerald-300 ring-1 ring-emerald-400/15";

                    const Icon = item.id === "temperature" || item.id === "waterTemperature" ? Thermometer : item.id === "humidity" ? Droplets : isVpd ? Leaf : item.id === "light" ? Sun : isTank ? Waves : Wind;
                    const displayValue = isArchiveDate
                      ? item.id === "tank"
                        ? (item.current !== null ? formatMetricValue(item.current, "tank") : "–")
                        : isVpd
                          ? formatMetricValue(itemCurrent, "vpd")
                          : item.id === "fertigation"
                            ? ""
                            : formatMetricValue(item.current, item.id)
                      : item.id === "waterTemperature"
                        ? formatMetricValue(item.current ?? gh.telemetry.waterTemperatureC, "waterTemperature")
                        : item.id === "temperature"
                          ? formatMetricValue(item.current ?? (gh.telemetry.temperatureC !== gh.telemetry.waterTemperatureC ? gh.telemetry.temperatureC : null), "temperature")
                          : item.id === "humidity"
                            ? formatMetricValue(item.current ?? gh.telemetry.humidityPct, "humidity")
                            : isVpd
                              ? formatMetricValue(itemCurrent, "vpd")
                              : item.id === "light"
                                ? formatMetricValue(item.current ?? gh.telemetry.lightLux, "light")
                                : item.id === "tank"
                                  ? gh.telemetry.tankL !== null ? `${n(gh.telemetry.tankL)}` : "–"
                                  : "";
                    const displayUnit =
                      item.id === "temperature" || item.id === "waterTemperature" ? "°C" : item.id === "humidity" ? "%" : isVpd ? "kPa" : item.id === "light" ? "lux" : item.id === "tank" ? (isArchiveDate ? "%" : "L") : "";

                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => selectMetric(item.id as (typeof METRIC_TABS)[number]["id"])}
                        className={`group relative min-w-0 rounded-2xl p-1 text-left transition-all duration-300 ${
                          item.id === metric
                            ? "border border-emerald-400/30 bg-emerald-500/[0.06] shadow-[0_8px_24px_rgba(0,0,0,0.35),0_0_12px_rgba(16,185,129,0.15)] ring-1 ring-emerald-400/20"
                            : "border border-white/10 bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.04] shadow-[0_4px_16px_rgba(0,0,0,0.25)]"
                        }`}
                      >
                        {/* Specular Top Hairline Reflection */}
                        <div className="absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-white/15 to-transparent" />
                        <div className="flex flex-col justify-between h-full rounded-xl border border-white/5 bg-[#071822]/95 px-3.5 py-3 backdrop-blur-md shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-3">
                              <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl ${iconClass}`}>
                                <Icon className="h-6 w-6" />
                              </span>
                              <div className="min-w-0">
                                <div className="truncate text-[11px] font-medium text-slate-300">
                                  {item.id === "tank" ? "Tank Level" : item.label}
                                </div>
                                <div className="mt-1 flex items-baseline gap-1.5">
                                  {isFertigation ? (
                                    <span className="text-[11px] font-semibold text-emerald-300">Next run {nextSchedule?.time ?? "–"}</span>
                                  ) : (
                                    <>
                                      <span className="text-[22px] font-bold tracking-tight text-white font-mono">{displayValue}</span>
                                      <span className="text-[11px] font-medium text-slate-400">{displayUnit}</span>
                                    </>
                                  )}
                                </div>
                                {item.id === "tank" && (
                                  <div className="mt-0.5 text-[10px] text-slate-400">
                                    {isArchiveDate ? selectedDate : range === "24H" ? "Today" : range}
                                  </div>
                                )}
                                {deltaValue !== null && (
                                  <div className={`mt-2 flex items-center gap-1 text-[10px] font-semibold ${deltaValue >= 0 ? "text-emerald-400" : "text-blue-300"}`}>
                                    {deltaValue >= 0 ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}
                                    {deltaValue > 0 ? "+" : ""}{deltaValue} {item.id === "temperature" ? "°C" : "%"} <span className="font-normal text-slate-400">vs avg</span>
                                  </div>
                                )}
                              </div>
                            </div>
                            {/* sensor_retry_max10 status badge & retry button */}
                            {item.id === "temperature" && (
                              isGh2 ? (
                                <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${item.current !== null ? "border-emerald-400/30 bg-emerald-500/15 text-emerald-300" : "border-slate-600/50 bg-slate-800/70 text-slate-300"}`}>
                                  {item.current !== null ? "SHT31 0x45 OK" : "Standby (0x45)"}
                                </span>
                              ) : (
                                <SensorRetryBadge
                                  sensorId="sensor_dht22"
                                  sensorLabel="SHT31 0x44 Temp"
                                  retryInfo={gh?.telemetry.sensorRetries?.dht22 ?? (telemetrySnapshot?.values?.dht22RetryState ? { state: telemetrySnapshot.values.dht22RetryState as any, retryCount: Number(telemetrySnapshot.values.dht22RetryCount ?? 0), maxRetries: 10 } : null)}
                                  hasValue={item.current !== null}
                                  complexId={complex?.id ?? ""}
                                  ghId={gh?.id ?? ""}
                                />
                              )
                            )}
                            {item.id === "humidity" && (
                              isGh2 ? (
                                <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${item.current !== null ? "border-emerald-400/30 bg-emerald-500/15 text-emerald-300" : "border-slate-600/50 bg-slate-800/70 text-slate-300"}`}>
                                  {item.current !== null ? "SHT31 0x45 OK" : "Standby (0x45)"}
                                </span>
                              ) : (
                                <SensorRetryBadge
                                  sensorId="sensor_dht22"
                                  sensorLabel="SHT31 0x44 RH"
                                  retryInfo={gh?.telemetry.sensorRetries?.dht22 ?? (telemetrySnapshot?.values?.dht22RetryState ? { state: telemetrySnapshot.values.dht22RetryState as any, retryCount: Number(telemetrySnapshot.values.dht22RetryCount ?? 0), maxRetries: 10 } : null)}
                                  hasValue={item.current !== null}
                                  complexId={complex?.id ?? ""}
                                  ghId={gh?.id ?? ""}
                                />
                              )
                            )}
                            {item.id === "waterTemperature" && (
                              <SensorRetryBadge
                                sensorId="temp_ds18b20"
                                sensorLabel="DS18B20 Water Temp"
                                retryInfo={gh?.telemetry.sensorRetries?.ds18b20 ?? (telemetrySnapshot?.values?.ds18b20RetryState ? { state: telemetrySnapshot.values.ds18b20RetryState as any, retryCount: Number(telemetrySnapshot.values.ds18b20RetryCount ?? 0), maxRetries: 10 } : null)}
                                hasValue={item.current !== null}
                                complexId={complex?.id ?? ""}
                                ghId={gh?.id ?? ""}
                              />
                            )}
                            {item.id === "light" && (
                              <SensorRetryBadge
                                sensorId="sensor_light"
                                sensorLabel="Light Sensor"
                                retryInfo={gh?.telemetry.sensorRetries?.light ?? (telemetrySnapshot?.values?.lightRetryState ? { state: telemetrySnapshot.values.lightRetryState as any, retryCount: Number(telemetrySnapshot.values.lightRetryCount ?? 0), maxRetries: 10 } : null)}
                                hasValue={item.current !== null}
                                complexId={complex?.id ?? ""}
                                ghId={gh?.id ?? ""}
                              />
                            )}
                          </div>
                          <div className="mt-2 h-[44px] overflow-hidden">
                            <AreaChart points={itemPoints} color={item.color} height={44} compact={true} />
                          </div>
                          <div className="mt-1 text-[10px] font-medium text-slate-300 truncate font-mono">
                            {item.min !== null && item.max !== null
                              ? `${formatMetricValue(item.min, item.id)} – ${formatMetricValue(item.max, item.id)} ${item.id === "light" ? "klux" : item.unit}`
                              : "–"}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Advanced Agronomic Microclimate Intelligence Bar (Always Visible in Matrix & Single Modes) */}
                <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
                  {/* Card 1: Climate Compliance / Time-in-Range Score */}
                  <div className="rounded-2xl border border-white/10 bg-[#061822]/90 p-3.5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.06)]">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Climate Compliance ({range})</span>
                      <span className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-bold ${
                        agronomicIntel.overallScore === null
                          ? "bg-slate-800 text-slate-400"
                          : agronomicIntel.overallScore >= 80
                          ? "bg-emerald-500/20 text-emerald-300"
                          : agronomicIntel.overallScore >= 55
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-rose-500/20 text-rose-300"
                      }`}>
                        {agronomicIntel.overallScore !== null ? `${agronomicIntel.overallScore}% Optimal` : "Menunggu Data"}
                      </span>
                    </div>
                    <div className="mt-2.5 space-y-2">
                      {[
                        { label: "Temp (20–28°C)", tir: agronomicIntel.tempTir },
                        { label: "RH (60–80%)", tir: agronomicIntel.humTir },
                        { label: "VPD (0.8–1.2)", tir: agronomicIntel.vpdTir },
                      ].map((row) => (
                        <div key={row.label}>
                          <div className="flex items-center justify-between text-[10px] font-mono">
                            <span className="text-slate-300">{row.label}</span>
                            <span className="text-slate-400">
                              {row.tir.optimalPct !== null ? `${row.tir.optimalPct}% ok` : "–"}
                              {row.tir.highPct ? ` · ${row.tir.highPct}% hi` : ""}
                              {row.tir.lowPct ? ` · ${row.tir.lowPct}% lo` : ""}
                            </span>
                          </div>
                          <div className="mt-1 flex h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                            {row.tir.optimalPct !== null && (
                              <>
                                <div className="bg-sky-400" style={{ width: `${row.tir.lowPct ?? 0}%` }} title={`Di bawah target: ${row.tir.lowPct}%`} />
                                <div className="bg-emerald-400" style={{ width: `${row.tir.optimalPct}%` }} title={`Optimal: ${row.tir.optimalPct}%`} />
                                <div className="bg-rose-400" style={{ width: `${row.tir.highPct ?? 0}%` }} title={`Di atas target: ${row.tir.highPct}%`} />
                              </>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Card 2: Live Leaf VPD & Dew Point Condensation Guard */}
                  <div className="rounded-2xl border border-white/10 bg-[#061822]/90 p-3.5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.06)]">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">VPD &amp; Dew Point Guard</span>
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        liveDewMarginC === null
                          ? "bg-slate-800 text-slate-400"
                          : liveDewMarginC < 1.5
                          ? "bg-rose-500/20 text-rose-300"
                          : liveDewMarginC < 3.0
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-emerald-500/20 text-emerald-300"
                      }`}>
                        {liveDewMarginC === null
                          ? "Standby"
                          : liveDewMarginC < 1.5
                          ? "Risiko Embun!"
                          : liveDewMarginC < 3.0
                          ? "Waspada Lembap"
                          : "Aman Embun"}
                      </span>
                    </div>
                    <div className="mt-2.5 grid grid-cols-3 gap-2 font-mono">
                      <div>
                        <div className="text-[9px] text-slate-500">Leaf VPD</div>
                        <div className="text-base font-extrabold text-violet-300">
                          {liveVpdObj?.vpdLeafKpa != null ? `${liveVpdObj.vpdLeafKpa.toFixed(2)}` : "–"}
                          <span className="ml-0.5 text-[9px] font-normal text-slate-400">kPa</span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[9px] text-slate-500">Dew Point</div>
                        <div className="text-base font-extrabold text-sky-300">
                          {liveDewPointC !== null ? `${liveDewPointC.toFixed(1)}` : "–"}
                          <span className="ml-0.5 text-[9px] font-normal text-slate-400">°C</span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[9px] text-slate-500">Dew Margin</div>
                        <div className="text-base font-extrabold text-white">
                          {liveDewMarginC !== null ? `+${liveDewMarginC.toFixed(1)}` : "–"}
                          <span className="ml-0.5 text-[9px] font-normal text-slate-400">°C</span>
                        </div>
                      </div>
                    </div>
                    <div className="mt-2.5">
                      <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                        <div className="flex h-full w-full">
                          <div className="w-[20%] bg-sky-500/70" />
                          <div className="w-[20%] bg-emerald-400/70" />
                          <div className="w-[20%] bg-green-500" />
                          <div className="w-[20%] bg-amber-500/80" />
                          <div className="w-[20%] bg-rose-500/80" />
                        </div>
                        {liveVpdObj?.vpdLeafKpa != null && (
                          <span
                            className="absolute top-1/2 h-3 w-1 -translate-y-1/2 rounded-full bg-white shadow-[0_0_6px_#fff]"
                            style={{ left: `calc(${Math.max(0, Math.min(100, (liveVpdObj.vpdLeafKpa / 2.0) * 100))}% - 2px)` }}
                          />
                        )}
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[9px] text-slate-400">
                        <span>{liveVpdObj?.zoneLabel ?? "Sensor standby"}</span>
                        <button
                          type="button"
                          onClick={() => { selectMetric("vpd"); setChartViewMode("single"); }}
                          className="cursor-pointer font-semibold text-violet-300 hover:underline"
                        >
                          Grafik VPD →
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Card 3: Day-Night DIF, GDD & Hourly Rate of Change */}
                  <div className="rounded-2xl border border-white/10 bg-[#061822]/90 p-3.5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.06)]">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">DIF Siang/Malam &amp; Laju</span>
                      <span className="rounded-full bg-white/5 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                        GDD₁₀: {agronomicIntel.dif.gddBase10 !== null ? `${agronomicIntel.dif.gddBase10}` : "–"}
                      </span>
                    </div>
                    <div className="mt-2.5 grid grid-cols-3 gap-2 font-mono">
                      <div>
                        <div className="text-[9px] text-slate-500">Siang (06–18)</div>
                        <div className="text-sm font-bold text-amber-300">
                          {agronomicIntel.dif.dayAvgC !== null ? `${agronomicIntel.dif.dayAvgC}°C` : "–"}
                        </div>
                      </div>
                      <div>
                        <div className="text-[9px] text-slate-500">Malam (18–06)</div>
                        <div className="text-sm font-bold text-sky-300">
                          {agronomicIntel.dif.nightAvgC !== null ? `${agronomicIntel.dif.nightAvgC}°C` : "–"}
                        </div>
                      </div>
                      <div>
                        <div className="text-[9px] text-slate-500">DIF</div>
                        <div className="text-sm font-bold text-white">
                          {agronomicIntel.dif.difC !== null ? `${agronomicIntel.dif.difC > 0 ? "+" : ""}${agronomicIntel.dif.difC}°C` : "–"}
                        </div>
                      </div>
                    </div>
                    <div className="mt-2 flex items-center justify-between border-t border-white/5 pt-2 text-[10px] font-mono">
                      <span className="text-slate-400">
                        ΔT/jam:{" "}
                        <strong className={agronomicIntel.tempRatePerH === null ? "text-slate-500" : agronomicIntel.tempRatePerH > 0 ? "text-amber-300" : "text-sky-300"}>
                          {agronomicIntel.tempRatePerH !== null ? `${agronomicIntel.tempRatePerH > 0 ? "+" : ""}${agronomicIntel.tempRatePerH}°C` : "–"}
                        </strong>
                      </span>
                      <span className="text-slate-400">
                        ΔRH/jam:{" "}
                        <strong className="text-slate-200">
                          {agronomicIntel.humRatePerH !== null ? `${agronomicIntel.humRatePerH > 0 ? "+" : ""}${agronomicIntel.humRatePerH}%` : "–"}
                        </strong>
                      </span>
                    </div>
                    <div className="mt-1 truncate text-[9px] text-slate-500">{agronomicIntel.dif.difInterpretation}</div>
                  </div>

                  {/* Card 4: DLI & Cross-GH Delta (GH 1 vs GH 2) */}
                  <div className="rounded-2xl border border-white/10 bg-[#061822]/90 p-3.5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.06)]">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">DLI &amp; Komparasi Zona</span>
                      <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                        {complexGhs.length > 1 ? "2-GH Mode" : "1-GH Mode"}
                      </span>
                    </div>
                    <div className="mt-2.5 flex items-baseline justify-between font-mono">
                      <div>
                        <div className="text-[9px] text-slate-500">Daily Light Integral (DLI)</div>
                        <div className="text-base font-extrabold text-amber-300">
                          {agronomicIntel.dliMol !== null ? `${agronomicIntel.dliMol.toFixed(1)}` : "–"}
                          <span className="ml-1 text-[9px] font-normal text-slate-400">mol/m²/d</span>
                        </div>
                      </div>
                      <span className="text-[9px] text-slate-500">{agronomicIntel.dliMol !== null ? "BH1750 Live" : "BH1750 Standby"}</span>
                    </div>
                    <div className="mt-2 border-t border-white/5 pt-2 text-[10px] font-mono">
                      {(() => {
                        if (isArchiveDate) {
                          return <span className="text-slate-400">Mode Arsip ({selectedDate}) — komparasi lintas-GH live nonaktif.</span>;
                        }
                        if (complexGhs.length < 2) {
                          return <span className="text-slate-400">Zona 1 aktif (GY-SHT31 0x44). Zona 2 siap ekspansi (0x45).</span>;
                        }
                        const peerGh = complexGhs[isGh2 ? 0 : 1];
                        const myT = liveAirTempC;
                        const peerT = peerGh?.telemetry.temperatureC ?? null;
                        const myRh = liveHumidityPct;
                        const peerRh = peerGh?.telemetry.humidityPct ?? null;
                        if (myT === null || peerT === null) {
                          return (
                            <span className="text-slate-400">
                              vs {peerGh?.code}: <span className="text-slate-300">Sensor {isGh2 ? "0x44" : "0x45"} standby</span>
                            </span>
                          );
                        }
                        const dT = Number((myT - peerT).toFixed(1));
                        const dRh = myRh !== null && peerRh !== null ? Math.round(myRh - peerRh) : null;
                        return (
                          <div className="flex items-center justify-between text-slate-300">
                            <span>vs {peerGh?.code}:</span>
                            <span>
                              ΔT <strong className="text-white">{dT > 0 ? `+${dT}` : dT}°C</strong>
                              {dRh !== null ? <> · ΔRH <strong className="text-sky-300">{dRh > 0 ? `+${dRh}` : dRh}%</strong></> : null}
                            </span>
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                </div>

                {/* Environmental 24H Enclosure with Double-Bezel Luxury Glassmorphism */}
                <div className="mt-5 rounded-[1.75rem] p-1.5 border border-white/10 bg-gradient-to-b from-white/[0.08] to-white/[0.02] shadow-[0_24px_48px_-12px_rgba(0,0,0,0.5)]">
                  <div className="rounded-[calc(1.75rem-0.375rem)] border border-white/5 bg-[#071720]/95 backdrop-blur-xl p-4 sm:p-6 shadow-[inset_0_1px_1px_rgba(255,255,255,0.12)]">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-400/10">
                          <Activity className="h-5 w-5" />
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2.5">
                            <h3 className="text-[17px] font-bold tracking-tight text-white">
                              {isArchiveDate ? `Environmental · ${selectedDate}` : range === "24H" ? "Environmental 24H" : `Environmental ${range}`}
                            </h3>
                            {(metric === "temperature" || metric === "humidity") && (
                              isGh2 ? (
                                <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${activeCurrent !== null ? "border-emerald-400/30 bg-emerald-500/15 text-emerald-300" : "border-slate-600/50 bg-slate-800/70 text-slate-300"}`}>
                                  {activeCurrent !== null ? "GY-SHT31 0x45" : "Standby (0x45)"}
                                </span>
                              ) : (
                                <SensorRetryBadge
                                  sensorId="sensor_dht22"
                                  sensorLabel="GY-SHT31 0x44"
                                  retryInfo={gh?.telemetry.sensorRetries?.dht22 ?? (telemetrySnapshot?.values?.dht22RetryState ? { state: telemetrySnapshot.values.dht22RetryState as any, retryCount: Number(telemetrySnapshot.values.dht22RetryCount ?? 0), maxRetries: 10 } : null)}
                                  hasValue={activeCurrent !== null}
                                  complexId={complex?.id ?? ""}
                                  ghId={gh?.id ?? ""}
                                />
                              )
                            )}
                            {metric === "waterTemperature" && (
                              <SensorRetryBadge
                                sensorId="temp_ds18b20"
                                sensorLabel="DS18B20"
                                retryInfo={gh?.telemetry.sensorRetries?.ds18b20 ?? (telemetrySnapshot?.values?.ds18b20RetryState ? { state: telemetrySnapshot.values.ds18b20RetryState as any, retryCount: Number(telemetrySnapshot.values.ds18b20RetryCount ?? 0), maxRetries: 10 } : null)}
                                hasValue={activeCurrent !== null}
                                complexId={complex?.id ?? ""}
                                ghId={gh?.id ?? ""}
                              />
                            )}
                            {metric === "light" && (
                              <SensorRetryBadge
                                sensorId="sensor_light"
                                sensorLabel="Light"
                                retryInfo={gh?.telemetry.sensorRetries?.light ?? (telemetrySnapshot?.values?.lightRetryState ? { state: telemetrySnapshot.values.lightRetryState as any, retryCount: Number(telemetrySnapshot.values.lightRetryCount ?? 0), maxRetries: 10 } : null)}
                                hasValue={activeCurrent !== null}
                                complexId={complex?.id ?? ""}
                                ghId={gh?.id ?? ""}
                              />
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-[11px] text-slate-500 font-mono">Temperature, Humidity, Light, Tank Level and Fertigation • {gh?.code}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="flex overflow-hidden rounded-lg border border-white/10 bg-black/20 p-0.5">
                          <button
                            type="button"
                            onClick={() => setChartViewMode("matrix")}
                            className={`rounded-md px-3 py-1.5 text-[10px] font-semibold transition ${chartViewMode === "matrix"
                                ? "bg-emerald-500 text-white shadow-sm"
                                : "text-slate-400 hover:text-white"
                              }`}
                          >
                            Matrix Grid
                          </button>
                          <button
                            type="button"
                            onClick={() => setChartViewMode("single")}
                            className={`rounded-md px-3 py-1.5 text-[10px] font-semibold transition ${chartViewMode === "single"
                                ? "bg-emerald-500 text-white shadow-sm"
                                : "text-slate-400 hover:text-white"
                              }`}
                          >
                            Single Focus
                          </button>
                        </div>
                        {chartViewMode === "single" && (
                          <select
                            value={combinedTelemetryMode ? "__combined__" : metric}
                            onChange={(e) => {
                              if (e.target.value === "__combined__") {
                                toggleCombinedTelemetry(true);
                              } else {
                                selectMetric(e.target.value as (typeof METRIC_TABS)[number]["id"]);
                              }
                            }}
                            className="h-9 rounded-lg border border-emerald-400/40 bg-[#0b252f] px-3 text-[11px] font-semibold text-white outline-none focus:border-emerald-400 font-mono"
                          >
                            <option value="__combined__">✦ Telemetri Gabungan (Multi-Sensor)</option>
                            {METRIC_TABS.map((tab) => <option key={tab.id} value={tab.id}>{tab.label}</option>)}
                          </select>
                        )}
                        <div className="flex overflow-hidden rounded-lg border border-white/10 bg-black/10 p-0.5">
                          <button
                            type="button"
                            onClick={() => setChartSmoothingMode("live")}
                            className={`cursor-pointer rounded-md px-3 py-1.5 text-[10px] font-semibold transition ${
                              chartSmoothingMode === "live"
                                ? "bg-emerald-500 text-white shadow-sm"
                                : "text-slate-300 hover:text-white"
                            }`}
                            title="Raw 5-minute measured buckets"
                          >
                            ● Live
                          </button>
                          <button
                            type="button"
                            onClick={() => setChartSmoothingMode("avg")}
                            className={`cursor-pointer rounded-md px-3 py-1.5 text-[10px] font-semibold transition ${
                              chartSmoothingMode === "avg"
                                ? "bg-emerald-500 text-white shadow-sm"
                                : "text-slate-300 hover:text-white"
                            }`}
                            title="Smoothed 1-hour rolling average curve"
                          >
                            Hourly Avg
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Unified Advanced Toolbar for Environmental 24H (Works in BOTH Matrix Grid & Single Focus) */}
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#030e14]/75 px-3 py-2">
                      {/* Left: Quick Time Window Zoom (24H) + Active Filter */}
                      <div className="flex flex-wrap items-center gap-2">
                        {range === "24H" && (
                          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/30 p-0.5">
                            {([3, 6, 12, 24] as const).map((hrs) => (
                              <button
                                key={`win-${hrs}`}
                                type="button"
                                onClick={() => setWindowHours(hrs)}
                                className={`cursor-pointer rounded-md px-2 py-1 font-mono text-[10px] font-semibold transition ${
                                  windowHours === hrs
                                    ? "bg-emerald-500/90 text-white shadow-sm"
                                    : "text-slate-400 hover:text-white"
                                }`}
                                title={hrs === 24 ? "Tampilkan penuh 24 jam" : `Fokus ${hrs} jam terakhir`}
                              >
                                {hrs}H
                              </button>
                            ))}
                          </div>
                        )}

                        {chartViewMode === "matrix" && (
                          <>
                            <button
                              type="button"
                              onClick={() => setMatrixActiveOnly((v) => !v)}
                              className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-semibold transition ${
                                matrixActiveOnly
                                  ? "border border-emerald-400/40 bg-emerald-500/15 text-emerald-200"
                                  : "border border-white/10 bg-white/5 text-slate-400 hover:text-white"
                              }`}
                              title="Sembunyikan grafik sensor yang sedang standby/belum terpasang"
                            >
                              <span className={`h-1.5 w-1.5 rounded-full ${matrixActiveOnly ? "bg-emerald-400" : "bg-slate-500"}`} />
                              <span>{matrixActiveOnly ? "Sensor Aktif Saja" : `Semua Grafik (${metrics.length})`}</span>
                            </button>

                            <div className="flex items-center gap-0.5 rounded-lg border border-white/10 bg-black/30 p-0.5">
                              {([
                                { id: "3col", label: "3-Col" },
                                { id: "2col", label: "2-Col" },
                                { id: "1col", label: "Lebar" },
                              ] as const).map((opt) => (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => setMatrixLayout(opt.id)}
                                  className={`cursor-pointer rounded-md px-2 py-1 font-mono text-[10px] font-semibold transition ${
                                    matrixLayout === opt.id
                                      ? "bg-emerald-500/90 text-white"
                                      : "text-slate-400 hover:text-white"
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          </>
                        )}
                      </div>

                      {/* Right: Layer Toggles (Target Band, Confidence Ribbon, Events, vs Kemarin, Auto-Cycle) */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setShowTargetBand((v) => !v)}
                          className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-semibold transition ${
                            showTargetBand
                              ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 shadow-sm"
                              : "border border-white/10 bg-white/5 text-slate-400 hover:text-white"
                          }`}
                          title="Tampilkan koridor target agronomis pada grafik"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                          <span>Target Band</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setShowConfidenceEnvelope((v) => !v)}
                          className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-semibold transition ${
                            showConfidenceEnvelope
                              ? "border border-teal-500/40 bg-teal-500/15 text-teal-300 shadow-sm"
                              : "border border-white/10 bg-white/5 text-slate-400 hover:text-white"
                          }`}
                          title="Tampilkan pita statistik Min/Avg/Max (Confidence Ribbon)"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-teal-400" />
                          <span>Confidence</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setShowChartEvents((v) => !v)}
                          className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-semibold transition ${
                            showChartEvents
                              ? "border border-sky-500/40 bg-sky-500/15 text-sky-300 shadow-sm"
                              : "border border-white/10 bg-white/5 text-slate-400 hover:text-white"
                          }`}
                          title="Tampilkan penanda jadwal & fertigasi di garis grafik"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
                          <span>Events ({chartEvents.length})</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setShowActuatorStrip((v) => !v)}
                          className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-semibold transition ${
                            showActuatorStrip
                              ? "border border-cyan-500/40 bg-cyan-500/15 text-cyan-300 shadow-sm"
                              : "border border-white/10 bg-white/5 text-slate-400 hover:text-white"
                          }`}
                          title="Tampilkan strip nyala aktuator (Blower/Lampu/Fertigasi) di dasar grafik"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-cyan-400" />
                          <span>Aktuator</span>
                        </button>

                        {chartViewMode === "single" && range === "24H" && (
                          <button
                            type="button"
                            onClick={() => setCompareYesterday((v) => !v)}
                            className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-semibold transition ${
                              compareYesterday
                                ? "border border-amber-500/40 bg-amber-500/15 text-amber-300 shadow-sm"
                                : "border border-white/10 bg-white/5 text-slate-400 hover:text-white"
                            }`}
                            title="Bandingkan kurva hari ini dengan data kemarin dari MicroSD"
                          >
                            <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                            <span>{yesterdayLoading ? "Memuat..." : "vs Kemarin"}</span>
                          </button>
                        )}

                        {chartViewMode === "single" && (
                          <button
                            type="button"
                            onClick={() => setMetricCarouselLocked((v) => !v)}
                            className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-semibold transition ${
                              !metricCarouselLocked
                                ? "border border-violet-500/40 bg-violet-500/15 text-violet-300 shadow-sm"
                                : "border border-white/10 bg-white/5 text-slate-400 hover:text-white"
                            }`}
                            title="Putar otomatis antar-parameter setiap 5 detik (Mode Kiosk)"
                          >
                            <span className={`h-1.5 w-1.5 rounded-full ${!metricCarouselLocked ? "bg-violet-400 animate-pulse" : "bg-slate-500"}`} />
                            <span>{!metricCarouselLocked ? "Auto-Cycle ON" : "Auto-Cycle"}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {chartViewMode === "matrix" ? (
                      <EnvironmentalMatrixGrid
                        metrics={metrics as any}
                        range={range}
                        telemetrySnapshot={isArchiveDate ? null : telemetrySnapshot}
                        selectedDate={selectedDate}
                        complexId={complex?.id ?? ""}
                        ghId={gh?.id ?? ""}
                        smoothingMode={chartSmoothingMode}
                        windowHours={windowHours}
                        showTargetBand={showTargetBand}
                        showEnvelope={showConfidenceEnvelope}
                        showActuatorStrip={showActuatorStrip}
                        layoutMode={matrixLayout}
                        sharedZoomRange={sharedZoomRange}
                        onZoomRangeChange={setSharedZoomRange}
                        onDrillDownDate={(isoDate) => {
                          toast(`Membuka detail 24H: ${isoDate}`, "info");
                          void handleDateChange(isoDate);
                        }}
                        events={showChartEvents ? chartEvents : undefined}
                        activeOnly={matrixActiveOnly}
                        onFocusMetric={(id) => {
                          selectMetric(id);
                          setChartViewMode("single");
                        }}
                        onInteractionChange={(activeInter) => {
                          if (activeInter) setMetricCarouselLocked(true);
                        }}
                        isBackfilling={stream.isBackfilling}
                      />
                    ) : (
                      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
                        <div className="min-w-0 rounded-2xl border border-white/10 bg-slate-900/60 p-1.5 shadow-2xl backdrop-blur-md">
                          <div className="flex flex-col justify-between h-full rounded-xl border border-white/5 bg-[#06171f]/95 p-3.5 backdrop-blur-md shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]">
                            {/* Multi-Series Overlay & Combined Telemetry Bar */}
                            <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-white/5 bg-[#030e14]/60 px-3 py-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => toggleCombinedTelemetry()}
                                  className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold transition cursor-pointer ${
                                    combinedTelemetryMode
                                      ? "border border-emerald-400/60 bg-emerald-500/20 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.28)]"
                                      : "border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                                  }`}
                                  title="Gabungkan seluruh sensor aktif dalam satu grafik multi-skala"
                                >
                                  <span>✦</span>
                                  <span>{combinedTelemetryMode ? "Gabungan ON" : "Gabungan"}</span>
                                </button>
                                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                                  |
                                </span>
                                {availableOverlays.map((candidate) => {
                                  const isSelected = selectedOverlays.includes(candidate.id);
                                  const hasMeasured = measuredMetricIds.includes(candidate.id);
                                  return (
                                    <button
                                      key={`overlay-pill-${candidate.id}`}
                                      type="button"
                                      onClick={() => {
                                        setSelectedOverlays((prev) => {
                                          const next = prev.includes(candidate.id)
                                            ? prev.filter((id) => id !== candidate.id)
                                            : [...prev, candidate.id];
                                          if (next.length === 0) setCombinedTelemetryMode(false);
                                          return next;
                                        });
                                      }}
                                      className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold transition cursor-pointer ${
                                        isSelected
                                          ? "shadow-sm ring-1"
                                          : hasMeasured
                                            ? "border border-white/15 bg-white/5 text-slate-300 hover:border-white/30 hover:text-white"
                                            : "border border-white/5 bg-white/[0.02] text-slate-500 hover:border-white/15 hover:text-slate-300"
                                      }`}
                                      style={
                                        isSelected
                                          ? {
                                              backgroundColor: `${candidate.color}22`,
                                              borderColor: `${candidate.color}66`,
                                              color: "#ffffff",
                                              boxShadow: `0 0 10px ${candidate.color}22`,
                                            }
                                          : undefined
                                      }
                                    >
                                      <span
                                        className="h-1.5 w-1.5 rounded-full"
                                        style={{ backgroundColor: candidate.color, opacity: hasMeasured || isSelected ? 1 : 0.4 }}
                                      />
                                      <span>{candidate.label}</span>
                                      <span className="text-[9px] opacity-70">({candidate.unit})</span>
                                    </button>
                                  );
                                })}
                                {selectedOverlays.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setCombinedTelemetryMode(false);
                                      setSelectedOverlays([]);
                                    }}
                                    className="ml-1 text-[9px] font-medium text-slate-400 hover:text-white underline cursor-pointer"
                                  >
                                    Clear
                                  </button>
                                )}
                              </div>

                              <div className="flex items-center gap-2 font-mono text-[10px] text-slate-400">
                                {activeExtremes.maxVal !== null && (
                                  <span>
                                    Peak <strong className="text-rose-300">{formatMetricValue(activeExtremes.maxVal, active?.id)}{active?.unit}</strong>
                                    {activeExtremes.maxTime ? <span className="text-slate-500"> @{activeExtremes.maxTime}</span> : null}
                                  </span>
                                )}
                                {activeExtremes.minVal !== null && (
                                  <span>
                                    Low <strong className="text-sky-300">{formatMetricValue(activeExtremes.minVal, active?.id)}{active?.unit}</strong>
                                    {activeExtremes.minTime ? <span className="text-slate-500"> @{activeExtremes.minTime}</span> : null}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center justify-between px-1 text-[10px] text-slate-400">
                              <span>
                                {combinedTelemetryMode || selectedOverlays.length > 0
                                  ? `Telemetri Gabungan (${1 + selectedOverlays.length} sensor: ${[active?.label, ...activeOverlays.filter((o) => !o.metricId.endsWith("_yesterday")).map((o) => o.label)].filter(Boolean).join(" · ")})`
                                  : active
                                    ? `${active.label} (${active.unit})`
                                    : ""}
                              </span>
                              <span className="font-mono">
                                {range === "30D"
                                  ? "30 Days (90 pts)"
                                  : range === "7D"
                                    ? "7 Days (168 pts)"
                                    : selectedDate
                                      ? `Date: ${selectedDate}${windowHours < 24 ? ` · Last ${windowHours}H` : ""}`
                                      : windowHours < 24
                                        ? `Last ${windowHours} Hours (${chartSmoothingMode === "avg" ? "1h Avg" : "5m Live"})`
                                        : `24 Hours (${chartSmoothingMode === "avg" ? "1h Avg" : "5m Live"})`}
                              </span>
                            </div>
                            <div className="mt-1 h-[245px]">
                              {active && (
                                <AreaChart
                                  key={`${gh?.id ?? ""}-${metric}-${range}-${windowHours}-${chartSmoothingMode}-${selectedDate}-${combinedTelemetryMode ? "comb" : "sgl"}`}
                                  points={activePoints}
                                  color={active.color || "#22d3a1"}
                                  height={245}
                                  unit={active.unit}
                                  metricId={active.id}
                                  metricLabel={active.label}
                                  sensorName={sensorForMetric(active.id)}
                                  activeOverlays={activeOverlays}
                                  targetBand={showTargetBand && !combinedTelemetryMode ? getTargetBand(active.id) : undefined}
                                  showEnvelope={showConfidenceEnvelope}
                                  showActuatorStrip={showActuatorStrip}
                                  sharedZoomRange={sharedZoomRange}
                                  onZoomRangeChange={setSharedZoomRange}
                                  onSlotClick={
                                    range !== "24H"
                                      ? (_slot, pt) => {
                                          if (pt?.isoDate) {
                                            toast(`Membuka detail 24H: ${pt.isoDate}`, "info");
                                            void handleDateChange(pt.isoDate);
                                          }
                                        }
                                      : undefined
                                  }
                                  multiSeries={metrics.map((m) => ({
                                    id: m.id,
                                    label: m.label,
                                    unit: m.unit,
                                    color: m.color,
                                    points: range === "24H"
                                      ? sliceRecentHoursWindow((m as unknown as { ranges: Record<RangeId, typeof m.points> }).ranges[range] ?? [], windowHours)
                                      : (m as unknown as { ranges: Record<RangeId, typeof m.points> }).ranges[range],
                                    sensorName: sensorForMetric(m.id),
                                  }))}
                                  events={showChartEvents ? chartEvents : undefined}
                                  selectedDate={selectedDate}
                                  enableTooltip={true}
                                  enableZoom={true}
                                  onInteractionChange={(activeInter) => {
                                    if (activeInter) setMetricCarouselLocked(true);
                                  }}
                                  isBackfilling={stream.isBackfilling}
                                />
                              )}
                            </div>
                            <div className="mt-1 flex items-center justify-between text-[9px] text-slate-500 font-mono">
                              {(() => {
                                if (activePoints.length < 2) {
                                  return range === "30D"
                                    ? ["-30d", "-24d", "-18d", "-12d", "-6d", "Today"].map((t) => <span key={t}>{t}</span>)
                                    : range === "7D"
                                      ? ["-6d", "-5d", "-4d", "-3d", "-2d", "Today"].map((t) => <span key={t}>{t}</span>)
                                      : ["00:00", "05:00", "10:00", "14:00", "19:00", "23:55"].map((t) => <span key={t}>{t}</span>);
                                }
                                const zS = sharedZoomRange ? Math.max(0, Math.min(activePoints.length - 1, sharedZoomRange[0])) : 0;
                                const zE = sharedZoomRange ? Math.max(zS + 1, Math.min(activePoints.length - 1, sharedZoomRange[1])) : activePoints.length - 1;
                                return [0, 0.2, 0.4, 0.6, 0.8, 1].map((frac, i) => {
                                  const ptIdx = Math.min(zE, Math.max(zS, Math.round(zS + frac * (zE - zS))));
                                  const rawLbl = activePoints[ptIdx]?.label || "";
                                  const lbl = range !== "24H" && !sharedZoomRange ? rawLbl.split(" ")[0] : rawLbl;
                                  return <span key={`xtick-${i}`}>{lbl}</span>;
                                });
                              })()}
                            </div>
                          </div>
                        </div>

                        {/* Live Profile Panel & Microclimate VPD Card */}
                        <div className="flex flex-col gap-3">
                          <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-[#071a22] p-5 shadow-2xl backdrop-blur-md">
                            <div className="absolute inset-0 bg-[radial-gradient(circle_at_85%_15%,rgba(30,100,79,.22),transparent_45%),radial-gradient(circle_at_20%_85%,rgba(16,185,129,.10),transparent_42%)]" />
                            <div className="relative z-10">
                              <div className="flex items-center gap-2">
                                <Sprout className="h-6 w-6 text-emerald-400" />
                                <div>
                                  <div className="text-[17px] font-bold text-white">
                                    {combinedTelemetryMode || selectedOverlays.length > 0
                                      ? "Telemetri Gabungan"
                                      : isArchiveDate
                                        ? "Archive Profile"
                                        : "Live Profile"}
                                  </div>
                                  <div className="text-[10px] text-slate-400">
                                    {combinedTelemetryMode || selectedOverlays.length > 0
                                      ? `${1 + selectedOverlays.length} sensor aktif · ${isArchiveDate ? selectedDate : range}`
                                      : isArchiveDate
                                        ? `Closing · ${selectedDate}`
                                        : range === "24H"
                                          ? "Current Reading"
                                          : `Latest (${range})`}
                                  </div>
                                </div>
                              </div>

                              {(combinedTelemetryMode || selectedOverlays.length > 0) && active ? (
                                <div className="mt-4 space-y-2">
                                  {[active.id, ...selectedOverlays].map((mId) => {
                                    const mObj = metrics.find((x) => x.id === mId);
                                    if (!mObj) return null;
                                    const liveVal =
                                      mObj.id === "vpd"
                                        ? (liveVpdObj?.vpdLeafKpa ?? mObj.current ?? null)
                                        : isArchiveDate
                                          ? (mObj.current ?? null)
                                          : ((telemetrySnapshot ? currentForMetric(telemetrySnapshot.samples ?? [], mObj.id, telemetrySnapshot) : null) ?? mObj.current ?? null);
                                    return (
                                      <div
                                        key={`comb-row-${mObj.id}`}
                                        className="flex items-center justify-between rounded-xl border border-white/10 bg-[#05141c]/80 px-3 py-2"
                                      >
                                        <div className="flex items-center gap-2 min-w-0">
                                          <span
                                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                                            style={{ backgroundColor: mObj.color }}
                                          />
                                          <div className="min-w-0">
                                            <div className="truncate text-[11px] font-semibold text-white">{mObj.label}</div>
                                            <div className="font-mono text-[9px] text-slate-400">
                                              {mObj.min !== null && mObj.max !== null
                                                ? `${formatMetricValue(mObj.min, mObj.id)} – ${formatMetricValue(mObj.max, mObj.id)} ${mObj.unit}`
                                                : "Standby"}
                                            </div>
                                          </div>
                                        </div>
                                        <div className="text-right font-mono">
                                          <span className="text-sm font-extrabold text-white">
                                            {formatMetricValue(liveVal, mObj.id)}
                                          </span>
                                          {liveVal !== null && (
                                            <span className="ml-0.5 text-[10px] text-slate-400">{mObj.unit}</span>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : (
                                <>
                                  <div className="mt-7 flex items-end gap-1.5">
                                    <span className="text-[46px] font-extrabold leading-none tracking-tight text-white font-mono">
                                      {formatMetricValue(activeCurrent, active?.id)}
                                    </span>
                                    {activeCurrent !== null && <span className="pb-1 text-sm font-medium text-slate-300 font-sans">{active?.unit}</span>}
                                  </div>
                                  <div className={`mt-2 flex items-center gap-2 text-[11px] font-semibold ${
                                    activeStatusEval.state === "optimal"
                                      ? "text-emerald-400"
                                      : activeStatusEval.state === "high"
                                      ? "text-rose-400"
                                      : activeStatusEval.state === "low"
                                      ? "text-sky-300"
                                      : "text-slate-400"
                                  }`}>
                                    <span className={`grid h-5 w-5 place-items-center rounded-full ${
                                      activeStatusEval.state === "optimal"
                                        ? "bg-emerald-500/15"
                                        : activeStatusEval.state === "high"
                                        ? "bg-rose-500/15"
                                        : activeStatusEval.state === "low"
                                        ? "bg-sky-500/15"
                                        : "bg-slate-700/60"
                                    }`}>
                                      {activeStatusEval.state === "optimal" ? "✓" : activeStatusEval.state === "offline" ? "–" : "!"}
                                    </span>
                                    {activeStatusEval.label}
                                  </div>

                                  {activePosition !== null && active && (
                                    <>
                                      <div className="mt-7 h-2 rounded-full bg-slate-700/80">
                                        <div className="relative h-full rounded-full bg-emerald-400" style={{ width: `${activePosition}%` }}>
                                          <span className="absolute right-0 top-1/2 h-4 w-4 -translate-y-1/2 rounded-full border-2 border-white bg-emerald-500 shadow-[0_0_16px_rgba(52,211,153,.55)]" />
                                        </div>
                                      </div>
                                      <div className="mt-2 flex justify-between text-[10px] font-medium text-slate-400 font-mono">
                                        <span>{formatMetricValue(active.min, active.id)}</span><span>{formatMetricValue(active.max, active.id)}</span>
                                      </div>
                                      <div className="mt-2 text-[12px] text-slate-300">
                                        <span className="font-bold text-white">{activePosition.toFixed(0)}%</span> through {isArchiveDate ? selectedDate : range === "24H" ? "today's" : `${range}`} observed range
                                      </div>
                                    </>
                                  )}
                                </>
                              )}

                              <div className="mb-2 text-[10px] uppercase tracking-[0.12em] text-slate-500 font-mono">
                                Telemetry {telemetrySnapshot?.source ?? "UNAVAILABLE"}{telemetrySnapshot?.stale ? " • STALE/HISTORY" : " • LIVE"}
                              </div>

                              <div className="mt-7 border-t border-white/10 pt-4">
                                <div className="text-[11px] text-slate-400">Compared with 24H Average</div>
                                <div className="mt-2 flex items-center gap-2">
                                  {activeVsAverage !== null && active ? (
                                    <>
                                      {activeVsAverage >= 0 ? <TrendingUp className="h-5 w-5 text-emerald-400" /> : <TrendingDown className="h-5 w-5 text-sky-300" />}
                                      <span className="text-[18px] font-bold text-emerald-400 font-mono">{activeVsAverage >= 0 ? "+" : ""}{activeVsAverage.toFixed(active.id === "temperature" ? 1 : 0)} {active.unit}</span>
                                    </>
                                  ) : (
                                    <span className="text-sm font-semibold text-slate-300">{gh?.fertigationState}</span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>

                          {/* Microclimate / Leaf VPD Live Diagnostic Card (Feature 14) */}
                          <MicroclimateVpdLiveCard
                            tempAirC={currentForMetric(telemetrySnapshot?.samples ?? [], "temperature", telemetrySnapshot) ?? tempMetric?.current ?? null}
                            humidityPct={currentForMetric(telemetrySnapshot?.samples ?? [], "humidity", telemetrySnapshot) ?? humMetric?.current ?? null}
                            waterTempC={currentForMetric(telemetrySnapshot?.samples ?? [], "waterTemperature", telemetrySnapshot) ?? waterTempMetric?.current ?? null}
                            source={telemetrySnapshot?.source}
                            stale={telemetrySnapshot?.stale}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Environmental 24H Overview */}
                <div className="mt-3 rounded-2xl border border-white/10 bg-[#081b24] p-4 sm:p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="grid h-10 w-10 place-items-center rounded-xl bg-emerald-400/100/15 text-emerald-400 ring-1 ring-emerald-400/10">
                        <Activity className="h-5 w-5" />
                      </span>
                      <div>
                        <h3 className="text-[17px] font-bold tracking-tight text-white">Environmental 24H Overview</h3>
                        <p className="mt-0.5 text-[11px] text-slate-500">Min, average, max and current values for each parameter</p>
                      </div>
                    </div>
                    <span className="pt-1 text-[10px] font-medium text-slate-300">min – max</span>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
                    {metrics.map((item) => {
                      const current = item.id === "vpd" ? (liveVpdObj?.vpdLeafKpa ?? item.current ?? null) : (item.current ?? null);
                      const min = Number(item.min);
                      const max = Number(item.max);
                      const pos = current !== null && Number.isFinite(min) && Number.isFinite(max) && max > min ? Math.max(0, Math.min(100, ((current - min) / (max - min)) * 100)) : null;
                      const label = item.label.includes(item.unit) ? item.label : `${item.label} (${item.unit})`;
                      const barClass = item.id === "temperature" ? "bg-red-400/100" : item.id === "waterTemperature" ? "bg-cyan-500" : item.id === "humidity" ? "bg-blue-400/100" : item.id === "vpd" ? "bg-violet-400" : item.id === "light" ? "bg-amber-400" : item.id === "tank" ? "bg-indigo-400" : "bg-emerald-400";
                      const itemEval = evaluateMetricStatus(current, item.id, item.unit);
                      const dotClass = itemEval.state === "optimal" ? "bg-emerald-400" : itemEval.state === "high" ? "bg-rose-400" : itemEval.state === "low" ? "bg-sky-400" : itemEval.state === "offline" ? "bg-slate-600" : "bg-emerald-400/60";
                      const itemTir = computeTimeInRange((item as any).ranges?.[range], item.id);
                      return (
                        <button
                          key={`overview-${item.id}`}
                          type="button"
                          onClick={() => selectMetric(item.id as (typeof METRIC_TABS)[number]["id"])}
                          className="min-w-0 cursor-pointer rounded-xl border border-white/10 bg-[#0b222c] p-3 text-left transition hover:border-white/20 hover:bg-[#0e2834]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[11px] font-semibold text-slate-200">{label}</span>
                            <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} title={itemEval.label} />
                          </div>
                          {itemTir.optimalPct !== null && (
                            <div className="mt-1 text-[9px] font-mono text-emerald-300/90">
                              {itemTir.optimalPct}% in target ({range})
                            </div>
                          )}
                          <div className="mt-3 grid grid-cols-4 gap-1.5">
                            <div className="min-w-0 overflow-hidden">
                              <div className="text-[9px] text-slate-500">Min</div>
                              <div className="mt-0.5 truncate text-sm font-bold text-white" title={formatMetricValue(item.min, item.id)}>
                                {formatMetricValue(item.min, item.id)}
                              </div>
                            </div>
                            <div className="min-w-0 overflow-hidden">
                              <div className="text-[9px] text-slate-500">Avg</div>
                              <div className="mt-0.5 truncate text-sm font-bold text-white" title={formatMetricValue(item.avg, item.id)}>
                                {formatMetricValue(item.avg, item.id)}
                              </div>
                            </div>
                            <div className="min-w-0 overflow-hidden">
                              <div className="text-[9px] text-slate-500">Max</div>
                              <div className="mt-0.5 truncate text-sm font-bold text-white" title={formatMetricValue(item.max, item.id)}>
                                {formatMetricValue(item.max, item.id)}
                              </div>
                            </div>
                            <div className="min-w-0 overflow-hidden">
                              <div className="text-[9px] text-slate-500">Current</div>
                              <div className="mt-0.5 truncate text-sm font-bold text-white" title={formatMetricValue(current, item.id)}>
                                {formatMetricValue(current, item.id)}
                              </div>
                            </div>
                          </div>
                          <div className="mt-4 h-2 rounded-full bg-slate-700/80">
                            {pos !== null && <div className={`relative h-full rounded-full ${barClass}`} style={{ width: `${pos}%` }}><span className="absolute right-0 top-1/2 h-3 w-3 -translate-y-1/2 rounded-full border-2 border-white bg-white shadow-sm" /></div>}
                          </div>
                          <div className="mt-2 flex items-center justify-between text-[10px] text-slate-500">
                            <span className="truncate">{formatMetricValue(item.min, item.id)} – {formatMetricValue(item.max, item.id)}</span>
                            <span className="shrink-0">{item.id === "light" ? "klux" : item.unit}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </SectionCard>
            </div>
          )}
        </div>

        {/* Plant & Fruit Data */}
        {activeTab === "tanaman" && (
          <div className="mt-5">
            <SectionCard className="gh-surface !border-0 !shadow-none bg-[#0b2027]"
              title="Plant & Fruit Data"
              icon={Leaf}
              iconTone="green"
              action={
                <Button size="sm" variant="outline" onClick={() => setObsOpen(true)}>
                  <Plus className="h-3.5 w-3.5" /> Add Observation
                </Button>
              }
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl border border-[--color-line] bg-[#0b2027]/70 p-4">
                  <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                    <Sprout className="h-4 w-4 text-emerald-500" /> Plants
                  </div>
                  <div className="mt-2 flex items-end gap-2">
                    <span className="text-3xl font-bold text-white">{n(gh.plants.total)}</span>
                    <span className="pb-1 text-xs text-slate-500">/ {n(gh.plants.tracked)} tracked</span>
                  </div>
                  <div className="mt-2 flex gap-1.5 text-[11px]">
                    <Badge tone="green">{gh.plants.alive} alive</Badge>
                    <Badge tone="red">{gh.plants.dead} dead</Badge>
                  </div>
                </div>
                <div className="rounded-xl border border-[--color-line] bg-[#0b2027]/70 p-4">
                  <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                    <Apple className="h-4 w-4 text-red-400" /> Fruits
                  </div>
                  <div className="mt-2 flex items-end gap-2">
                    <span className="text-3xl font-bold text-white">{n(gh.plants.totalFruits)}</span>
                    <span className="pb-1 text-xs text-slate-500">recorded</span>
                  </div>
                  <div className="mt-2 text-[11px] text-slate-500">
                    Avg weight: <span className="font-semibold text-slate-200">{n(gh.plants.avgFruitWeightG)} g</span>
                  </div>
                </div>
              </div>
              <div className="mt-3 rounded-lg bg-blue-400/10/70 px-3 py-2 text-[11px] leading-relaxed text-blue-200">
                Last observation: <span className="font-semibold">{gh.plants.latestObservation}</span> — plant height avg {gh.plants.avgHeightCm} cm.
              </div>
              {observations.length > 0 && (
                <div className="mt-3 space-y-1.5">
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Recent Observations</div>
                  {observations.slice(0, 3).map((o) => (
                    <div key={o.observationId} className="flex flex-wrap sm:flex-nowrap items-center gap-2 rounded-lg border border-white/8 bg-[#0b2027] px-2.5 py-2 text-xs">
                      <span className="font-semibold text-slate-200 shrink-0">{o.plantId}</span>
                      <span className="text-slate-500">{o.heightCm} cm • {o.leafCount} leaves • {o.fruitCount} fruits</span>
                      <span className="text-slate-500 sm:ml-auto text-[11px]">{new Date(o.observedAt).toLocaleString("id-ID")}</span>
                      <button aria-label="Delete observation" title="Delete observation" onClick={() => setObsDeleteTarget(o)} className="cursor-pointer text-slate-300 transition hover:text-red-500 ml-auto sm:ml-0">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </SectionCard>
          </div>
        )}


        {/* ---------------- Crop & Water Context Strip (trimmed redundant Temp/RH/Light duplicates) ---------------- */}
        {activeTab === "lingkungan" && (
          <div className="mb-5 grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
            <div className="group rounded-xl border border-white/10 border-l-2 border-l-emerald-500 bg-[#0b2027]/85 p-4 transition hover:bg-emerald-400/[0.06]">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-400/10 text-emerald-500">
                <Sprout className="h-[18px] w-[18px]" />
              </span>
              <div className="mt-2.5 text-xs text-slate-400">HST <span className="text-slate-500">(Hari Setelah Tanam)</span></div>
              <div className="text-2xl font-bold text-white">
                {gh.cropCycle?.status === "ACTIVE" ? (
                  <>
                    {gh.telemetry.hstDays}<span className="text-sm font-medium text-slate-500"> days</span>
                  </>
                ) : gh.cropCycle?.status === "HARVESTED" ? (
                  <span className="text-base font-bold text-amber-500">Panen</span>
                ) : (
                  <span className="text-slate-500">–</span>
                )}
              </div>
            </div>
            <div className="group rounded-xl border border-white/10 border-l-2 border-l-violet-400 bg-[#0b2027]/85 p-4 transition hover:bg-violet-400/[0.06]">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-400/10 text-violet-400">
                <Apple className="h-[18px] w-[18px]" />
              </span>
              <div className="mt-2.5 text-xs text-slate-400">HSP <span className="text-slate-500">(Hari Setelah Polinasi)</span></div>
              <div className="text-2xl font-bold text-white">
                {gh.cropCycle?.status === "ACTIVE" && gh.telemetry.hspDays !== null ? (
                  <>
                    {gh.telemetry.hspDays}<span className="text-sm font-medium text-slate-500"> days</span>
                  </>
                ) : (
                  <span className="text-slate-500">–</span>
                )}
              </div>
            </div>
            <div className="group rounded-xl border border-white/10 border-l-2 border-l-blue-400 bg-[#0b2027]/85 p-4 transition hover:bg-blue-400/[0.06]">
              <div className="flex items-center justify-between">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-400/10 text-blue-400">
                  <Waves className="h-[18px] w-[18px]" />
                </span>
                <span className={`text-xs font-semibold ${(gh.telemetry.waterDeltaPct ?? 0) >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                  {delta(gh.telemetry.waterDeltaPct)}
                </span>
              </div>
              <div className="mt-2.5 text-xs text-slate-400">Water Today</div>
              <div className="text-2xl font-bold text-white">
                {gh.telemetry.waterTodayL !== null ? n(gh.telemetry.waterTodayL) : "–"}<span className="text-sm font-medium text-slate-500"> L</span>
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                Yesterday: {gh.telemetry.waterYesterdayL !== null ? `${n(gh.telemetry.waterYesterdayL)} L` : "–"}
              </div>
            </div>
          </div>
        )}

        {/* ---------------- Camera Monitoring ---------------- */}
        {activeTab === "lingkungan" && (
          <SectionCard
            title="Camera Monitoring"
            icon={Camera}
            iconTone="slate"
            subtitle={gh.online ? "3 cameras • snapshots every 15 minutes" : "Camera feeds unavailable"}
            className="mb-5 gh-surface !border-0 !shadow-none bg-[#0b2027] ring-1 ring-slate-200/70"
            action={
              <div className="flex items-center gap-2 text-[11px]">
                <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-semibold ${gh.online ? "bg-emerald-400/10 text-emerald-600" : "bg-red-400/10 text-red-600"}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${gh.online ? "bg-emerald-400/100" : "bg-red-400/100"}`} />
                  {gh.online ? "3 Online" : "Offline"}
                </span>
              </div>
            }
          >
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(260px,1fr)]">
              {/* Main camera */}
              <div className="group relative min-h-[250px] overflow-hidden rounded-xl border border-white/10 bg-[#0b2027] lg:min-h-[330px]">
                <GreenhouseArt crop={gh.crop} variant="landscape" className="h-full w-full transition duration-500 group-hover:scale-[1.01]" />
                <div className="absolute inset-0 bg-gradient-to-t from-slate-950/75 via-slate-950/10 to-transparent" />
                <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-slate-950/65 px-2.5 py-1.5 text-[10px] font-semibold text-white backdrop-blur">
                  <Camera className="h-3 w-3" /> Camera 1
                </div>
                <span className="absolute right-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-emerald-400/100/90 px-2.5 py-1.5 text-[10px] font-semibold text-white">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#0b2027]" /> LIVE
                </span>
                <button type="button" aria-label="Open Camera 1" className="absolute right-3 bottom-14 grid h-8 w-8 place-items-center rounded-lg bg-black/45 text-white backdrop-blur transition hover:bg-black/65">
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
                <div className="absolute inset-x-3 bottom-3 flex items-end justify-between gap-3 text-white">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold">{gh.code} · {gh.crop}</div>
                    <div className="mt-0.5 text-[10px] text-white/75">Camera 1 · greenhouse overview</div>
                  </div>
                  <div className="shrink-0 text-right text-[10px] text-white/75">15 min ago</div>
                </div>
              </div>

              {/* Secondary cameras — intentionally split into two compact feeds */}
              <div className="grid min-h-[250px] grid-rows-2 gap-3 lg:min-h-[330px]">
                {[2, 3].map((camera) => (
                  <div key={camera} className="group relative min-h-0 overflow-hidden rounded-xl border border-white/10 bg-[#0b2027]">
                    <GreenhouseArt crop={gh.crop} variant="landscape" className="h-full w-full transition duration-500 group-hover:scale-[1.01]" />
                    <div className="absolute inset-0 bg-gradient-to-t from-slate-950/70 via-transparent to-transparent" />
                    <div className="absolute left-2.5 top-2.5 rounded-full bg-slate-950/65 px-2 py-1 text-[9px] font-semibold text-white backdrop-blur">
                      Camera {camera}
                    </div>
                    <span className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-full bg-black/45 px-2 py-1 text-[9px] font-medium text-white backdrop-blur">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> 15m ago
                    </span>
                    <div className="absolute inset-x-2.5 bottom-2.5 flex items-end justify-between gap-2 text-white">
                      <div>
                        <div className="text-[11px] font-semibold">Camera {camera}</div>
                        <div className="text-[9px] text-white/70">Snapshot</div>
                      </div>
                      <button type="button" aria-label={`Open Camera ${camera}`} className="grid h-7 w-7 place-items-center rounded-lg bg-black/40 backdrop-blur transition hover:bg-black/65">
                        <Maximize2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Card information condensed into one monitoring strip */}
            <div className="mt-3 grid grid-cols-2 divide-x divide-white/8 overflow-hidden rounded-xl border border-white/8 bg-[#0b2027]/80 sm:grid-cols-3 lg:grid-cols-6">
              {[
                { label: "Temperature", value: gh.telemetry.temperatureC !== null ? `${gh.telemetry.temperatureC.toFixed(1)} °C` : "–" },
                { label: "Humidity", value: gh.telemetry.humidityPct !== null ? `${gh.telemetry.humidityPct}%` : "–" },
                { label: "Light", value: gh.telemetry.lightLux !== null ? `${(gh.telemetry.lightLux / 1000).toFixed(1)} klux` : "–" },
                { label: "HST", value: gh.cropCycle?.status === "ACTIVE" ? `${gh.telemetry.hstDays} days` : gh.cropCycle?.status === "HARVESTED" ? "Panen" : "–", hint: "Hari Setelah Tanam" },
                { label: "HSP", value: gh.cropCycle?.status === "ACTIVE" && gh.telemetry.hspDays !== null ? `${gh.telemetry.hspDays} days` : "–", hint: "Hari Setelah Polinasi" },
                { label: "Water Today", value: gh.telemetry.waterTodayL !== null ? `${n(gh.telemetry.waterTodayL)} L` : "–" },
              ].map((item) => (
                <div key={item.label} className="min-w-0 px-3 py-2.5">
                  <div className="truncate text-[10px] text-slate-500" title={item.hint}>{item.label}</div>
                  <div className="mt-0.5 truncate text-sm font-bold text-slate-100">{item.value}</div>
                </div>
              ))}
            </div>
          </SectionCard>
        )}





        {/* ---------------- Plant overview + fruit development ---------------- */}
        {activeTab === "tanaman" && (
          <div className="mb-5 grid grid-cols-1 gap-4 xl:grid-cols-2">
            <SectionCard className="gh-surface !border-0 !shadow-none bg-[#0b2027]" title="Plant Overview" icon={Sprout} iconTone="green">
              <div className="flex flex-col sm:flex-row items-center gap-4 sm:gap-6">
                <Donut
                  total={gh.plants.total}
                  label="Plants"
                  segments={[
                    { value: gh.plants.alive, color: "#10b981" },
                    { value: gh.plants.dead, color: "#ef4444" },
                  ]}
                />
                <div className="w-full flex-1 space-y-2.5">
                  {[
                    { label: "Alive", value: gh.plants.alive, color: "bg-emerald-400/100", pct: Math.round((gh.plants.alive / Math.max(1, gh.plants.total)) * 100) },
                    { label: "Dead", value: gh.plants.dead, color: "bg-red-400/100", pct: Math.round((gh.plants.dead / Math.max(1, gh.plants.total)) * 100) },
                    { label: "Tracked", value: gh.plants.tracked, color: "bg-blue-400/100", pct: Math.round((gh.plants.tracked / Math.max(1, gh.plants.total)) * 100) },
                  ].map((r) => (
                    <div key={r.label}>
                      <div className="mb-1 flex items-center justify-between text-[13px]">
                        <span className="text-slate-300">{r.label}</span>
                        <span className="font-semibold text-slate-100">{r.value} ({r.pct}%)</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#0b2027]">
                        <div className={`h-full rounded-full ${r.color}`} style={{ width: `${r.pct}%` }} />
                      </div>
                    </div>
                  ))}
                  <div className="pt-1 text-[11px] text-slate-500">Survival rate {Math.round((gh.plants.alive / Math.max(1, gh.plants.total)) * 100)}%</div>
                </div>
              </div>
            </SectionCard>

            <SectionCard className="gh-surface !border-0 !shadow-none bg-[#0b2027]"
              title="Fruit Development"
              icon={Apple}
              iconTone="red"
              subtitle="Count and average weight over the season"
            >
              <DualLineChart
                points={fruitSeries.map((p) => ({ label: p.label, a: p.count, b: p.weight }))}
                height={210}
              />
              <div className="mt-2 flex items-center gap-4 text-[11px] text-slate-500">
                <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-400/100" /> Fruit count</span>
                <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-blue-400/100" /> Avg weight (g)</span>
              </div>
            </SectionCard>
          </div>
        )}

        {/* ---------------- Actuators & Environmental Controls ---------------- */}
        {activeTab === "peralatan" && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Lighting Control Card */}
            <SectionCard
              className="gh-surface !border-0 !shadow-none bg-[#0b2027]"
              title="Greenhouse Lighting"
              icon={Lightbulb}
              iconTone="amber"
              subtitle="PCF8574 P4 (IN5) · reported by ESP32"
            >
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-white/10 bg-slate-900/50 p-4">
                  <div className="flex items-center gap-3">
                    <div
                      className={`grid h-11 w-11 place-items-center rounded-xl border transition-colors duration-300 ${lampReportedState === "ON"
                          ? "border-amber-400/50 bg-amber-400/15 text-amber-300 shadow-[0_0_15px_rgba(251,191,36,0.25)]"
                          : lampReportedState === "SYNCING"
                            ? "border-sky-400/30 bg-sky-400/10 text-sky-300"
                            : lampReportedState === "UNKNOWN"
                              ? "border-rose-500/30 bg-rose-500/10 text-rose-400"
                              : "border-white/10 bg-white/[0.04] text-slate-400"
                        }`}
                    >
                      {lampReportedState === "SYNCING" ? (
                        <RefreshCw className="h-5 w-5 animate-spin" />
                      ) : lampReportedState === "UNKNOWN" ? (
                        <AlertCircle className="h-5 w-5 text-rose-400" />
                      ) : (
                        <Lightbulb className={`h-5 w-5 ${lampReportedState === "ON" ? "fill-amber-300/80 text-amber-300" : ""}`} />
                      )}
                    </div>
                    <div>
                      <div
                        className="flex items-center gap-2"
                        title="Merefleksikan status kontak relay yang dilaporkan ESP32. Iluminasi lampu fisik tidak diukur (tidak ada sensor feedback lux)."
                      >
                        <span className="text-base font-semibold tracking-tight text-slate-100">
                          {lampReportedState === "ON"
                            ? "LAMP ON"
                            : lampReportedState === "OFF"
                              ? "LAMP OFF"
                              : lampReportedState === "SYNCING"
                                ? "SYNCING"
                                : "STATUS UNKNOWN"}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold ${lampReportedState === "ON"
                              ? "bg-amber-400/20 text-amber-300 border border-amber-400/30"
                              : lampReportedState === "OFF"
                                ? "bg-slate-800 text-slate-400 border border-slate-700"
                                : lampReportedState === "SYNCING"
                                  ? "bg-sky-500/20 text-sky-300 border border-sky-500/30"
                                  : "bg-rose-500/20 text-rose-400 border border-rose-500/30"
                            }`}
                        >
                          {lampReportedState === "ON"
                            ? "Relay Aktif"
                            : lampReportedState === "OFF"
                              ? "Relay Standby"
                              : lampReportedState === "SYNCING"
                                ? "Menunggu Konfirmasi"
                                : "Tidak Terhubung"}
                        </span>
                      </div>
                      <div className="mt-0.5 text-xs text-slate-400">
                        Output: PCF8574 P4 (I2C 0x20 Relay IN5, Active-LOW) • Tombol Fisik: GPIO 46
                      </div>
                      <div className="text-[11px] text-slate-500 italic mt-0.5">
                        * Status merefleksikan kontak relay yang dilaporkan ESP32. Iluminasi lampu fisik tidak diukur (sensor lux tidak terpasang).
                      </div>
                    </div>
                  </div>
                  <Button
                    id="btn-lighting-toggle"
                    size="sm"
                    variant={lampReportedState === "ON" ? "danger" : lampReportedState === "OFF" ? "primary" : "ghost"}
                    onClick={handleLightingToggle}
                    disabled={lightingPending || (complex?.emergencyStopped ?? false)}
                    className="w-full sm:w-auto shrink-0 font-semibold"
                  >
                    {lampReportedState === "ON"
                      ? "Turn Lighting OFF"
                      : lampReportedState === "OFF"
                        ? "Turn Lighting ON"
                        : lampReportedState === "SYNCING"
                          ? "Syncing..."
                          : "Status Unknown"}
                  </Button>
                </div>

                <p className="text-[11px] leading-relaxed text-slate-500">
                  Lampu hanya dapat dinyalakan (ON) secara manual lewat tombol Web UI atau tombol fisik panel (GPIO 46). Jadwal otomatis hanya diizinkan untuk mematikan lampu (OFF).
                </p>

                {/* Dedicated Lighting Schedules List */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-semibold text-slate-300">
                      Jadwal Matikan Lampu ({lightingSchedules.length})
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => { setEditLighting(null); setLightingDrawerOpen(true); }}
                      className="gap-1 text-xs text-amber-300 hover:text-amber-200"
                    >
                      <Plus className="h-3 w-3" /> Tambah Jadwal OFF
                    </Button>
                  </div>

                  {lightingSchedules.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-white/10 p-3 text-center text-xs text-slate-500">
                      Belum ada jadwal OFF untuk greenhouse ini. Klik &ldquo;Tambah Jadwal OFF&rdquo; di atas.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {lightingSchedules.map((s) => (
                        <div
                          key={s.id}
                          className="flex items-center justify-between rounded-lg border border-white/5 bg-slate-900/40 px-3 py-2 text-xs"
                        >
                          <div className="flex items-center gap-2">
                            <Clock className="h-3.5 w-3.5 text-amber-400" />
                            <span className="font-semibold text-slate-200">{s.name}</span>
                            <span className="text-slate-500">•</span>
                            <span className="font-mono text-amber-300">{s.time}</span>
                            <span className="text-slate-500">({s.repeat})</span>
                            <span className="rounded bg-amber-400/10 px-1.5 py-0.2 text-[10px] font-semibold text-amber-300">
                              OFF only
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleLightingToggleEnabled(s.id, !s.enabled)}
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold transition ${s.enabled
                                  ? "bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30"
                                  : "bg-slate-800 text-slate-400 hover:bg-slate-700"
                                }`}
                            >
                              {s.enabled ? "Enabled" : "Disabled"}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleLightingDelete(s.id, s.name)}
                              className="text-slate-500 hover:text-red-400 p-1"
                              title="Hapus jadwal"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="text-[10px] text-slate-500 italic">
                  *Catatan Verifikasi: Status menampilkan kondisi relay yang diperintahkan controller. Konfirmasi visual lampu fisik tetap mengacu pada lampu greenhouse sebenarnya.
                </div>
              </div>
            </SectionCard>

            {/* Blower Fan Control Card */}
            <SectionCard
              className="gh-surface !border-0 !shadow-none bg-[#0b2027]"
              title="Ventilation Blower Fan"
              icon={Wind}
              iconTone="sky"
              subtitle="Ventilation Actuator • PCF8574 P5 (I2C 0x20 Relay IN6)"
              action={
                <Button
                  size="sm"
                  variant={confirmedBlowerOn ? "danger" : "secondary"}
                  onClick={handleBlowerToggle}
                  disabled={blowerPending || !gh.online}
                  className="gap-2"
                >
                  <Wind className={`h-4 w-4 ${confirmedBlowerOn ? "text-sky-300" : ""}`} />
                  {blowerPending
                    ? "Mengirim perintah..."
                    : confirmedBlowerOn
                      ? "Turn Blower OFF"
                      : "Turn Blower ON"}
                </Button>
              }
            >
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-slate-900/50 p-3.5">
                  <div className="flex items-center gap-3">
                    <div className={`grid h-10 w-10 place-items-center rounded-xl border transition-all ${confirmedBlowerOn
                        ? "border-sky-400/50 bg-sky-400/20 text-sky-300 shadow-[0_0_15px_rgba(56,189,248,0.4)]"
                        : "border-white/10 bg-white/[0.04] text-slate-500"
                      }`}>
                      <Wind className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-slate-100">
                          Status Blower: {confirmedBlowerOn ? "MENYALA (ON)" : "STANDBY (OFF)"}
                        </span>
                        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${confirmedBlowerOn
                            ? "bg-sky-400/20 text-sky-300 border border-sky-400/30"
                            : "bg-slate-800 text-slate-400 border border-slate-700"
                          }`}>
                          {confirmedBlowerOn ? "Aktif" : "Standby"}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-400">
                        Output: PCF8574 P5 (I2C 0x20 Relay Ch 6, Active-LOW)
                      </p>
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-sky-500/20 bg-sky-950/20 p-2.5 text-[11px] text-sky-300/90">
                  <span className="font-semibold">Integrasi PCF8574 P5 (IN6) Siap:</span> Aktuator blower telah terhubung ke kanal PCF8574 P5 (Relay CH6) pada firmware dan UI. Saat instalasi fisik blower dilakukan, sambungkan kabel relay ke kanal IN6 tanpa perubahan kode program.
                </div>

                <div className="rounded-lg border border-white/5 bg-slate-900/30 p-3 text-xs text-slate-400">
                  <div className="font-semibold text-slate-300">Independensi Blower &amp; Lampu:</div>
                  <p className="mt-1">
                    Perintah atau jadwal blower hanya mengontrol PCF8574 P5 (Relay IN6) dan tidak mempengaruhi relay lampu PCF8574 P4 (Relay IN5). Sebaliknya, kontrol lampu hanya mempengaruhi P4 (IN5) dan tidak menyentuh kanal P5 (IN6).
                  </p>
                </div>
              </div>
            </SectionCard>

            {/* Well Pump Control Card */}
            <div className="lg:col-span-2">
              <WellPumpControlCard
                complexId={complex.id}
                dark={true}
                className="gh-surface !border-white/10 !bg-[#0b2027]"
              />
            </div>
          </div>
        )}

        {/* ---------------- Equipment ---------------- */}
        {activeTab === "peralatan" && (
          <SectionCard className="gh-surface !border-0 !shadow-none bg-[#0b2027]" title="GH Hardware &amp; Capability" icon={Wrench} iconTone="slate" realtime={ghRealtimeState} subtitle="Dedicated hardware reported by the Complex controller">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
              {equipmentCards.map((eq) => (
                <div key={eq.name} className={`rounded-xl border p-3 text-center ${eq.status === "OFFLINE" ? "border-white/10 bg-[#0b2027]/[0.035] opacity-70" : "border-[--color-line] bg-[#0b2027]/70"}`}>
                  <div className="text-sm font-semibold text-slate-100">{eq.name}</div>
                  <div className="mt-1 text-[10px] text-slate-400">{eq.detail}</div>
                  <div className="mt-2 flex justify-center">
                    {eq.name === "Temperature Sensor" ? (
                      isGh2 ? (
                        <StatusBadge status={gh.telemetry.temperatureC !== null ? "ok" : "standby"} />
                      ) : (
                        <SensorRetryBadge
                          sensorId="sensor_dht22"
                          sensorLabel="SHT31 0x44 Temp"
                          retryInfo={gh.telemetry.sensorRetries?.dht22 ?? (telemetrySnapshot?.values?.dht22RetryState ? { state: telemetrySnapshot.values.dht22RetryState as any, retryCount: Number(telemetrySnapshot.values.dht22RetryCount ?? 0), maxRetries: 10 } : null)}
                          hasValue={gh.telemetry.temperatureC !== null}
                          complexId={complex.id}
                          ghId={gh.id}
                        />
                      )
                    ) : eq.name === "Humidity Sensor" ? (
                      isGh2 ? (
                        <StatusBadge status={gh.telemetry.humidityPct !== null ? "ok" : "standby"} />
                      ) : (
                        <SensorRetryBadge
                          sensorId="sensor_dht22"
                          sensorLabel="SHT31 0x44 RH"
                          retryInfo={gh.telemetry.sensorRetries?.dht22 ?? (telemetrySnapshot?.values?.dht22RetryState ? { state: telemetrySnapshot.values.dht22RetryState as any, retryCount: Number(telemetrySnapshot.values.dht22RetryCount ?? 0), maxRetries: 10 } : null)}
                          hasValue={gh.telemetry.humidityPct !== null}
                          complexId={complex.id}
                          ghId={gh.id}
                        />
                      )
                    ) : (
                      <StatusBadge status={eq.status.toLowerCase()} />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </SectionCard>
        )}

        {activeTab === "fertigasi" && (
          <FertigationFab
            onManualTrigger={() => router(`/schedule?complex=${complex.id}&gh=${gh.id}`)}
          />
        )}

        {/* ---------------- Add Observation modal ---------------- */}
        {typeof document !== "undefined" &&
          createPortal(
            <div className="fixed inset-0 z-[2147483647] pointer-events-none">
              <div className="pointer-events-auto">
                <ObservationModal
                  open={obsOpen}
                  onClose={() => setObsOpen(false)}
                  ghCode={gh.code}
                  onSubmit={async (draft) => {
                    await fertigationService.addObservation(gh.id, { ...draft, ghId: gh.id });
                    toast(`Observation for ${draft.plantId} saved`, "success");
                  }}
                />

                <AddLightingScheduleDrawer
                  open={lightingDrawerOpen}
                  onClose={() => setLightingDrawerOpen(false)}
                  ghId={gh.id}
                  ghCode={gh.code}
                  initial={editLighting}
                  onSubmit={handleLightingSubmit}
                />

                <ConfirmDialog
                  open={estopOpen}
                  onClose={() => { if (!stopping) setEstopOpen(false); }}
                  onConfirm={handleEmergencyStop}
                  title="Emergency Stop"
                  message={`Stop all pumps and close all valves for ${gh.code} (${complex.code})? This affects physical equipment. The system stays in a safe state until you press Resume System.`}
                  confirmLabel={stopping ? "Stopping…" : "Stop Everything"}
                  danger
                />
                <ConfirmDialog
                  open={resumeOpen}
                  onClose={() => { if (!resuming) setResumeOpen(false); }}
                  onConfirm={handleResume}
                  title="Resume System"
                  message={`Lift the latched emergency stop on ${complex.code}? Pumps and valves become available again; schedules resume their normal behaviour.`}
                  confirmLabel={resuming ? "Resuming…" : "Resume System"}
                />

                <ConfirmDialog
                  open={obsDeleteTarget !== null}
                  onClose={() => setObsDeleteTarget(null)}
                  onConfirm={handleDeleteObservation}
                  title="Delete observation"
                  message={`Are you sure you want to delete the observation for plant ${obsDeleteTarget?.plantId}? This cannot be undone.`}
                  confirmLabel={obsDeleting ? "Deleting…" : "Delete"}
                  danger
                />

                <ConfirmDialog
                  open={deleteGhOpen}
                  onClose={() => { if (!deletingGh) setDeleteGhOpen(false); }}
                  onConfirm={handleDeleteCurrentGh}
                  title="Delete Greenhouse"
                  message={`Are you sure you want to delete ${gh.code}? All telemetry and configuration for this greenhouse will be permanently removed.`}
                  confirmLabel={deletingGh ? "Deleting…" : "Delete Greenhouse"}
                  danger
                />
              </div>
            </div>,
            document.body
          )}
      </div>
    </AppShell>
  );
}

function ObservationModal({
  open,
  onClose,
  ghCode,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  ghCode: string;
  onSubmit: (draft: { plantId: string; heightCm: number; leafCount: number; fruitCount: number; notes: string }) => Promise<void>;
}) {
  const [plantId, setPlantId] = useState("B1N4.1");
  const [height, setHeight] = useState("85");
  const [leaves, setLeaves] = useState("21");
  const [fruits, setFruits] = useState("4");
  const [notes, setNotes] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string | null>>({});

  const validate = () => {
    const errs: Record<string, string | null> = {
      plantId: required(plantId, "Plant ID"),
      height: number(height, { label: "Height", positive: true }),
      leaves: number(leaves, { label: "Leaf count", min: 0 }),
      fruits: number(fruits, { label: "Fruit count", min: 0 }),
    };
    setErrors(errs);
    return !Object.values(errs).some(Boolean);
  };

  return (
    <>
      <Modal
        open={open}
        onClose={() => { if (!saving) onClose(); }}
        title={`Add Observation — ${ghCode}`}
        width={520}
        footer={
          <>
            <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button
              onClick={() => {
                if (validate()) setConfirmOpen(true);
              }}
              disabled={saving}
            >
              {saving ? "Saving…" : "Save Observation"}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-3.5">
          <div className="col-span-2">
            <Label required>Plant ID</Label>
            <Input value={plantId} onChange={(e) => setPlantId(e.target.value)} placeholder="B1N4.1" />
            <FieldError>{errors.plantId}</FieldError>
          </div>
          <div>
            <Label required>Height (cm)</Label>
            <Input type="number" value={height} onChange={(e) => setHeight(e.target.value)} />
            <FieldError>{errors.height}</FieldError>
          </div>
          <div>
            <Label required>Leaf Count</Label>
            <Input type="number" value={leaves} onChange={(e) => setLeaves(e.target.value)} />
            <FieldError>{errors.leaves}</FieldError>
          </div>
          <div>
            <Label required>Fruit Count</Label>
            <Input type="number" value={fruits} onChange={(e) => setFruits(e.target.value)} />
            <FieldError>{errors.fruits}</FieldError>
          </div>
          <div className="col-span-2">
            <Label>Notes</Label>
            <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Condition, pests, treatment…" />
          </div>
        </div>
      </Modal>
      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={async () => {
          setSaving(true);
          try {
            await onSubmit({ plantId: plantId.trim(), heightCm: Number(height) || 0, leafCount: Number(leaves) || 0, fruitCount: Number(fruits) || 0, notes });
            onClose();
          } finally {
            setSaving(false);
          }
        }}
        title="Save observation"
        message={`Record a new observation for plant ${plantId}?`}
        confirmLabel="Save"
      />
    </>
  );
}
