import fs from 'node:fs';

// 1. Fix src/app/page.tsx
{
  const filepath = 'src/app/page.tsx';
  let content = fs.readFileSync(filepath, 'utf8');
  const isCrlf = content.includes('\r\n');
  let norm = content.replace(/\r\n/g, '\n');

  const oldBlock = `  const complexes = complexService.list();
  const rawComplexId = (params.get("complex") ?? "").trim();
  const complex = (rawComplexId ? complexes.find((c) => c.id === rawComplexId) : null) ?? complexes.at(0);
  if (!complex) return null;
  const ghs = greenhouseService.byComplex(complex.id);
  const ghId = params.get("gh") ?? routeGhId;
  const gh = ghId ? greenhouseService.get(ghId) : undefined;
  if (!gh) return null;`;

  const newBlock = `  const complexes = complexService.list();
  const rawComplexId = (params.get("complex") ?? "").trim();
  const complex = (rawComplexId ? complexes.find((c) => c.id === rawComplexId) : null) ?? complexes.at(0);
  const ghs = complex ? greenhouseService.byComplex(complex.id) : [];
  const ghId = params.get("gh") ?? routeGhId;
  const gh = (ghId ? greenhouseService.get(ghId) : undefined) ?? ghs[0];`;

  if (norm.includes(oldBlock)) {
    norm = norm.replace(oldBlock, newBlock);

    // Now insert if (!complex || !gh) return null; right before the JSX return
    const targetJsx = `  const baseRealtimeState = greenhouseRealtimeState(gh);`;
    const newJsx = `  if (!complex || !gh) return null;
  const baseRealtimeState = greenhouseRealtimeState(gh);`;

    norm = norm.replace(targetJsx, newJsx);
    fs.writeFileSync(filepath, isCrlf ? norm.replace(/\n/g, '\r\n') : norm, 'utf8');
    console.log('[src/app/page.tsx] Fixed early returns before hooks.');
  } else {
    console.log('[src/app/page.tsx] Old block not found or already fixed.');
  }
}

// 2. Fix src/app/fertigation/page.tsx
{
  const filepath = 'src/app/fertigation/page.tsx';
  let content = fs.readFileSync(filepath, 'utf8');
  const isCrlf = content.includes('\r\n');
  let norm = content.replace(/\r\n/g, '\n');

  const oldBlock = `  if (!complex) return null;

  const ghs = greenhouseService.byComplex(complex.id);
  const selectedGhId = params.get("gh") ?? "";
  const selectedGh = selectedGhId ? greenhouseService.get(selectedGhId) : undefined;
  const realtimeState = complexRealtimeState(complex, ghs);`;

  const newBlock = `  const ghs = complex ? greenhouseService.byComplex(complex.id) : [];
  const selectedGhId = params.get("gh") ?? "";
  const selectedGh = selectedGhId ? greenhouseService.get(selectedGhId) : undefined;
  const realtimeState = complex ? complexRealtimeState(complex, ghs) : "offline";`;

  if (norm.includes(oldBlock)) {
    norm = norm.replace(oldBlock, newBlock);

    // Also update useEffect [complex.id] -> [complex?.id]
    norm = norm.replace(
      `    fertigationService.getDynamicDosingPumps(complex.id).then((dynPumps) => {`,
      `    if (complex?.id) fertigationService.getDynamicDosingPumps(complex.id).then((dynPumps) => {`
    );
    norm = norm.replace(
      `    fertigationService.dosingLastCalibration(complex.id).then((calStr) => {`,
      `    if (complex?.id) fertigationService.dosingLastCalibration(complex.id).then((calStr) => {`
    );
    norm = norm.replace(
      `  }, [complex.id]);`,
      `  }, [complex?.id]);`
    );

    // Place if (!complex) return null; right before return (
    const targetReturn = `  return (\n    <AppShell complexId={complex.id}>`;
    const replacementReturn = `  if (!complex) return null;\n\n  return (\n    <AppShell complexId={complex.id}>`;
    norm = norm.replace(targetReturn, replacementReturn);

    fs.writeFileSync(filepath, isCrlf ? norm.replace(/\n/g, '\r\n') : norm, 'utf8');
    console.log('[src/app/fertigation/page.tsx] Fixed early returns before hooks.');
  } else {
    console.log('[src/app/fertigation/page.tsx] Old block not found or already fixed.');
  }
}

// 3. Fix src/app/calibration/page.tsx
{
  const filepath = 'src/app/calibration/page.tsx';
  let content = fs.readFileSync(filepath, 'utf8');
  const isCrlf = content.includes('\r\n');
  let norm = content.replace(/\r\n/g, '\n');

  const oldBlock = `  const complexes = complexService.list();
  const rawComplexId = (params.get("complex") ?? "").trim();
  const complex = (rawComplexId ? complexes.find((c) => c.id === rawComplexId) : null) ?? complexes[0];
  if (!complex) {
    return (
      <AppShell>
        <div className="flex flex-col items-center justify-center p-12 text-center">
          <SlidersHorizontal className="h-12 w-12 text-slate-400 mb-4 animate-pulse" />
          <h2 className="text-lg font-semibold text-slate-900">Belum ada Complex Terkonfigurasi</h2>
          <p className="text-sm text-slate-500 mt-1">Silakan konfigurasi atau hubungkan ESP32 Complex terlebih dahulu.</p>
        </div>
      </AppShell>
    );
  }
  const ghs = greenhouseService.byComplex(complex.id);
  const ghId = params.get("gh") ?? "";
  const gh = ghId ? greenhouseService.get(ghId) : undefined;
  const realtimeState = complexRealtimeState(complex, ghs);`;

  const newBlock = `  const complexes = complexService.list();
  const rawComplexId = (params.get("complex") ?? "").trim();
  const complex = (rawComplexId ? complexes.find((c) => c.id === rawComplexId) : null) ?? complexes[0];
  const ghs = complex ? greenhouseService.byComplex(complex.id) : [];
  const ghId = params.get("gh") ?? "";
  const gh = ghId ? greenhouseService.get(ghId) : undefined;
  const realtimeState = complex ? complexRealtimeState(complex, ghs) : "offline";`;

  if (norm.includes(oldBlock)) {
    norm = norm.replace(oldBlock, newBlock);

    // Guard useEffect calls with complex?.id
    norm = norm.replace(
      `  }, [complex.id]);`,
      `  }, [complex?.id]);`
    );

    // Insert early return right before the main JSX return
    const targetReturn = `  return (\n    <AppShell complexId={complex.id}>`;
    const emptyFallback = `  if (!complex) {
    return (
      <AppShell>
        <div className="flex flex-col items-center justify-center p-12 text-center">
          <SlidersHorizontal className="h-12 w-12 text-slate-400 mb-4 animate-pulse" />
          <h2 className="text-lg font-semibold text-slate-900">Belum ada Complex Terkonfigurasi</h2>
          <p className="text-sm text-slate-500 mt-1">Silakan konfigurasi atau hubungkan ESP32 Complex terlebih dahulu.</p>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell complexId={complex.id}>`;

    norm = norm.replace(targetReturn, emptyFallback);
    fs.writeFileSync(filepath, isCrlf ? norm.replace(/\n/g, '\r\n') : norm, 'utf8');
    console.log('[src/app/calibration/page.tsx] Fixed early returns before hooks.');
  } else {
    console.log('[src/app/calibration/page.tsx] Old block not found or already fixed.');
  }
}

