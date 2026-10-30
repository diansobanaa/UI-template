import { Activity, AlertTriangle, RefreshCw, WifiOff } from "lucide-react";
import type { RealtimeState } from "@/lib/realtime";
import { realtimeLabel } from "@/lib/realtime";

export function LiveStatus({ state = "live", label = "Realtime", compact = false }: { state?: RealtimeState; label?: string; compact?: boolean }) {
  const isLive = state === "live";
  const isBackfilling = state === "backfilling";
  const isReconnecting = state === "reconnecting";
  const isProblem = state === "problem";

  const Icon = isLive
    ? Activity
    : isBackfilling
      ? RefreshCw
      : isProblem || isReconnecting
        ? AlertTriangle
        : WifiOff;

  const tone = isLive
    ? "text-emerald-400"
    : isBackfilling
      ? "text-cyan-400"
      : isReconnecting
        ? "text-amber-400"
        : isProblem
          ? "text-rose-400"
          : "text-slate-400";

  const dot = isLive
    ? "bg-emerald-500"
    : isBackfilling
      ? "bg-cyan-400"
      : isReconnecting
        ? "bg-amber-400"
        : isProblem
          ? "bg-rose-500"
          : "bg-slate-500";

  const statusText = isLive
    ? "Live"
    : isBackfilling
      ? "Syncing"
      : isReconnecting
        ? "Reconnecting"
        : isProblem
          ? "Problem"
          : "Offline";

  const tooltip = `${label}: ${realtimeLabel(state)}`;

  return (
    <span className={`group relative inline-flex items-center gap-1.5 ${tone}`} title={tooltip} aria-label={tooltip}>
      <span className="relative flex h-4 w-4 items-center justify-center">
        <span className={`absolute h-2 w-2 rounded-full ${dot} ${isLive || isBackfilling ? "pulse-dot animate-pulse" : ""}`} />
        <Icon className={`relative h-3.5 w-3.5 ${isLive ? "opacity-0" : isBackfilling ? "animate-spin text-cyan-400" : ""}`} />
      </span>
      {!compact && <span className="text-[10px] font-bold uppercase tracking-[0.08em]">{statusText}</span>}
      <span className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 w-56 -translate-x-1/2 rounded-lg bg-slate-900 px-2.5 py-2 text-left text-[11px] font-medium normal-case tracking-normal text-white opacity-0 shadow-xl transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        {tooltip}
      </span>
    </span>
  );
}
