import fs from 'node:fs';

// 1. Fix src/app/page.tsx
{
  const filepath = 'src/app/page.tsx';
  let content = fs.readFileSync(filepath, 'utf8');
  const isCrlf = content.includes('\r\n');
  let norm = content.replace(/\r\n/g, '\n');

  norm = norm.replace(
    `  const handleResume = async () => {\n    setResuming(true);`,
    `  const handleResume = async () => {\n    if (!complex) return;\n    setResuming(true);`
  );

  norm = norm.replace(
    `  const handleEmergencyStop = async () => {\n    setStopping(true);`,
    `  const handleEmergencyStop = async () => {\n    if (!complex || !gh) return;\n    setStopping(true);`
  );

  norm = norm.replace(
    `  const idx = Math.max(0, ghs.findIndex((g) => g.id === gh.id));`,
    `  const idx = Math.max(0, ghs.findIndex((g) => g.id === gh?.id));`
  );

  norm = norm.replace(
    `  const go = (id: string) => router(\`/greenhouse/\${id}?complex=\${complex.id}\`, { replace: true });`,
    `  const go = (id: string) => router(complex ? \`/greenhouse/\${id}?complex=\${complex.id}\` : \`/greenhouse/\${id}\`, { replace: true });`
  );

  norm = norm.replace(
    `  }, [complex.id, gh.id]);`,
    `  }, [complex?.id, gh?.id]);`
  );

  fs.writeFileSync(filepath, isCrlf ? norm.replace(/\n/g, '\r\n') : norm, 'utf8');
  console.log('[src/app/page.tsx] Patched event handlers.');
}

// 2. Fix src/app/fertigation/page.tsx
{
  const filepath = 'src/app/fertigation/page.tsx';
  let content = fs.readFileSync(filepath, 'utf8');
  const isCrlf = content.includes('\r\n');
  let norm = content.replace(/\r\n/g, '\n');

  norm = norm.replace(
    `  const handleEmergencyStop = async () => {\n    setStopping(true);`,
    `  const handleEmergencyStop = async () => {\n    if (!complex) return;\n    setStopping(true);`
  );

  norm = norm.replace(
    `  const handleResume = async () => {\n    setResuming(true);`,
    `  const handleResume = async () => {\n    if (!complex) return;\n    setResuming(true);`
  );

  norm = norm.replace(
    `  const handleSync = async () => {\n    setSyncing(true);`,
    `  const handleSync = async () => {\n    if (!complex) return;\n    setSyncing(true);`
  );

  fs.writeFileSync(filepath, isCrlf ? norm.replace(/\n/g, '\r\n') : norm, 'utf8');
  console.log('[src/app/fertigation/page.tsx] Patched event handlers.');
}

