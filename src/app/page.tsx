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
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { SectionCard, ViewAllButton } from "@/components/ui/cards";
import { Badge, Button, FieldError, Input, Label, Progress, StatusBadge, Textarea } from "@/components/ui/primitives";
import { AreaChart, DualLineChart, Donut, type ActiveOverlaySpec } from "@/components/ui/charts";
import { GreenhouseArt } from "@/components/ui/GreenhouseArt";
import { ConfirmDialog, Modal } from "@/components/ui/overlay";
import { ScheduleContent } from "@/app/schedule/page";
import { FertigationQueueDashboard } from "@/components/fertigation/FertigationQueueDashboard";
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
  getTargetBand,
  sensorForMetric,
  type TargetBand,
} from "@/lib/telemetry-presentation";
import { delta, lux, n } from "@/lib/format";
import { getCropTimelineConfig } from "@/lib/cropTimelineConfig";
import type { RangeId } from "./range-types";
import { greenhouseRealtimeState } from "@/lib/realtime";
import { LiveStatus } from "@/components/ui/LiveStatus";
import type { EnvironmentMetric, Greenhouse, SeriesPoint } from "@/lib/types";
import type { TelemetryHistoryResponse, TelemetrySnapshot } from "@/lib/api/contracts";
import { useTelemetryStream, telemetryStreamManager } from "@/lib/api/telemetry-stream";
import { CropCycleModals } from "@/components/ui/CropCycleModals";

const RANGE_OPTIONS: { id: RangeId; label: string }[] = [
  { id: "24H", label: "24 Hours" },
  { id: "7D", label: "7 Days" },
  { id: "30D", label: "30 Days" },
];

const METRIC_TABS = [
  { id: "temperature", label: "Air Temperature" },
  { id: "waterTemperature", label: "Water Temperature" },
  { id: "humidity", label: "Humidity" },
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
    return { color: "text-white", border: "border-white", bg: "bg-white", icon: Sprout, desc: "" };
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
        <div className="flex flex-col items-center justify-center rounded-2xl border border-white/10 bg-white/5 p-6 text-center backdrop-blur-sm">
          <div className="relative mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-white/10 text-emerald-300 ring-1 ring-white/15">
            <Sprout className="h-7 w-7" />
            <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-white ring-1 ring-emerald-200">
              <Plus className="h-3 w-3 text-emerald-700" />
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
              className="cursor-pointer bg-emerald-500 px-5 text-white hover:bg-emerald-600 active:scale-[0.98]"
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
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/10 text-emerald-300 ring-1 ring-white/15">
                    <Sprout className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-white">{gh.code.toLowerCase()}</span>
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-800 shadow-sm">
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
                    className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white backdrop-blur transition hover:bg-white/20 active:scale-[0.98]"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    Kelola Siklus
                  </button>
                  <button
                    id="btn-hari-panen"
                    type="button"
                    onClick={() => setHarvestOpen(true)}
                    className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-amber-400/40 bg-amber-500/20 px-3.5 py-2 text-xs font-bold text-amber-300 backdrop-blur transition hover:bg-amber-500/30 active:scale-[0.98]"
                  >
                    <Wheat className="h-3.5 w-3.5" />
                    Hari Panen
                  </button>
                </div>
              </div>

              {/* ── 3 Compact info cards ── */}
              <div className="mt-3 grid grid-cols-3 gap-2.5">
                {/* TANAM */}
                <div className="relative overflow-hidden rounded-xl border border-emerald-500/25 bg-emerald-900/40 p-3.5 backdrop-blur-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-extrabold tracking-wide text-emerald-300">
                      🌱 TANAM
                    </span>
                    <span className="rounded-full bg-emerald-500/25 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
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
                      <span className="rounded-full bg-violet-500/25 px-2 py-0.5 text-[10px] font-bold text-violet-300">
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
                      className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1 rounded-lg border border-violet-400/30 bg-white/5 py-1 text-[11px] font-bold text-violet-300 transition hover:bg-violet-500/15 active:scale-[0.98]"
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
                      className="flex items-center justify-center w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30 transition-colors cursor-pointer"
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
              <div className="w-full relative rounded-xl border border-white/5 bg-[#06171f]/50">
                <div className="overflow-x-auto custom-scrollbar">
                  {/* Kontainer Utama Ditinggikan agar elemen di atas garis tidak terpotong */}
                  <div className="relative min-w-[1100px] px-[80px]" style={{ height: `${timelineHeight}px` }}>

                    {/* BASE TRACK (Garis Putus-Putus Rencana) - Posisinya diturunkan ke 160px */}
                    <div className="absolute top-[160px] left-[80px] right-[80px] h-[3px] bg-white/20 border-t-2 border-dashed border-white/30" />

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
        <div className="rounded-2xl border border-white/10 bg-white/5 p-5 backdrop-blur-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/25">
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
                className="flex items-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/20"
              >
                <History className="h-3.5 w-3.5" /> Lihat Riwayat
              </button>
              <Button
                id="btn-mulai-siklus-baru"
                size="sm"
                onClick={() => setStartNormalOpen(true)}
                className="bg-emerald-500 text-white hover:bg-emerald-600 active:scale-[0.98]"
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
  onInteractionChange,
  isBackfilling,
}: EnvironmentalMatrixGridProps) {
  const [sharedHoverSlot, setSharedHoverSlot] = useState<number | null>(null);
  const hoverTimeoutRef = useRef<number | null>(null);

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

  return (
    <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
      {metrics.map((item) => {
        const itemPoints = (item as unknown as { ranges: Record<RangeId, typeof item.points> }).ranges[range];
        const itemCurrent = currentForMetric(telemetrySnapshot?.samples ?? [], item.id, telemetrySnapshot) ?? item.current ?? null;
        const displayVal = formatMetricValue(itemCurrent, item.id);
        const Icon =
          item.id === "temperature" || item.id === "waterTemperature"
            ? Thermometer
            : item.id === "humidity"
            ? Droplets
            : item.id === "light"
            ? Sun
            : item.id === "tank"
            ? Waves
            : Wind;

        const sensorName = sensorForMetric(item.id);
        const targetBand = getTargetBand(item.id);

        return (
          <div
            key={`matrix-${item.id}`}
            className="group/card relative rounded-2xl border border-white/10 bg-slate-900/60 p-1.5 shadow-2xl backdrop-blur-md transition-all duration-300 hover:border-white/20 hover:shadow-[0_0_20px_rgba(255,255,255,0.05)]"
          >
            {/* Specular Top Hairline Reflection */}
            <div className="absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-white/15 to-transparent" />

            {/* Inner Core Enclosure */}
            <div className="flex flex-col justify-between rounded-xl border border-white/5 bg-[#05131b]/95 p-3.5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.06)]">
              {/* Card Header: Icon, Label, Current Reading & Sensor Badge */}
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span
                    className={`grid h-8 w-8 place-items-center rounded-lg ring-1 shadow-sm ${
                      item.id === "temperature"
                        ? "bg-red-500/15 text-red-300 ring-red-400/20"
                        : item.id === "waterTemperature"
                        ? "bg-cyan-500/15 text-cyan-300 ring-cyan-400/20"
                        : item.id === "humidity"
                        ? "bg-blue-500/15 text-blue-300 ring-blue-400/20"
                        : item.id === "light"
                        ? "bg-amber-500/15 text-amber-300 ring-amber-400/20"
                        : item.id === "tank"
                        ? "bg-violet-500/15 text-violet-300 ring-violet-400/20"
                        : "bg-emerald-500/15 text-emerald-300 ring-emerald-400/20"
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                  <div>
                    <div className="text-xs font-bold text-white tracking-tight">{item.label}</div>
                    <div className="text-[10px] text-slate-400 font-mono">Sensor: {sensorName}</div>
                  </div>
                </div>

                <div className="text-right">
                  <div className="text-lg font-black text-white tracking-tight font-mono">
                    {displayVal} <span className="text-xs font-medium text-slate-400 font-sans">{item.unit}</span>
                  </div>
                  <div className="text-[9px] text-slate-400 font-mono">
                    {item.min !== null && item.max !== null
                      ? `${formatMetricValue(item.min, item.id)} – ${formatMetricValue(item.max, item.id)}`
                      : "–"}
                  </div>
                </div>
              </div>

              {/* Synchronized Environmental Area Chart */}
              <div className="mt-2.5 h-[155px]">
                <AreaChart
                  points={itemPoints}
                  color={item.color}
                  height={155}
                  unit={item.unit}
                  metricId={item.id}
                  metricLabel={item.label}
                  sensorName={sensorName}
                  targetBand={targetBand}
                  showEnvelope={true}
                  sharedHoverSlot={sharedHoverSlot}
                  onHoverSlotChange={handleHoverSlotChange}
                  selectedDate={selectedDate}
                  enableTooltip={true}
                  enableZoom={true}
                  onInteractionChange={onInteractionChange}
                  isBackfilling={isBackfilling}
                />
              </div>

              {/* Card Footer: Timeline Milestone Range */}
              <div className="mt-1 flex items-center justify-between border-t border-white/5 pt-1.5 text-[9px] text-slate-500 font-mono">
                {range === "30D" ? (
                  <>
                    <span>-30d</span>
                    <span>-20d</span>
                    <span>-10d</span>
                    <span>Today</span>
                  </>
                ) : range === "7D" ? (
                  <>
                    <span>-6d</span>
                    <span>-4d</span>
                    <span>-2d</span>
                    <span>Today</span>
                  </>
                ) : (
                  <>
                    <span>00:00</span>
                    <span>06:00</span>
                    <span>12:00</span>
                    <span>18:00</span>
                    <span>23:59</span>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })}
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
              <div className="text-[9px] text-slate-400 font-mono">Estimated from DHT22 air temp + RH • leaf temp assumed air −2.0°C (no leaf sensor)</div>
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
  const complexes = complexService.list();
  const rawComplexId = (params.get("complex") ?? "").trim();
  const complex = (rawComplexId ? complexes.find((c) => c.id === rawComplexId) : null) ?? complexes.at(0);
  const ghs = complex ? greenhouseService.byComplex(complex.id) : [];
  const ghId = params.get("gh") ?? routeGhId;
  const gh = (ghId ? greenhouseService.get(ghId) : undefined) ?? ghs[0];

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

  const idx = Math.max(0, ghs.findIndex((g) => g.id === gh?.id));
  const prevGh = ghs[(idx - 1 + ghs.length) % ghs.length];
  const nextGh = ghs[(idx + 1) % ghs.length];
  const go = (id: string) => router(complex ? `/greenhouse/${id}?complex=${complex.id}` : `/greenhouse/${id}`, { replace: true });
  const [range, setRange] = useState<RangeId>("24H");
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [metric, setMetric] = useState<(typeof METRIC_TABS)[number]["id"]>("temperature");
  const [chartViewMode, setChartViewMode] = useState<"matrix" | "single">("matrix");
  const [metricCarouselLocked, setMetricCarouselLocked] = useState(false);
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

  const handleRangeChange = async (newRange: RangeId) => {
    setRange(newRange);
    if (!complex?.id || !gh?.id) return;
    const cached = telemetryService.getCachedHistory(complex.id, gh.id, newRange, selectedDate);
    if (cached) {
      setTelemetryHistory(cached);
    }
    try {
      const history = await telemetryService.syncHistory(complex.id, gh.id, {
        range: newRange,
        date: selectedDate ? selectedDate.replace(/[^0-9]/g, "") : undefined,
        limit: 200,
        force: true,
      });
      setTelemetryHistory(history);
    } catch {
      // Keep cached state if available
    }
  };

  const handleDateChange = async (dateStr: string) => {
    setSelectedDate(dateStr);
    if (!complex?.id || !gh?.id) return;
    try {
      const history = await telemetryService.syncHistory(complex.id, gh.id, {
        range: "24H",
        date: dateStr ? dateStr.replace(/[^0-9]/g, "") : undefined,
        limit: 200,
        force: true,
      });
      setRange("24H");
      setTelemetryHistory(history);
    } catch {
      // Keep cached state if available
    }
  };

  useEffect(() => {
    if (!complex?.id || !gh?.id) return;
    const cachedCurrent = telemetryService.getCachedCurrent(complex.id, gh.id);
    const cachedHistory = telemetryService.getCachedHistory(complex.id, gh.id, range, selectedDate);
    if (cachedCurrent) setTelemetrySnapshot(cachedCurrent);
    if (cachedHistory) setTelemetryHistory(cachedHistory);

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
          if (historyRes.status === "fulfilled" && historyRes.value) {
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
    telemetryStreamManager.setActiveContext(complex.id, gh.id, range);
  }, [complex?.id, gh?.id, range]);

  // Tab visibility change: backfill missing buckets when user returns to this tab
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "visible" && complex?.id && gh?.id) {
        void telemetryStreamManager.triggerHistoricalBackfill(complex.id, gh.id, range, true);
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [complex?.id, gh?.id, range]);

  // Realtime WebSocket stream subscription — updates latest telemetry in memory and auto-merges backfill
  const streamStatus = useTelemetryStream(
    () => {
      if (!complex?.id || !gh?.id) return;
      const current = telemetryService.getCachedCurrent(complex.id, gh.id);
      if (current) {
        setTelemetrySnapshot(current);
      }
    },
    (backfilledHistory) => {
      if (backfilledHistory) {
        setTelemetryHistory(backfilledHistory);
      }
    }
  );

  useEffect(() => {
    if (!gh?.id) return;
    void cropCycleService.syncCycleFromEsp32(gh.id);
  }, [gh?.id]);

  // 5-minute bucket slot tracker: advances chart resolution when a 5-minute boundary passes
  const [bucketSlotKey, setBucketSlotKey] = useState(() => Math.floor(Date.now() / 300000));
  useEffect(() => {
    const interval = window.setInterval(() => {
      const currentSlot = Math.floor(Date.now() / 300000);
      setBucketSlotKey((prev) => (prev !== currentSlot ? currentSlot : prev));
    }, 10000);
    return () => window.clearInterval(interval);
  }, []);

  // Periodic 24H history sync: continuously fetches newly completed 5-minute buckets from ESP32 so charts advance without gaps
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

  // 24H Daily Chart points: computed from durable history + 5-minute bucket slots (NOT rebuilt every second!)
  const metrics = useMemo(
    () => environmentMetrics(gh, telemetrySnapshot, telemetryHistory),
    [gh, bucketSlotKey, telemetryHistory, telemetrySnapshot?.source]
  );
  const active = metrics.find((m) => m.id === metric)!;
  const activePoints = (active as unknown as { ranges: Record<RangeId, typeof active.points> }).ranges[range];

  // Fast realtime number (~1 second) completely decoupled from chart redrawing:
  const activeCurrent = useMemo(() => {
    if (!telemetrySnapshot) return active?.current ?? null;
    return currentForMetric(telemetrySnapshot.samples ?? [], metric, telemetrySnapshot);
  }, [telemetrySnapshot, metric, active?.current]);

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

  // Agritech Microclimate Overlay Candidates & Active Overlays Spec
  const OVERLAY_CANDIDATES = useMemo(
    () => [
      { id: "temperature", label: "Air Temp", unit: "°C", color: "#16a34a" },
      { id: "humidity", label: "Humidity", unit: "%", color: "#0ea5e9" },
      { id: "vpd", label: "Leaf VPD", unit: "kPa", color: "#8b5cf6" },
      { id: "waterTemperature", label: "Water Temp", unit: "°C", color: "#06b6d4" },
    ],
    []
  );

  const availableOverlays = useMemo(
    () => OVERLAY_CANDIDATES.filter((c) => c.id !== metric),
    [OVERLAY_CANDIDATES, metric]
  );

  const tempMetric = metrics.find((m) => m.id === "temperature");
  const waterTempMetric = metrics.find((m) => m.id === "waterTemperature");
  const humMetric = metrics.find((m) => m.id === "humidity");

  const activeOverlays = useMemo<ActiveOverlaySpec[]>(() => {
    if (chartViewMode !== "single" || !active) return [];

    const specs: ActiveOverlaySpec[] = [];
    const primaryUnit = active.unit;

    for (const oId of selectedOverlays) {
      if (oId === "temperature" && tempMetric) {
        specs.push({
          metricId: "temperature",
          label: "Air Temp",
          color: "#16a34a",
          unit: "°C",
          useSecondaryAxis: primaryUnit !== "°C",
          strokeDasharray: "5 3",
          strokeWidth: 2.0,
          points: (tempMetric as unknown as { ranges: Record<RangeId, typeof tempMetric.points> }).ranges[range] ?? [],
        });
      } else if (oId === "humidity" && humMetric) {
        specs.push({
          metricId: "humidity",
          label: "Humidity",
          color: "#0ea5e9",
          unit: "%",
          useSecondaryAxis: primaryUnit !== "%",
          strokeDasharray: "4 3",
          strokeWidth: 2.0,
          points: (humMetric as unknown as { ranges: Record<RangeId, typeof humMetric.points> }).ranges[range] ?? [],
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
          points: (waterTempMetric as unknown as { ranges: Record<RangeId, typeof waterTempMetric.points> }).ranges[range] ?? [],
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
          strokeDasharray: "3 3",
          strokeWidth: 2.0,
          points: vpdPts,
        });
      }
    }
    return specs;
  }, [chartViewMode, selectedOverlays, active, tempMetric, humMetric, waterTempMetric, range]);

  const selectMetric = (id: (typeof METRIC_TABS)[number]["id"]) => {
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
    (gh.history || []).forEach((h) => {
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
    (gh.fertigationSchedules || []).forEach((s) => {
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
  }, [gh.history, gh.fertigationSchedules]);

  const nextSchedule = gh.fertigationSchedules.find((s) => s.status === "scheduled");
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

  const equipmentCards = [
    {
      name: "Mixing Tank",
      status: (gh.telemetry.tankCapacityL ?? 0) > 0 || findEqStatus(/mixing|tank/i) === "OK" ? "OK" : "OFFLINE",
      detail: `${gh.telemetry.tankPct}% volume`,
    },
    {
      name: "Distribution Pump",
      status: findEqStatus(/dist/i),
      detail: gh.fertigationState === "DISTRIBUTING" ? "Running now" : "Ready",
    },
    {
      name: "Raw Water Source",
      status: findEqStatus(/raw|submersible|well/i, gh.online ? "OK" : "OFFLINE"),
      detail: "Transfer & replenishment",
    },
    {
      name: "Nutrient Dosing",
      status: findEqStatus(/dosing|nutrient/i, gh.online ? "OK" : "OFFLINE"),
      detail: "A/B & pH dosing",
    },
    {
      name: "Temperature Sensor",
      status: findEqStatus(/temp|dht|ds18b20/i, gh.telemetry.temperatureC !== null ? "OK" : "OFFLINE"),
      detail: gh.telemetry.temperatureC !== null ? `${gh.telemetry.temperatureC.toFixed(1)} °C` : "Telemetry channel",
    },
    {
      name: "Humidity Sensor",
      status: findEqStatus(/humid|dht/i, gh.telemetry.humidityPct !== null ? "OK" : "OFFLINE"),
      detail: gh.telemetry.humidityPct !== null ? `${gh.telemetry.humidityPct}% RH` : "Telemetry channel",
    },
    {
      name: "Blower Fans",
      status: findEqStatus(/fan|blower/i),
      detail: "Ventilation AC",
    },
    {
      name: "Alarm Buzzer",
      status: findEqStatus(/buzzer|alarm/i, gh.online ? "OK" : "OFFLINE"),
      detail: "Safety siren DC",
    },
    {
      name: "Flow Meter",
      status: findEqStatus(/flow|fs400a|zj/i),
      detail: "Distribution telemetry",
    },
  ];
  if (!complex || !gh) return null;
  const baseRealtimeState = greenhouseRealtimeState(gh);
  const ghRealtimeState = streamStatus.isBackfilling
    ? "backfilling"
    : streamStatus.isReconnecting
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
      <style>{`
        .gh-surface {
          transition: background-color 160ms ease, box-shadow 160ms ease;
        }
        .gh-surface:hover {
          box-shadow: 0 8px 24px rgba(15, 23, 42, 0.035);
        }
      `}</style>
      {/* ---------------- Hero + Environmental — unified edge-to-edge block ---------------- */}
      <div className="-mx-1.5 -mt-1.5 overflow-hidden">
        {/* ---------------- Hero ---------------- */}
        <div className={`relative min-h-[340px] overflow-hidden rounded-t-2xl rounded-b-none border bg-[#173b2e] shadow-[0_12px_34px_rgba(15,23,42,0.12)] ${ghRealtimeState === "live" ? "border-emerald-900/10" : "border-red-300 ring-2 ring-red-100"}`}>
          <div className="absolute inset-0">
            <GreenhouseArt crop={gh.crop} variant="landscape" className="h-full w-full" />
            <div className="absolute inset-0 bg-gradient-to-r from-[#173b2e] via-[#173b2e]/92 from-0% via-45% to-[#173b2e]/25" />
            <div className="absolute inset-0 bg-gradient-to-t from-[#173b2e]/70 via-transparent to-[#173b2e]/15" />
          </div>
          <div className="relative z-10 flex min-h-[340px] flex-col justify-between gap-5 p-6 lg:flex-row lg:items-center lg:gap-8">
            <div className="min-w-0 max-w-[46%] text-white">
              <div className="flex items-center gap-2.5">
                <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-white/15 backdrop-blur">
                  <Sprout className="h-6 w-6 text-emerald-300" />
                </span>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-emerald-200/90">{complex.code} / {gh.crop}</div>
                  <div className="flex items-center gap-2.5">
                    <h1 className="text-3xl font-bold leading-tight tracking-tight">{gh.code}</h1>
                    {gh.cropCycle?.status === "ACTIVE" && (
                      <span className="rounded-full bg-emerald-500 px-2.5 py-0.5 text-[11px] font-extrabold text-white shadow-md shadow-emerald-900/40">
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
                <LiveStatus state={ghRealtimeState} label={`${gh.code} realtime state`} />
                <span className="text-xs text-slate-200/80">{gh.plants.latestObservation}</span>
              </div>
            </div>

            <div className="ml-auto flex w-full min-w-0 flex-col gap-5 lg:max-w-[60%]">
              <div className="flex flex-wrap items-center justify-end gap-2.5">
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
                {complex.emergencyStopped ? (
                  <Button className="bg-emerald-600 text-white hover:bg-emerald-700" onClick={() => setResumeOpen(true)}>
                    Resume System
                  </Button>
                ) : (
                  <Button variant="danger" onClick={() => setEstopOpen(true)}>
                    Emergency Stop
                  </Button>
                )}
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => go(prevGh.id)}
                    aria-label="Previous greenhouse"
                    className="flex h-10 w-9 cursor-pointer items-center justify-center rounded-lg border border-white/25 bg-white/10 text-white backdrop-blur transition hover:bg-white/20"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="rounded-lg bg-white/15 px-3.5 py-2 text-sm font-bold text-white backdrop-blur">
                    {gh.code} of {String(ghs.length).padStart(2, "0")}
                  </span>
                  <button
                    onClick={() => go(nextGh.id)}
                    aria-label="Next greenhouse"
                    className="flex h-10 w-9 cursor-pointer items-center justify-center rounded-lg border border-white/25 bg-white/10 text-white backdrop-blur transition hover:bg-white/20"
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
        <div className="w-full mt-0">
          <CropCycleTimeline gh={gh} display="timeline" onRefresh={() => cropCycleService.syncCycleFromEsp32(gh.id)} />
        </div>

        {/* ---------------- Dosing Queue & Batch Execution Monitoring (Section 10.3 & 20) ---------------- */}
        <div className="w-full mt-5">
          <FertigationQueueDashboard
            complexId={complex?.id}
            selectedGhId={gh?.id}
          />
        </div>

        {/* ---------------- Charts + plant data ---------------- */}
        <div>
          <SectionCard
            title="Environmental Conditions"
            icon={Activity}
            iconTone="green"
            subtitle={`Real-time monitoring • Measured telemetry from ${gh.code}`}
            className="gh-surface overflow-hidden !rounded-b-2xl !rounded-t-none !border-x !border-b !border-t-0 !border-emerald-400/30 !bg-[#071c25] !shadow-[0_18px_55px_rgba(2,6,23,0.40)] text-slate-100"
            action={
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex overflow-hidden rounded-xl border border-white/10 bg-black/10 p-0.5">
                  {RANGE_OPTIONS.map((r) => (
                    <button
                      key={r.id}
                      onClick={() => void handleRangeChange(r.id)}
                      className={`cursor-pointer rounded-lg px-3.5 py-2 text-[11px] font-semibold transition ${range === r.id && !selectedDate
                          ? "bg-emerald-500 text-white shadow-[0_4px_16px_rgba(16,185,129,.32)]"
                          : "text-slate-300 hover:bg-white/5 hover:text-white"
                        }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-black/20 px-2 py-1">
                  <input
                    type="date"
                    value={selectedDate}
                    max={new Date().toISOString().slice(0, 10)}
                    onChange={(e) => void handleDateChange(e.target.value)}
                    title="Pilih Hari Lain (Past Date)"
                    className="bg-transparent text-[10px] text-slate-300 outline-none cursor-pointer"
                  />
                  {selectedDate && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDate("");
                        void handleRangeChange("24H");
                      }}
                      className="text-[10px] font-bold text-amber-400 hover:underline cursor-pointer"
                      title="Kembali ke Hari Ini"
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>
            }
          >
            {/* Top environmental metric cards — exact reference labels and hierarchy */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
              {metrics.map((item) => {
                const itemPoints = (item as unknown as { ranges: Record<RangeId, typeof item.points> }).ranges[range];
                const itemCurrent = item.current ?? null;
                const isWaterTemp = item.id === "waterTemperature";
                const isFertigation = item.id === "fertigation";
                const isTank = item.id === "tank";
                const deltaValue =
                  item.id === "temperature"
                    ? gh.telemetry.tempDeltaC
                    : item.id === "humidity"
                      ? gh.telemetry.humidityDeltaPct
                      : null;
                const iconClass =
                  item.id === "temperature"
                    ? "bg-red-500/20 text-red-300 ring-1 ring-red-400/15"
                    : item.id === "waterTemperature"
                      ? "bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-400/15"
                      : item.id === "humidity"
                        ? "bg-blue-500/20 text-blue-300 ring-1 ring-blue-400/15"
                        : item.id === "light"
                          ? "bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/15"
                          : item.id === "tank"
                            ? "bg-violet-500/20 text-violet-300 ring-1 ring-violet-400/15"
                            : "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/15";

                const Icon = item.id === "temperature" || item.id === "waterTemperature" ? Thermometer : item.id === "humidity" ? Droplets : item.id === "light" ? Sun : isTank ? Waves : Wind;
                const displayValue =
                  item.id === "waterTemperature"
                    ? formatMetricValue(item.current ?? gh.telemetry.waterTemperatureC, "waterTemperature")
                    : item.id === "temperature"
                      ? formatMetricValue(item.current ?? (gh.telemetry.temperatureC !== gh.telemetry.waterTemperatureC ? gh.telemetry.temperatureC : null), "temperature")
                      : item.id === "humidity"
                        ? formatMetricValue(item.current ?? gh.telemetry.humidityPct, "humidity")
                        : item.id === "light"
                          ? formatMetricValue(item.current ?? gh.telemetry.lightLux, "light")
                          : item.id === "tank"
                            ? gh.telemetry.tankL !== null ? `${n(gh.telemetry.tankL)}` : "–"
                            : "";
                const displayUnit =
                  item.id === "temperature" || item.id === "waterTemperature" ? "°C" : item.id === "humidity" ? "%" : item.id === "light" ? "lux" : item.id === "tank" ? "L" : "";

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
                            {item.id === "tank" && <div className="mt-0.5 text-[10px] text-slate-400">Today</div>}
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
                          <SensorRetryBadge
                            sensorId="sensor_dht22"
                            sensorLabel="DHT22 Air Temp"
                            retryInfo={gh.telemetry.sensorRetries?.dht22 ?? (telemetrySnapshot?.values?.dht22RetryState ? { state: telemetrySnapshot.values.dht22RetryState as any, retryCount: Number(telemetrySnapshot.values.dht22RetryCount ?? 0), maxRetries: 10 } : null)}
                            hasValue={item.current !== null}
                            complexId={complex.id}
                            ghId={gh.id}
                          />
                        )}
                        {item.id === "humidity" && (
                          <SensorRetryBadge
                            sensorId="sensor_dht22"
                            sensorLabel="DHT22 Humidity"
                            retryInfo={gh.telemetry.sensorRetries?.dht22 ?? (telemetrySnapshot?.values?.dht22RetryState ? { state: telemetrySnapshot.values.dht22RetryState as any, retryCount: Number(telemetrySnapshot.values.dht22RetryCount ?? 0), maxRetries: 10 } : null)}
                            hasValue={item.current !== null}
                            complexId={complex.id}
                            ghId={gh.id}
                          />
                        )}
                        {item.id === "waterTemperature" && (
                          <SensorRetryBadge
                            sensorId="temp_ds18b20"
                            sensorLabel="DS18B20 Water Temp"
                            retryInfo={gh.telemetry.sensorRetries?.ds18b20 ?? (telemetrySnapshot?.values?.ds18b20RetryState ? { state: telemetrySnapshot.values.ds18b20RetryState as any, retryCount: Number(telemetrySnapshot.values.ds18b20RetryCount ?? 0), maxRetries: 10 } : null)}
                            hasValue={item.current !== null}
                            complexId={complex.id}
                            ghId={gh.id}
                          />
                        )}
                        {item.id === "light" && (
                          <SensorRetryBadge
                            sensorId="sensor_light"
                            sensorLabel="Light Sensor"
                            retryInfo={gh.telemetry.sensorRetries?.light ?? (telemetrySnapshot?.values?.lightRetryState ? { state: telemetrySnapshot.values.lightRetryState as any, retryCount: Number(telemetrySnapshot.values.lightRetryCount ?? 0), maxRetries: 10 } : null)}
                            hasValue={item.current !== null}
                            complexId={complex.id}
                            ghId={gh.id}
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

            {/* Environmental 24H Enclosure with Double-Bezel Luxury Glassmorphism */}
            <div className="mt-5 rounded-[1.75rem] p-1.5 border border-white/10 bg-gradient-to-b from-white/[0.08] to-white/[0.02] shadow-[0_24px_48px_-12px_rgba(0,0,0,0.5)]">
              <div className="rounded-[calc(1.75rem-0.375rem)] border border-white/5 bg-[#071720]/95 backdrop-blur-xl p-4 sm:p-6 shadow-[inset_0_1px_1px_rgba(255,255,255,0.12)]">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-400/10">
                      <Activity className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex items-center gap-2.5">
                      <h3
                        className="text-[17px] font-bold tracking-tight text-white cursor-default"
                        title={`Temperature, Humidity, Light, Tank Level and Fertigation • ${gh.code}`}
                      >
                        Environmental 24H
                      </h3>
                      {(metric === "temperature" || metric === "humidity") && (
                        <SensorRetryBadge
                          sensorId="sensor_dht22"
                          sensorLabel="DHT22"
                          retryInfo={gh.telemetry.sensorRetries?.dht22 ?? (telemetrySnapshot?.values?.dht22RetryState ? { state: telemetrySnapshot.values.dht22RetryState as any, retryCount: Number(telemetrySnapshot.values.dht22RetryCount ?? 0), maxRetries: 10 } : null)}
                          hasValue={activeCurrent !== null}
                          complexId={complex.id}
                          ghId={gh.id}
                        />
                      )}
                      {metric === "waterTemperature" && (
                        <SensorRetryBadge
                          sensorId="temp_ds18b20"
                          sensorLabel="DS18B20"
                          retryInfo={gh.telemetry.sensorRetries?.ds18b20 ?? (telemetrySnapshot?.values?.ds18b20RetryState ? { state: telemetrySnapshot.values.ds18b20RetryState as any, retryCount: Number(telemetrySnapshot.values.ds18b20RetryCount ?? 0), maxRetries: 10 } : null)}
                          hasValue={activeCurrent !== null}
                          complexId={complex.id}
                          ghId={gh.id}
                        />
                      )}
                      {metric === "light" && (
                        <SensorRetryBadge
                          sensorId="sensor_light"
                          sensorLabel="Light"
                          retryInfo={gh.telemetry.sensorRetries?.light ?? (telemetrySnapshot?.values?.lightRetryState ? { state: telemetrySnapshot.values.lightRetryState as any, retryCount: Number(telemetrySnapshot.values.lightRetryCount ?? 0), maxRetries: 10 } : null)}
                          hasValue={activeCurrent !== null}
                          complexId={complex.id}
                          ghId={gh.id}
                        />
                      )}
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
                        value={metric}
                        onChange={(e) => selectMetric(e.target.value as (typeof METRIC_TABS)[number]["id"])}
                        className="h-9 rounded-lg border border-emerald-400/40 bg-[#0b252f] px-3 text-[11px] font-semibold text-white outline-none focus:border-emerald-400 font-mono"
                      >
                        {METRIC_TABS.map((tab) => <option key={tab.id} value={tab.id}>{tab.label}</option>)}
                      </select>
                    )}
                    <div className="flex overflow-hidden rounded-lg border border-white/10 bg-black/10 p-0.5">
                      <button type="button" className="rounded-md bg-emerald-500 px-3 py-1.5 text-[10px] font-semibold text-white">● Live</button>
                      <button type="button" className="rounded-md px-3 py-1.5 text-[10px] font-medium text-slate-300">Daily Avg</button>
                    </div>
                  </div>
                </div>

                {chartViewMode === "matrix" ? (
                  <EnvironmentalMatrixGrid
                    metrics={metrics as any}
                    range={range}
                    telemetrySnapshot={telemetrySnapshot}
                    selectedDate={selectedDate}
                    complexId={complex.id}
                    ghId={gh.id}
                    onInteractionChange={(activeInter) => {
                      if (activeInter) setMetricCarouselLocked(true);
                    }}
                    isBackfilling={streamStatus.isBackfilling}
                  />
                ) : (
                  <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
                    <div className="min-w-0 rounded-2xl border border-white/10 bg-slate-900/60 p-1.5 shadow-2xl backdrop-blur-md">
                      <div className="flex flex-col justify-between h-full rounded-xl border border-white/5 bg-[#06171f]/95 p-3.5 backdrop-blur-md shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]">
                        {/* Multi-Series Overlay & Guidance Control Bar */}
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-white/5 bg-[#030e14]/60 px-3 py-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                              Overlays:
                            </span>
                            {availableOverlays.map((candidate) => {
                              const isSelected = selectedOverlays.includes(candidate.id);
                              return (
                                <button
                                  key={`overlay-pill-${candidate.id}`}
                                  type="button"
                                  onClick={() => {
                                    setSelectedOverlays((prev) =>
                                      prev.includes(candidate.id)
                                        ? prev.filter((id) => id !== candidate.id)
                                        : [...prev, candidate.id]
                                    );
                                  }}
                                  className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold transition cursor-pointer ${
                                    isSelected
                                      ? "shadow-sm ring-1"
                                      : "border border-white/10 bg-white/5 text-slate-400 hover:border-white/20 hover:text-white"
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
                                    style={{ backgroundColor: candidate.color }}
                                  />
                                  <span>{candidate.label}</span>
                                  <span className="text-[9px] opacity-70">({candidate.unit})</span>
                                </button>
                              );
                            })}
                            {selectedOverlays.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setSelectedOverlays([])}
                                className="ml-1 text-[9px] font-medium text-slate-400 hover:text-white underline cursor-pointer"
                              >
                                Clear
                              </button>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            {getTargetBand(active.id) && (
                              <button
                                type="button"
                                onClick={() => setShowTargetBand((v) => !v)}
                                className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-semibold transition cursor-pointer ${
                                  showTargetBand
                                    ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 shadow-sm"
                                    : "border border-white/10 bg-white/5 text-slate-400 hover:text-white"
                                }`}
                                title="Toggle Agronomic Target Corridor"
                              >
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                                <span>Target Band</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => setShowConfidenceEnvelope((v) => !v)}
                              className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-semibold transition cursor-pointer ${
                                showConfidenceEnvelope
                                  ? "border border-teal-500/40 bg-teal-500/15 text-teal-300 shadow-sm"
                                  : "border border-white/10 bg-white/5 text-slate-400 hover:text-white"
                              }`}
                              title="Toggle Statistical Min/Avg/Max Confidence Ribbon"
                            >
                              <span className="h-1.5 w-1.5 rounded-full bg-teal-400" />
                              <span>Confidence Ribbon</span>
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center justify-between px-1 text-[10px] text-slate-400">
                          <span>{active.unit === "°C" ? "°C" : active.unit}</span>
                          <span className="font-mono">{range === "30D" ? "30 Days (90 pts)" : range === "7D" ? "7 Days (168 pts)" : selectedDate ? `Date: ${selectedDate}` : "24 Hours"}</span>
                        </div>
                        <div className="mt-1 h-[245px]">
                          <AreaChart
                            key={`${gh.id}-${metric}-${range}-${selectedDate}`}
                            points={activePoints}
                            color={active.color || "#22d3a1"}
                            height={245}
                            unit={active.unit}
                            metricId={active.id}
                            metricLabel={active.label}
                            sensorName={sensorForMetric(active.id)}
                            activeOverlays={activeOverlays}
                            targetBand={showTargetBand ? getTargetBand(active.id) : undefined}
                            showEnvelope={showConfidenceEnvelope}
                            multiSeries={metrics.map((m) => ({
                              id: m.id,
                              label: m.label,
                              unit: m.unit,
                              color: m.color,
                              points: (m as unknown as { ranges: Record<RangeId, typeof m.points> }).ranges[range],
                              sensorName: sensorForMetric(m.id),
                            }))}
                            events={chartEvents}
                            selectedDate={selectedDate}
                            enableTooltip={true}
                            enableZoom={true}
                            onInteractionChange={(activeInter) => {
                              if (activeInter) setMetricCarouselLocked(true);
                            }}
                            isBackfilling={streamStatus.isBackfilling}
                          />
                        </div>
                        <div className="mt-1 grid grid-cols-6 text-[9px] text-slate-500 font-mono">
                          {range === "30D"
                            ? ['-30d', '-24d', '-18d', '-12d', '-6d', 'Today'].map((t) => <span key={t}>{t}</span>)
                            : range === "7D"
                              ? ['-6d', '-5d', '-4d', '-3d', '-2d', 'Today'].map((t) => <span key={t}>{t}</span>)
                              : ['00:00', '04:00', '08:00', '12:00', '16:00', '20:00'].map((t) => <span key={t}>{t}</span>)}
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
                              <div className="text-[17px] font-bold text-white">Live Profile</div>
                              <div className="text-[10px] text-slate-400">Current Reading</div>
                            </div>
                          </div>

                          <div className="mt-7 flex items-end gap-1.5">
                            <span className="text-[46px] font-extrabold leading-none tracking-tight text-white font-mono">
                              {formatMetricValue(activeCurrent, active.id)}
                            </span>
                            {activeCurrent !== null && <span className="pb-1 text-sm font-medium text-slate-300 font-sans">{active.unit}</span>}
                          </div>
                          <div className="mt-2 flex items-center gap-2 text-[11px] font-semibold text-emerald-400">
                            <span className="grid h-5 w-5 place-items-center rounded-full bg-emerald-500/15">✓</span>
                            Feels stable
                          </div>

                          {activePosition !== null && (
                            <>
                              <div className="mt-7 h-2 rounded-full bg-slate-700/80">
                                <div className="relative h-full rounded-full bg-emerald-400" style={{ width: `${activePosition}%` }}>
                                  <span className="absolute right-0 top-1/2 h-4 w-4 -translate-y-1/2 rounded-full border-2 border-white bg-emerald-500 shadow-[0_0_16px_rgba(52,211,153,.55)]" />
                                </div>
                              </div>
                              <div className="mt-2 flex justify-between text-[10px] font-medium text-slate-400 font-mono">
                                <span>{formatMetricValue(active.min, active.id)}</span><span>{formatMetricValue(active.max, active.id)}</span>
                              </div>
                              <div className="mt-2 text-[12px] text-slate-300"><span className="font-bold text-white">{activePosition.toFixed(0)}%</span> through today's observed range</div>
                            </>
                          )}

                          <div className="mb-2 text-[10px] uppercase tracking-[0.12em] text-slate-500 font-mono">
                            Telemetry {telemetrySnapshot?.source ?? "UNAVAILABLE"}{telemetrySnapshot?.stale ? " • STALE/HISTORY" : " • LIVE"}
                          </div>

                          <div className="mt-7 border-t border-white/10 pt-4">
                            <div className="text-[11px] text-slate-400">Compared with 24H Average</div>
                            <div className="mt-2 flex items-center gap-2">
                              {activeVsAverage !== null ? (
                                <>
                                  {activeVsAverage >= 0 ? <TrendingUp className="h-5 w-5 text-emerald-400" /> : <TrendingDown className="h-5 w-5 text-sky-300" />}
                                  <span className="text-[18px] font-bold text-emerald-400 font-mono">{activeVsAverage >= 0 ? "+" : ""}{activeVsAverage.toFixed(active.id === "temperature" ? 1 : 0)} {active.unit}</span>
                                </>
                              ) : (
                                <span className="text-sm font-semibold text-slate-300">{gh.fertigationState}</span>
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
                  <span className="grid h-10 w-10 place-items-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-400/10">
                    <Activity className="h-5 w-5" />
                  </span>
                  <div>
                    <h3
                      className="text-[17px] font-bold tracking-tight text-white cursor-default"
                      title="Min, average, max and current values for each parameter"
                    >
                      Environmental 24H Overview
                    </h3>
                  </div>
                </div>
                <span className="pt-1 text-[10px] font-medium text-slate-300">min – max</span>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
                {metrics.map((item) => {
                  const current = item.current ?? null;
                  const min = Number(item.min);
                  const max = Number(item.max);
                  const avg = Number(item.avg);
                  const pos = current !== null && Number.isFinite(min) && Number.isFinite(max) && max > min ? Math.max(0, Math.min(100, ((current - min) / (max - min)) * 100)) : null;
                  const label = item.label.includes(item.unit) ? item.label : `${item.label} (${item.unit})`;
                  const barClass = item.id === "temperature" ? "bg-red-500" : item.id === "waterTemperature" ? "bg-cyan-500" : item.id === "humidity" ? "bg-blue-500" : item.id === "light" ? "bg-amber-400" : item.id === "tank" ? "bg-violet-500" : "bg-emerald-400";
                  return (
                    <button
                      key={`overview-${item.id}`}
                      type="button"
                      onClick={() => selectMetric(item.id as (typeof METRIC_TABS)[number]["id"])}
                      className="min-w-0 rounded-xl border border-white/10 bg-[#0b222c] p-3 text-left transition hover:border-white/15 hover:bg-[#0e2834]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[11px] font-semibold text-slate-200">{label}</span>
                        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                      </div>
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
                      <div className="mt-2 flex items-center justify-between text-[10px] text-slate-400">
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
      </div>

      {/* Plant & Fruit Data */}
      <div className="mt-5">
        <SectionCard className="gh-surface !border-0 !shadow-none bg-white"
          title="Plant & Fruit Data"
          icon={Leaf}
          iconTone="green"
          action={
            <Button size="sm" variant="outline" onClick={() => setObsOpen(true)}>
              <Plus className="h-3.5 w-3.5" /> Add Observation
            </Button>
          }
        >
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-[--color-line] bg-slate-50/60 p-4">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                <Sprout className="h-4 w-4 text-emerald-500" /> Plants
              </div>
              <div className="mt-2 flex items-end gap-2">
                <span className="text-3xl font-bold text-slate-900">{n(gh.plants.total)}</span>
                <span className="pb-1 text-xs text-slate-500">/ {n(gh.plants.tracked)} tracked</span>
              </div>
              <div className="mt-2 flex gap-1.5 text-[11px]">
                <Badge tone="green">{gh.plants.alive} alive</Badge>
                <Badge tone="red">{gh.plants.dead} dead</Badge>
              </div>
            </div>
            <div className="rounded-xl border border-[--color-line] bg-slate-50/60 p-4">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                <Apple className="h-4 w-4 text-red-400" /> Fruits
              </div>
              <div className="mt-2 flex items-end gap-2">
                <span className="text-3xl font-bold text-slate-900">{n(gh.plants.totalFruits)}</span>
                <span className="pb-1 text-xs text-slate-500">recorded</span>
              </div>
              <div className="mt-2 text-[11px] text-slate-500">
                Avg weight: <span className="font-semibold text-slate-700">{n(gh.plants.avgFruitWeightG)} g</span>
              </div>
            </div>
          </div>
          <div className="mt-3 rounded-lg bg-blue-50/70 px-3 py-2 text-[11px] leading-relaxed text-blue-700">
            Last observation: <span className="font-semibold">{gh.plants.latestObservation}</span> — plant height avg {gh.plants.avgHeightCm} cm.
          </div>
          {observations.length > 0 && (
            <div className="mt-3 space-y-1.5">
              <div className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Recent Observations</div>
              {observations.slice(0, 3).map((o) => (
                <div key={o.observationId} className="flex items-center gap-2 rounded-lg border border-slate-100 bg-white px-2.5 py-2 text-xs">
                  <span className="font-semibold text-slate-700">{o.plantId}</span>
                  <span className="text-slate-500">{o.heightCm} cm • {o.leafCount} leaves • {o.fruitCount} fruits</span>
                  <span className="ml-auto text-slate-400">{new Date(o.observedAt).toLocaleString("id-ID")}</span>
                  <button aria-label="Delete observation" title="Delete observation" onClick={() => setObsDeleteTarget(o)} className="cursor-pointer text-slate-300 transition hover:text-red-500">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      </div>


      {/* ---------------- Sensor row ---------------- */}
      <div className="mb-5 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
        <div className="group rounded-none border-0 border-l-2 border-red-400 bg-white/70 p-4 shadow-none transition hover:bg-red-50/40">
          <div className="flex items-center justify-between">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-red-50 text-red-500">
              <Thermometer className="h-[18px] w-[18px]" />
            </span>
            <span className={`flex items-center gap-1 text-xs font-semibold ${tempDeltaClass}`}>
              <TempTrendIcon className="h-3.5 w-3.5" />
              {delta(gh.telemetry.tempDeltaC, "°C")}
            </span>
          </div>
          <div className="mt-2.5 text-xs text-slate-500">Temperature</div>
          <div className="text-2xl font-bold text-slate-900">
            {gh.telemetry.temperatureC !== null ? gh.telemetry.temperatureC.toFixed(1) : "–"}<span className="text-sm font-medium text-slate-400"> °C</span>
          </div>
        </div>
        <div className="group rounded-none border-0 border-l-2 border-sky-400 bg-white/70 p-4 shadow-none transition hover:bg-sky-50/40">
          <div className="flex items-center justify-between">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-50 text-sky-500">
              <Droplets className="h-[18px] w-[18px]" />
            </span>
            <span className={`flex items-center gap-1 text-xs font-semibold ${(gh.telemetry.humidityDeltaPct ?? 0) >= 0 ? "text-emerald-600" : "text-red-500"}`}>
              {(gh.telemetry.humidityDeltaPct ?? 0) >= 0 ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}
              {delta(gh.telemetry.humidityDeltaPct)}
            </span>
          </div>
          <div className="mt-2.5 text-xs text-slate-500">Humidity</div>
          <div className="text-2xl font-bold text-slate-900">
            {gh.telemetry.humidityPct ?? "–"}<span className="text-sm font-medium text-slate-400"> %</span>
          </div>
        </div>
        <div className="group rounded-none border-0 border-l-2 border-amber-400 bg-white/70 p-4 shadow-none transition hover:bg-amber-50/40">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-50 text-amber-500">
            <Sun className="h-[18px] w-[18px]" />
          </span>
          <div className="mt-2.5 text-xs text-slate-500">Light</div>
          <div className="text-2xl font-bold text-slate-900">
            {gh.telemetry.lightLux !== null ? (gh.telemetry.lightLux / 1000).toFixed(1) : "–"}<span className="text-sm font-medium text-slate-400"> klux</span>
          </div>
          <div className="mt-0.5 text-[11px] text-slate-400">{lux(gh.telemetry.lightLux)}</div>
        </div>
        <div className="group rounded-none border-0 border-l-2 border-emerald-500 bg-white/70 p-4 shadow-none transition hover:bg-emerald-50/40">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
            <Sprout className="h-[18px] w-[18px]" />
          </span>
          <div className="mt-2.5 text-xs text-slate-500">HST <span className="text-slate-400">(Hari Setelah Tanam)</span></div>
          <div className="text-2xl font-bold text-slate-900">
            {gh.cropCycle?.status === "ACTIVE" ? (
              <>
                {gh.telemetry.hstDays}<span className="text-sm font-medium text-slate-400"> days</span>
              </>
            ) : gh.cropCycle?.status === "HARVESTED" ? (
              <span className="text-base font-bold text-amber-700">Panen</span>
            ) : (
              <span className="text-slate-400">–</span>
            )}
          </div>
        </div>
        <div className="group rounded-none border-0 border-l-2 border-violet-400 bg-white/70 p-4 shadow-none transition hover:bg-violet-50/40">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-50 text-violet-500">
            <Apple className="h-[18px] w-[18px]" />
          </span>
          <div className="mt-2.5 text-xs text-slate-500">HSP <span className="text-slate-400">(Hari Setelah Polinasi)</span></div>
          <div className="text-2xl font-bold text-slate-900">
            {gh.cropCycle?.status === "ACTIVE" && gh.telemetry.hspDays !== null ? (
              <>
                {gh.telemetry.hspDays}<span className="text-sm font-medium text-slate-400"> days</span>
              </>
            ) : (
              <span className="text-slate-400">–</span>
            )}
          </div>
        </div>
        <div className="group rounded-none border-0 border-l-2 border-blue-400 bg-white/70 p-4 shadow-none transition hover:bg-blue-50/40">
          <div className="flex items-center justify-between">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-blue-500">
              <Waves className="h-[18px] w-[18px]" />
            </span>
            <span className={`text-xs font-semibold ${(gh.telemetry.waterDeltaPct ?? 0) >= 0 ? "text-emerald-600" : "text-red-500"}`}>
              {delta(gh.telemetry.waterDeltaPct)}
            </span>
          </div>
          <div className="mt-2.5 text-xs text-slate-500">Water Today</div>
          <div className="text-2xl font-bold text-slate-900">
            {gh.telemetry.waterTodayL !== null ? n(gh.telemetry.waterTodayL) : "–"}<span className="text-sm font-medium text-slate-400"> L</span>
          </div>
          <div className="mt-0.5 text-[11px] text-slate-400">
            Yesterday: {gh.telemetry.waterYesterdayL !== null ? `${n(gh.telemetry.waterYesterdayL)} L` : "–"}
          </div>
        </div>
      </div>

      {/* ---------------- Camera Monitoring ---------------- */}
      <SectionCard
        title="Camera Monitoring"
        icon={Camera}
        iconTone="slate"
        subtitle={gh.online ? "3 cameras • snapshots every 15 minutes" : "Camera feeds unavailable"}
        className="mb-5 gh-surface !border-0 !shadow-none bg-white/95 ring-1 ring-slate-200/70"
        action={
          <div className="flex items-center gap-2 text-[11px]">
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-semibold ${gh.online ? "bg-emerald-50 text-emerald-600" : "bg-red-50 text-red-600"}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${gh.online ? "bg-emerald-500" : "bg-red-500"}`} />
              {gh.online ? "3 Online" : "Offline"}
            </span>
          </div>
        }
      >
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(260px,1fr)]">
          {/* Main camera */}
          <div className="group relative min-h-[250px] overflow-hidden rounded-xl border border-slate-200 bg-slate-100 lg:min-h-[330px]">
            <GreenhouseArt crop={gh.crop} variant="landscape" className="h-full w-full transition duration-500 group-hover:scale-[1.01]" />
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950/75 via-slate-950/10 to-transparent" />
            <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-slate-950/65 px-2.5 py-1.5 text-[10px] font-semibold text-white backdrop-blur">
              <Camera className="h-3 w-3" /> Camera 1
            </div>
            <span className="absolute right-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-emerald-500/90 px-2.5 py-1.5 text-[10px] font-semibold text-white">
              <span className="h-1.5 w-1.5 rounded-full bg-white" /> LIVE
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
              <div key={camera} className="group relative min-h-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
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
        <div className="mt-3 grid grid-cols-2 divide-x divide-slate-200 overflow-hidden rounded-xl border border-slate-100 bg-slate-50/70 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: "Temperature", value: gh.telemetry.temperatureC !== null ? `${gh.telemetry.temperatureC.toFixed(1)} °C` : "–" },
            { label: "Humidity", value: gh.telemetry.humidityPct !== null ? `${gh.telemetry.humidityPct}%` : "–" },
            { label: "Light", value: gh.telemetry.lightLux !== null ? `${(gh.telemetry.lightLux / 1000).toFixed(1)} klux` : "–" },
            { label: "HST", value: gh.cropCycle?.status === "ACTIVE" ? `${gh.telemetry.hstDays} days` : gh.cropCycle?.status === "HARVESTED" ? "Panen" : "–", hint: "Hari Setelah Tanam" },
            { label: "HSP", value: gh.cropCycle?.status === "ACTIVE" && gh.telemetry.hspDays !== null ? `${gh.telemetry.hspDays} days` : "–", hint: "Hari Setelah Polinasi" },
            { label: "Water Today", value: gh.telemetry.waterTodayL !== null ? `${n(gh.telemetry.waterTodayL)} L` : "–" },
          ].map((item) => (
            <div key={item.label} className="min-w-0 px-3 py-2.5">
              <div className="truncate text-[10px] text-slate-400" title={item.hint}>{item.label}</div>
              <div className="mt-0.5 truncate text-sm font-bold text-slate-800">{item.value}</div>
            </div>
          ))}
        </div>
      </SectionCard>


      {/* ---------------- Fertigation row ---------------- */}
      <div className="mb-5 grid grid-cols-1 gap-4 xl:grid-cols-3">
        {/* Current fertigation / tank */}
        {gh.currentRun ? (
          <SectionCard
            title="Current Fertigation"
            icon={Droplets}
            iconTone="blue"
            subtitle={`Started ${gh.currentRun.startedAt} • ETA ${gh.currentRun.estimatedFinish}`}
            className="xl:col-span-2 gh-surface !border-0 !shadow-none bg-white"
            action={<StatusBadge status="running" />}
          >
            <div className="mb-3.5 flex items-center justify-between text-[13px]">
              <span className="font-semibold text-slate-800">{gh.currentRun.recipeName}</span>
              <span className="text-slate-500">
                {gh.currentRun.elapsedLabel} elapsed • {gh.currentRun.progressPct}%
              </span>
            </div>
            <Progress value={gh.currentRun.progressPct} className="h-2" />
            <div className="mt-3.5 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                { label: "Water", value: `${gh.currentRun.waterDoneL} / ${gh.currentRun.targetWaterL} L` },
                { label: "Dosing A", value: `${gh.currentRun.dosingADoneMl} / ${gh.currentRun.dosingAml} ml` },
                { label: "Dosing B", value: `${gh.currentRun.dosingBDoneMl} / ${gh.currentRun.dosingBml} ml` },
                { label: "Estimated Finish", value: gh.currentRun.estimatedFinish },
              ].map((s) => (
                <div key={s.label} className="rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-2.5">
                  <div className="text-[11px] text-slate-400">{s.label}</div>
                  <div className="mt-0.5 text-sm font-bold text-slate-800">{s.value}</div>
                </div>
              ))}
            </div>
          </SectionCard>
        ) : (
          <SectionCard title="Mixing Tank" icon={Beaker} iconTone="blue" className="xl:col-span-2 gh-surface !border-0 !shadow-none bg-white" realtime={ghRealtimeState}>
            <div className="flex items-center gap-5">
              <div className="relative h-24 w-16 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                <div className="absolute bottom-0 w-full bg-gradient-to-t from-blue-500 to-sky-400" style={{ height: `${gh.telemetry.tankPct}%` }} />
                <div className="absolute inset-0 flex items-center justify-center text-sm font-bold text-slate-700">
                  {gh.telemetry.tankPct}%
                </div>
              </div>
              <div className="grid flex-1 grid-cols-2 gap-3 sm:grid-cols-3">
                {[
                  { label: "Capacity", value: `${gh.telemetry.tankCapacityL} L` },
                  { label: "Current", value: `${gh.telemetry.tankL} L` },
                  { label: "Temperature", value: "27.8 °C" },
                  { label: "Next Refill", value: nextSchedule ? `Today ${nextSchedule.time}` : "–" },
                  { label: "State", value: gh.fertigationState },
                ].map((s) => (
                  <div key={s.label} className="rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-2.5">
                    <div className="text-[11px] text-slate-400">{s.label}</div>
                    <div className="mt-0.5 text-sm font-bold text-slate-800">{s.value}</div>
                  </div>
                ))}
              </div>
            </div>
          </SectionCard>
        )}

        {/* Next schedule */}
        <SectionCard className="gh-surface !border-0 !shadow-none bg-white"
          title="Next Schedule"
          icon={CalendarClock}
          iconTone="violet"
          action={<ViewAllButton onClick={() => router(`/schedule?complex=${complex.id}&gh=${gh.id}`)}>View Schedule</ViewAllButton>}
        >
          {nextSchedule ? (
            <div className="space-y-3">
              <div className="flex items-center gap-3 rounded-xl border border-violet-100 bg-violet-50/50 p-3.5">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-violet-100 text-violet-600">
                  <Clock className="h-5 w-5" />
                </span>
                <div>
                  <div className="text-lg font-bold text-slate-900">{nextSchedule.time}</div>
                  <div className="text-xs text-slate-500">{nextSchedule.name}</div>
                </div>
                <StatusBadge status="scheduled" className="ml-auto" />
              </div>
              <div className="space-y-2 text-[13px]">
                <div className="flex justify-between"><span className="text-slate-500">Recipe</span><span className="font-medium text-slate-800">{gh.recipes.find((r) => r.id === nextSchedule.recipeId)?.name ?? "–"}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Target Water</span><span className="font-medium text-slate-800">{nextSchedule.targetWaterL} L</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Repeat</span><span className="font-medium text-slate-800">{nextSchedule.repeat}</span></div>
              </div>
            </div>
          ) : (
            <p className="text-sm text-slate-400">No upcoming schedule for this greenhouse.</p>
          )}
        </SectionCard>
      </div>

      {/* ---------------- Today's schedule + history ---------------- */}
      <div className="mb-5 grid grid-cols-1 gap-4 xl:grid-cols-2">
        <SectionCard className="gh-surface !border-0 !shadow-none bg-white"
          title="Today's Fertigation Schedule"
          icon={CalendarClock}
          iconTone="blue"
          action={<ViewAllButton onClick={() => router(`/schedule?complex=${complex.id}&gh=${gh.id}`)}>View All</ViewAllButton>}
        >
          {gh.fertigationSchedules.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 px-4 py-6 text-center text-sm text-slate-400">
              No fertigation schedules configured for this greenhouse.
            </p>
          ) : (
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b border-slate-100 text-left text-[11px] uppercase tracking-wide text-slate-400">
                  <th className="pb-2 font-medium">Time</th>
                  <th className="pb-2 font-medium">Recipe</th>
                  <th className="pb-2 font-medium">Duration</th>
                  <th className="pb-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {gh.fertigationSchedules.map((s) => (
                  <tr key={s.id} className="border-b border-slate-50 last:border-0">
                    <td className="py-2.5 font-semibold text-slate-800">{s.time}</td>
                    <td className="py-2.5 text-slate-600">{gh.recipes.find((r) => r.id === s.recipeId)?.name ?? "–"}</td>
                    <td className="py-2.5 text-slate-600">~23 min</td>
                    <td className="py-2.5"><StatusBadge status={s.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </SectionCard>

        <SectionCard className="gh-surface !border-0 !shadow-none bg-white"
          title="Fertigation History"
          icon={History}
          iconTone="slate"
          realtime={ghRealtimeState}
          action={<ViewAllButton onClick={() => router(`/fertigation?complex=${complex.id}`)}>View All</ViewAllButton>}
        >
          {gh.history.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 px-4 py-6 text-center text-sm text-slate-400">
              No fertigation history recorded yet for this greenhouse.
            </p>
          ) : (
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b border-slate-100 text-left text-[11px] uppercase tracking-wide text-slate-400">
                  <th className="pb-2 font-medium">Date & Time</th>
                  <th className="pb-2 font-medium">Recipe</th>
                  <th className="pb-2 font-medium">Water</th>
                  <th className="pb-2 font-medium">Dosing</th>
                  <th className="pb-2 font-medium">Result</th>
                </tr>
              </thead>
              <tbody>
                {gh.history.map((h) => (
                  <tr key={h.id} className="border-b border-slate-50 last:border-0">
                    <td className="py-2.5 font-medium text-slate-800">{h.date} {h.time}</td>
                    <td className="py-2.5 text-slate-600">{h.recipeName}</td>
                    <td className="py-2.5 text-slate-600">{h.waterL} L</td>
                    <td className="py-2.5 text-slate-600">A {h.dosingAml} / B {h.dosingBml} ml</td>
                    <td className="py-2.5"><StatusBadge status={h.result} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </SectionCard>
      </div>

      {/* ---------------- Complete greenhouse schedule ---------------- */}
      <ScheduleContent embedded selectedComplexId={complex.id} selectedGreenhouseId={gh.id} />

      {/* ---------------- Plant overview + fruit development ---------------- */}
      <div className="mb-5 grid grid-cols-1 gap-4 xl:grid-cols-2">
        <SectionCard className="gh-surface !border-0 !shadow-none bg-white" title="Plant Overview" icon={Sprout} iconTone="green">
          <div className="flex items-center gap-6">
            <Donut
              total={gh.plants.total}
              label="Plants"
              segments={[
                { value: gh.plants.alive, color: "#10b981" },
                { value: gh.plants.dead, color: "#ef4444" },
              ]}
            />
            <div className="flex-1 space-y-2.5">
              {[
                { label: "Alive", value: gh.plants.alive, color: "bg-emerald-500", pct: Math.round((gh.plants.alive / Math.max(1, gh.plants.total)) * 100) },
                { label: "Dead", value: gh.plants.dead, color: "bg-red-500", pct: Math.round((gh.plants.dead / Math.max(1, gh.plants.total)) * 100) },
                { label: "Tracked", value: gh.plants.tracked, color: "bg-blue-500", pct: Math.round((gh.plants.tracked / Math.max(1, gh.plants.total)) * 100) },
              ].map((r) => (
                <div key={r.label}>
                  <div className="mb-1 flex items-center justify-between text-[13px]">
                    <span className="text-slate-600">{r.label}</span>
                    <span className="font-semibold text-slate-800">{r.value} ({r.pct}%)</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                    <div className={`h-full rounded-full ${r.color}`} style={{ width: `${r.pct}%` }} />
                  </div>
                </div>
              ))}
              <div className="pt-1 text-[11px] text-slate-400">Survival rate {Math.round((gh.plants.alive / Math.max(1, gh.plants.total)) * 100)}%</div>
            </div>
          </div>
        </SectionCard>

        <SectionCard className="gh-surface !border-0 !shadow-none bg-white"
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
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-500" /> Fruit count</span>
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-blue-500" /> Avg weight (g)</span>
          </div>
        </SectionCard>
      </div>

      {/* ---------------- Equipment ---------------- */}
      <SectionCard className="gh-surface !border-0 !shadow-none bg-white" title="GH Hardware &amp; Capability" icon={Wrench} iconTone="slate" realtime={ghRealtimeState} subtitle="Dedicated hardware reported by the Complex controller">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-9">
          {equipmentCards.map((eq) => (
            <div key={eq.name} className={`rounded-xl border p-3 text-center ${eq.status === "OFFLINE" ? "border-slate-200 bg-slate-100/80 opacity-70" : "border-[--color-line] bg-slate-50/60"}`}>
              <div className="text-sm font-semibold text-slate-800">{eq.name}</div>
              <div className="mt-1 text-[10px] text-slate-400">{eq.detail}</div>
              <div className="mt-2 flex justify-center">
                {eq.name === "Temperature Sensor" ? (
                  <SensorRetryBadge
                    sensorId="sensor_dht22"
                    sensorLabel="Air Temp"
                    retryInfo={gh.telemetry.sensorRetries?.dht22 ?? (telemetrySnapshot?.values?.dht22RetryState ? { state: telemetrySnapshot.values.dht22RetryState as any, retryCount: Number(telemetrySnapshot.values.dht22RetryCount ?? 0), maxRetries: 10 } : null)}
                    hasValue={gh.telemetry.temperatureC !== null}
                    complexId={complex.id}
                    ghId={gh.id}
                  />
                ) : eq.name === "Humidity Sensor" ? (
                  <SensorRetryBadge
                    sensorId="sensor_dht22"
                    sensorLabel="Humidity"
                    retryInfo={gh.telemetry.sensorRetries?.dht22 ?? (telemetrySnapshot?.values?.dht22RetryState ? { state: telemetrySnapshot.values.dht22RetryState as any, retryCount: Number(telemetrySnapshot.values.dht22RetryCount ?? 0), maxRetries: 10 } : null)}
                    hasValue={gh.telemetry.humidityPct !== null}
                    complexId={complex.id}
                    ghId={gh.id}
                  />
                ) : (
                  <StatusBadge status={eq.status.toLowerCase()} />
                )}
              </div>
            </div>
          ))}
        </div>
      </SectionCard>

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
            </div>
          </div>,
          document.body
        )}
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
