"use client";

import { useId, useState, useRef, useCallback, useEffect, useMemo } from "react";
import type { SeriesPoint } from "@/lib/types";
import { formatMetricValue } from "@/lib/telemetry-presentation";
import { ZoomIn, ZoomOut, RotateCcw, ChevronLeft, ChevronRight, Clock, Droplets, Activity } from "lucide-react";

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
  events?: ChartEventMarker[];
  enableZoom?: boolean;
  enableTooltip?: boolean;
  selectedDate?: string;
  onInteractionChange?: (active: boolean) => void;
  className?: string;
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
  events,
  enableZoom = true,
  enableTooltip = true,
  selectedDate,
  onInteractionChange,
  className = "",
}: AreaChartProps) {
  const gradId = useId().replace(/[^a-zA-Z0-9]/g, "");
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const isCompact = compact || height <= 60;
  const W = 1000;
  const H = 260;
  const padL = isCompact ? 2 : 46;
  const padR = isCompact ? 2 : 14;
  const padT = isCompact ? 2 : 16;
  const padB = isCompact ? 2 : 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const isDaily288 = points.length === 288;
  const totalSlots = points.length;

  // Zoom & Interactive Range State
  const [zoomRange, setZoomRange] = useState<[number, number] | null>(null);
  const [activePreset, setActivePreset] = useState<"1H" | "3H" | "6H" | "12H" | "24H" | null>(null);

  // Hover & Crosshair State
  const [hoverSlot, setHoverSlot] = useState<number | null>(null);
  const [pointerPx, setPointerPx] = useState<{ x: number; y: number } | null>(null);

  // Drag-to-Select State
  const [dragStartSlot, setDragStartSlot] = useState<number | null>(null);
  const [dragCurrentSlot, setDragCurrentSlot] = useState<number | null>(null);
  const isDragging = dragStartSlot !== null && dragCurrentSlot !== null;

  // Clamp visible range
  const visibleStart = zoomRange ? Math.max(0, zoomRange[0]) : 0;
  const visibleEnd = zoomRange
    ? Math.min(totalSlots - 1, zoomRange[1])
    : isDaily288
    ? 287
    : Math.max(1, totalSlots - 1);

  // Check valid points across the whole dataset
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

  // Determine Y domain from visible points (fallback to allValidPoints)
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

  // Group visible continuous points into segments so gaps are physically preserved
  const segmentPaths = useMemo(() => {
    const maxGap = isDaily288 ? 2 : 2;
    const segments: Array<Array<typeof allValidPoints[0]>> = [];
    let curSeg: Array<typeof allValidPoints[0]> = [];

    for (let i = 0; i < visibleValidPoints.length; i++) {
      const pt = visibleValidPoints[i];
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
      const linePath = seg.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.origIdx).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
      const firstX = x(seg[0].origIdx).toFixed(1);
      const lastX = x(seg[seg.length - 1].origIdx).toFixed(1);
      const areaPath = `${linePath} L${lastX},${(H - padB).toFixed(1)} L${firstX},${(H - padB).toFixed(1)} Z`;
      return { linePath, areaPath, isSingle: seg.length === 1, singlePt: seg[0] };
    });
  }, [visibleValidPoints, isDaily288, x, y, H, padB]);

  // Milestone labels on X-axis (adaptive to zoom window)
  const milestones = useMemo(() => {
    if (isCompact) return [];
    const span = visibleEnd - visibleStart;

    if (isDaily288) {
      if (!zoomRange || span >= 240) {
        // Standard full 24H milestones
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

      // Dynamic granular milestones for zoomed 24H view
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

    // Center around hoverSlot, or the last available measured point, or current time
    let targetSlot = hoverSlot;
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
    setHoverSlot(null);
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

    const svgX = ((e.clientX - rect.left) / rect.width) * W;
    const slot = slotFromSvgX(svgX);

    if (dragStartSlot !== null) {
      setDragCurrentSlot(slot);
    }

    if (enableTooltip) {
      setHoverSlot(slot);
      setPointerPx({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    }
  };

  const handlePointerUp = () => {
    if (dragStartSlot !== null && dragCurrentSlot !== null) {
      const diff = Math.abs(dragCurrentSlot - dragStartSlot);
      if (diff >= 3 && enableZoom) {
        const start = Math.min(dragStartSlot, dragCurrentSlot);
        const end = Math.max(dragStartSlot, dragCurrentSlot);
        setZoomRange([start, end]);
        setActivePreset(null);
      }
    }
    setDragStartSlot(null);
    setDragCurrentSlot(null);
  };

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    if (isCompact || !enableZoom) return;
    e.preventDefault();
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;

    const svgX = ((e.clientX - rect.left) / rect.width) * W;
    const centerSlot = slotFromSvgX(svgX);
    const currentSpan = visibleEnd - visibleStart;

    const factor = e.deltaY < 0 ? 0.75 : 1.35;
    let newSpan = Math.round(currentSpan * factor);
    if (newSpan < 6) newSpan = 6;
    if (newSpan >= totalSlots) {
      setZoomRange(null);
      setActivePreset("24H");
      return;
    }

    let newStart = Math.max(0, centerSlot - Math.floor(newSpan / 2));
    let newEnd = newStart + newSpan;
    if (newEnd > totalSlots - 1) {
      newEnd = totalSlots - 1;
      newStart = Math.max(0, newEnd - newSpan);
    }
    setZoomRange([newStart, newEnd]);
    setActivePreset(null);
  };

  const handlePointerLeave = () => {
    if (!isDragging) {
      setHoverSlot(null);
      setPointerPx(null);
      handleInteractionEnd();
    }
  };

  // Keyboard accessibility
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (isCompact) return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      setHoverSlot((prev) => Math.min(visibleEnd, (prev ?? visibleStart) + 1));
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      setHoverSlot((prev) => Math.max(visibleStart, (prev ?? visibleStart) - 1));
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      pan(0); // trigger zoom in
    } else if (e.key === "-") {
      e.preventDefault();
    } else if (e.key === "Escape" || e.key.toLowerCase() === "r") {
      resetZoom();
    }
  };

  const fmtY = (v: number) => (Math.abs(v) >= 1000 ? `${Math.round(v / 100) / 10}k` : `${Math.round(v * 10) / 10}`);

  // Empty state handling
  if (allValidPoints.length === 0) {
    return (
      <div className={`flex w-full items-center justify-center rounded-xl border border-dashed border-slate-700/40 text-xs text-slate-400 ${className}`} style={{ height }}>
        No measured telemetry available.
      </div>
    );
  }

  // Active point for primary series at hoverSlot
  const activePt = hoverSlot !== null ? points[hoverSlot] : null;
  const lastPoint = allValidPoints[allValidPoints.length - 1];

  // Tooltip dynamic boundary calculation
  const containerW = containerRef.current?.clientWidth || 600;
  const isRightSide = hoverSlot !== null && x(hoverSlot) > W * 0.55;
  const tooltipLeft = hoverSlot !== null ? (x(hoverSlot) / W) * containerW : 0;

  // Matching event marker if hoverSlot is near an event
  const matchingEvent = useMemo(() => {
    if (!events || hoverSlot === null) return null;
    const targetTime = points[hoverSlot]?.label;
    return events.find((ev) => ev.time === targetTime || (ev.slot !== undefined && Math.abs(ev.slot - hoverSlot) <= 1));
  }, [events, hoverSlot, points]);

  // Bare compact sparkline mode (100% backward compatible for metric cards)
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
      className={`relative flex flex-col justify-between select-none outline-none focus:ring-1 focus:ring-emerald-500/30 rounded-xl ${className}`}
      style={{ height }}
      aria-label="Environmental Telemetry Interactive Chart"
    >
      {/* Top Header / Interactive Range Toolbar */}
      {enableZoom && isDaily288 && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5 px-1 text-[10px]">
          <div className="flex items-center gap-1">
            <span className="font-semibold text-slate-400 text-[10px] uppercase tracking-wider">Zoom:</span>
            {(["1H", "3H", "6H", "12H", "24H"] as const).map((r) => {
              const isSelected = activePreset === r || (!zoomRange && r === "24H");
              return (
                <button
                  key={r}
                  type="button"
                  onClick={() => applyPreset(r)}
                  className={`cursor-pointer rounded px-2 py-0.5 font-bold transition ${
                    isSelected
                      ? "bg-emerald-500 text-white shadow-sm"
                      : "bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  {r}
                </button>
              );
            })}
          </div>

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
            <span className="text-[10px] font-medium text-slate-400">
              {zoomRange ? `${points[visibleStart]?.label} – ${points[visibleEnd]?.label}` : "Full 24H"}
            </span>
          </div>
        </div>
      )}

      {/* Main SVG Chart */}
      <div className="relative flex-1 w-full overflow-hidden">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-full cursor-crosshair touch-none"
          preserveAspectRatio="none"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerLeave}
          onWheel={handleWheel}
        >
          <defs>
            <linearGradient id={`grad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.28" />
              <stop offset="100%" stopColor={color} stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Horizontal Y-Gridlines & Labels */}
          {Array.from({ length: yTicks + 1 }, (_, i) => {
            const v = min + ((max - min) / yTicks) * i;
            return (
              <g key={i}>
                <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke="#1e293b" strokeWidth="1" strokeDasharray="3 3" opacity="0.6" />
                <text x={padL - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="#94a3b8">
                  {fmtY(v)}
                </text>
              </g>
            );
          })}

          {/* Vertical Milestone Guides */}
          {milestones.map((m) => (
            <line
              key={`vgrid-${m.slot}`}
              x1={x(m.slot)}
              x2={x(m.slot)}
              y1={padT}
              y2={H - padB}
              stroke="#1e293b"
              strokeWidth="1"
              strokeDasharray="2 4"
              opacity="0.5"
            />
          ))}

          {/* Shaded Area per Continuous Segment */}
          {segmentPaths.map((sp, idx) => (
            <path key={`area-${idx}`} d={sp.areaPath} fill={`url(#grad-${gradId})`} />
          ))}

          {/* Trend Curve per Continuous Segment */}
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

          {/* Fertigation Event Markers along timeline */}
          {events &&
            events.map((ev, idx) => {
              const targetSlot = ev.slot ?? points.findIndex((p) => p.label === ev.time);
              if (targetSlot < visibleStart || targetSlot > visibleEnd) return null;
              const evX = x(targetSlot);
              return (
                <g key={`ev-${idx}`} className="cursor-pointer">
                  <line x1={evX} x2={evX} y1={padT} y2={H - padB} stroke="#10b981" strokeWidth="1.2" strokeDasharray="2 2" opacity="0.8" />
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

          {/* Active Hover Crosshair Line */}
          {enableTooltip && hoverSlot !== null && hoverSlot >= visibleStart && hoverSlot <= visibleEnd && (
            <g pointerEvents="none">
              <line
                x1={x(hoverSlot)}
                x2={x(hoverSlot)}
                y1={padT}
                y2={H - padB}
                stroke="#38bdf8"
                strokeWidth="1.5"
                strokeDasharray="3 3"
                opacity="0.9"
              />
              {activePt && typeof activePt.value === "number" && (
                <g>
                  <circle cx={x(hoverSlot)} cy={y(activePt.value)} r="7" fill={color} fillOpacity="0.3" />
                  <circle cx={x(hoverSlot)} cy={y(activePt.value)} r="4" fill={color} stroke="#ffffff" strokeWidth="2" />
                </g>
              )}
            </g>
          )}

          {/* Latest Measured Sample Indicator (Pulse) */}
          {lastPoint && lastPoint.origIdx >= visibleStart && lastPoint.origIdx <= visibleEnd && (
            <g pointerEvents="none">
              <circle cx={x(lastPoint.origIdx)} cy={y(lastPoint.value)} r="7" fill={color} fillOpacity="0.25" />
              <circle cx={x(lastPoint.origIdx)} cy={y(lastPoint.value)} r="4" fill={color} stroke="#fff" strokeWidth="1.8" />
            </g>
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

          {/* Metric Unit Indicator in Top-Left */}
          {unit && (
            <text x={padL - 8} y={padT - 2} textAnchor="end" fontSize="11" fontWeight="600" fill="#cbd5e1">
              {unit}
            </text>
          )}
        </svg>

        {/* Informative Floating Tooltip (Boundary Clamped & Glassmorphic) */}
        {enableTooltip && hoverSlot !== null && hoverSlot >= visibleStart && hoverSlot <= visibleEnd && (
          <div
            className="pointer-events-none absolute z-30 min-w-[230px] max-w-[310px] rounded-xl border border-white/20 bg-[#071822]/95 p-3 shadow-2xl backdrop-blur-md transition-all duration-75 text-white"
            style={{
              top: "8px",
              ...(isRightSide
                ? { right: `${Math.max(10, containerW - tooltipLeft + 12)}px` }
                : { left: `${Math.max(10, tooltipLeft + 12)}px` }),
            }}
          >
            {/* Header: Timestamp, Date & Data Status */}
            <div className="flex items-center justify-between border-b border-white/10 pb-2 text-[11px]">
              <div className="flex items-center gap-1.5 font-bold text-slate-200">
                <Clock className="h-3.5 w-3.5 text-emerald-400" />
                <span>{activePt?.label || points[hoverSlot]?.label}</span>
                <span className="text-slate-400 font-normal">
                  • {activePt?.date || selectedDate || "Today"}
                </span>
              </div>
              <span
                className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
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

            {/* Primary Focus Series Reading */}
            <div className="mt-2.5 rounded-lg bg-white/5 p-2 border border-white/5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full ring-2 ring-white/20" style={{ backgroundColor: color }} />
                  <span className="text-[12px] font-bold text-white">{metricLabel || "Measured Telemetry"}</span>
                </div>
                <span className="text-[10px] text-slate-400 font-mono">
                  {activePt?.sensorName || sensorName || "Sensor"}
                </span>
              </div>
              <div className="mt-1 flex items-baseline justify-between">
                <div className="text-[18px] font-black tracking-tight text-white">
                  {activePt?.value !== null && typeof activePt?.value === "number" ? (
                    `${formatMetricValue(activePt.value, metricId)} ${unit}`
                  ) : (
                    <span className="text-sm font-semibold text-slate-400">No sample</span>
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

            {/* Synchronized Multi-Series Telemetry (when multiSeries is supplied) */}
            {multiSeries && multiSeries.length > 0 && (
              <div className="mt-2 space-y-1.5 border-t border-white/10 pt-2">
                <div className="text-[9px] uppercase tracking-wider text-slate-400 font-semibold">
                  Synchronized Telemetry
                </div>
                {multiSeries
                  .filter((s) => s.id !== metricId)
                  .map((s) => {
                    const sPt = s.points[hoverSlot];
                    return (
                      <div key={s.id} className="flex items-center justify-between text-[11px]">
                        <div className="flex items-center gap-1.5 truncate">
                          <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
                          <span className="text-slate-300 truncate">{s.label}</span>
                          {s.sensorName && (
                            <span className="text-[9px] text-slate-500 font-mono">({s.sensorName})</span>
                          )}
                        </div>
                        <span className="font-semibold text-white ml-2 shrink-0">
                          {sPt?.value !== null && typeof sPt?.value === "number" ? (
                            `${formatMetricValue(sPt.value, s.id)} ${s.unit}`
                          ) : (
                            <span className="text-[10px] text-slate-500">No sample</span>
                          )}
                        </span>
                      </div>
                    );
                  })}
              </div>
            )}

            {/* Fertigation Event Section (if matched) */}
            {matchingEvent && (
              <div className="mt-2.5 rounded-lg border border-emerald-400/30 bg-emerald-950/40 p-2 text-white">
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
        )}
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
            <line x1={padL} x2={W - padR} y1={ya(v)} y2={ya(v)} stroke="#eef1f6" strokeWidth="1" />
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
          <circle cx={x(i)} cy={ya(p.a)} r="3.2" fill={colorA} stroke="#fff" strokeWidth="1.4" />
          <circle cx={x(i)} cy={yb(p.b)} r="3.2" fill={colorB} stroke="#fff" strokeWidth="1.4" />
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
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#eef1f6" strokeWidth={stroke} />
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
        <span className="text-2xl font-bold text-slate-900">{total}</span>
        <span className="text-xs text-slate-400">{label}</span>
      </div>
    </div>
  );
}
