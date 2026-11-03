with open('src/app/greenhouse/[ghId]/page.tsx', 'r', encoding='utf-8') as f:
    text = f.read()

is_crlf = '\r\n' in text
text_lf = text.replace('\r\n', '\n')

old_chunk = """  // Periodic 24H history sync: continuously fetches newly completed 5-minute buckets from ESP32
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
  );

  useEffect(() => {
    if (!gh?.id) return;
    void cropCycleService.syncCycleFromEsp32(gh.id);
  }, [gh?.id]);

  // 5-minute bucket slot tracker: ensures the 24-hour chart only refreshes when the 5-minute bucket changes
  // or when date changes, without recalculating or rebuilding the 288-point chart on every 1s realtime tick.
  const [bucketSlotKey, setBucketSlotKey] = useState<number>(() => Math.floor(Date.now() / 300000));
  useEffect(() => {
    const interval = window.setInterval(() => {
      const currentSlot = Math.floor(Date.now() / 300000);
      setBucketSlotKey((prev) => (prev !== currentSlot ? currentSlot : prev));
    }, 15000); // Check every 15s if we rolled into a new 5-minute bucket
    return () => window.clearInterval(interval);
  }, []);"""

new_chunk = """  // 5-minute bucket slot tracker: ensures the 24-hour chart only refreshes when the 5-minute bucket changes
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
  );

  useEffect(() => {
    if (!gh?.id) return;
    void cropCycleService.syncCycleFromEsp32(gh.id);
  }, [gh?.id]);"""

if old_chunk in text_lf:
    text_lf = text_lf.replace(old_chunk, new_chunk)
    out = text_lf.replace('\n', '\r\n') if is_crlf else text_lf
    with open('src/app/greenhouse/[ghId]/page.tsx', 'w', encoding='utf-8') as f:
        f.write(out)
    print("Reordered bucketSlotKey successfully")
else:
    print("Could not find old_chunk")

