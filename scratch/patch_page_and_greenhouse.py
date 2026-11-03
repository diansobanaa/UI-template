import sys

def patch_file(filepath, replacements):
    with open(filepath, 'r', encoding='utf-8') as f:
        content = f.read()

    # Normalize CRLF / LF for matching
    is_crlf = '\r\n' in content
    normalized_content = content.replace('\r\n', '\n')

    for old, new in replacements:
        norm_old = old.replace('\r\n', '\n')
        norm_new = new.replace('\r\n', '\n')
        if norm_old in normalized_content:
            normalized_content = normalized_content.replace(norm_old, norm_new)
            print(f"[{filepath}] Successfully replaced pattern.")
        else:
            print(f"[{filepath}] WARNING: Pattern not found:\n{norm_old[:100]}...")

    if is_crlf:
        final_content = normalized_content.replace('\n', '\r\n')
    else:
        final_content = normalized_content

    with open(filepath, 'w', encoding='utf-8') as f:
        f.write(final_content)
    print(f"[{filepath}] Written.")

# Replacements for src/app/page.tsx
page_replacements = [
    (
        'import { useTelemetryStream } from "@/lib/api/telemetry-stream";',
        'import { useTelemetryStream, telemetryStreamManager } from "@/lib/api/telemetry-stream";'
    ),
    (
'''interface EnvironmentalMatrixGridProps {
  metrics: (EnvironmentMetric & { ranges: Record<RangeId, SeriesPoint[]>; source?: string; stale?: boolean })[];
  range: RangeId;
  telemetrySnapshot?: TelemetrySnapshot | null;
  selectedDate: string;
  complexId: string;
  ghId: string;
  telemetryRetries?: any;
  onInteractionChange?: (active: boolean) => void;
}''',
'''interface EnvironmentalMatrixGridProps {
  metrics: (EnvironmentMetric & { ranges: Record<RangeId, SeriesPoint[]>; source?: string; stale?: boolean })[];
  range: RangeId;
  telemetrySnapshot?: TelemetrySnapshot | null;
  selectedDate: string;
  complexId: string;
  ghId: string;
  telemetryRetries?: any;
  onInteractionChange?: (active: boolean) => void;
  isBackfilling?: boolean;
}'''
    ),
    (
'''export function EnvironmentalMatrixGrid({
  metrics,
  range,
  telemetrySnapshot,
  selectedDate,
  complexId,
  ghId,
  telemetryRetries,
  onInteractionChange,
}: EnvironmentalMatrixGridProps) {''',
'''export function EnvironmentalMatrixGrid({
  metrics,
  range,
  telemetrySnapshot,
  selectedDate,
  complexId,
  ghId,
  telemetryRetries,
  onInteractionChange,
  isBackfilling,
}: EnvironmentalMatrixGridProps) {'''
    ),
    (
'''              {/* Synchronized Environmental Area Chart */}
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
                />
              </div>''',
'''              {/* Synchronized Environmental Area Chart */}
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
              </div>'''
    ),
    (
'''  // Realtime WebSocket stream subscription — updates latest telemetry in memory
  useTelemetryStream(() => {
    if (!complex?.id || !gh?.id) return;
    const current = telemetryService.getCachedCurrent(complex.id, gh.id);
    if (current) {
      setTelemetrySnapshot(current);
    }
  });''',
'''  // Active context registration for automatic historical backfill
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
  );'''
    ),
    (
'''  const ghRealtimeState = greenhouseRealtimeState(gh);''',
'''  const baseRealtimeState = greenhouseRealtimeState(gh);
  const ghRealtimeState = streamStatus.isBackfilling
    ? "backfilling"
    : streamStatus.isReconnecting
    ? "reconnecting"
    : baseRealtimeState;'''
    ),
    (
'''                    <EnvironmentalMatrixGrid
                      metrics={metrics as any}
                      range={range}
                      telemetrySnapshot={telemetrySnapshot}
                      selectedDate={selectedDate}
                      complexId={complex.id}
                      ghId={gh.id}
                      telemetryRetries={(telemetrySnapshot as any)?.values}
                      onInteractionChange={(activeInter) => {
                        if (activeInter) setMetricCarouselLocked(true);
                      }}
                    />''',
'''                    <EnvironmentalMatrixGrid
                      metrics={metrics as any}
                      range={range}
                      telemetrySnapshot={telemetrySnapshot}
                      selectedDate={selectedDate}
                      complexId={complex.id}
                      ghId={gh.id}
                      telemetryRetries={(telemetrySnapshot as any)?.values}
                      onInteractionChange={(activeInter) => {
                        if (activeInter) setMetricCarouselLocked(true);
                      }}
                      isBackfilling={streamStatus.isBackfilling}
                    />'''
    ),
    (
'''                          <AreaChart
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
                          />''',
'''                          <AreaChart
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
                          />'''
    )
]

patch_file('src/app/page.tsx', page_replacements)

# Replacements for src/app/greenhouse/[ghId]/page.tsx
gh_replacements = [
    (
        'import { useTelemetryStream } from "@/lib/api/telemetry-stream";',
        'import { useTelemetryStream, telemetryStreamManager } from "@/lib/api/telemetry-stream";'
    ),
    (
'''interface EnvironmentalMatrixGridProps {
  metrics: (EnvironmentMetric & { ranges: Record<RangeId, SeriesPoint[]>; source?: string; stale?: boolean })[];
  range: RangeId;
  telemetrySnapshot?: TelemetrySnapshot | null;
  selectedDate: string;
  complexId: string;
  ghId: string;
  telemetryRetries?: any;
  onInteractionChange?: (active: boolean) => void;
}''',
'''interface EnvironmentalMatrixGridProps {
  metrics: (EnvironmentMetric & { ranges: Record<RangeId, SeriesPoint[]>; source?: string; stale?: boolean })[];
  range: RangeId;
  telemetrySnapshot?: TelemetrySnapshot | null;
  selectedDate: string;
  complexId: string;
  ghId: string;
  telemetryRetries?: any;
  onInteractionChange?: (active: boolean) => void;
  isBackfilling?: boolean;
}'''
    ),
    (
'''export function EnvironmentalMatrixGrid({
  metrics,
  range,
  telemetrySnapshot,
  selectedDate,
  complexId,
  ghId,
  telemetryRetries,
  onInteractionChange,
}: EnvironmentalMatrixGridProps) {''',
'''export function EnvironmentalMatrixGrid({
  metrics,
  range,
  telemetrySnapshot,
  selectedDate,
  complexId,
  ghId,
  telemetryRetries,
  onInteractionChange,
  isBackfilling,
}: EnvironmentalMatrixGridProps) {'''
    ),
    (
'''              {/* Synchronized Environmental Area Chart */}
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
                />
              </div>''',
'''              {/* Synchronized Environmental Area Chart */}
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
              </div>'''
    ),
    (
'''    // Session cache guarantee: if already fetched in this session, do not call ESP32 again
    if (cachedCurrent && cachedHistory) return;''',
'''    // Stale-While-Revalidate: cached data is immediately shown above; background refresh updates it'''
    ),
    (
'''  // Realtime WebSocket stream subscription — updates latest telemetry in memory
  const stream = useTelemetryStream(() => {
    if (!complex?.id || !gh?.id) return;
    const current = telemetryService.getCachedCurrent(complex.id, gh.id);
    if (current) {
      setTelemetrySnapshot(current);
    }
  });''',
'''  // Active context registration for automatic historical backfill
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
      if (backfilledHistory) {
        setTelemetryHistory(backfilledHistory);
      }
    }
  );'''
    ),
    (
'''  const ghRealtimeState = greenhouseRealtimeState(gh);''',
'''  const baseRealtimeState = greenhouseRealtimeState(gh);
  const ghRealtimeState = stream.isBackfilling
    ? "backfilling"
    : stream.isReconnecting
    ? "reconnecting"
    : baseRealtimeState;'''
    ),
    (
'''                    <EnvironmentalMatrixGrid
                      metrics={metrics as any}
                      range={range}
                      telemetrySnapshot={telemetrySnapshot}
                      selectedDate={selectedDate}
                      complexId={complex.id}
                      ghId={gh.id}
                      telemetryRetries={(telemetrySnapshot as any)?.values}
                      onInteractionChange={(activeInter) => {
                        if (activeInter) setMetricCarouselLocked(true);
                      }}
                    />''',
'''                    <EnvironmentalMatrixGrid
                      metrics={metrics as any}
                      range={range}
                      telemetrySnapshot={telemetrySnapshot}
                      selectedDate={selectedDate}
                      complexId={complex.id}
                      ghId={gh.id}
                      telemetryRetries={(telemetrySnapshot as any)?.values}
                      onInteractionChange={(activeInter) => {
                        if (activeInter) setMetricCarouselLocked(true);
                      }}
                      isBackfilling={stream.isBackfilling}
                    />'''
    ),
    (
'''                              {active && (
                                <AreaChart
                                  key={`${gh?.id ?? ""}-${metric}-${range}-${selectedDate}`}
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
                                />
                              )}''',
'''                              {active && (
                                <AreaChart
                                  key={`${gh?.id ?? ""}-${metric}-${range}-${selectedDate}`}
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
                                  isBackfilling={stream.isBackfilling}
                                />
                              )}'''
    )
]

patch_file('src/app/greenhouse/[ghId]/page.tsx', gh_replacements)

