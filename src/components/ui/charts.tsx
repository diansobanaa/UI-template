"use client";

import { useId, useState, useRef, useCallback, useEffect, useMemo } from "react";
import type { SeriesPoint } from "@/lib/types";
import {
  formatMetricValue,
  calculateStatisticalEnvelopes,
  type TargetBand,
  type StatEnvelope,
} from "@/lib/telemetry-presentation";
import { ZoomIn, ZoomOut, RotateCcw, ChevronLeft, ChevronRight, Clock, Droplets, Activity } from "lucide-react";

export type { TargetBand, StatEnvelope };

export interface ChartEventMarker {
  time: string; // "12:15"
  slot?: number;
  title: string; // "Fertigation Run"
  type: "fertigation" | "schedule" | "alert" | "system";
  status?: "completed" | "running" | "scheduled" | "failed" | string;
  details?: string;
  waterL?: number;
  recipeName?: string;
}

export interface MultiSeriesSpec {
  id: string;
  label: string;
  unit: string;
  color: string;
  points: SeriesPoint[];
  sensorName?: string;
}

export interface ActiveOverlaySpec {
  metricId: string;
  label: string;
  color: string;
  points: SeriesPoint[];
  unit: string;
  useSecondaryAxis?: boolean;
  strokeDasharray?: string;
  strokeWidth?: number;
}

export interface AreaChartProps {
  points: SeriesPoint[];
  color?: string;
  height?: number;
  yTicks?: number;
  xLabelEvery?: number;
  unit?: string;
  compact?: boolean;
  metricId?: string;
  metricLabel?: string;
  sensorName?: string;
  multiSeries?: MultiSeriesSpec[];
  activeOverlays?: ActiveOverlaySpec[];
  targetBand?: TargetBand;
  showEnvelope?: boolean;
  sharedHoverSlot?: number | null;
  onHoverSlotChange?: (slot: number | null) => void;
  sharedZoomRange?: [number, number] | null;
  onZoomRangeChange?: (range: [number, number] | null) => void;
  hideInternalZoomBar?: boolean;
  showActuatorStrip?: boolean;
  onSlotClick?: (slot: number, point: SeriesPoint) => void;
  events?: ChartEventMarker[];
  enableZoom?: boolean;
  enableTooltip?: boolean;
  selectedDate?: string;
  isBackfilling?: boolean;
  onInteractionChange?: (active: boolean) => void;
  className?: string;
}

export interface SegmentResult {
  linePath: string;
  areaPath: string;
  isSingle: boolean;
  singlePt: { origIdx: number; value: number };
}

/**
 * Groups continuous series points into discrete segments preserving outage gaps.
 * An outage gap exceeding maxGap (default: 2 slots) produces a clean visual break without false interpolation.
 */
export function computeSegmentPaths(
  points: SeriesPoint[],
  visibleStart: number,
  visibleEnd: number,
  mapX: (slotIdx: number) => number,
  mapY: (val: number) => number,
  baselineY: number,
  maxGap = 2
): SegmentResult[] {
  const validPts: { origIdx: number; value: number }[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const idx = p.slot ?? i;
    if (idx >= visibleStart && idx <= visibleEnd && typeof p.value === "number" && Number.isFinite(p.value)) {
      validPts.push({ origIdx: idx, value: p.value });
    }
  }

  const segments: Array<Array<{ origIdx: number; value: number }>> = [];
  let curSeg: Array<{ origIdx: number; value: number }> = [];

  for (let i = 0; i < validPts.length; i++) {
    const pt = validPts[i];
    if (curSeg.length === 0) {
      curSeg.push(pt);
    } else {
      const prev = curSeg[curSeg.length - 1];
      if (pt.origIdx - prev.origIdx <= maxGap) {
        curSeg.push(pt);
      } else {
        segments.push(curSeg);
        curSeg = [pt];
      }
    }
  }
  if (curSeg.length > 0) {
    segments.push(curSeg);
  }

  return segments.map((seg) => {
    const linePath = seg
      .map((p, i) => `${i === 0 ? "M" : "L"} ${mapX(p.origIdx).toFixed(1)} ${mapY(p.value).toFixed(1)}`)
      .join("");
    const firstX = mapX(seg[0].origIdx).toFixed(1);
    const lastX = mapX(seg[seg.length - 1].origIdx).toFixed(1);
    const areaPath = `${linePath} L ${lastX} ${baselineY.toFixed(1)} L ${firstX} ${baselineY.toFixed(1)} Z`;
    return {
      linePath,
      areaPath,
      isSingle: seg.length === 1,
      singlePt: seg[0],
    };
  });
}

/**
 * Constructs an SVG closed polygon path (M ... L ... L ... Z) for statistical confidence ribbons.
 * Handles sensor outage gaps and upcoming slots by generating disjoint sub-polygons.
 */
export function buildEnvelopeRibbonPath(
  envelope: StatEnvelope | null | undefined,
  points: SeriesPoint[],
  visibleStart: number,
  visibleEnd: number,
  mapX: (slot: number) => number,
  mapY: (val: number) => number
): string {
  if (!envelope || !envelope.upper || !envelope.lower) return "";
  const n = points.length;
  if (n === 0) return "";

  const segments: string[] = [];
  let curSlots: number[] = [];

  const start = Math.max(0, visibleStart);
  const end = Math.min(n - 1, visibleEnd);

  for (let i = start; i <= end; i++) {
    const u = envelope.upper[i];
    const l = envelope.lower[i];
    const hasData =
      typeof u === "number" &&
      Number.isFinite(u) &&
      typeof l === "number" &&
      Number.isFinite(l);

    if (hasData) {
      curSlots.push(i);
    } else {
      if (curSlots.length >= 2) {
        segments.push(renderRibbonSegment(curSlots, envelope, mapX, mapY));
      }
      curSlots = [];
    }
  }

  if (curSlots.length >= 2) {
    segments.push(renderRibbonSegment(curSlots, envelope, mapX, mapY));
  }

  return segments.join(" ");
}

function renderRibbonSegment(
  slots: number[],
  envelope: StatEnvelope,
  mapX: (slot: number) => number,
  mapY: (val: number) => number
): string {
  const upperCoords = slots.map(
    (s, idx) => `${idx === 0 ? "M " : " L "}${mapX(s).toFixed(1)} ${mapY(envelope.upper[s] as number).toFixed(1)}`
  );
  const lowerCoords = [...slots]
    .reverse()
    .map(
      (s) => ` L ${mapX(s).toFixed(1)} ${mapY(envelope.lower[s] as number).toFixed(1)}`
    );
  return `${upperCoords.join("")}${lowerCoords.join("")} Z`;
}

/* ---------------------------- AreaChart --------------------------- */

export function AreaChart({
  points,
  color = "#16a34a",
  height = 210,
  yTicks = 4,
  xLabelEvery = 4,
  unit = "",
  compact = false,
  metricId,
  metricLabel,
  sensorName,
  multiSeries,
  activeOverlays,
  targetBand,
  showEnvelope = false,
  sharedHoverSlot,
  onHoverSlotChange,
  sharedZoomRange,
  onZoomRangeChange,
  hideInternalZoomBar = false,
  showActuatorStrip = false,
  onSlotClick,
  events,
  enableZoom = true,
  enableTooltip = true,
  selectedDate,
  isBackfilling = false,
  onInteractionChange,
  className = "",
}: AreaChartProps) {
  const gradId = useId().replace(/[^a-zA-Z0-9]/g, "");
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const isCompact = compact || height <= 60;
  const hasSecondaryAxis =
    !isCompact &&
    Boolean(activeOverlays?.some((o) => o.useSecondaryAxis && o.points && o.points.length > 0));

  const W = 1000;
  const H = 260;
  const padL = isCompact ? 2 : 46;
  const padR = isCompact ? 2 : hasSecondaryAxis ? 48 : 14;
  const padT = isCompact ? 2 : 16;
  const padB = isCompact ? 2 : 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const isDaily288 = points.length === 288;
  const totalSlots = points.length;

  // Zoom & Interactive Range State (supports controlled sharedZoomRange for synchronized Matrix Grid)
  const [localZoomRange, setLocalZoomRange] = useState<[number, number] | null>(null);
  const zoomRange = sharedZoomRange !== undefined ? sharedZoomRange : localZoomRange;
  const setZoomRange = useCallback(
    (next: [number, number] | null) => {
      if (onZoomRangeChange) onZoomRangeChange(next);
      if (sharedZoomRange === undefined) setLocalZoomRange(next);
    },
    [onZoomRangeChange, sharedZoomRange]
  );
  const [activePreset, setActivePreset] = useState<"1H" | "3H" | "6H" | "12H" | "24H" | null>(null);

  // Controlled vs Uncontrolled Hover Crosshair State
  const [localHoverSlot, setLocalHoverSlot] = useState<number | null>(null);
  const effectiveHoverSlot = sharedHoverSlot !== undefined ? sharedHoverSlot : localHoverSlot;
  const [pointerPx, setPointerPx] = useState<{ x: number; y: number } | null>(null);
  const lastEmittedSlotRef = useRef<number | null>(null);

  // Drag-to-Select (Brush Zoom) & Ctrl+Drag Pan State
  const [dragStartSlot, setDragStartSlot] = useState<number | null>(null);
  const [dragCurrentSlot, setDragCurrentSlot] = useState<number | null>(null);
  const [panDragOrigin, setPanDragOrigin] = useState<{ clientX: number; range: [number, number] } | null>(null);
  const isDragging = dragStartSlot !== null && dragCurrentSlot !== null;

  // Clamp visible range
  const visibleStart = zoomRange ? Math.max(0, zoomRange[0]) : 0;
  const visibleEnd = zoomRange
    ? Math.min(totalSlots - 1, zoomRange[1])
    : isDaily288
    ? 287
    : Math.max(1, totalSlots - 1);

  // Check valid points across the whole primary dataset
  const allValidPoints = useMemo(() => {
    return points
      .map((p, i) => ({ ...p, origIdx: p.slot ?? i }))
      .filter((p): p is typeof p & { value: number } => typeof p.value === "number" && Number.isFinite(p.value));
  }, [points]);

  // Valid points strictly within the active visible window
  const visibleValidPoints = useMemo(() => {
    return allValidPoints.filter((p) => p.origIdx >= visibleStart && p.origIdx <= visibleEnd);
  }, [allValidPoints, visibleStart, visibleEnd]);

  // Notify parent of active interaction to pause carousel
  const handleInteractionStart = useCallback(() => {
    onInteractionChange?.(true);
  }, [onInteractionChange]);

  const handleInteractionEnd = useCallback(() => {
    onInteractionChange?.(false);
  }, [onInteractionChange]);

  // Coordinate mappers
  const x = useCallback(
    (slotIdx: number) => {
      const denom = Math.max(1, visibleEnd - visibleStart);
      const ratio = (slotIdx - visibleStart) / denom;
      return padL + ratio * plotW;
    },
    [visibleStart, visibleEnd, padL, plotW]
  );

  const slotFromSvgX = useCallback(
    (svgX: number) => {
      const clamped = Math.max(padL, Math.min(W - padR, svgX));
      const ratio = (clamped - padL) / plotW;
      const denom = Math.max(1, visibleEnd - visibleStart);
      return Math.round(visibleStart + ratio * denom);
    },
    [padL, padR, plotW, visibleStart, visibleEnd]
  );

  // Primary Y Domain Calculation
  const effectivePointsForY = visibleValidPoints.length > 0 ? visibleValidPoints : allValidPoints;
  const { min, max } = useMemo(() => {
    if (effectivePointsForY.length === 0) return { min: 0, max: 10 };
    const values = effectivePointsForY.map((p) => p.value);
    let vMin = Math.min(...values);
    let vMax = Math.max(...values);
    if (vMax === vMin) {
      vMax += 1;
      vMin -= 1;
    }
    const pad = (vMax - vMin) * 0.12;
    return {
      min: Math.floor(vMin - pad),
      max: Math.ceil(vMax + pad),
    };
  }, [effectivePointsForY]);

  const y = useCallback(
    (v: number) => padT + (1 - (v - min) / Math.max(1, max - min)) * plotH,
    [padT, plotH, min, max]
  );

  // Secondary Y Domain Calculation for Overlays
  const secondaryValidPoints = useMemo(() => {
    if (!hasSecondaryAxis || !activeOverlays) return [];
    const pts: { origIdx: number; value: number }[] = [];
    for (const ov of activeOverlays) {
      if (ov.useSecondaryAxis && ov.points) {
        ov.points.forEach((p, i) => {
          const idx = p.slot ?? i;
          if (typeof p.value === "number" && Number.isFinite(p.value)) {
            pts.push({ origIdx: idx, value: p.value });
          }
        });
      }
    }
    return pts;
  }, [hasSecondaryAxis, activeOverlays]);

  const visibleSecondaryPoints = useMemo(() => {
    return secondaryValidPoints.filter((p) => p.origIdx >= visibleStart && p.origIdx <= visibleEnd);
  }, [secondaryValidPoints, visibleStart, visibleEnd]);

  const effectiveSecondaryPoints =
    visibleSecondaryPoints.length > 0 ? visibleSecondaryPoints : secondaryValidPoints;

  const { secMin, secMax } = useMemo(() => {
    if (!hasSecondaryAxis || effectiveSecondaryPoints.length === 0) {
      return { secMin: 0, secMax: 100 };
    }
    const vals = effectiveSecondaryPoints.map((p) => p.value);
    let vMin = Math.min(...vals);
    let vMax = Math.max(...vals);
    if (vMax === vMin) {
      vMax += 1;
      vMin -= 1;
    }
    const pad = (vMax - vMin) * 0.12 || 1;
    return {
      secMin: Math.floor(vMin - pad),
      secMax: Math.ceil(vMax + pad),
    };
  }, [hasSecondaryAxis, effectiveSecondaryPoints]);

  // Detect whether secondary overlays span multiple distinct physical units (e.g., % + kPa + klux)
  const secondaryDistinctUnits = useMemo(() => {
    const units = new Set<string>();
    if (activeOverlays) {
      for (const ov of activeOverlays) {
        if (ov.useSecondaryAxis && ov.points?.some((p) => typeof p.value === "number" && Number.isFinite(p.value))) {
          units.add(ov.unit || ov.metricId);
        }
      }
    }
    return units.size;
  }, [activeOverlays]);

  const isMultiUnitSecondary = secondaryDistinctUnits >= 2;

  const ySec = useCallback(
    (v: number) => padT + (1 - (v - secMin) / Math.max(1, secMax - secMin)) * plotH,
    [padT, plotH, secMin, secMax]
  );

  // Per-overlay Y-axis mapper: when 2+ distinct secondary units are combined (Telemetri Gabungan),
  // each overlay auto-scales cleanly to its own visible [min, max] so small-unit curves (e.g. VPD kPa)
  // never flatten against large-unit curves (e.g. Humidity % or Light klux).
  const overlayYMappers = useMemo(() => {
    const map = new Map<string, (v: number) => number>();
    if (!activeOverlays || activeOverlays.length === 0) return map;
    for (const ov of activeOverlays) {
      if (!ov.useSecondaryAxis) {
        map.set(ov.metricId, y);
        continue;
      }
      if (!isMultiUnitSecondary) {
        map.set(ov.metricId, ySec);
        continue;
      }
      const visVals: number[] = [];
      const allVals: number[] = [];
      ov.points?.forEach((p, i) => {
        const idx = p.slot ?? i;
        if (typeof p.value === "number" && Number.isFinite(p.value)) {
          allVals.push(p.value);
          if (idx >= visibleStart && idx <= visibleEnd) visVals.push(p.value);
        }
      });
      const src = visVals.length > 0 ? visVals : allVals;
      if (src.length === 0) {
        map.set(ov.metricId, ySec);
        continue;
      }
      let lo = Math.min(...src);
      let hi = Math.max(...src);
      if (hi === lo) {
        const bump = Math.abs(lo) < 5 ? 0.5 : 1;
        lo -= bump;
        hi += bump;
      }
      const pad = (hi - lo) * 0.14 || 0.5;
      const oMin = lo - pad;
      const oMax = hi + pad;
      const span = Math.max(1e-6, oMax - oMin);
      map.set(ov.metricId, (v: number) => padT + (1 - (v - oMin) / span) * plotH);
    }
    return map;
  }, [activeOverlays, isMultiUnitSecondary, y, ySec, visibleStart, visibleEnd, padT, plotH]);

  const hasAnyOverlayValidPoint = useMemo(
    () =>
      Boolean(
        activeOverlays?.some((ov) =>
          ov.points?.some((p) => typeof p.value === "number" && Number.isFinite(p.value))
        )
      ),
    [activeOverlays]
  );

  const fmtSecY = useCallback(
    (v: number) => {
      if (Math.abs(v) >= 1000) return `${Math.round(v / 100) / 10}k`;
      if (secMax - secMin < 3) return v.toFixed(2);
      return `${Math.round(v * 10) / 10}`;
    },
    [secMin, secMax]
  );

  // Group visible continuous points into segments so gaps are physically preserved
  const segmentPaths = useMemo(() => {
    return computeSegmentPaths(points, visibleStart, visibleEnd, x, y, H - padB, 2);
  }, [points, visibleStart, visibleEnd, x, y, H, padB]);

  // Moving statistical envelopes for confidence ribbon
  const envelope = useMemo(() => {
    if (!showEnvelope || isCompact) return null;
    return calculateStatisticalEnvelopes(points, 12);
  }, [showEnvelope, isCompact, points]);

  const envelopeRibbonPath = useMemo(() => {
    if (!showEnvelope || !envelope || isCompact) return "";
    return buildEnvelopeRibbonPath(envelope, points, visibleStart, visibleEnd, x, y);
  }, [showEnvelope, envelope, isCompact, points, visibleStart, visibleEnd, x, y]);

  // Agronomic target corridor geometry
  const targetCorridor = useMemo(() => {
    if (!targetBand || isCompact) return null;
    const bMin = Math.min(targetBand.min, targetBand.max);
    const bMax = Math.max(targetBand.min, targetBand.max);

    const yTopRaw = y(bMax);
    const yBottomRaw = y(bMin);

    const bandTop = Math.max(padT, Math.min(H - padB, yTopRaw));
    const bandBottom = Math.max(padT, Math.min(H - padB, yBottomRaw));
    const bandHeight = Math.max(0, bandBottom - bandTop);

    const isVisible = bandHeight > 0;
    const showTopLine = yTopRaw >= padT && yTopRaw <= H - padB;
    const showBottomLine = yBottomRaw >= padT && yBottomRaw <= H - padB;
    const bandColor = targetBand.color || "#10b981";

    return {
      bandTop,
      bandBottom,
      bandHeight,
      isVisible,
      showTopLine,
      showBottomLine,
      yTopRaw,
      yBottomRaw,
      bandColor,
      label: targetBand.label,
    };
  }, [targetBand, isCompact, y, padT, H, padB]);

  // Milestone labels on X-axis (adaptive to zoom window)
  const milestones = useMemo(() => {
    if (isCompact) return [];
    const span = visibleEnd - visibleStart;

    if (isDaily288) {
      if (!zoomRange || span >= 240) {
        return [
          { slot: 0, label: "00:00" },
          { slot: 48, label: "04:00" },
          { slot: 96, label: "08:00" },
          { slot: 144, label: "12:00" },
          { slot: 192, label: "16:00" },
          { slot: 240, label: "20:00" },
          { slot: 287, label: "23:59" },
        ].filter((m) => m.slot >= visibleStart && m.slot <= visibleEnd);
      }

      const step = span <= 15 ? 3 : span <= 36 ? 6 : span <= 80 ? 12 : 24;
      const res: { slot: number; label: string }[] = [];
      const firstSlot = Math.ceil(visibleStart / step) * step;
      for (let s = firstSlot; s <= visibleEnd; s += step) {
        const timeStr = `${String(Math.floor((s * 5) / 60)).padStart(2, "0")}:${String((s * 5) % 60).padStart(2, "0")}`;
        res.push({ slot: s, label: points[s]?.label || timeStr });
      }
      return res;
    }

    if (points.length === 90) {
      const slots = [0, 15, 30, 45, 60, 75, 89];
      return slots
        .filter((s) => s >= visibleStart && s <= visibleEnd)
        .map((s) => ({
          slot: s,
          label: points[s]?.label ? points[s].label.split(" ")[0] : `D-${Math.round((89 - s) / 3)}`,
        }));
    }

    if (points.length === 168) {
      const slots = [0, 24, 48, 72, 96, 120, 144, 167];
      return slots
        .filter((s) => s >= visibleStart && s <= visibleEnd)
        .map((s) => ({
          slot: s,
          label: points[s]?.label ? points[s].label.split(" ")[0] : `D-${Math.round((167 - s) / 24)}`,
        }));
    }

    return [];
  }, [isCompact, isDaily288, zoomRange, visibleStart, visibleEnd, points]);

  // Zoom preset handlers
  const applyPreset = (preset: "1H" | "3H" | "6H" | "12H" | "24H") => {
    if (!isDaily288) return;
    setActivePreset(preset);

    if (preset === "24H") {
      setZoomRange(null);
      return;
    }

    const spanMap = { "1H": 12, "3H": 36, "6H": 72, "12H": 144 };
    const span = spanMap[preset];

    let targetSlot = effectiveHoverSlot;
    if (targetSlot === null) {
      const last = allValidPoints[allValidPoints.length - 1];
      targetSlot = last ? last.origIdx : 144;
    }

    let start = Math.max(0, targetSlot - Math.floor(span / 2));
    let end = start + span;
    if (end > 287) {
      end = 287;
      start = Math.max(0, end - span);
    }
    setZoomRange([start, end]);
  };

  const resetZoom = () => {
    setZoomRange(null);
    setActivePreset("24H");
    setLocalHoverSlot(null);
    onHoverSlotChange?.(null);
  };

  const pan = (deltaSlots: number) => {
    if (!zoomRange) return;
    const span = zoomRange[1] - zoomRange[0];
    let newStart = zoomRange[0] + deltaSlots;
    let newEnd = newStart + span;
    if (newStart < 0) {
      newStart = 0;
      newEnd = span;
    }
    if (newEnd > totalSlots - 1) {
      newEnd = totalSlots - 1;
      newStart = Math.max(0, newEnd - span);
    }
    setZoomRange([newStart, newEnd]);
    setActivePreset(null);
  };

  // SVG Pointer Event Handlers
  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (isCompact || !enableZoom) return;
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    // Ctrl+Drag or Middle-Click initiates smooth Pan when zoomed
    if ((e.ctrlKey || e.metaKey || e.button === 1) && zoomRange) {
      e.preventDefault();
      setPanDragOrigin({ clientX: e.clientX, range: [zoomRange[0], zoomRange[1]] });
      handleInteractionStart();
      return;
    }
    const svgX = ((e.clientX - rect.left) / rect.width) * W;
    const slot = slotFromSvgX(svgX);
    setDragStartSlot(slot);
    setDragCurrentSlot(slot);
    handleInteractionStart();
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (isCompact) return;
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;

    if (panDragOrigin) {
      const dxPx = e.clientX - panDragOrigin.clientX;
      const span = panDragOrigin.range[1] - panDragOrigin.range[0];
      const plotPx = rect.width * (plotW / W);
      const deltaSlots = Math.round((-dxPx / Math.max(1, plotPx)) * span);
      let nextStart = panDragOrigin.range[0] + deltaSlots;
      let nextEnd = nextStart + span;
      if (nextStart < 0) {
        nextStart = 0;
        nextEnd = span;
      }
      if (nextEnd > totalSlots - 1) {
        nextEnd = totalSlots - 1;
        nextStart = Math.max(0, nextEnd - span);
      }
      setZoomRange([nextStart, nextEnd]);
      setActivePreset(null);
      return;
    }

    const svgX = ((e.clientX - rect.left) / rect.width) * W;
    const slot = slotFromSvgX(svgX);

    if (dragStartSlot !== null) {
      setDragCurrentSlot(slot);
    }

    if (enableTooltip) {
      setLocalHoverSlot(slot);
      setPointerPx({ x: e.clientX - rect.left, y: e.clientY - rect.top });

      if (slot !== lastEmittedSlotRef.current) {
        lastEmittedSlotRef.current = slot;
        onHoverSlotChange?.(slot);
      }
    }
  };

  const handlePointerUp = () => {
    if (panDragOrigin) {
      setPanDragOrigin(null);
      return;
    }
    if (dragStartSlot !== null && dragCurrentSlot !== null) {
      const diff = Math.abs(dragCurrentSlot - dragStartSlot);
      if (diff >= 3 && enableZoom && totalSlots >= 8) {
        const start = Math.min(dragStartSlot, dragCurrentSlot);
        const end = Math.max(dragStartSlot, dragCurrentSlot);
        setZoomRange([start, end]);
        setActivePreset(null);
      } else if (diff <= 1 && onSlotClick) {
        const pt = points[dragStartSlot];
        if (pt) onSlotClick(dragStartSlot, pt);
      }
    }
    setDragStartSlot(null);
    setDragCurrentSlot(null);
  };

  // Native non-passive Wheel Listener:
  // - Ctrl + Scroll (or trackpad pinch): smooth cursor-anchored Zoom In / Zoom Out (works on 24H, 7D, 30D!)
  // - Shift + Scroll: horizontal Pan when zoomed
  // - Plain Scroll: passes through untouched so page scrolling is never hijacked
  const wheelStateRef = useRef({ visibleStart, visibleEnd, totalSlots, enableZoom, isCompact, zoomRange, padL, plotW, W });
  wheelStateRef.current = { visibleStart, visibleEnd, totalSlots, enableZoom, isCompact, zoomRange, padL, plotW, W };

  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return;
    const onNativeWheel = (e: WheelEvent) => {
      const st = wheelStateRef.current;
      if (st.isCompact || !st.enableZoom || st.totalSlots < 8) return;

      // Shift + Scroll => Pan left/right when zoomed
      if (e.shiftKey && !e.ctrlKey && !e.metaKey && st.zoomRange) {
        e.preventDefault();
        const span = st.visibleEnd - st.visibleStart;
        const step = Math.max(1, Math.round(span * 0.18));
        const delta = e.deltaY > 0 ? step : -step;
        let nextStart = st.visibleStart + delta;
        let nextEnd = nextStart + span;
        if (nextStart < 0) {
          nextStart = 0;
          nextEnd = span;
        }
        if (nextEnd > st.totalSlots - 1) {
          nextEnd = st.totalSlots - 1;
          nextStart = Math.max(0, nextEnd - span);
        }
        setZoomRange([nextStart, nextEnd]);
        setActivePreset(null);
        return;
      }

      // Ctrl + Scroll (or Cmd/Pinch) => Cursor-anchored Zoom In / Out
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = svgEl.getBoundingClientRect();
      if (!rect.width) return;

      const svgX = ((e.clientX - rect.left) / rect.width) * st.W;
      const ratio = Math.max(0, Math.min(1, (svgX - st.padL) / Math.max(1, st.plotW)));
      const currentSpan = Math.max(1, st.visibleEnd - st.visibleStart);
      const anchorSlot = st.visibleStart + ratio * currentSpan;

      const factor = e.deltaY < 0 ? 0.72 : 1.38;
      const minSpan = Math.min(6, Math.max(3, Math.floor(st.totalSlots / 6)));
      const newSpan = Math.round(currentSpan * factor);

      if (newSpan >= st.totalSlots - 1) {
        setZoomRange(null);
        setActivePreset("24H");
        return;
      }
      const clampedSpan = Math.max(minSpan, Math.min(st.totalSlots - 1, newSpan));
      let nextStart = Math.round(anchorSlot - ratio * clampedSpan);
      let nextEnd = nextStart + clampedSpan;
      if (nextStart < 0) {
        nextStart = 0;
        nextEnd = clampedSpan;
      }
      if (nextEnd > st.totalSlots - 1) {
        nextEnd = st.totalSlots - 1;
        nextStart = Math.max(0, nextEnd - clampedSpan);
      }
      setZoomRange([nextStart, nextEnd]);
      setActivePreset(null);
    };

    svgEl.addEventListener("wheel", onNativeWheel, { passive: false });
    return () => svgEl.removeEventListener("wheel", onNativeWheel);
  }, [setZoomRange]);

  const handlePointerLeave = () => {
    if (panDragOrigin) setPanDragOrigin(null);
    if (!isDragging) {
      setLocalHoverSlot(null);
      setPointerPx(null);
      if (lastEmittedSlotRef.current !== null) {
        lastEmittedSlotRef.current = null;
        onHoverSlotChange?.(null);
      }
      handleInteractionEnd();
    }
  };

  // Keyboard accessibility
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (isCompact) return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      const next = Math.min(visibleEnd, (effectiveHoverSlot ?? visibleStart) + 1);
      setLocalHoverSlot(next);
      onHoverSlotChange?.(next);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      const prev = Math.max(visibleStart, (effectiveHoverSlot ?? visibleStart) - 1);
      setLocalHoverSlot(prev);
      onHoverSlotChange?.(prev);
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      pan(0);
    } else if (e.key === "-") {
      e.preventDefault();
    } else if (e.key === "Escape" || e.key.toLowerCase() === "r") {
      resetZoom();
    }
  };

  const fmtY = (v: number) => (Math.abs(v) >= 1000 ? `${Math.round(v / 100) / 10}k` : `${Math.round(v * 10) / 10}`);

  // Matching event marker if effectiveHoverSlot is near an event (Must be declared before any early return to obey Rules of Hooks)
  const matchingEvent = useMemo(() => {
    if (!events || effectiveHoverSlot === null) return null;
    const targetTime = points[effectiveHoverSlot]?.label;
    return events.find(
      (ev) => ev.time === targetTime || (ev.slot !== undefined && Math.abs(ev.slot - effectiveHoverSlot) <= 1)
    );
  }, [events, effectiveHoverSlot, points]);

  // Empty state handling (allow rendering if primary is empty but combined overlays have data)
  if (allValidPoints.length === 0 && !hasAnyOverlayValidPoint) {
    return (
      <div
        className={`flex w-full items-center justify-center rounded-xl border border-dashed border-slate-700/40 text-xs text-slate-400 ${className}`}
        style={{ height }}
      >
        No measured telemetry available.
      </div>
    );
  }

  // Active point for primary series at effectiveHoverSlot
  const activePt = effectiveHoverSlot !== null ? points[effectiveHoverSlot] : null;
  const lastPoint = allValidPoints[allValidPoints.length - 1];

  // Bare compact sparkline mode (100% backward compatible for dashboard carousel thumbnails)
  if (isCompact) {
    return (
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height }} preserveAspectRatio="none">
        <defs>
          <linearGradient id={`grad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.28" />
            <stop offset="100%" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {segmentPaths.map((sp, idx) => (
          <path key={`area-${idx}`} d={sp.areaPath} fill={`url(#grad-${gradId})`} />
        ))}
        {segmentPaths.map((sp, idx) =>
          sp.isSingle ? (
            <circle key={`dot-${idx}`} cx={x(sp.singlePt.origIdx)} cy={y(sp.singlePt.value)} r="3" fill={color} />
          ) : (
            <path
              key={`line-${idx}`}
              d={sp.linePath}
              fill="none"
              stroke={color}
              strokeWidth="2.0"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          )
        )}
      </svg>
    );
  }

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className={`group relative flex flex-col justify-between select-none outline-none rounded-2xl border border-white/10 bg-slate-900/40 p-2 shadow-2xl backdrop-blur-md transition-all duration-300 focus:ring-1 focus:ring-emerald-500/40 ${className}`}
      style={{ height }}
      aria-label="Environmental Telemetry Interactive Chart"
    >
      {/* Top Header / Interactive Range Toolbar (enabled for 24H, 7D & 30D unless controlled externally) */}
      {enableZoom && !hideInternalZoomBar && totalSlots >= 8 && (
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5 px-1 text-[10px]">
          <div className="flex items-center gap-1">
            <span className="font-semibold text-slate-400 text-[10px] uppercase tracking-wider">Zoom:</span>
            {isDaily288 ? (
              (["1H", "3H", "6H", "12H", "24H"] as const).map((r) => {
                const isSelected = activePreset === r || (!zoomRange && r === "24H");
                return (
                  <button
                    key={r}
                    type="button"
                    onClick={() => applyPreset(r)}
                    className={`cursor-pointer rounded px-2 py-0.5 font-bold transition ${
                      isSelected
                        ? "bg-emerald-500 text-white shadow-sm ring-1 ring-emerald-400/50"
                        : "bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    {r}
                  </button>
                );
              })
            ) : (
              <span className="text-[9px] text-slate-500 font-mono">Ctrl+Scroll / Drag Brush</span>
            )}
          </div>

          {isBackfilling && (
            <div className="flex items-center gap-1.5 rounded-full bg-cyan-500/10 px-2.5 py-0.5 text-[9px] font-semibold text-cyan-300 ring-1 ring-cyan-500/30 animate-pulse">
              <span className="h-1.5 w-1.5 rounded-full bg-cyan-400"></span>
              <span>Syncing 24H history...</span>
            </div>
          )}

          <div className="flex items-center gap-1">
            {zoomRange && (
              <>
                <button
                  type="button"
                  onClick={() => pan(-Math.round((visibleEnd - visibleStart) * 0.3))}
                  className="cursor-pointer rounded bg-white/5 p-1 text-slate-300 hover:bg-white/10 hover:text-white"
                  title="Pan Earlier"
                >
                  <ChevronLeft className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => pan(Math.round((visibleEnd - visibleStart) * 0.3))}
                  className="cursor-pointer rounded bg-white/5 p-1 text-slate-300 hover:bg-white/10 hover:text-white"
                  title="Pan Later"
                >
                  <ChevronRight className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={resetZoom}
                  className="cursor-pointer flex items-center gap-1 rounded bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-300 ring-1 ring-amber-400/30 hover:bg-amber-500/30"
                  title="Reset Zoom to 24H"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                  Reset
                </button>
              </>
            )}
            <span className="text-[10px] font-medium text-slate-400 font-mono">
              {zoomRange ? `${points[visibleStart]?.label} – ${points[visibleEnd]?.label}` : "Full 24H"}
            </span>
          </div>
        </div>
      )}

      {/* Inner Core: Obsidian display viewport with specular inner edge highlight */}
      <div className="relative flex-1 w-full overflow-visible rounded-xl border border-white/5 bg-[#051119]/80 shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className={`w-full h-full touch-none ${panDragOrigin ? "cursor-grabbing" : "cursor-crosshair"}`}
          preserveAspectRatio="none"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerLeave}
          onDoubleClick={() => { if (enableZoom && zoomRange) resetZoom(); }}
        >
          <defs>
            {/* 1. Multi-stop Primary Area Curve Gradient */}
            <linearGradient id={`grad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.36" />
              <stop offset="25%" stopColor={color} stopOpacity="0.20" />
              <stop offset="70%" stopColor={color} stopOpacity="0.04" />
              <stop offset="100%" stopColor={color} stopOpacity="0.00" />
            </linearGradient>

            {/* 2. Specular Top Hairline Reflection */}
            <linearGradient id={`specular-top-${gradId}`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.00" />
              <stop offset="20%" stopColor="#ffffff" stopOpacity="0.25" />
              <stop offset="50%" stopColor="#ffffff" stopOpacity="0.45" />
              <stop offset="80%" stopColor="#ffffff" stopOpacity="0.25" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0.00" />
            </linearGradient>

            {/* 3. Radial Opacity Gridline Mask */}
            <radialGradient id={`grid-radial-mask-${gradId}`} cx="50%" cy="50%" r="55%" fx="50%" fy="50%">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.40" />
              <stop offset="55%" stopColor="#ffffff" stopOpacity="0.20" />
              <stop offset="85%" stopColor="#ffffff" stopOpacity="0.06" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0.01" />
            </radialGradient>
            <mask id={`grid-mask-${gradId}`}>
              <rect x={padL} y={padT} width={plotW} height={plotH} fill={`url(#grid-radial-mask-${gradId})`} />
            </mask>

            {/* 4. Active Crosshair Glow Filter */}
            <filter id={`glow-${gradId}`} x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="3" result="blur" />
              <feColorMatrix type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1.8 0" result="glow" />
              <feMerge>
                <feMergeNode in="glow" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Gridlines wrapped in Radial Mask */}
          <g mask={`url(#grid-mask-${gradId})`}>
            {Array.from({ length: yTicks + 1 }, (_, i) => {
              const v = min + ((max - min) / yTicks) * i;
              return (
                <line
                  key={`hgrid-${i}`}
                  x1={padL}
                  x2={W - padR}
                  y1={y(v)}
                  y2={y(v)}
                  stroke="#38bdf8"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                  strokeOpacity="0.35"
                />
              );
            })}
            {milestones.map((m) => (
              <line
                key={`vgrid-${m.slot}`}
                x1={x(m.slot)}
                x2={x(m.slot)}
                y1={padT}
                y2={H - padB}
                stroke="#38bdf8"
                strokeWidth="1"
                strokeDasharray="2 4"
                strokeOpacity="0.30"
              />
            ))}
          </g>

          {/* Specular Top Hairline */}
          <line
            x1={padL}
            x2={W - padR}
            y1={padT}
            y2={padT}
            stroke={`url(#specular-top-${gradId})`}
            strokeWidth="1"
          />

          {/* Agronomic Target Corridor (Guidance Shaded Band & Dashed Boundaries) */}
          {targetCorridor && targetCorridor.isVisible && (
            <g className="agronomic-target-corridor pointer-events-none">
              <rect
                x={padL}
                y={targetCorridor.bandTop}
                width={plotW}
                height={targetCorridor.bandHeight}
                fill={targetCorridor.bandColor}
                fillOpacity="0.06"
                rx="2"
              />
              {targetCorridor.showTopLine && (
                <line
                  x1={padL}
                  x2={W - padR}
                  y1={targetCorridor.yTopRaw}
                  y2={targetCorridor.yTopRaw}
                  stroke={targetCorridor.bandColor}
                  strokeWidth="1.2"
                  strokeDasharray="4 4"
                  strokeOpacity="0.60"
                />
              )}
              {targetCorridor.showBottomLine && (
                <line
                  x1={padL}
                  x2={W - padR}
                  y1={targetCorridor.yBottomRaw}
                  y2={targetCorridor.yBottomRaw}
                  stroke={targetCorridor.bandColor}
                  strokeWidth="1.2"
                  strokeDasharray="4 4"
                  strokeOpacity="0.60"
                />
              )}
              {targetCorridor.bandHeight > 16 && (
                <text
                  x={W - padR - 8}
                  y={Math.min(H - padB - 6, Math.max(padT + 12, targetCorridor.yTopRaw + 12))}
                  textAnchor="end"
                  fontSize="9"
                  fontWeight="600"
                  fill={targetCorridor.bandColor}
                  opacity="0.75"
                  className="font-mono tracking-tight"
                >
                  {targetCorridor.label}
                </text>
              )}
            </g>
          )}

          {/* Statistical Confidence Ribbon (Closed Polygon Path) */}
          {showEnvelope && envelopeRibbonPath && (
            <path
              d={envelopeRibbonPath}
              fill={color}
              fillOpacity="0.10"
              stroke="none"
              vectorEffect="non-scaling-stroke"
            />
          )}

          {/* Primary Series Shaded Area per Continuous Segment */}
          {segmentPaths.map((sp, idx) => (
            <path key={`area-${idx}`} d={sp.areaPath} fill={`url(#grad-${gradId})`} />
          ))}

          {/* Primary Series Trend Curve per Continuous Segment */}
          {segmentPaths.map((sp, idx) =>
            sp.isSingle ? (
              <circle key={`dot-${idx}`} cx={x(sp.singlePt.origIdx)} cy={y(sp.singlePt.value)} r="3" fill={color} />
            ) : (
              <path
                key={`line-${idx}`}
                d={sp.linePath}
                fill="none"
                stroke={color}
                strokeWidth="2.4"
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            )
          )}

          {/* Secondary Multi-Series Physical Overlay Curves */}
          {!isCompact &&
            activeOverlays?.map((ov) => {
              const ovYFn = overlayYMappers.get(ov.metricId) ?? (ov.useSecondaryAxis ? ySec : y);
              const ovSegments = computeSegmentPaths(
                ov.points,
                visibleStart,
                visibleEnd,
                x,
                ovYFn,
                H - padB,
                2
              );

              return (
                <g key={`overlay-${ov.metricId}`}>
                  {ovSegments.map((sp, idx) =>
                    sp.isSingle ? (
                      <circle
                        key={`ov-dot-${ov.metricId}-${idx}`}
                        cx={x(sp.singlePt.origIdx)}
                        cy={ovYFn(sp.singlePt.value)}
                        r="3.2"
                        fill={ov.color}
                      />
                    ) : (
                      <path
                        key={`ov-line-${ov.metricId}-${idx}`}
                        d={sp.linePath}
                        fill="none"
                        stroke={ov.color}
                        strokeWidth={ov.strokeWidth ?? 2.0}
                        strokeDasharray={ov.strokeDasharray}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        vectorEffect="non-scaling-stroke"
                        opacity="0.95"
                      />
                    )
                  )}
                </g>
              );
            })}

          {/* Actuator Duty Strip along baseline (bit1=Fert/Dist emerald, bit2=Blower sky, bit3=Lighting amber) */}
          {showActuatorStrip && !isCompact && (
            <g className="pointer-events-none">
              {points.slice(visibleStart, visibleEnd + 1).map((pt, offset) => {
                const mask = pt?.actuatorMask ?? 0;
                if (!mask) return null;
                const slot = visibleStart + offset;
                const bx = x(slot);
                const bw = Math.max(3, plotW / Math.max(1, visibleEnd - visibleStart + 1));
                const fill =
                  (mask & 0x04) !== 0
                    ? "#38bdf8" // Blower Fan
                    : (mask & 0x02) !== 0
                    ? "#10b981" // Fertigation / Dist
                    : (mask & 0x08) !== 0
                    ? "#f59e0b" // Lighting
                    : "#06b6d4"; // Well / Other
                return (
                  <rect
                    key={`act-${slot}`}
                    x={bx - bw / 2}
                    y={H - padB - 4}
                    width={bw}
                    height={4}
                    fill={fill}
                    opacity="0.85"
                  />
                );
              })}
            </g>
          )}

          {/* Fertigation Event Markers along timeline */}
          {events &&
            events.map((ev, idx) => {
              const targetSlot = ev.slot ?? points.findIndex((p) => p.label === ev.time);
              if (targetSlot < visibleStart || targetSlot > visibleEnd) return null;
              const evX = x(targetSlot);
              return (
                <g key={`ev-${idx}`} className="cursor-pointer">
                  <line
                    x1={evX}
                    x2={evX}
                    y1={padT}
                    y2={H - padB}
                    stroke="#10b981"
                    strokeWidth="1.2"
                    strokeDasharray="2 2"
                    opacity="0.8"
                  />
                  <polygon
                    points={`${evX},${padT - 2} ${evX - 4},${padT - 8} ${evX + 4},${padT - 8}`}
                    fill="#10b981"
                  />
                </g>
              );
            })}

          {/* Drag-to-Select Translucent Highlight Box */}
          {isDragging && (
            <g>
              <rect
                x={Math.min(x(dragStartSlot), x(dragCurrentSlot))}
                y={padT}
                width={Math.abs(x(dragCurrentSlot) - x(dragStartSlot))}
                height={plotH}
                fill="#38bdf8"
                fillOpacity="0.18"
                stroke="#38bdf8"
                strokeWidth="1.5"
                strokeDasharray="3 3"
              />
            </g>
          )}

          {/* Synchronized Hover Crosshair Line and Specular Pulse Indicators */}
          {enableTooltip &&
            effectiveHoverSlot !== null &&
            effectiveHoverSlot >= visibleStart &&
            effectiveHoverSlot <= visibleEnd && (
              <g pointerEvents="none">
                <line
                  x1={x(effectiveHoverSlot)}
                  x2={x(effectiveHoverSlot)}
                  y1={padT}
                  y2={H - padB}
                  stroke="#38bdf8"
                  strokeWidth="1.5"
                  strokeDasharray="3 3"
                  strokeOpacity="0.9"
                />

                {/* Primary Series Indicator Dot */}
                {activePt && typeof activePt.value === "number" && (
                  <g>
                    <circle
                      cx={x(effectiveHoverSlot)}
                      cy={y(activePt.value)}
                      r="8"
                      fill={color}
                      fillOpacity="0.4"
                      filter={`url(#glow-${gradId})`}
                    />
                    <circle
                      cx={x(effectiveHoverSlot)}
                      cy={y(activePt.value)}
                      r="3.5"
                      fill="#ffffff"
                      stroke={color}
                      strokeWidth="2.5"
                    />
                  </g>
                )}

                {/* Secondary Overlay Indicator Dots */}
                {!isCompact &&
                  activeOverlays?.map((ov) => {
                    const ovPt = ov.points[effectiveHoverSlot];
                    if (!ovPt || typeof ovPt.value !== "number" || !Number.isFinite(ovPt.value)) return null;
                    const ovYFn = overlayYMappers.get(ov.metricId) ?? (ov.useSecondaryAxis ? ySec : y);
                    const ovY = ovYFn(ovPt.value);
                    return (
                      <g key={`ov-active-dot-${ov.metricId}`}>
                        <circle
                          cx={x(effectiveHoverSlot)}
                          cy={ovY}
                          r="6.5"
                          fill={ov.color}
                          fillOpacity="0.35"
                        />
                        <circle
                          cx={x(effectiveHoverSlot)}
                          cy={ovY}
                          r="3"
                          fill="#ffffff"
                          stroke={ov.color}
                          strokeWidth="2"
                        />
                      </g>
                    );
                  })}
              </g>
            )}

          {/* Latest Measured Sample Indicator (Pulse) */}
          {lastPoint && lastPoint.origIdx >= visibleStart && lastPoint.origIdx <= visibleEnd && (
            <g pointerEvents="none">
              <circle cx={x(lastPoint.origIdx)} cy={y(lastPoint.value)} r="7" fill={color} fillOpacity="0.25" />
              <circle cx={x(lastPoint.origIdx)} cy={y(lastPoint.value)} r="4" fill={color} stroke="#fff" strokeWidth="1.8" />
            </g>
          )}

          {/* Horizontal Y-Axis Labels (Left) */}
          {Array.from({ length: yTicks + 1 }, (_, i) => {
            const v = min + ((max - min) / yTicks) * i;
            return (
              <text
                key={`pri-y-tick-${i}`}
                x={padL - 8}
                y={y(v) + 4}
                textAnchor="end"
                fontSize="11"
                fill="#94a3b8"
                fontWeight="500"
              >
                {fmtY(v)}
              </text>
            );
          })}

          {/* Right-Aligned Secondary Y-Axis Ticks */}
          {hasSecondaryAxis &&
            Array.from({ length: yTicks + 1 }, (_, i) => {
              const secVal = secMin + ((secMax - secMin) / yTicks) * i;
              const yPos = padT + (1 - i / yTicks) * plotH;
              const firstSecOverlay = activeOverlays?.find((o) => o.useSecondaryAxis);
              const tickColor = isMultiUnitSecondary ? "#94a3b8" : (firstSecOverlay?.color || "#94a3b8");
              const tickLabel = isMultiUnitSecondary ? `${Math.round((i / yTicks) * 100)}%` : fmtSecY(secVal);

              return (
                <text
                  key={`sec-y-tick-${i}`}
                  x={W - padR + 8}
                  y={yPos + 4}
                  textAnchor="start"
                  fontSize="11"
                  fill={tickColor}
                  fontWeight="500"
                >
                  {tickLabel}
                </text>
              );
            })}

          {/* Secondary Metric Unit Indicator in Top-Right */}
          {hasSecondaryAxis && (
            <text
              x={W - padR + 8}
              y={padT - 2}
              textAnchor="start"
              fontSize="11"
              fontWeight="600"
              fill={isMultiUnitSecondary ? "#cbd5e1" : (activeOverlays?.find((o) => o.useSecondaryAxis)?.color || "#cbd5e1")}
            >
              {isMultiUnitSecondary ? "Multi" : (activeOverlays?.find((o) => o.useSecondaryAxis)?.unit || "")}
            </text>
          )}

          {/* X-Axis Milestone Labels */}
          {milestones.map((m) => (
            <text
              key={`x-milestone-${m.slot}`}
              x={x(m.slot)}
              y={H - 8}
              textAnchor={m.slot === visibleStart ? "start" : m.slot === visibleEnd ? "end" : "middle"}
              fontSize="11"
              fontWeight="500"
              fill="#64748b"
            >
              {m.label}
            </text>
          ))}

          {/* Primary Metric Unit Indicator in Top-Left */}
          {unit && (
            <text x={padL - 8} y={padT - 2} textAnchor="end" fontSize="11" fontWeight="600" fill="#cbd5e1">
              {unit}
            </text>
          )}
        </svg>

        {/* Informative Floating Tooltip (Dynamic Viewport Boundary Clamping & Luxury Glassmorphism) */}
        {(() => {
          if (
            !enableTooltip ||
            effectiveHoverSlot === null ||
            effectiveHoverSlot < visibleStart ||
            effectiveHoverSlot > visibleEnd
          ) {
            return null;
          }

          const TOOLTIP_WIDTH = 270;
          const MARGIN = 10;
          const containerW = containerRef.current?.clientWidth || 600;
          const hoverSvgX = x(effectiveHoverSlot);
          const hoverPxX = (hoverSvgX / W) * containerW;

          const fitsOnRight = hoverPxX + 14 + TOOLTIP_WIDTH <= containerW - MARGIN;
          const fitsOnLeft = hoverPxX - 14 - TOOLTIP_WIDTH >= MARGIN;

          let computedLeft: number;
          if (fitsOnRight) {
            computedLeft = hoverPxX + 14;
          } else if (fitsOnLeft) {
            computedLeft = hoverPxX - 14 - TOOLTIP_WIDTH;
          } else {
            computedLeft = Math.max(
              MARGIN,
              Math.min(
                containerW - TOOLTIP_WIDTH - MARGIN,
                hoverSvgX > W * 0.55 ? MARGIN : containerW - TOOLTIP_WIDTH - MARGIN
              )
            );
          }

          const isCompactHeight = height <= 180;
          const overlayItems =
            activeOverlays && activeOverlays.length > 0
              ? activeOverlays.filter((o) => o.metricId !== metricId)
              : [];
          const multiSeriesItems =
            multiSeries && multiSeries.length > 0
              ? multiSeries.filter((s) => s.id !== metricId)
              : [];

          return (
            <div
              className={`pointer-events-none absolute z-40 w-[270px] max-w-[calc(100%-20px)] rounded-xl border border-white/15 bg-[#071822]/95 shadow-[inset_0_1px_1px_rgba(255,255,255,0.15),0_12px_32px_rgba(0,0,0,0.6)] backdrop-blur-xl transition-all duration-75 text-white ${
                isCompactHeight ? "p-2.5 top-1" : "p-3 top-2"
              }`}
              style={{ left: `${Math.round(computedLeft)}px` }}
            >
              {/* Tooltip Header: Timestamp, Date & Data Status */}
              <div className="flex items-center justify-between border-b border-white/10 pb-2 text-[11px]">
                <div className="flex items-center gap-1.5 font-bold text-slate-200">
                  <Clock className="h-3.5 w-3.5 text-emerald-400" />
                  <span>{activePt?.label || points[effectiveHoverSlot]?.label}</span>
                  <span className="text-slate-400 font-normal">
                    • {activePt?.date || selectedDate || "Today"}
                  </span>
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-[9px] font-bold ${
                    activePt?.value !== null && typeof activePt?.value === "number"
                      ? "bg-emerald-500/20 text-emerald-400 ring-1 ring-emerald-400/30"
                      : activePt?.status === "Upcoming"
                      ? "bg-slate-700/40 text-slate-400"
                      : "bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/30"
                  }`}
                >
                  {activePt?.value !== null && typeof activePt?.value === "number"
                    ? "Valid"
                    : activePt?.status || "No sample"}
                </span>
              </div>

              {/* Primary Focus Metric Reading */}
              <div className="mt-2 rounded-lg bg-white/[0.04] p-2 border border-white/5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 rounded-full ring-2 ring-white/20 shadow-sm"
                      style={{ backgroundColor: color }}
                    />
                    <span className="text-[12px] font-bold text-white tracking-tight">
                      {metricLabel || "Measured Telemetry"}
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-400 font-mono">
                    {activePt?.sensorName || sensorName || "Sensor"}
                  </span>
                </div>
                <div className="mt-1 flex items-baseline justify-between">
                  <div className="text-[18px] font-black tracking-tight text-white font-mono">
                    {activePt?.value !== null && typeof activePt?.value === "number" ? (
                      `${formatMetricValue(activePt.value, metricId)} ${unit}`
                    ) : (
                      <span className="text-sm font-semibold text-slate-400 font-sans">No sample</span>
                    )}
                  </div>
                  {typeof activePt?.delta === "number" && (
                    <span
                      className={`text-[11px] font-bold ${
                        activePt.delta > 0
                          ? "text-emerald-400"
                          : activePt.delta < 0
                          ? "text-sky-400"
                          : "text-slate-400"
                      }`}
                    >
                      {activePt.delta > 0 ? `+${activePt.delta}` : activePt.delta} {unit}{" "}
                      {activePt.delta > 0 ? "▲" : activePt.delta < 0 ? "▼" : "•"}
                    </span>
                  )}
                </div>
              </div>

              {/* Synchronized Multi-Series & Overlay Readings */}
              {(overlayItems.length > 0 || multiSeriesItems.length > 0) && (
                <div className="mt-2 space-y-1.5 border-t border-white/10 pt-2">
                  <div className="text-[9px] uppercase tracking-wider text-slate-400 font-semibold">
                    Synchronized Telemetry
                  </div>
                  {overlayItems.map((ov) => {
                    const ovPt = ov.points[effectiveHoverSlot];
                    return (
                      <div key={`tip-ov-${ov.metricId}`} className="flex items-center justify-between text-[11px]">
                        <div className="flex items-center gap-1.5 truncate">
                          <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: ov.color }} />
                          <span className="text-slate-300 truncate">{ov.label}</span>
                        </div>
                        <span className="font-semibold text-white ml-2 shrink-0 font-mono">
                          {ovPt?.value !== null && typeof ovPt?.value === "number" ? (
                            `${formatMetricValue(ovPt.value, ov.metricId)} ${ov.unit}`
                          ) : (
                            <span className="text-[10px] text-slate-500 font-sans">No sample</span>
                          )}
                        </span>
                      </div>
                    );
                  })}
                  {multiSeriesItems.map((s) => {
                    const sPt = s.points[effectiveHoverSlot];
                    return (
                      <div key={`tip-ms-${s.id}`} className="flex items-center justify-between text-[11px]">
                        <div className="flex items-center gap-1.5 truncate">
                          <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
                          <span className="text-slate-300 truncate">{s.label}</span>
                          {s.sensorName && (
                            <span className="text-[9px] text-slate-500 font-mono">({s.sensorName})</span>
                          )}
                        </div>
                        <span className="font-semibold text-white ml-2 shrink-0 font-mono">
                          {sPt?.value !== null && typeof sPt?.value === "number" ? (
                            `${formatMetricValue(sPt.value, s.id)} ${s.unit}`
                          ) : (
                            <span className="text-[10px] text-slate-500 font-sans">No sample</span>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Fertigation Event Alert Section */}
              {matchingEvent && (
                <div className="mt-2 rounded-lg border border-emerald-400/30 bg-emerald-950/40 p-2 text-white shadow-[inset_0_1px_0_rgba(16,185,129,0.2)]">
                  <div className="flex items-center justify-between text-[10px]">
                    <div className="flex items-center gap-1 font-bold text-emerald-400">
                      <Droplets className="h-3 w-3" />
                      <span>{matchingEvent.title}</span>
                    </div>
                    <span className="rounded bg-emerald-500/20 px-1 py-0.5 text-[9px] font-semibold uppercase text-emerald-300">
                      {matchingEvent.status || "Event"}
                    </span>
                  </div>
                  {matchingEvent.details && (
                    <div className="mt-1 text-[10px] text-slate-300">{matchingEvent.details}</div>
                  )}
                </div>
              )}
            </div>
          );
        })()}
      </div>
    </div>
  );
}

/* -------------------------- DualLineChart ------------------------- */

export function DualLineChart({
  points,
  colorA = "#10b981",
  colorB = "#3b82f6",
  height = 200,
}: {
  points: { label: string; a: number; b: number }[];
  colorA?: string;
  colorB?: string;
  height?: number;
}) {
  const W = 1000;
  const H = 260;
  const padL = 42;
  const padR = 46;
  const padT = 14;
  const padB = 30;

  const aVals = points.map((p) => p.a);
  const bVals = points.map((p) => p.b);
  const aMin = Math.min(...aVals, 0);
  const aMax = Math.max(...aVals) * 1.1 || 1;
  const bMin = Math.min(...bVals, 0);
  const bMax = Math.max(...bVals) * 1.1 || 1;

  const x = (i: number) => padL + (i / Math.max(1, points.length - 1)) * (W - padL - padR);
  const ya = (v: number) => padT + (1 - (v - aMin) / (aMax - aMin)) * (H - padT - padB);
  const yb = (v: number) => padT + (1 - (v - bMin) / (bMax - bMin)) * (H - padT - padB);

  const pathFor = (get: (i: number) => number) =>
    points.map((_, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${get(i).toFixed(1)}`).join(" ");

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height }} preserveAspectRatio="none">
      {[0, 0.25, 0.5, 0.75, 1].map((t) => {
        const v = aMin + (aMax - aMin) * t;
        return (
          <g key={t}>
            <line
              x1={padL}
              x2={W - padR}
              y1={ya(v)}
              y2={ya(v)}
              stroke="#334155"
              strokeWidth="1"
              strokeDasharray="3 3"
              strokeOpacity="0.35"
            />
            <text x={padL - 8} y={ya(v) + 4} textAnchor="end" fontSize="12" fill="#94a3b8">
              {Math.round(v)}
            </text>
            <text x={W - padR + 8} y={yb(bMin + (bMax - bMin) * t) + 4} textAnchor="start" fontSize="12" fill="#94a3b8">
              {Math.round(bMin + (bMax - bMin) * t)}
            </text>
          </g>
        );
      })}
      <path d={pathFor((i) => yb(points[i].b))} fill="none" stroke={colorB} strokeWidth="2" strokeDasharray="1 0" vectorEffect="non-scaling-stroke" />
      <path d={pathFor((i) => ya(points[i].a))} fill="none" stroke={colorA} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      {points.map((p, i) => (
        <g key={i}>
          <circle cx={x(i)} cy={ya(p.a)} r="3.5" fill={colorA} stroke="#ffffff" strokeWidth="1.6" />
          <circle cx={x(i)} cy={yb(p.b)} r="3.5" fill={colorB} stroke="#ffffff" strokeWidth="1.6" />
        </g>
      ))}
      {points.map((p, i) => (
        <text key={`l-${i}`} x={x(i)} y={H - 8} textAnchor="middle" fontSize="12" fill="#94a3b8">
          {p.label}
        </text>
      ))}
    </svg>
  );
}

/* ------------------------------ Donut ----------------------------- */

export function Donut({
  total,
  label = "Total",
  segments,
  size = 132,
  stroke = 15,
}: {
  total: number;
  label?: string;
  segments: { value: number; color: string }[];
  size?: number;
  stroke?: number;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const sum = segments.reduce((a, s) => a + s.value, 0) || 1;
  let offset = 0;

  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#1e293b" strokeWidth={stroke} strokeOpacity="0.6" />
        {segments.map((s, i) => {
          const len = (s.value / sum) * c;
          const el = (
            <circle
              key={i}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={s.color}
              strokeWidth={stroke}
              strokeDasharray={`${Math.max(0, len - 3)} ${c - Math.max(0, len - 3)}`}
              strokeDashoffset={-offset}
              strokeLinecap="butt"
            />
          );
          offset += len;
          return el;
        })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-black tracking-tight text-white">{total}</span>
        <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">{label}</span>
      </div>
    </div>
  );
}
