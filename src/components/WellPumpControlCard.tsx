"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import { Waves, Power, Clock, AlertTriangle, CheckCircle2, ShieldAlert, WifiOff } from "lucide-react";
import { fertigationService, complexService } from "@/lib/services";
import type { WellPumpDetails } from "@/lib/api/contracts";
import { WellPumpHistoryLog } from "@/components/WellPumpHistoryLog";

interface WellPumpControlCardProps {
  complexId?: string;
  className?: string;
  dark?: boolean;
}

export function WellPumpControlCard({
  complexId = "complex-01",
  className = "",
  dark = false,
}: WellPumpControlCardProps) {
  const [details, setDetails] = useState<WellPumpDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(true);
  const [countdownSec, setCountdownSec] = useState<number>(0);
  const [durationMinutes, setDurationMinutes] = useState<number>(15);

  const countdownTimerRef = useRef<NodeJS.Timeout | null>(null);
  const inFlightRef = useRef(false);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);
  const prevOnRef = useRef(false);
  const complex = complexService.get(complexId) ?? complexService.list()[0];

  const fetchStatus = useCallback(async () => {
    if (inFlightRef.current || !isMountedRef.current) return;
    inFlightRef.current = true;
    try {
      const data = await fertigationService.getWellPumpDetails();
      if (data && isMountedRef.current) {
        setDetails(data);
        setIsOnline(true);
        setError(null);
        if (data.manualActive && data.remainingSec > 0) {
          setCountdownSec(data.remainingSec);
        } else {
          setCountdownSec(0);
        }
      }
    } catch {
      if (isMountedRef.current) setIsOnline(false);
    } finally {
      inFlightRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  }, []);

  // Reset duration to 15-minute default after pump stops running
  useEffect(() => {
    if (prevOnRef.current && !details?.on) {
      setDurationMinutes(15);
    }
    prevOnRef.current = details?.on ?? false;
  }, [details?.on]);

  // Periodic polling scheduled 2.5s after previous request completes (non-overlapping)
  useEffect(() => {
    isMountedRef.current = true;

    const scheduleNext = () => {
      if (!isMountedRef.current) return;
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      pollTimerRef.current = setTimeout(() => {
        void pollCycle();
      }, 2500);
    };

    const pollCycle = async () => {
      if (!isMountedRef.current) return;
      try {
        await fetchStatus();
      } finally {
        if (isMountedRef.current) {
          scheduleNext();
        }
      }
    };

    void pollCycle();

    return () => {
      isMountedRef.current = false;
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [fetchStatus]);

  // Client-side smooth countdown decrement
  useEffect(() => {
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }

    if (details?.manualActive && countdownSec > 0) {
      countdownTimerRef.current = setInterval(() => {
        setCountdownSec((prev) => {
          if (prev <= 1) {
            void fetchStatus();
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }

    return () => {
      if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
    };
  }, [details?.manualActive, countdownSec, fetchStatus]);

  const handleTogglePump = async (turnOn: boolean) => {
    if (toggling) return;
    setToggling(true);
    setError(null);
    try {
      const durationSec = turnOn ? Math.max(60, Math.min(1800, durationMinutes * 60)) : 0;
      await fertigationService.setWellPump(complex?.id || complexId || "complex-01", turnOn, durationSec);
      await fetchStatus();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to toggle pump";
      setError(msg);
    } finally {
      setToggling(false);
    }
  };

  const handlePresetSelect = (minutes: number) => {
    if (isPumpOn) return;
    setDurationMinutes(minutes);
  };

  const handleStepDuration = (delta: number) => {
    if (isPumpOn) return;
    setDurationMinutes((prev) => Math.max(1, Math.min(30, prev + delta)));
  };

  const formatTime = (totalSec: number) => {
    const m = Math.floor(Math.max(0, totalSec) / 60);
    const s = Math.max(0, totalSec) % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };

  const isEmergencyStopped = complex?.emergencyStopped || details?.stopReason === "EMERGENCY_STOP_TRIPPED";
  const isPumpOn = details?.on ?? false;

  const durationPresets = [5, 10, 15, 20, 30];

  const sourceLabel = details?.source === "WEB_UI"
    ? "Manual Web UI"
    : details?.source === "PHYSICAL_BTN"
    ? "Tombol Box ESP32"
    : details?.source === "SCHEDULE"
    ? "Jadwal Otomatis"
    : "Manual";

  // Background card styling (supports both light dashboard and dark schedule view)
  const cardBg = dark
    ? "rounded-2xl border border-slate-800 bg-slate-900/60 p-5 shadow-xl backdrop-blur-md text-white"
    : "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm text-slate-900";

  return (
    <div className={`${cardBg} ${className}`}>
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-700/20 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/15 text-sky-500">
            <Waves className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-bold">Well Pump (Pompa Sumur)</h3>
            <p className="text-xs text-slate-400">GPIO 1 • Relay 1 • 220V Radar Protection</p>
          </div>
        </div>
      </div>

      {/* Main Status Display */}
      <div className="mt-4 space-y-4">
        {/* Offline warning if connection lost */}
        {!isOnline && (
          <div className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-400">
            <WifiOff className="h-4 w-4 shrink-0" />
            <span>Controller connection lost. Status represents last known state.</span>
          </div>
        )}

        {/* E-Stop alert if tripped */}
        {isEmergencyStopped && (
          <div className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-400">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>Emergency Stop active. All pump commands locked until system resumed.</span>
          </div>
        )}

        {/* Configurable Duration Selector (available before pump is turned ON) */}
        {!isPumpOn && (
          <div className={`rounded-xl border p-3.5 space-y-3 ${
            dark ? "border-slate-800 bg-slate-800/30" : "border-slate-200 bg-slate-50/70"
          }`}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold flex items-center gap-1.5 text-sky-400">
                <Clock className="h-4 w-4" /> Atur Durasi Operasi:
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => handleStepDuration(-1)}
                  disabled={durationMinutes <= 1}
                  className={`h-7 w-7 rounded-lg flex items-center justify-center text-sm font-bold border transition-colors ${
                    dark
                      ? "border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-30"
                      : "border-slate-300 bg-white hover:bg-slate-100 text-slate-700 disabled:opacity-30"
                  }`}
                  title="Kurangi 1 menit"
                >
                  -
                </button>
                <div className={`px-2.5 py-1 rounded-lg border font-mono text-xs font-bold text-center min-w-[54px] ${
                  dark ? "border-slate-700 bg-slate-900 text-sky-300" : "border-slate-300 bg-white text-sky-600"
                }`}>
                  {durationMinutes} min
                </div>
                <button
                  type="button"
                  onClick={() => handleStepDuration(1)}
                  disabled={durationMinutes >= 30}
                  className={`h-7 w-7 rounded-lg flex items-center justify-center text-sm font-bold border transition-colors ${
                    dark
                      ? "border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-30"
                      : "border-slate-300 bg-white hover:bg-slate-100 text-slate-700 disabled:opacity-30"
                  }`}
                  title="Tambah 1 menit"
                >
                  +
                </button>
              </div>
            </div>

            {/* Duration Presets */}
            <div className="grid grid-cols-5 gap-1.5">
              {durationPresets.map((m) => {
                const isSelected = durationMinutes === m;
                const isDefault = m === 15;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => handlePresetSelect(m)}
                    className={`py-1.5 px-1 rounded-lg text-xs font-semibold transition-all border text-center ${
                      isSelected
                        ? "border-sky-500 bg-sky-500 text-white shadow-sm ring-1 ring-sky-400"
                        : dark
                        ? "border-slate-700/60 bg-slate-800/60 text-slate-300 hover:border-slate-600 hover:bg-slate-700/60"
                        : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50"
                    }`}
                  >
                    <div>{m}m</div>
                    <div className="text-[9px] font-normal opacity-80">
                      {isDefault ? "Default" : m === 30 ? "Maks" : ""}
                    </div>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-slate-400">
              Pompa akan otomatis mati setelah {durationMinutes} menit di kontroler ESP32.
            </p>
          </div>
        )}

        {/* Running State & Direct Action Button */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-700/20 bg-slate-800/20 px-4 py-3">
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Status</span>
            <div className="mt-0.5 flex items-center gap-2">
              <span className="text-sm font-bold">
                {isPumpOn ? (
                  <span className="inline-flex items-center gap-2 text-emerald-400">
                    <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 animate-pulse" />
                    RUNNING
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-2 text-slate-400">
                    <span className="h-2.5 w-2.5 rounded-full bg-slate-500" />
                    STOPPED
                  </span>
                )}
              </span>
              {isPumpOn && details?.source && (
                <span className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-400">
                  {sourceLabel}
                </span>
              )}
            </div>
          </div>

          {/* Action button — always visible and actionable */}
          <div>
            {isPumpOn ? (
              <button
                type="button"
                disabled={toggling || isEmergencyStopped}
                onClick={() => handleTogglePump(false)}
                className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-bold text-white shadow-md hover:bg-rose-500 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <Power className="h-4 w-4" />
                {toggling ? "STOPPING..." : "TURN OFF"}
              </button>
            ) : (
              <button
                type="button"
                disabled={toggling || isEmergencyStopped}
                onClick={() => handleTogglePump(true)}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white shadow-md hover:bg-emerald-500 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <Power className="h-4 w-4" />
                {toggling ? "STARTING..." : `TURN ON (${durationMinutes}M)`}
              </button>
            )}
          </div>
        </div>

        {/* Active bounded manual-run countdown */}
        {isPumpOn && countdownSec > 0 && (
          <div className="space-y-3 rounded-xl border border-slate-700/20 bg-slate-800/10 p-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-amber-400" /> Durasi Sesi:
                </span>
                <span className="font-semibold">{Math.round((details?.maxRuntimeSec || 900) / 60)} menit</span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Waktu Berjalan:</span>
                <span className="font-mono text-slate-300">
                  {formatTime((details?.maxRuntimeSec || 900) - countdownSec)}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Waktu Tersisa:</span>
                <span className="font-mono font-bold text-amber-400">
                  {formatTime(countdownSec)}
                </span>
              </div>

              {/* Progress bar */}
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-700/40">
                <div
                  className="h-full bg-amber-500 transition-all duration-1000 ease-linear"
                  style={{
                    width: `${Math.min(100, Math.max(0, (countdownSec / (details?.maxRuntimeSec || 900)) * 100))}%`,
                  }}
                />
              </div>
            </div>
          </div>
        )}

        {/* Reason notice if auto-stopped after reaching limit */}
        {details?.stopReason === "MANUAL_RUNTIME_LIMIT_REACHED" && !isPumpOn && (
          <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-300">
            <div className="font-semibold flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 text-amber-400" />
              Pemberitahuan Otomatis:
            </div>
            <div className="mt-1">
              Batas durasi operasi ({Math.round((details?.maxRuntimeSec || 900) / 60)} menit) telah tercapai. Pompa otomatis dimatikan demi keselamatan.
            </div>
          </div>
        )}

        {/* Schedule Info Box */}
        <div className="rounded-xl border border-slate-700/20 bg-slate-800/10 p-3 text-xs">
          <div className="flex items-center justify-between">
            <span
              className="text-slate-400 font-medium cursor-default"
              title="Schedules execute on the ESP32. Manual controls can stop a scheduled run; a run already active when a schedule begins stops at the schedule end."
            >
              Automatic Schedule:
            </span>
            <div className="flex items-center gap-1.5 font-mono text-xs font-semibold text-slate-200">
              <Clock className="h-3.5 w-3.5 text-sky-400" />
              {details?.nextSchedule ? `Next: Today ${details.nextSchedule}` : "Active / Configured"}
            </div>
          </div>
        </div>

        {/* Error message if any */}
        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-400">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Well Pump Operational History Logs (Lazy loaded, max 30 per batch) */}
        <WellPumpHistoryLog dark={dark} />
      </div>
    </div>
  );
}
