"use client";

import { useEffect, useState, useRef } from "react";
import { esp32Client, HEALTH_TIMEOUT_MS } from "@/lib/api/esp32-client";
import { isDirectEsp32Enabled, isPythonBackendEnabled, getActiveEsp32Endpoint, ESP32_API_BASE } from "@/lib/api/backend-client";
import { getActiveBootstrapIp } from "@/lib/bootstrap-address";
import { telemetryStreamManager } from "@/lib/api/telemetry-stream";
import { getOperationalSnapshot, updateComplexRuntime } from "@/lib/operational-state";
import { operationalPythonClient } from "@/lib/operational-state";
import { AlertTriangle } from "lucide-react";
import { useDbVersion } from "@/lib/useDb";
import type { Complex } from "@/lib/types";

export interface ControllerTarget {
  key: string;
  deviceId?: string;
  endpoint?: string;
  complexIds: string[];
}

export function getControllerTargets(complexes: Complex[]): ControllerTarget[] {
  const targetMap = new Map<string, ControllerTarget>();
  for (const c of complexes) {
    const deviceId = c.esp32?.deviceId?.trim();
    const endpoint = c.esp32?.endpoint?.trim();
    const resolvedEndpoint = endpoint || (isDirectEsp32Enabled() ? getActiveEsp32Endpoint() : undefined);

    const key = deviceId || resolvedEndpoint || (c.esp32 ? c.id : undefined);
    if (!key) continue;

    const existing = targetMap.get(key);
    if (existing) {
      if (!existing.complexIds.includes(c.id)) {
        existing.complexIds.push(c.id);
      }
      if (!existing.endpoint && resolvedEndpoint) {
        existing.endpoint = resolvedEndpoint;
      }
    } else {
      targetMap.set(key, {
        key,
        deviceId,
        endpoint: resolvedEndpoint,
        complexIds: [c.id],
      });
    }
  }

  if (targetMap.size === 0 && isDirectEsp32Enabled()) {
    const directEndpoint =
      getActiveEsp32Endpoint() ||
      (typeof window !== "undefined" ? getActiveBootstrapIp() || undefined : undefined) ||
      ESP32_API_BASE;
    if (directEndpoint) {
      targetMap.set(directEndpoint, {
        key: directEndpoint,
        endpoint: directEndpoint,
        complexIds: [],
      });
    }
  }

  return Array.from(targetMap.values());
}

export interface DedupedProbeTarget {
  probeKey: string;
  endpoint?: string;
  deviceId?: string;
  targets: ControllerTarget[];
  complexIds: string[];
}

export function normalizeEndpoint(endpoint?: string): string | undefined {
  if (!endpoint) return undefined;
  const trimmed = endpoint.trim();
  if (!trimmed) return undefined;
  try {
    const hasProto = trimmed.startsWith("http://") || trimmed.startsWith("https://");
    const url = new URL(hasProto ? trimmed : `http://${trimmed}`);
    const port = (url.port === "80" && url.protocol === "http:") || (url.port === "443" && url.protocol === "https:") ? "" : url.port ? `:${url.port}` : "";
    let path = url.pathname.replace(/\/+$/, "");
    if (path.endsWith("/api/v1/health")) {
      path = path.slice(0, -"/api/v1/health".length);
    } else if (path.endsWith("/api/v1")) {
      path = path.slice(0, -"/api/v1".length);
    }
    return `${url.protocol}//${url.hostname.toLowerCase()}${port}${path}`;
  } catch {
    let clean = trimmed.toLowerCase().replace(/\/+$/, "");
    if (clean.endsWith("/api/v1/health")) clean = clean.slice(0, -"/api/v1/health".length);
    else if (clean.endsWith("/api/v1")) clean = clean.slice(0, -"/api/v1".length);
    return clean;
  }
}

export function deduplicateControllerTargets(targets: ControllerTarget[]): DedupedProbeTarget[] {
  const groupMap = new Map<string, DedupedProbeTarget>();

  for (const target of targets) {
    const normEndpoint = normalizeEndpoint(target.endpoint);
    const normDeviceId = target.deviceId?.trim().toLowerCase();

    const probeKey = normEndpoint
      ? `ep:${normEndpoint}`
      : normDeviceId
      ? `dev:${normDeviceId}`
      : `key:${target.key}`;

    const existing = groupMap.get(probeKey);
    if (existing) {
      existing.targets.push(target);
      for (const id of target.complexIds) {
        if (!existing.complexIds.includes(id)) {
          existing.complexIds.push(id);
        }
      }
      if (!existing.endpoint && (normEndpoint || target.endpoint)) {
        existing.endpoint = normEndpoint || target.endpoint;
      }
      if (!existing.deviceId && target.deviceId) {
        existing.deviceId = target.deviceId;
      }
    } else {
      groupMap.set(probeKey, {
        probeKey,
        endpoint: normEndpoint || target.endpoint,
        deviceId: target.deviceId,
        targets: [target],
        complexIds: [...target.complexIds],
      });
    }
  }

  return Array.from(groupMap.values());
}

/** Liveness policy: probe every 5 s, OFFLINE after 2 consecutive failures. */
export const POLL_INTERVAL_MS = 5000;
export const OFFLINE_FAILURE_THRESHOLD = 2;
/** A telemetry frame received within one probe cycle proves the controller is alive. A merely "open"
 *  socket does not: after a power cut a half-open WebSocket can look connected for minutes. */
const WS_FRESH_MS = POLL_INTERVAL_MS + HEALTH_TIMEOUT_MS;
/** Another tab played the disconnect chime this recently -> stay silent. */
const CHIME_SUPPRESS_MS = 15000;
const CONNECTION_BUS = "agrotech_connection_bus";

import { getAudioContext, unlockAudio as unlockSharedAudio, useAlarmCondition } from "@/lib/alarm-audio";

// Cross-tab chime latch
let pendingChime = false;

function unlockAudio(): void {
  unlockSharedAudio();
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === "suspended") {
      ctx.resume().then(() => {
        if (pendingChime) {
          pendingChime = false;
          playDisconnectChime();
        }
      }).catch(() => {});
    } else if (ctx.state === "running" && pendingChime) {
      pendingChime = false;
      playDisconnectChime();
    }
  } catch {
    // Audio unavailable; the visual warning still works.
  }
}

/** Plays one short 880 Hz -> 440 Hz chime. Returns false if audio is not unlocked/available. */
function playDisconnectChime(): boolean {
  const ctx = getAudioContext();
  // Never schedule on a suspended context: it would play late, on some future click.
  if (!ctx || ctx.state !== "running") {
    pendingChime = true;
    return false;
  }
  try {
    const tone = (freq: number, start: number, dur: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.2, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur);
    };
    const t0 = ctx.currentTime;
    tone(880, t0, 0.15);
    tone(440, t0 + 0.17, 0.25);
    pendingChime = false;
    return true;
  } catch {
    return false;
  }
}

export function ConnectionMonitor() {
  useDbVersion();
  const [isOffline, setIsOffline] = useState(false);
  const [isSilenced, setIsSilenced] = useState(false);
  useAlarmCondition("esp32-offline", isOffline && !isSilenced);
  // Browsers block audio until a user gesture after every page load (incl. Vite full reloads).
  const [audioLocked, setAudioLocked] = useState(false);
  useEffect(() => {
    const ctx = getAudioContext();
    if (!ctx) return;
    const sync = () => setAudioLocked(ctx.state !== "running");
    sync();
    ctx.addEventListener("statechange", sync);
    return () => ctx.removeEventListener("statechange", sync);
  }, []);
  const isOfflineRef = useRef(false); // previous global state, for edge-triggered transitions
  const isSilencedRef = useRef(false);
  const consecutiveHealthFailures = useRef<Map<string, number>>(new Map());
  const healthRequestInFlight = useRef(false);
  const lastWsFrame = useRef<{ at: number; deviceId?: string }>({ at: 0 });
  const busRef = useRef<BroadcastChannel | null>(null);
  const lastRemoteChimeAt = useRef(0);
  const chimeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const operationalComplexes = getOperationalSnapshot().complexes;
  const targets = getControllerTargets(operationalComplexes);
  const hasBoundController = targets.length > 0;

  // Audio unlock on first genuine user gesture; self-cleans once running.
  useEffect(() => {
    let removed = false;
    const handleGesture = () => {
      unlockAudio();
      const ctx = getAudioContext();
      if (ctx && ctx.state === "running") {
        removeListeners();
      }
    };
    const removeListeners = () => {
      if (removed) return;
      removed = true;
      window.removeEventListener("pointerdown", handleGesture);
      window.removeEventListener("click", handleGesture);
      window.removeEventListener("touchstart", handleGesture);
      window.removeEventListener("keydown", handleGesture);
    };
    window.addEventListener("pointerdown", handleGesture, { passive: true });
    window.addEventListener("click", handleGesture, { passive: true });
    window.addEventListener("touchstart", handleGesture, { passive: true });
    window.addEventListener("keydown", handleGesture, { passive: true });
    return removeListeners;
  }, []);

  // Cross-tab chime coordination. Missing BroadcastChannel just means each tab may chime.
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    let bus: BroadcastChannel;
    try {
      bus = new BroadcastChannel(CONNECTION_BUS);
    } catch {
      return;
    }
    bus.onmessage = (e: MessageEvent) => {
      if (e.data?.type === "DISCONNECT_CHIME_PLAYED") lastRemoteChimeAt.current = Date.now();
    };
    busRef.current = bus;
    return () => {
      bus.close();
      busRef.current = null;
    };
  }, []);

  // Liveness evidence from the existing telemetry stream (read-only subscription).
  useEffect(
    () =>
      telemetryStreamManager.subscribe((batch) => {
        lastWsFrame.current = { at: Date.now(), deviceId: batch?.deviceId };
      }),
    [],
  );

  useEffect(() => {
    const cancelChime = () => {
      if (chimeTimer.current) {
        clearTimeout(chimeTimer.current);
        chimeTimer.current = null;
      }
    };

    const setGlobalOffline = (offline: boolean) => {
      if (offline === isOfflineRef.current) return; // OFFLINE->OFFLINE and ONLINE->ONLINE are silent
      isOfflineRef.current = offline;
      setIsOffline(offline);
      if (!offline) {
        pendingChime = false;
        setIsSilenced(false);
        isSilencedRef.current = false;
        cancelChime(); // OFFLINE->ONLINE: no recovery sound, drop any pending chime
        return;
      }
      // ONLINE->OFFLINE. Small jitter (visible tab first) lets a sibling tab's broadcast arrive before we play.
      const delay = (document.visibilityState === "visible" ? 0 : 400) + Math.random() * 200;
      cancelChime();
      chimeTimer.current = setTimeout(() => {
        chimeTimer.current = null;
        if (!isOfflineRef.current) return;
        if (Date.now() - lastRemoteChimeAt.current < CHIME_SUPPRESS_MS) return;
        // Only claim the chime if it was actually audible, otherwise a locked tab would silence the others.
        if (playDisconnectChime()) {
          try {
            busRef.current?.postMessage({ type: "DISCONNECT_CHIME_PLAYED", timestamp: Date.now() });
          } catch {}
        } else {
          pendingChime = true;
        }
      }, delay);
      if ("Notification" in window && Notification.permission === "granted") {
        try {
          new Notification("PERINGATAN KRITIS", {
            body: "Koneksi ESP32 Terputus. Periksa Listrik/Jaringan!",
            icon: "/favicon.ico",
            tag: "agrotech-esp32-offline", // OS collapses duplicates from multiple tabs
            requireInteraction: true, // stays visible (and plays OS sound) even when web audio is locked
          });
        } catch {}
      }
    };

    if (!hasBoundController) {
      consecutiveHealthFailures.current.clear();
      setGlobalOffline(false);
      return;
    }

    if ("Notification" in window) {
      Notification.requestPermission().catch(() => {});
    }

    const probeGroup = async (group: DedupedProbeTarget, signal: AbortSignal) => {
      let healthy = false;
      let emergencyStopped: boolean | undefined;

      if (isDirectEsp32Enabled()) {
        // Primary: lightweight direct GET /api/v1/health.
        try {
          const healthRes = await esp32Client.getHealth({
            endpoint: group.endpoint,
            timeoutMs: HEALTH_TIMEOUT_MS,
            signal,
          });
          healthy = true;
          if (healthRes?.runtimeState) emergencyStopped = healthRes.runtimeState === "EMERGENCY_STOP";
        } catch {
          // Secondary: a fresh telemetry frame from this controller overrides a transient HTTP failure.
          const ws = lastWsFrame.current;
          healthy =
            telemetryStreamManager.getStatus().isConnected &&
            Date.now() - ws.at < WS_FRESH_MS &&
            (!group.deviceId || !ws.deviceId || ws.deviceId === group.deviceId);
        }
      } else if (isPythonBackendEnabled()) {
        // Python mirror only when the UI is not talking to the ESP32 directly; in direct mode it would
        // conflate backend reachability with controller reachability and add a 15 s default timeout.
        try {
          const ctx = await operationalPythonClient.getOperationalContext();
          const matching =
            ctx && Array.isArray(ctx.complexes)
              ? ctx.complexes.find(
                  (rc) => (group.deviceId && rc.esp32?.deviceId === group.deviceId) || group.complexIds.includes(rc.id),
                )
              : undefined;
          if (matching?.esp32?.online) {
            healthy = true;
            if (matching.emergencyStopped !== undefined) emergencyStopped = matching.emergencyStopped;
          }
        } catch {
          // Backend unreachable
        }
      }
      return { group, healthy, emergencyStopped };
    };

    let isCancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let activeAbortController: AbortController | null = null;

    const scheduleNext = () => {
      if (isCancelled) return;
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = setTimeout(() => {
        void runCycle();
      }, POLL_INTERVAL_MS);
    };

    const runCycle = async () => {
      // Single-flight guard: never overlap health requests.
      if (healthRequestInFlight.current) return;
      if (isCancelled) return;
      healthRequestInFlight.current = true;
      activeAbortController = new AbortController();

      try {
        const currentTargets = getControllerTargets(getOperationalSnapshot().complexes);
        const dedupedGroups = deduplicateControllerTargets(currentTargets);
        const failures = consecutiveHealthFailures.current;
        for (const key of Array.from(failures.keys())) {
          if (!currentTargets.some((t) => t.key === key)) failures.delete(key);
        }

        // Parallel probes only for genuinely distinct controllers/endpoints
        const results = await Promise.all(
          dedupedGroups.map((group) => probeGroup(group, activeAbortController!.signal))
        );

        if (isCancelled) return;

        let anyTargetOffline = false;

        for (const { group, healthy, emergencyStopped } of results) {
          for (const target of group.targets) {
            if (healthy) {
              failures.set(target.key, 0);
              for (const cId of target.complexIds) {
                updateComplexRuntime(cId, {
                  online: true,
                  ...(emergencyStopped !== undefined ? { emergencyStopped } : {}),
                });
              }
            } else {
              const next = (failures.get(target.key) || 0) + 1;
              failures.set(target.key, next);
              if (next >= OFFLINE_FAILURE_THRESHOLD) {
                anyTargetOffline = true;
                for (const cId of target.complexIds) {
                  updateComplexRuntime(cId, { online: false });
                }
              }
            }
          }
        }

        setGlobalOffline(anyTargetOffline);
      } finally {
        healthRequestInFlight.current = false;
        activeAbortController = null;
        if (!isCancelled) {
          scheduleNext();
        }
      }
    };

    void runCycle();

    // Probe immediately instead of waiting for the next 5 s tick when the stream drops or the tab refocuses.
    const kick = () => {
      if (isCancelled || healthRequestInFlight.current) return;
      if (pollTimer) clearTimeout(pollTimer);
      void runCycle();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") kick();
    };
    const unsubConn = telemetryStreamManager.subscribeConnection(() => {
      if (!telemetryStreamManager.getStatus().isConnected) kick();
    });
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      unsubConn();
      document.removeEventListener("visibilitychange", onVisible);
      isCancelled = true;
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (activeAbortController) {
        activeAbortController.abort();
        activeAbortController = null;
      }
      cancelChime();
    };
  }, [hasBoundController]);

  if (!isOffline) return null;

  // Persistent, non-dismissible: visibility is bound to the real connection state only.
  return (
    <div
      id="esp32-offline-banner"
      role="alert"
      aria-live="assertive"
      className="fixed top-0 left-0 right-0 z-[10000] flex items-center gap-3 border-b-2 border-red-900 bg-red-700 px-4 py-2.5 text-white shadow-2xl"
    >
      <AlertTriangle className="h-6 w-6 shrink-0 text-yellow-300" />
      <div className="min-w-0">
        <div className="text-sm font-extrabold tracking-wide">⚠ ESP32 TIDAK TERHUBUNG</div>
        <div className="text-xs text-red-100">
          Periksa daya dan koneksi ESP32. Data yang ditampilkan adalah snapshot terakhir.
        </div>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-3">
        {audioLocked && !isSilenced && (
          <button
            id="esp32-offline-unlock-audio"
            type="button"
            onClick={() => unlockAudio()}
            className="rounded border border-yellow-300/60 bg-yellow-400 px-2.5 py-1 text-xs font-bold text-red-900 shadow transition hover:bg-yellow-300"
          >
            🔇 Klik untuk aktifkan suara alarm
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setIsSilenced((prev) => {
              const next = !prev;
              isSilencedRef.current = next;
              return next;
            });
          }}
          className="rounded border border-red-300/40 bg-red-900/90 hover:bg-red-800 px-2.5 py-1 text-xs font-semibold text-white transition shadow"
        >
          {isSilenced ? "Bunyikan Alarm" : "Mute Alarm"}
        </button>
        <span className="flex items-center gap-1.5 text-[11px] font-mono text-red-100">
          <span className="h-2 w-2 rounded-full bg-yellow-300" />
          Mencoba menghubungkan ulang…
        </span>
      </div>
    </div>
  );
}
