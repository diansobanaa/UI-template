import fs from 'node:fs';

const filepath = 'src/components/ui/charts.tsx';
let content = fs.readFileSync(filepath, 'utf8');
const isCrlf = content.includes('\r\n');
let norm = content.replace(/\r\n/g, '\n');

const target = `  const fmtY = (v: number) => (Math.abs(v) >= 1000 ? \`\${Math.round(v / 100) / 10}k\` : \`\${Math.round(v * 10) / 10}\`);

  // Empty state handling
  if (allValidPoints.length === 0) {
    return (
      <div
        className={\`flex w-full items-center justify-center rounded-xl border border-dashed border-slate-700/40 text-xs text-slate-400 \${className}\`}
        style={{ height }}
      >
        No measured telemetry available.
      </div>
    );
  }

  // Active point for primary series at effectiveHoverSlot
  const activePt = effectiveHoverSlot !== null ? points[effectiveHoverSlot] : null;
  const lastPoint = allValidPoints[allValidPoints.length - 1];

  // Matching event marker if effectiveHoverSlot is near an event
  const matchingEvent = useMemo(() => {
    if (!events || effectiveHoverSlot === null) return null;
    const targetTime = points[effectiveHoverSlot]?.label;
    return events.find(
      (ev) => ev.time === targetTime || (ev.slot !== undefined && Math.abs(ev.slot - effectiveHoverSlot) <= 1)
    );
  }, [events, effectiveHoverSlot, points]);`;

const replacement = `  const fmtY = (v: number) => (Math.abs(v) >= 1000 ? \`\${Math.round(v / 100) / 10}k\` : \`\${Math.round(v * 10) / 10}\`);

  // Matching event marker if effectiveHoverSlot is near an event (Must be declared before any early return to obey Rules of Hooks)
  const matchingEvent = useMemo(() => {
    if (!events || effectiveHoverSlot === null) return null;
    const targetTime = points[effectiveHoverSlot]?.label;
    return events.find(
      (ev) => ev.time === targetTime || (ev.slot !== undefined && Math.abs(ev.slot - effectiveHoverSlot) <= 1)
    );
  }, [events, effectiveHoverSlot, points]);

  // Empty state handling
  if (allValidPoints.length === 0) {
    return (
      <div
        className={\`flex w-full items-center justify-center rounded-xl border border-dashed border-slate-700/40 text-xs text-slate-400 \${className}\`}
        style={{ height }}
      >
        No measured telemetry available.
      </div>
    );
  }

  // Active point for primary series at effectiveHoverSlot
  const activePt = effectiveHoverSlot !== null ? points[effectiveHoverSlot] : null;
  const lastPoint = allValidPoints[allValidPoints.length - 1];`;

if (norm.includes(target)) {
  norm = norm.replace(target, replacement);
  fs.writeFileSync(filepath, isCrlf ? norm.replace(/\n/g, '\r\n') : norm, 'utf8');
  console.log('Successfully moved matchingEvent useMemo before early return in charts.tsx!');
} else {
  console.error('Target not found in charts.tsx');
  process.exit(1);
}

