/**
 * telemetry-stream.ts
 *
 * Realtime Telemetry WebSocket Manager for the AgroTech UI.
 *
 * Requirements:
 * - One persistent WebSocket connection per UI tab (/api/v1/telemetry/stream).
 * - Automatic reconnect with bounded exponential backoff (2s -> 4s -> 8s -> 15s max).
 * - On reconnect: single GET /api/v1/telemetry/current refresh + deviceClock RTC sync.
 * - Updates latest telemetry cache in RAM without triggering full application refresh.
 * - No polling storm.
 */

import { esp32Client } from "./esp32-client";
import type { TelemetrySnapshot, TelemetryStreamBatch } from "./contracts";
import { telemetryService } from "@/lib/services";
import { deviceClock } from "@/lib/device-clock";
import { updateComplexRuntime, getOperationalSnapshot } from "@/lib/operational-state";
import { useEffect, useState, useRef } from "react";

export type TelemetryBatchListener = (batch: TelemetryStreamBatch) => void;
export type BackfillState = "idle" | "in_progress" | "success" | "failed";
export type BackfillListener = (status: BackfillState, history?: any) => void;

export interface TelemetryStreamStatus {
  isConnected: boolean;
  isReconnecting: boolean;
  isBackfilling: boolean;
  backfillStatus: BackfillState;
  lastBackfillTimestamp: number | null;
  reconnectCount: number;
  streamMode: string;
  cadenceSec: number;
  latestBatch: TelemetryStreamBatch | null;
}

class TelemetryStreamManager {
  private ws: WebSocket | null = null;
  private isConnecting = false;
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private watchdogInterval: ReturnType<typeof setInterval> | null = null;
  private lastFrameAt = 0;
  private backoffDelayMs = 2000;
  private readonly maxBackoffMs = 15000;
  private listeners = new Set<TelemetryBatchListener>();
  private backfillListeners = new Set<BackfillListener>();
  private connListeners = new Set<() => void>();
  private latestBatch: TelemetryStreamBatch | null = null;
  private streamMode = "IDLE";
  private cadenceSec = 10;
  private isConnected = false;
  private isReconnecting = false;
  private isBackfilling = false;
  private backfillStatus: BackfillState = "idle";
  private lastBackfillTimestamp: number | null = null;
  private reconnectCount = 0;
  private activeComplexId = "";
  private activeGhId = "";
  private activeRange = "24H";

  constructor() {
    if (typeof window !== "undefined") {
      // Connect on module initialization in browser environment
      this.connect();
      this.startWatchdog();
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          void this.refreshCurrentSnapshot();
          if (!this.isConnected || (this.lastFrameAt > 0 && Date.now() - this.lastFrameAt > 20000)) {
            this.forceReconnect();
          }
        }
      });
      window.addEventListener("agrotech:esp32-endpoint-changed", () => {
        this.forceReconnect();
      });
    }
  }

  private startWatchdog(): void {
    if (this.watchdogInterval || typeof window === "undefined") return;
    // Detect half-open / zombie WebSocket after ESP32 reboot or WiFi drop (ESP32 cadence is <=10s)
    this.watchdogInterval = setInterval(() => {
      const now = Date.now();
      if (this.isConnected && this.lastFrameAt > 0 && now - this.lastFrameAt > 22000) {
        this.forceReconnect();
        void this.refreshCurrentSnapshot();
      } else if (!this.isConnected) {
        // Keep actuator/sensor state fresh while WS is reconnecting
        void this.refreshCurrentSnapshot();
      }
    }, 5000);
  }

  forceReconnect(): void {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    this.isConnecting = false;
    this.isConnected = false;
    this.isReconnecting = true;
    this.emitConnection();
    this.connect();
  }

  setActiveContext(complexId: string, ghId: string, range = "24H"): void {
    const contextChanged =
      this.activeComplexId !== complexId ||
      this.activeGhId !== ghId ||
      this.activeRange !== range;

    this.activeComplexId = complexId;
    this.activeGhId = ghId;
    this.activeRange = range;

    if (complexId && ghId && (contextChanged || !this.lastBackfillTimestamp)) {
      void this.triggerHistoricalBackfill(complexId, ghId, range, true);
    }
  }

  connect(): void {
    if (typeof window === "undefined") return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return; // Connection already active or in flight
    }

    this.isConnecting = true;
    try {
      this.ws = esp32Client.createTelemetryWebSocket(
        (batch) => this.handleBatch(batch),
        () => this.handleError(),
        () => this.handleClose()
      );

      this.ws.onopen = () => {
        this.isConnecting = false;
        this.isConnected = true;
        this.isReconnecting = false;
        this.lastFrameAt = Date.now();
        this.emitConnection();
        this.backoffDelayMs = 2000; // Reset backoff on successful connect
        try {
          this.ws?.send(JSON.stringify({ type: "subscribe" }));
        } catch {}

        // 1. One-time current RAM snapshot refresh after connect/reconnect
        void this.refreshCurrentSnapshot();

        // 2. Synchronize device clock reference with authoritative RTC
        void deviceClock.syncFromDevice();

        // 3. Immediately trigger historical backfill so missed data during offline period is recovered
        void this.triggerHistoricalBackfill();
      };
    } catch {
      this.handleError();
    }
  }

  private handleBatch(batch: TelemetryStreamBatch): void {
    if (!batch || batch.type !== "telemetry_batch") return;

    this.lastFrameAt = Date.now();
    this.latestBatch = batch;
    if (batch.streamMode) this.streamMode = batch.streamMode;
    if (batch.cadenceSec) this.cadenceSec = batch.cadenceSec;

    // Convert latest stream sample into RAM-first TelemetrySnapshot update (zone-aware for GH 1 vs GH 2)
    if (Array.isArray(batch.samples) && batch.samples.length > 0) {
      const latestSample = batch.samples[batch.samples.length - 1];
      const opSnap = getOperationalSnapshot();
      const complexGhs = opSnap.greenhouses.filter((g) => g.complexId === batch.complexId);
      const activeIdx = this.activeGhId ? complexGhs.findIndex((g) => g.id === this.activeGhId) : 0;
      const isGh2Active = activeIdx === 1;

      const scopedAirTemp = isGh2Active
        ? (latestSample.temperatureAirGh2C ?? null)
        : (latestSample.temperatureAirC ?? null);
      const scopedHumidity = isGh2Active
        ? (latestSample.humidityGh2Pct ?? null)
        : (latestSample.humidityPct ?? null);
      const scopedLevelPct = isGh2Active
        ? (latestSample.floatLowerGh2Ok !== undefined ? (latestSample.floatLowerGh2Ok ? 100 : 0) : 0)
        : (latestSample.floatLowerOk !== undefined
            ? (latestSample.floatLowerOk ? 100 : 0)
            : (latestSample.waterLevelPct ?? latestSample.tankLevel ?? 0));

      const snapshot: TelemetrySnapshot = {
        recordType: "TELEMETRY",
        complexId: batch.complexId,
        ghId: this.activeGhId ?? undefined,
        deviceId: batch.deviceId,
        sequence: latestSample.sequence,
        timestamp: latestSample.timestamp || latestSample.deviceTimestamp || new Date().toISOString(),
        deviceTimestamp: latestSample.deviceTimestamp || latestSample.timestamp || new Date().toISOString(),
        samples: [
          {
            componentId: isGh2Active ? "sensor_sht31_gh2" : "sensor_dht22",
            metricId: "TEMPERATURE",
            source: "TEMPERATURE",
            unit: "C",
            quality: scopedAirTemp != null ? "GOOD" : "BAD",
            measurementType: scopedAirTemp != null ? "MEASURED" : "UNAVAILABLE",
            value: scopedAirTemp,
            deviceTimestamp: latestSample.deviceTimestamp || latestSample.timestamp,
            sequence: latestSample.sequence,
            retryState: isGh2Active ? undefined : latestSample.dht22RetryState,
            retryCount: isGh2Active ? undefined : latestSample.dht22RetryCount,
            maxRetries: 10,
          },
          {
            componentId: "temp_ds18b20",
            metricId: "TEMPERATURE",
            source: "TEMPERATURE",
            unit: "C",
            quality: latestSample.temperatureWaterC != null || latestSample.waterTemperatureC != null ? "GOOD" : "BAD",
            measurementType: latestSample.temperatureWaterC != null || latestSample.waterTemperatureC != null ? "MEASURED" : "UNAVAILABLE",
            value: latestSample.temperatureWaterC ?? latestSample.waterTemperatureC ?? null,
            deviceTimestamp: latestSample.deviceTimestamp || latestSample.timestamp,
            sequence: latestSample.sequence,
            retryState: latestSample.ds18b20RetryState,
            retryCount: latestSample.ds18b20RetryCount,
            maxRetries: 10,
          },
          {
            componentId: isGh2Active ? "sensor_sht31_gh2_hum" : "sensor_dht22_hum",
            metricId: "HUMIDITY",
            source: "HUMIDITY",
            unit: "%",
            quality: scopedHumidity != null ? "GOOD" : "BAD",
            measurementType: scopedHumidity != null ? "MEASURED" : "UNAVAILABLE",
            value: scopedHumidity,
            deviceTimestamp: latestSample.deviceTimestamp || latestSample.timestamp,
            sequence: latestSample.sequence,
            retryState: isGh2Active ? undefined : latestSample.dht22RetryState,
            retryCount: isGh2Active ? undefined : latestSample.dht22RetryCount,
            maxRetries: 10,
          },
          {
            componentId: isGh2Active ? "float_lower_gh2" : "water_level",
            metricId: "LEVEL",
            source: "LEVEL",
            unit: "%",
            quality: "GOOD",
            measurementType: "MEASURED",
            value: scopedLevelPct,
            deviceTimestamp: latestSample.deviceTimestamp || latestSample.timestamp,
            sequence: latestSample.sequence,
          },
          {
            componentId: "flow_delivery",
            metricId: "FLOW",
            source: "FLOW",
            unit: "L/min",
            quality: "GOOD",
            measurementType: "MEASURED",
            value: latestSample.flowRateLpm ?? latestSample.flow ?? 0,
            deviceTimestamp: latestSample.deviceTimestamp || latestSample.timestamp,
            sequence: latestSample.sequence,
          },
        ],
        values: {
          temperatureC: scopedAirTemp,
          temperatureAirC: scopedAirTemp,
          temperatureAirGh2C: latestSample.temperatureAirGh2C ?? null,
          temperatureWaterC: latestSample.temperatureWaterC ?? latestSample.waterTemperatureC ?? null,
          waterTemperatureC: latestSample.temperatureWaterC ?? latestSample.waterTemperatureC ?? null,
          humidityPct: scopedHumidity,
          humidityGh2Pct: latestSample.humidityGh2Pct ?? null,
          lightLux: latestSample.lightLux ?? latestSample.light ?? null,
          waterLevelPct: scopedLevelPct,
          floatLowerOk: latestSample.floatLowerOk,
          floatLowerGh2Ok: latestSample.floatLowerGh2Ok,
          flowRateLpm: latestSample.flowRateLpm ?? latestSample.flow ?? 0,
          totalLiters: latestSample.totalLiters ?? 0,
          dht22RetryState: isGh2Active ? undefined : latestSample.dht22RetryState,
          dht22RetryCount: isGh2Active ? undefined : latestSample.dht22RetryCount,
          ds18b20RetryState: latestSample.ds18b20RetryState,
          ds18b20RetryCount: latestSample.ds18b20RetryCount,
        },
        source: "ESP32",
        stale: false,
        hasMore: false,
      };

      telemetryService.updateFromStreamSnapshot(snapshot);

      if (batch.complexId) {
        updateComplexRuntime(batch.complexId, {
          ...((latestSample as any)?.actuators ? { actuators: (latestSample as any).actuators } : {}),
          sensors: {
            temperatureC: latestSample.temperatureAirC ?? null,
            temperatureAirGh2C: latestSample.temperatureAirGh2C ?? null,
            humidityPct: latestSample.humidityPct ?? null,
            humidityGh2Pct: latestSample.humidityGh2Pct ?? null,
            ...(latestSample.floatLowerOk !== undefined ? { floatLowerOk: latestSample.floatLowerOk } : {}),
            ...(latestSample.floatLowerGh2Ok !== undefined ? { floatLowerGh2Ok: latestSample.floatLowerGh2Ok } : {}),
          },
        });
      }
    }

    // Notify registered UI component listeners
    this.listeners.forEach((listener) => {
      try {
        listener(batch);
      } catch (err) {
        console.error("[TelemetryStream] Listener error:", err);
      }
    });
  }

  private emitConnection(): void {
    this.connListeners.forEach((fn) => fn());
  }

  private emitBackfillStatus(status: BackfillState, history?: any): void {
    this.backfillStatus = status;
    this.backfillListeners.forEach((fn) => fn(status, history));
    this.emitConnection();
  }

  subscribeConnection(fn: () => void): () => void {
    this.connListeners.add(fn);
    return () => {
      this.connListeners.delete(fn);
    };
  }

  subscribeBackfill(fn: BackfillListener): () => void {
    this.backfillListeners.add(fn);
    return () => {
      this.backfillListeners.delete(fn);
    };
  }

  private handleError(): void {
    this.isConnected = false;
    this.isReconnecting = true;
    this.emitConnection();
    this.scheduleReconnect();
  }

  private handleClose(): void {
    this.isConnected = false;
    this.isReconnecting = true;
    this.emitConnection();
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimeout) return;
    this.ws = null;
    this.isConnecting = false;

    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null;
      this.backoffDelayMs = Math.min(this.backoffDelayMs * 2, this.maxBackoffMs);
      this.reconnectCount++;
      this.connect();
    }, this.backoffDelayMs);
  }

  async triggerHistoricalBackfill(complexId?: string, ghId?: string, range?: string, force = true): Promise<boolean> {
    let cId = complexId || this.activeComplexId;
    let gId = ghId || this.activeGhId;
    const r = range || this.activeRange || "24H";

    if (!cId || !gId) {
      try {
        const snap = getOperationalSnapshot();
        if (!cId && snap.complexes.length > 0) {
          cId = snap.complexes[0].id;
        }
        if (!gId && snap.greenhouses.length > 0) {
          gId = snap.greenhouses[0].id;
        }
      } catch {}
    }

    if (!cId || !gId) return false;

    if (this.isBackfilling) return false;
    this.isBackfilling = true;
    this.emitBackfillStatus("in_progress");

    try {
      const history = await telemetryService.syncHistory(cId, gId, {
        range: r as any,
        limit: 200,
        force,
      });
      this.isBackfilling = false;
      this.lastBackfillTimestamp = Date.now();
      this.emitBackfillStatus("success", history);
      return true;
    } catch {
      // Retry once after 2s on transient network error
      try {
        await new Promise((res) => setTimeout(res, 2000));
        const retryHistory = await telemetryService.syncHistory(cId, gId, {
          range: r as any,
          limit: 200,
          force: true,
        });
        this.isBackfilling = false;
        this.lastBackfillTimestamp = Date.now();
        this.emitBackfillStatus("success", retryHistory);
        return true;
      } catch {
        this.isBackfilling = false;
        this.emitBackfillStatus("failed");
        return false;
      }
    }
  }

  private async refreshCurrentSnapshot(): Promise<void> {
    try {
      const snap = await esp32Client.getCurrentTelemetry();
      if (snap) {
        telemetryService.updateFromStreamSnapshot(snap);
        if ((snap as any)?.actuators && (snap.complexId || (snap as any).ghId)) {
          updateComplexRuntime(snap.complexId || "", {
            actuators: (snap as any).actuators,
          });
        }
      }
    } catch {
      // Non-fatal on transient network error
    }
  }

  subscribe(listener: TelemetryBatchListener): () => void {
    this.listeners.add(listener);
    if (!this.isConnected && !this.isConnecting) {
      this.connect();
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  getStatus(): TelemetryStreamStatus {
    return {
      isConnected: this.isConnected,
      isReconnecting: this.isReconnecting,
      isBackfilling: this.isBackfilling,
      backfillStatus: this.backfillStatus,
      lastBackfillTimestamp: this.lastBackfillTimestamp,
      reconnectCount: this.reconnectCount,
      streamMode: this.streamMode,
      cadenceSec: this.cadenceSec,
      latestBatch: this.latestBatch,
    };
  }
}

export const telemetryStreamManager = new TelemetryStreamManager();

/**
 * Hook for UI components to subscribe to the single WebSocket telemetry stream and backfill events.
 */
export function useTelemetryStream(
  onBatchReceived?: TelemetryBatchListener,
  onBackfillComplete?: (history: any) => void
) {
  const [status, setStatus] = useState<TelemetryStreamStatus>(() => telemetryStreamManager.getStatus());
  const callbackRef = useRef(onBatchReceived);
  callbackRef.current = onBatchReceived;
  const backfillCallbackRef = useRef(onBackfillComplete);
  backfillCallbackRef.current = onBackfillComplete;

  useEffect(() => {
    const unsubscribe = telemetryStreamManager.subscribe((batch) => {
      setStatus(telemetryStreamManager.getStatus());
      callbackRef.current?.(batch);
    });
    const unsubConn = telemetryStreamManager.subscribeConnection(() =>
      setStatus(telemetryStreamManager.getStatus())
    );
    const unsubBackfill = telemetryStreamManager.subscribeBackfill((bfStatus, history) => {
      setStatus(telemetryStreamManager.getStatus());
      if (bfStatus === "success" && history) {
        backfillCallbackRef.current?.(history);
      }
    });
    return () => {
      unsubscribe();
      unsubConn();
      unsubBackfill();
    };
  }, []);

  return status;
}
