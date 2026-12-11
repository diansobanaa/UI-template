import type {
  ClockResponse,
  ClockSyncRequest,
  CommandReceipt,
  CommandRequest,
  ConfigurationValidation,
  ContextResponse,
  CropCycleHistoryResponse,
  CurrentCropCycleResponse,
  ConfigurationPayload,
  ConfigurationDeploymentState,
  DeviceBindResponse,
  DeviceRetireResponse,
  InventoryResponse,
  HardwarePortConfig,
  HarvestCycleRequest,
  HealthResponse,
  ImportActiveCropCycleRequest,
  OperationRequest,
  PollinationRequest,
  Schedule,
  SchedulesResponse,
  CalibrationRates,
  CalibrationStatus,
  CalibrationApiRecord,
  MixingTestRequest,
  MixingTestStatus,
  StartCropCycleRequest,
  StatusResponse,
  TelemetrySnapshot,
  TelemetryHistoryResponse,
  EventResponse,
  UpdateCropCycleMetadataRequest,
  UpdatePlantingDateRequest,
  UpdatePollinationRequest,
  TopologyCapabilitiesResponse,
  CompiledScheduleDeploymentRequest,
  CompiledSchedulesResponse,
  ScheduleIntentItem,
  ScheduleIntentsResponse,
  ScheduleIntentMutationResponse,
  AlarmsResponse,
  AlarmSummary,
  AlarmItem,
  WellPumpDetails,
  WellPumpLogsData,
} from "./contracts";
import { apiDelete, apiGet, apiPatch, apiPost, apiPut, defaultConfig } from "./backend-client";
import { getActiveBootstrapIp } from "../bootstrap-address";

export const HEALTH_TIMEOUT_MS = 2500;

/** Direct REST port used when the UI reaches the ESP32 directly on the local WLAN/LAN. */
export class Esp32Client {
  constructor(private readonly config: HardwarePortConfig) { }

  private path(path: string): string {
    const isRemoteHost = typeof window !== "undefined" && window.location.hostname !== "localhost" && window.location.hostname !== "127.0.0.1";
    let baseUrl = isRemoteHost && typeof window !== "undefined" ? window.location.origin : this.config.esp32BaseUrl;
    if (!baseUrl && typeof window !== "undefined") {
      baseUrl = isRemoteHost ? window.location.origin : (getActiveBootstrapIp() || undefined);
    }
    if (this.config.directEsp32Enabled && baseUrl) {
      return `${baseUrl.replace(/\/$/, "")}${path}`;
    }
    const base = (this.config.pythonBaseUrl || "/api").replace(/\/$/, "");
    if (path.startsWith(base + "/") || path === base) {
      return path;
    }
    return `${base}${path.startsWith("/") ? path : `/${path}`}`;
  }

  private safeRandomUUID(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
    return `id-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
  }

  private buildRequestEnvelope(payload: unknown): { requestId: string; client: { type: string; version: string }; payload: unknown } {
    return {
      requestId: this.safeRandomUUID(),
      client: {
        type: "ReactUI",
        version: "1.0.0"
      },
      payload
    };
  }

  private async getEnveloped<T>(path: string, options?: { timeoutMs?: number; endpoint?: string; signal?: AbortSignal }): Promise<T> {
    const targetUrl = options?.endpoint
      ? `${options.endpoint.replace(/\/$/, "")}${path}`
      : this.path(path);
    const res = await apiGet<{ data: T }>(targetUrl, this.config, options);
    return res.data;
  }

  private async postEnveloped<T>(path: string, body: unknown, options?: { timeoutMs?: number; endpoint?: string; signal?: AbortSignal }): Promise<T> {
    const targetUrl = options?.endpoint
      ? `${options.endpoint.replace(/\/$/, "")}${path}`
      : this.path(path);
    const envelopedBody = this.buildRequestEnvelope(body);
    const res = await apiPost<{ data: T }>(targetUrl, envelopedBody, this.config, options);
    return res.data;
  }

  private async putEnveloped<T>(path: string, body: unknown): Promise<T> {
    const envelopedBody = this.buildRequestEnvelope(body);
    const res = await apiPut<{ data: T }>(this.path(path), envelopedBody, this.config);
    return res.data;
  }

  private async patchEnveloped<T>(path: string, body: unknown): Promise<T> {
    const envelopedBody = this.buildRequestEnvelope(body);
    const res = await apiPatch<{ data: T }>(this.path(path), envelopedBody, this.config);
    return res.data;
  }

  private async deleteEnveloped<T>(path: string): Promise<T> {
    const res = await apiDelete<{ data: T }>(this.path(path), this.config);
    return res.data;
  }

  /* -------------------------- Device & System -------------------------- */

  async getHealth(options?: { timeoutMs?: number; endpoint?: string; signal?: AbortSignal }): Promise<HealthResponse> {
    const timeoutMs = options?.timeoutMs ?? HEALTH_TIMEOUT_MS;
    return this.getEnveloped<HealthResponse>("/api/v1/health", { ...options, timeoutMs });
  }

  async bindDevice(deviceId: string, complexId: string): Promise<DeviceBindResponse> {
    return this.postEnveloped<DeviceBindResponse>("/api/v1/device/bind", { deviceId, complexId });
  }

  async retireDevice(complexId?: string, reason?: string): Promise<DeviceRetireResponse> {
    return this.postEnveloped<DeviceRetireResponse>("/api/v1/device/retire", { complexId, reason });
  }

  async getStatus(): Promise<StatusResponse> {
    return this.getEnveloped<StatusResponse>("/api/v1/status");
  }

  async getInventory(): Promise<InventoryResponse> {
    return this.getEnveloped<InventoryResponse>("/api/v1/inventory");
  }

  async getCapabilities(): Promise<import("./contracts").CapabilitiesResponse> {
    return this.getEnveloped<import("./contracts").CapabilitiesResponse>("/api/v1/capabilities");
  }

  async getContext(): Promise<ContextResponse> {
    return this.getEnveloped<ContextResponse>("/api/v1/context");
  }

  /* ---------------------- System Topology Pool ---------------------- */

  async getTopologyPool(): Promise<import("./contracts").SystemTopologyPool> {
    return this.getEnveloped<import("./contracts").SystemTopologyPool>("/api/v1/topology-pool");
  }

  async getTopologyPoolMeta(): Promise<import("./contracts").TopologyPoolMetaResponse> {
    return this.getEnveloped<import("./contracts").TopologyPoolMetaResponse>("/api/v1/topology-pool/meta");
  }

  async syncTopologyPool(pool: import("./contracts").SystemTopologyPool): Promise<{ status: string; pool: import("./contracts").SystemTopologyPool }> {
    return this.postEnveloped<{ status: string; pool: import("./contracts").SystemTopologyPool }>("/api/v1/topology-pool/sync", { pool });
  }

  async mutateTopologyPool(mutation: import("./contracts").TopologyMutationRequest): Promise<import("./contracts").TopologyMutationResponse> {
    const stableOpId = mutation.operationId || mutation.changeId || `op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const payload: import("./contracts").TopologyMutationRequest = {
      ...mutation,
      operationId: stableOpId,
      changeId: mutation.changeId || stableOpId,
    };
    return this.postEnveloped<import("./contracts").TopologyMutationResponse>("/api/v1/topology-pool/mutate", payload);
  }

  async applyTopologyMutation(mutation: import("./contracts").TopologyMutationRequest): Promise<import("./contracts").TopologyMutationResponse> {
    return this.mutateTopologyPool(mutation);
  }

  async getClock(): Promise<ClockResponse> {
    return this.getEnveloped<ClockResponse>("/api/v1/clock");
  }

  async syncClock(request: ClockSyncRequest): Promise<ClockResponse> {
    return this.postEnveloped<ClockResponse>("/api/v1/clock-sync", request);
  }

  /* -------------------------- Configuration -------------------------- */

  async getConfiguration(): Promise<ConfigurationPayload> {
    const response = await this.getEnveloped<{ payload: ConfigurationPayload }>("/api/v1/configuration");
    if (!response?.payload) throw new Error("ESP32 returned no active configuration payload.");
    return response.payload;
  }

  async getConfigurationDeployment(): Promise<ConfigurationDeploymentState> {
    return this.getEnveloped<ConfigurationDeploymentState>("/api/v1/configuration/deployment");
  }

  async validateConfiguration(configuration: ConfigurationPayload): Promise<ConfigurationValidation> {
    const response = await this.postEnveloped<{ valid: boolean; inventoryVersion: number; issues: Array<{ code?: string; message?: string; componentId?: string }> }>(
      "/api/v1/configuration/validate",
      { expectedVersion: configuration.version, configuration },
    );
    return {
      valid: response.valid,
      inventoryVersion: response.inventoryVersion ?? configuration.version,
      errors: (response.issues ?? []).map((issue) => ({
        code: issue.code ?? "VALIDATION_FAILED",
        message: issue.message ?? "Configuration validation failed.",
        componentId: issue.componentId,
      })),
      warnings: [],
    };
  }

  async deployConfiguration(version: number): Promise<ConfigurationPayload> {
    const response = await this.postEnveloped<{ payload: ConfigurationPayload }>("/api/v1/configuration/deploy", { expectedVersion: version });
    if (!response?.payload) throw new Error("ESP32 returned no deployed configuration payload.");
    return response.payload;
  }

  async saveConfiguration(configuration: ConfigurationPayload, deploymentId?: string, expectedVersion?: number): Promise<ConfigurationPayload> {
    let expVer = expectedVersion !== undefined ? expectedVersion : configuration.version;
    if (expVer === undefined || expVer === 0 || expVer > 1000000) {
      try {
        const dep = await this.getConfigurationDeployment();
        const depAny = dep as any;
        const ver = typeof depAny?.activeVersion === "number" ? depAny.activeVersion : dep?.configurationVersion;
        if (typeof ver === "number") {
          expVer = ver;
        }
      } catch {
        // fallback
      }
    }
    const depId = deploymentId ?? this.safeRandomUUID();
    const reqBody = {
      requestId: this.safeRandomUUID(),
      expectedVersion: expVer,
      deploymentId: depId,
      payload: configuration,
    };
    const response = await apiPut<{ data: { payload?: ConfigurationPayload; configuration?: ConfigurationPayload } & ConfigurationPayload }>(
      this.path("/api/v1/configuration"),
      reqBody,
      this.config,
      { timeoutMs: 90000 }
    );
    const candidate = response?.data?.payload ?? response?.data?.configuration ?? response?.data;
    if (!candidate) throw new Error("ESP32 returned no activated configuration payload.");
    return candidate;
  }

  async rollbackConfiguration(version?: number): Promise<ConfigurationPayload> {
    const response = await this.postEnveloped<{ payload: ConfigurationPayload }>(
      "/api/v1/configuration/rollback",
      version !== undefined ? { targetVersion: version } : {},
    );
    if (!response?.payload) throw new Error("ESP32 returned no rollback payload.");
    return response.payload;
  }

  /* -------------------------- Telemetry & Events -------------------------- */

  async getTelemetry(greenhouseId?: string): Promise<TelemetrySnapshot> {
    const query = greenhouseId ? `?ghId=${encodeURIComponent(greenhouseId)}` : "";
    const snap = await this.getEnveloped<TelemetrySnapshot>(`/api/v1/telemetry/current${query}`);
    if (snap && snap.values) {
      if (snap.samples) {
        const waterSample = snap.samples.find((s) => {
          const cId = String(s.componentId || "").toLowerCase();
          return (cId.includes("ds18b20") || cId.includes("water") || cId.includes("temp_ds")) && typeof s.value === "number";
        });
        if (waterSample && typeof waterSample.value === "number") {
          snap.values.temperatureWaterC = waterSample.value;
          snap.values.waterTemperatureC = waterSample.value;
        }
      }
      if (typeof snap.values.temperatureC === "number" && snap.values.temperatureAirC === undefined && snap.values.temperatureC !== snap.values.temperatureWaterC) {
        snap.values.temperatureAirC = snap.values.temperatureC;
      }
    }
    return snap;
  }

  async getCurrentTelemetry(greenhouseId?: string): Promise<TelemetrySnapshot> {
    return this.getTelemetry(greenhouseId);
  }

  async getTelemetryHistory(
    greenhouseId?: string,
    afterSequence?: number,
    limit = 50,
    options?: { range?: "24H" | "7D" | "30D"; date?: string }
  ): Promise<TelemetryHistoryResponse> {
    const params = new URLSearchParams();
    if (greenhouseId) params.set("ghId", greenhouseId);
    if (afterSequence !== undefined) params.set("afterSequence", String(afterSequence));
    params.set("limit", String(limit));
    if (options?.range) params.set("range", options.range);
    if (options?.date) params.set("date", options.date);
    const res = await this.getEnveloped<any>(`/api/v1/telemetry/history?${params.toString()}`);
    if (res) {
      if (Array.isArray(res.items) && !Array.isArray(res.samples)) {
        res.samples = res.items.flatMap((item: any) => item.samples || []);
      }
    }
    return res as TelemetryHistoryResponse;
  }

  createTelemetryWebSocket(
    onBatch: (batch: import("./contracts").TelemetryStreamBatch) => void,
    onError?: (err: Event) => void,
    onClose?: (event: CloseEvent) => void
  ): WebSocket {
    const wsProtocol = typeof window !== "undefined" && window.location.protocol === "https:" ? "wss:" : "ws:";
    const isRemoteHost = typeof window !== "undefined" && window.location.hostname !== "localhost" && window.location.hostname !== "127.0.0.1";
    const resolvedBase = this.config.esp32BaseUrl || (typeof window !== "undefined" ? getActiveBootstrapIp() || undefined : undefined);
    const hostOrUrl = (isRemoteHost && typeof window !== "undefined")
      ? window.location.host
      : (resolvedBase || (typeof window !== "undefined" ? window.location.host : "localhost"));
    const cleanBase = hostOrUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
    const url = `${wsProtocol}//${cleanBase}/api/v1/telemetry/stream`;
    const ws = new WebSocket(url);
    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data && data.type === "telemetry_batch") {
          onBatch(data);
        }
      } catch (e) {
        console.error("Failed to parse telemetry stream frame:", e);
      }
    };
    ws.onopen = () => {
      try {
        ws.send(JSON.stringify({ type: "subscribe" }));
      } catch { }
    };
    if (onError) ws.onerror = onError;
    if (onClose) ws.onclose = onClose;
    return ws;
  }

  async getLogs(cursor?: string, greenhouseId?: string, limit = 50): Promise<EventResponse> {
    const params = new URLSearchParams();
    if (cursor) params.set("cursor", cursor);
    if (greenhouseId) params.set("ghId", greenhouseId);
    params.set("limit", String(limit));
    return this.getEnveloped<EventResponse>(`/api/v1/events?${params.toString()}`);
  }

  async getEvents(afterSequence?: number, limit = 50): Promise<EventResponse> {
    const params = new URLSearchParams();
    if (afterSequence !== undefined) params.set("afterSequence", String(afterSequence));
    params.set("limit", String(limit));
    return this.getEnveloped<EventResponse>(`/api/v1/events?${params.toString()}`);
  }

  /* -------------------------- Commands & Safety -------------------------- */

  async emergencyStop(reason?: string, commandId?: string): Promise<CommandReceipt> {
    const stableCommandId = commandId || `estop-${Date.now()}`;
    return this.postEnveloped<CommandReceipt>("/api/v1/commands/emergency-stop", { commandId: stableCommandId, reason });
  }

  async getCommand(commandId: string): Promise<CommandReceipt> {
    return this.getEnveloped<CommandReceipt>(`/api/v1/commands/${encodeURIComponent(commandId)}`);
  }

  async postCommand(
    commandId: string,
    type: string,
    options?: {
      durationSeconds?: number,
      maxRuntimeSec?: number,
      componentId?: string,
      resourceId?: string,
      targetComplexId?: string,
      targetGhId?: string,
      configurationVersion?: number,
      source?: string,
      parameters?: Record<string, unknown>,
      rawWaterVolumeMl?: number
    }
  ): Promise<CommandReceipt> {
    const payload: CommandRequest = { commandId, type };
    if (options?.durationSeconds !== undefined) payload.durationSeconds = options.durationSeconds;
    if (options?.maxRuntimeSec !== undefined) payload.maxRuntimeSec = options.maxRuntimeSec;
    if (options?.componentId !== undefined) payload.componentId = options.componentId;
    if (options?.resourceId !== undefined) payload.resourceId = options.resourceId;
    if (options?.targetComplexId !== undefined) payload.targetComplexId = options.targetComplexId;
    if (options?.targetGhId !== undefined) payload.targetGhId = options.targetGhId;
    if (options?.configurationVersion !== undefined) payload.configurationVersion = options.configurationVersion;
    if (options?.source !== undefined) payload.source = options.source;
    if (options?.rawWaterVolumeMl !== undefined) payload.rawWaterVolumeMl = options.rawWaterVolumeMl;
    if (options?.parameters !== undefined) payload.parameters = options.parameters;
    return this.postEnveloped<CommandReceipt>("/api/v1/commands", payload);
  }

  async acknowledgeCommand(commandId: string): Promise<CommandReceipt> {
    return this.getCommand(commandId);
  }

  async cancelCommand(commandId: string): Promise<void> {
    return this.deleteEnveloped(`/api/v1/commands/${encodeURIComponent(commandId)}`);
  }

  /**
   * Unified helper to run any actuator/dosing pump with duration.
   */
  async runPump(
    componentId: string,
    durationSeconds: number,
    options?: {
      maxRuntimeSec?: number;
      resourceId?: string;
      targetComplexId?: string;
      targetGhId?: string;
      configurationVersion?: number;
      source?: string;
      parameters?: Record<string, unknown>;
      rawWaterVolumeMl?: number;
    }
  ): Promise<CommandReceipt> {
    const cmdId = `pump-${componentId}-${Date.now()}`;
    return this.postCommand(cmdId, "DOSING_RUN_START", {
      componentId,
      durationSeconds,
      ...options,
    });
  }

  /**
   * Unified helper to stop any actuator/dosing pump.
   */
  async stopPump(componentId: string): Promise<CommandReceipt> {
    const cmdId = `pump-stop-${componentId}-${Date.now()}`;
    return this.postCommand(cmdId, "DOSING_RUN_STOP", {
      componentId,
    });
  }

  /**
   * Helper to set Greenhouse Lighting ON or OFF.
   * Lighting can ONLY be turned ON manually (scheduled ON is strictly forbidden).
   * Note: ESP32 safety limit caps lighting to 3600s. Exceeding 3600s returns MAX_RUNTIME_EXCEEDED.
   */
  async setLighting(
    on: boolean,
    options?: {
      targetGhId?: string;
      targetComplexId?: string;
      configurationVersion?: number;
      durationSeconds?: number;
    }
  ): Promise<CommandReceipt> {
    const cmdId = `light-${on ? "on" : "off"}-${Date.now()}`;
    const durationSeconds = options?.durationSeconds ?? (on ? 3600 : 0);
    return this.postCommand(cmdId, on ? "LIGHT_ON" : "LIGHT_OFF", {
      componentId: "gh_lighting",
      source: "MANUAL",
      durationSeconds,
      ...options,
    });
  }

  /**
   * Helper to control Blower Fan ON or OFF.
   */
  async setBlower(
    on: boolean,
    options?: {
      durationSeconds?: number;
      targetGhId?: string;
      targetComplexId?: string;
      configurationVersion?: number;
    }
  ): Promise<CommandReceipt> {
    const cmdId = `blower-${on ? "on" : "off"}-${Date.now()}`;
    const durationSeconds = options?.durationSeconds ?? (on ? 1800 : 0);
    return this.postCommand(cmdId, on ? "FAN_ON" : "FAN_STOP", {
      componentId: "fan_blower",
      source: "MANUAL",
      durationSeconds,
      ...options,
    });
  }

  /**
   * Unified helper to manually retry a sensor under sensor_retry_max10 protocol.
   */
  async retrySensor(sensorId: string): Promise<{ sensorId: string; status: string; retryState: string; retryCount: number; maxRetries: number; message?: string }> {
    try {
      return await this.postEnveloped<{ sensorId: string; status: string; retryState: string; retryCount: number; maxRetries: number; message?: string }>(
        `/api/v1/sensors/${encodeURIComponent(sensorId)}/retry`,
        {}
      );
    } catch (err: any) {
      if (err?.code === "SENSOR_OUT_OF_SCOPE" || err?.code === "RETRY_IN_PROGRESS") {
        throw err;
      }
      const cmdId = `retry-${sensorId}-${Date.now()}`;
      await this.postCommand(cmdId, "SENSOR_RETRY", { componentId: sensorId });
      return { sensorId, status: "ACCEPTED", retryState: "RETRYING", retryCount: 0, maxRetries: 10 };
    }
  }

  /* -------------------------- Canonical Crop Cycle (OpenAPI) -------------------------- */

  async getCurrentCropCycle(ghId: string): Promise<CurrentCropCycleResponse> {
    return this.getEnveloped<CurrentCropCycleResponse>(`/api/v1/greenhouses/${encodeURIComponent(ghId)}/crop-cycle`);
  }

  async listCropCycles(ghId: string, limit = 50, cursor?: string): Promise<CropCycleHistoryResponse> {
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set("cursor", cursor);
    return this.getEnveloped<CropCycleHistoryResponse>(`/api/v1/greenhouses/${encodeURIComponent(ghId)}/crop-cycles?${query.toString()}`);
  }

  async startCropCycle(ghId: string, payload: StartCropCycleRequest): Promise<CurrentCropCycleResponse> {
    return this.postEnveloped<CurrentCropCycleResponse>(`/api/v1/greenhouses/${encodeURIComponent(ghId)}/crop-cycles`, payload);
  }

  async importActiveCropCycle(ghId: string, payload: ImportActiveCropCycleRequest): Promise<CurrentCropCycleResponse> {
    return this.postEnveloped<CurrentCropCycleResponse>(`/api/v1/greenhouses/${encodeURIComponent(ghId)}/crop-cycles/import-active`, payload);
  }

  async recordPollination(ghId: string, cycleId: string, payload: PollinationRequest): Promise<CurrentCropCycleResponse> {
    return this.postEnveloped<CurrentCropCycleResponse>(`/api/v1/greenhouses/${encodeURIComponent(ghId)}/crop-cycles/${encodeURIComponent(cycleId)}/pollination`, payload);
  }

  async updatePollination(ghId: string, cycleId: string, payload: UpdatePollinationRequest): Promise<CurrentCropCycleResponse> {
    return this.patchEnveloped<CurrentCropCycleResponse>(`/api/v1/greenhouses/${encodeURIComponent(ghId)}/crop-cycles/${encodeURIComponent(cycleId)}/pollination`, payload);
  }

  async deletePollination(ghId: string, cycleId: string, requestId?: string): Promise<CurrentCropCycleResponse> {
    const query = requestId ? `?requestId=${encodeURIComponent(requestId)}` : "";
    return this.deleteEnveloped<CurrentCropCycleResponse>(`/api/v1/greenhouses/${encodeURIComponent(ghId)}/crop-cycles/${encodeURIComponent(cycleId)}/pollination${query}`);
  }

  async updatePlantingDate(ghId: string, cycleId: string, payload: UpdatePlantingDateRequest): Promise<CurrentCropCycleResponse> {
    return this.patchEnveloped<CurrentCropCycleResponse>(`/api/v1/greenhouses/${encodeURIComponent(ghId)}/crop-cycles/${encodeURIComponent(cycleId)}/planting-date`, payload);
  }

  async updateCropCycleMetadata(ghId: string, cycleId: string, payload: UpdateCropCycleMetadataRequest): Promise<CurrentCropCycleResponse> {
    return this.patchEnveloped<CurrentCropCycleResponse>(`/api/v1/greenhouses/${encodeURIComponent(ghId)}/crop-cycles/${encodeURIComponent(cycleId)}`, payload);
  }

  async cancelCropCycle(ghId: string, cycleId: string, payload: OperationRequest = {}): Promise<CurrentCropCycleResponse> {
    return this.postEnveloped<CurrentCropCycleResponse>(`/api/v1/greenhouses/${encodeURIComponent(ghId)}/crop-cycles/${encodeURIComponent(cycleId)}/cancel`, payload);
  }

  async harvestCropCycle(ghId: string, cycleId: string, payload: HarvestCycleRequest = {}): Promise<CurrentCropCycleResponse> {
    return this.postEnveloped<CurrentCropCycleResponse>(`/api/v1/greenhouses/${encodeURIComponent(ghId)}/crop-cycles/${encodeURIComponent(cycleId)}/harvest`, payload);
  }

  /* -------------------------- Calibration -------------------------- */

  async startCalibration(componentId: string, type: string, durationSec: number): Promise<any> {
    return this.postEnveloped<any>("/api/v1/calibration", { componentId, type, duration_sec: durationSec });
  }

  async stopCalibration(): Promise<any> {
    return this.deleteEnveloped<any>("/api/v1/calibration");
  }

  async getCalibrationStatus(options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<CalibrationStatus> {
    return this.getEnveloped<CalibrationStatus>("/api/v1/calibration/status", options);
  }

  async getCalibrationRates(): Promise<CalibrationRates> {
    return this.getEnveloped<CalibrationRates>("/api/v1/calibration/rate");
  }

  async listCalibrations(): Promise<{ calibrations: CalibrationApiRecord[] }> {
    return this.getEnveloped<{ calibrations: CalibrationApiRecord[] }>("/api/v1/calibration");
  }

  async saveCalibrationRate(componentId: string, rateMlPerSec: number, version?: number, calibrationId?: string, operator = "technician"): Promise<any> {
    return this.postEnveloped<any>("/api/v1/calibration/rate", {
      componentId,
      rateMlPerSec,
      rateValue: rateMlPerSec,
      ...(version ? { version } : {}),
      ...(calibrationId ? { calibrationId } : {}),
      operator,
    });
  }

  async saveFlowPulses(rawPulsesPerL: number, fertPulsesPerL?: number, state: "CALIBRATED" | "VERIFIED" = "CALIBRATED", version?: number): Promise<any> {
    return this.postEnveloped<any>("/api/v1/calibration/rate", {
      componentId: "sensor_flow_raw",
      pulsesPerLiter: rawPulsesPerL,
      flowRawPulsesPerL: rawPulsesPerL,
      flowFertPulsesPerL: fertPulsesPerL ?? 288.0,
      state,
      ...(version ? { version } : {}),
    });
  }

  async saveNutrientPpmCalibration(payload: {
    rawWaterPpm: number;
    ppmYieldFactor: number;
    sampleWaterL?: number;
    sampleDosingMl?: number;
    sampleMeasuredPpm?: number;
    waterTempC?: number;
    ppmScale?: 500 | 700;
    operator?: string;
  }): Promise<{ status: string; componentId: string; nutrientPpm: import("../types").NutrientPpmCalibration }> {
    return this.postEnveloped<any>("/api/v1/calibration/rate", {
      componentId: "nutrient_ppm",
      calibrationType: "NUTRIENT_PPM",
      ...payload,
    });
  }

  async startMixingTest(request: MixingTestRequest): Promise<MixingTestStatus> {
    return this.postEnveloped<MixingTestStatus>("/api/v1/calibration/test-mixing", request);
  }

  async getMixingTestStatus(): Promise<MixingTestStatus> {
    return this.getEnveloped<MixingTestStatus>("/api/v1/calibration/test-mixing");
  }

  async stopMixingTest(): Promise<MixingTestStatus> {
    return this.postEnveloped<MixingTestStatus>("/api/v1/calibration/test-mixing/stop", {});
  }

  async resumeMixingTest(): Promise<MixingTestStatus> {
    return this.postEnveloped<MixingTestStatus>("/api/v1/calibration/test-mixing/resume", {});
  }

  async discardMixingTest(): Promise<MixingTestStatus> {
    return this.postEnveloped<MixingTestStatus>("/api/v1/calibration/test-mixing/discard", {});
  }

  async getTopologyCapabilities(): Promise<TopologyCapabilitiesResponse> {
    return this.getEnveloped<TopologyCapabilitiesResponse>("/api/v1/topology-capabilities");
  }

  async getCompiledSchedules(): Promise<CompiledSchedulesResponse> {
    return this.getEnveloped<CompiledSchedulesResponse>("/api/v1/schedules/compiled");
  }

  async deployCompiledSchedules(request: CompiledScheduleDeploymentRequest): Promise<{ status: string; configurationVersion: number }> {
    return this.postEnveloped<{ status: string; configurationVersion: number }>("/api/v1/schedules/compiled", request);
  }

  async clearCompiledSchedules(): Promise<{ status: string }> {
    return this.deleteEnveloped<{ status: string }>("/api/v1/schedules/compiled");
  }

  async triggerDailySchedules(): Promise<{ status: string; dailyTriggerExecuted: boolean }> {
    return this.postEnveloped<{ status: string; dailyTriggerExecuted: boolean }>("/api/v1/schedules/trigger-today", {});
  }

  /* -------------------------- Authoritative Schedule Intents (NVS) -------------------------- */

  async getScheduleIntents(): Promise<ScheduleIntentsResponse> {
    return this.getEnveloped<ScheduleIntentsResponse>(`/api/v1/schedule-intents?_t=${Date.now()}`);
  }

  async saveScheduleIntent(intent: ScheduleIntentItem): Promise<ScheduleIntentMutationResponse> {
    return this.postEnveloped<ScheduleIntentMutationResponse>("/api/v1/schedule-intents", intent);
  }

  async deleteScheduleIntent(id: string, linkedId?: string): Promise<ScheduleIntentMutationResponse> {
    const query = linkedId ? `?linkedId=${encodeURIComponent(linkedId)}` : "";
    return this.deleteEnveloped<ScheduleIntentMutationResponse>(`/api/v1/schedule-intents/${encodeURIComponent(id)}${query}`);
  }

  /* -------------------------- Schedules (NVS) -------------------------- */

  async getSchedules(): Promise<SchedulesResponse> {
    return this.getEnveloped<SchedulesResponse>("/api/v1/schedules");
  }

  async saveSchedule(schedule: Schedule): Promise<any> {
    return this.postEnveloped<any>("/api/v1/schedules", schedule);
  }

  async deleteSchedule(id: string): Promise<any> {
    return this.deleteEnveloped<any>(`/api/v1/schedules/${encodeURIComponent(id)}`);
  }

  /* -------------------------- Fertigation Runtime -------------------------- */

  /**
   * LAYER-B: Get authoritative fertigation status from ESP32.
   * Returns: state, phase, runId, complexId, ghId, recipeId, targetWaterMl,
   *          actualWaterMl, deliveryMode, deliveryTargetMl, actualDeliveredMl,
   *          actualFlowLpm, targetFlowLpm, mixing.status, delivery.status,
   *          queuedBatches[], todaySchedule[], activeDeliveries[], dailyStats (ITEM-4)
   */
  async getFertigationStatus(options?: { timeoutMs?: number; endpoint?: string; signal?: AbortSignal }): Promise<any> {
    return this.getEnveloped<any>("/api/v1/fertigation/status", options);
  }

  /**
   * LAYER-B: Get fertigation queue (OpenAPI:1226).
   */
  async getFertigationQueue(): Promise<any> {
    return this.getEnveloped<any>("/api/v1/fertigation/queue");
  }

  async startFertigation(payload: Record<string, unknown>): Promise<any> {
    return this.postEnveloped<any>("/api/v1/fertigation/start", payload);
  }

  async stopFertigation(payload?: { ghId?: string; batchId?: string; occurrenceId?: string }): Promise<any> {
    return this.postEnveloped<any>("/api/v1/fertigation/stop", payload || {});
  }

  async pauseFertigation(): Promise<any> {
    return this.postEnveloped<any>("/api/v1/fertigation/pause", {});
  }

  async resumeFertigation(): Promise<any> {
    return this.postEnveloped<any>("/api/v1/fertigation/resume", {});
  }

  async discardFertigation(payload?: { ghId?: string; batchId?: string; occurrenceId?: string; reason?: string }): Promise<any> {
    return this.postEnveloped<any>("/api/v1/fertigation/discard", payload || {});
  }

  async primingTest(durationMs: number = 5000): Promise<any> {
    return this.postEnveloped<any>("/api/v1/fertigation/priming-test", { durationMs });
  }

  /**
   * LAYER-B: Trigger distribution for a batch that has reached MIX_READY.
   * Maps to firmware: fertigation_mgr_trigger_distribution(gh_id, occurrence_id)
   */
  /**
   * P2.3-final: keputusan operator Lanjutkan/Lewati untuk missed occurrence.
   * Maps to firmware: scheduler_decide_occurrence()
   */
  async decideOccurrence(occurrenceId: string, decision: "continue" | "skip"): Promise<any> {
    return this.postEnveloped<any>("/api/v1/schedule-occurrences/decision", {
      occurrenceId,
      decision,
    });
  }

  async triggerDistribution(ghId: string, occurrenceId?: string): Promise<any> {
    const payload = {
      ghId,
      targetGhId: ghId,
      ...(occurrenceId ? { occurrenceId } : {}),
      source: "WEB_UI",
    };
    try {
      return await this.postEnveloped<any>("/api/v1/fertigation/deliver", payload);
    } catch {
      const commandId = `fert-deliver-${ghId}-${occurrenceId || Date.now()}`;
      return await this.postEnveloped<any>("/api/v1/commands", {
        commandId,
        type: "FERTIGATION_DELIVER",
        ...payload,
      });
    }
  }

  async triggerDistributionBypass(ghId: string, durationSec: number = 300): Promise<any> {
    const payload = {
      ghId,
      targetGhId: ghId,
      durationSec,
      bypass: true,
      bypassChecks: true,
      source: "WEB_UI_BYPASS",
    };
    try {
      return await this.postEnveloped<any>("/api/v1/fertigation/deliver-bypass", payload);
    } catch {
      return await this.postEnveloped<any>("/api/v1/fertigation/deliver", payload);
    }
  }

  /* -------------------------- Recipes (MicroSD) -------------------------- */

  async getRecipes(): Promise<{ total: number; recipes: any[]; storageStatus?: string }> {
    return this.getEnveloped<{ total: number; recipes: any[]; storageStatus?: string }>("/api/v1/recipes");
  }

  async getRecipe(recipeId: string): Promise<any> {
    return this.getEnveloped<any>(`/api/v1/recipes/${encodeURIComponent(recipeId)}`);
  }

  async saveRecipe(recipe: Record<string, unknown>): Promise<any> {
    return this.postEnveloped<any>("/api/v1/recipes", recipe);
  }

  async updateRecipe(recipeId: string, recipe: Record<string, unknown>): Promise<any> {
    return this.putEnveloped<any>(`/api/v1/recipes/${encodeURIComponent(recipeId)}`, recipe);
  }

  async deleteRecipe(recipeId: string): Promise<{ deleted: boolean; recipeId: string }> {
    return this.deleteEnveloped<{ deleted: boolean; recipeId: string }>(`/api/v1/recipes/${encodeURIComponent(recipeId)}`);
  }

  /* ----------------------- Storage (MicroSD) ----------------------- */

  async getStorageStatus(): Promise<{
    detected: boolean;
    mounted: boolean;
    formatInProgress: boolean;
    capacityMb: number;
    capacityGb: number;
    cardName: string | null;
    status: "NOT_DETECTED" | "DETECTED_NOT_MOUNTED" | "READY" | "FORMATTING";
  }> {
    return this.getEnveloped("/api/v1/storage/status");
  }

  async formatMicroSdCard(): Promise<{ status: string; message: string }> {
    return this.postEnveloped("/api/v1/storage/format", { confirm: true });
  }

  /** @deprecated Use formatMicroSdCard */
  async formatSdCard(): Promise<{ status: string; message: string }> {
    return this.formatMicroSdCard();
  }

  async getFormatResult(): Promise<{
    formatInProgress: boolean;
    result: "SUCCESS" | "FAILED" | null;
    status: string;
    mounted?: boolean;
    capacityMb?: number;
    errorCode?: string;
  }> {
    return this.getEnveloped("/api/v1/storage/format/result");
  }

  /* ----------------------- Physical & Safety Alarms (GPIO 18) ----------------------- */

  async getAlarms(options?: { timeoutMs?: number; endpoint?: string }): Promise<AlarmsResponse> {
    return this.getEnveloped<AlarmsResponse>("/api/v1/alarms", options);
  }

  async acknowledgeAlarm(alarmId?: string, options?: { timeoutMs?: number; endpoint?: string }): Promise<{ acknowledged: boolean }> {
    return this.postEnveloped<{ acknowledged: boolean }>(
      "/api/v1/alarms/acknowledge",
      alarmId ? { alarmId } : {},
      options,
    );
  }

  async resolveAlarm(
    alarmId?: string,
    code?: string,
    options?: { timeoutMs?: number; endpoint?: string }
  ): Promise<AlarmsResponse> {
    return this.postEnveloped<AlarmsResponse>(
      "/api/v1/alarms/resolve",
      {
        ...(alarmId ? { alarmId } : {}),
        ...(code ? { code } : {}),
      },
      options
    );
  }

  async silenceAlarm(silence = true, options?: { timeoutMs?: number; endpoint?: string }): Promise<{ silenced: boolean }> {
    return this.postEnveloped<{ silenced: boolean }>("/api/v1/alarms/silence", { silence }, options);
  }

  async testBuzzer(durationMs = 800, options?: { timeoutMs?: number; endpoint?: string }): Promise<{ testActive: boolean; durationMs: number }> {
    return this.postEnveloped<{ testActive: boolean; durationMs: number }>("/api/v1/alarms/test", { durationMs }, options);
  }

  /* ----------------------- Well Pump Manager ----------------------- */

  async getWellPump(): Promise<WellPumpDetails> {
    try {
      return await this.getEnveloped<WellPumpDetails>("/api/v1/well-pump");
    } catch {
      const st = await this.getEnveloped<Record<string, any>>("/api/v1/status");
      const rawDetails = st?.wellPumpDetails as WellPumpDetails | undefined;
      if (rawDetails) return rawDetails;
      const isPumpOn = Boolean(st?.actuators?.wellPump);
      return {
        on: isPumpOn,
        state: isPumpOn ? "RUNNING" : "STOPPED",
        manualActive: isPumpOn,
        maxRuntimeSec: 900,
        elapsedSec: 0,
        remainingSec: isPumpOn ? 900 : 0,
        stopReason: "NONE",
        source: isPumpOn ? "WEB_UI" : "NONE",
      };
    }
  }

  async getWellPumpLogs(cursor = 0, limit = 30): Promise<WellPumpLogsData> {
    const clampedLimit = Math.max(1, Math.min(30, limit));
    try {
      return await this.getEnveloped<WellPumpLogsData>(`/api/v1/well-pump/logs?cursor=${cursor}&limit=${clampedLimit}`);
    } catch {
      return {
        items: [],
        total: 0,
        hasMore: false,
        nextCursor: null,
      };
    }
  }

  async setWellPump(on: boolean, durationSeconds = 900, options?: { targetComplexId?: string }): Promise<WellPumpDetails> {
    try {
      return await this.postEnveloped<WellPumpDetails>("/api/v1/well-pump", {
        on,
        durationSeconds: on ? durationSeconds : 0,
      });
    } catch {
      const cmdId = `wp-${on ? "start" : "stop"}-${Date.now()}`;
      await this.postCommand(cmdId, on ? "WELL_PUMP_START" : "WELL_PUMP_STOP", {
        componentId: "pump_well",
        durationSeconds: on ? durationSeconds : 0,
        source: "MANUAL",
        targetComplexId: options?.targetComplexId || "complex-01",
      });
      return await this.getWellPump();
    }
  }

  async startWellPumpManual(): Promise<CommandReceipt> {
    const cmdId = `wp-start-${Date.now()}`;
    return this.postCommand(cmdId, "WELL_PUMP_START", {
      componentId: "pump_well",
      durationSeconds: 1800,
      maxRuntimeSec: 1800,
      source: "MANUAL",
    });
  }

  async stopWellPumpManual(): Promise<CommandReceipt> {
    const cmdId = `wp-stop-${Date.now()}`;
    return this.postCommand(cmdId, "WELL_PUMP_STOP", {
      componentId: "pump_well",
      durationSeconds: 0,
      source: "MANUAL",
    });
  }
}

export const esp32Client = new Esp32Client(defaultConfig);
