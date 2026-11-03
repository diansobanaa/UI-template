import fs from 'node:fs';

// Patch src/app/greenhouse/[ghId]/page.tsx
{
  let content = fs.readFileSync('src/app/greenhouse/[ghId]/page.tsx', 'utf8');

  // 1. handleRangeChange: don't return early if cached; fetch with force: true
  const oldRangeChange = `    const cached = telemetryService.getCachedHistory(complex.id, gh.id, newRange, selectedDate);
    if (cached) {
      setTelemetryHistory(cached);
      return;
    }
    try {
      const history = await telemetryService.syncHistory(complex.id, gh.id, {
        range: newRange,
        date: selectedDate ? selectedDate.replace(/[^0-9]/g, "") : undefined,
        limit: 200,
      });`;

  const newRangeChange = `    const cached = telemetryService.getCachedHistory(complex.id, gh.id, newRange, selectedDate);
    if (cached) {
      setTelemetryHistory(cached);
    }
    try {
      const history = await telemetryService.syncHistory(complex.id, gh.id, {
        range: newRange,
        date: selectedDate ? selectedDate.replace(/[^0-9]/g, "") : undefined,
        limit: 200,
        force: true,
      });`;

  // 2. handleDateChange: add force: true
  const oldDateChange = `      const history = await telemetryService.syncHistory(complex.id, gh.id, {
        range: "24H",
        date: dateStr ? dateStr.replace(/[^0-9]/g, "") : undefined,
        limit: 200,
      });`;

  const newDateChange = `      const history = await telemetryService.syncHistory(complex.id, gh.id, {
        range: "24H",
        date: dateStr ? dateStr.replace(/[^0-9]/g, "") : undefined,
        limit: 200,
        force: true,
      });`;

  // 3. refreshTelemetry: add force: true to both calls
  const oldRefresh = `        const [currentRes, historyRes] = await Promise.allSettled([
          telemetryService.syncCurrent(complex.id, gh.id),
          telemetryService.syncHistory(complex.id, gh.id, {
            range,
            date: selectedDate ? selectedDate.replace(/[^0-9]/g, "") : undefined,
            limit: 200,
          }),
        ]);`;

  const newRefresh = `        const [currentRes, historyRes] = await Promise.allSettled([
          telemetryService.syncCurrent(complex.id, gh.id, true),
          telemetryService.syncHistory(complex.id, gh.id, {
            range,
            date: selectedDate ? selectedDate.replace(/[^0-9]/g, "") : undefined,
            limit: 200,
            force: true,
          }),
        ]);`;

  // 4. periodic 24H history sync: execute immediately on mount
  const oldPeriodic = `    const timer = window.setInterval(syncLatestHistory, 60000);`;
  const newPeriodic = `    void syncLatestHistory();
    const timer = window.setInterval(syncLatestHistory, 60000);`;

  // Normalize CRLF to LF for reliable matching
  const hasCRLF = content.includes('\r\n');
  let lfContent = content.replace(/\r\n/g, '\n');

  if (lfContent.includes(oldRangeChange)) {
    lfContent = lfContent.replace(oldRangeChange, newRangeChange);
    console.log('[greenhouse page] Patched handleRangeChange');
  } else {
    console.warn('[greenhouse page] Could not find oldRangeChange');
  }

  if (lfContent.includes(oldDateChange)) {
    lfContent = lfContent.replace(oldDateChange, newDateChange);
    console.log('[greenhouse page] Patched handleDateChange');
  } else {
    console.warn('[greenhouse page] Could not find oldDateChange');
  }

  if (lfContent.includes(oldRefresh)) {
    lfContent = lfContent.replace(oldRefresh, newRefresh);
    console.log('[greenhouse page] Patched refreshTelemetry');
  } else {
    console.warn('[greenhouse page] Could not find oldRefresh');
  }

  if (lfContent.includes(oldPeriodic)) {
    lfContent = lfContent.replace(oldPeriodic, newPeriodic);
    console.log('[greenhouse page] Patched periodic 24H history sync');
  } else {
    console.warn('[greenhouse page] Could not find oldPeriodic');
  }

  fs.writeFileSync('src/app/greenhouse/[ghId]/page.tsx', hasCRLF ? lfContent.replace(/\n/g, '\r\n') : lfContent, 'utf8');
}

// Patch src/app/page.tsx
{
  let content = fs.readFileSync('src/app/page.tsx', 'utf8');
  const hasCRLF = content.includes('\r\n');
  let lfContent = content.replace(/\r\n/g, '\n');

  const oldRangeChange = `    const cached = telemetryService.getCachedHistory(complex.id, gh.id, newRange, selectedDate);
    if (cached) {
      setTelemetryHistory(cached);
      return;
    }
    try {
      const history = await telemetryService.syncHistory(complex.id, gh.id, {
        range: newRange,
        date: selectedDate ? selectedDate.replace(/[^0-9]/g, "") : undefined,
        limit: 200,
      });`;

  const newRangeChange = `    const cached = telemetryService.getCachedHistory(complex.id, gh.id, newRange, selectedDate);
    if (cached) {
      setTelemetryHistory(cached);
    }
    try {
      const history = await telemetryService.syncHistory(complex.id, gh.id, {
        range: newRange,
        date: selectedDate ? selectedDate.replace(/[^0-9]/g, "") : undefined,
        limit: 200,
        force: true,
      });`;

  const oldDateChange = `      const history = await telemetryService.syncHistory(complex.id, gh.id, {
        range: "24H",
        date: dateStr ? dateStr.replace(/[^0-9]/g, "") : undefined,
        limit: 200,
      });`;

  const newDateChange = `      const history = await telemetryService.syncHistory(complex.id, gh.id, {
        range: "24H",
        date: dateStr ? dateStr.replace(/[^0-9]/g, "") : undefined,
        limit: 200,
        force: true,
      });`;

  const oldPeriodic = `    const timer = window.setInterval(syncLatestHistory, 60000);`;
  const newPeriodic = `    void syncLatestHistory();
    const timer = window.setInterval(syncLatestHistory, 60000);`;

  if (lfContent.includes(oldRangeChange)) {
    lfContent = lfContent.replace(oldRangeChange, newRangeChange);
    console.log('[app page] Patched handleRangeChange');
  }

  if (lfContent.includes(oldDateChange)) {
    lfContent = lfContent.replace(oldDateChange, newDateChange);
    console.log('[app page] Patched handleDateChange');
  }

  if (lfContent.includes(oldPeriodic)) {
    lfContent = lfContent.replace(oldPeriodic, newPeriodic);
    console.log('[app page] Patched periodic 24H history sync');
  }

  fs.writeFileSync('src/app/page.tsx', hasCRLF ? lfContent.replace(/\n/g, '\r\n') : lfContent, 'utf8');
}

