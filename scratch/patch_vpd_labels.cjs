const fs = require('fs');
const files = ['src/app/page.tsx', 'src/app/greenhouse/[ghId]/page.tsx'];
const reps = [
  [
    'ASABE D497.7 • -2.0°C Offset</div>',
    'Estimated from DHT22 air temp + RH • leaf temp assumed air −2.0°C (no leaf sensor)</div>',
  ],
  [
    '<span className="text-emerald-400 font-bold">Optimal: 0.8 – 1.2</span>',
    '<span className="text-emerald-400 font-bold" title="Generic reference band — verify for your crop and growth stage">Ref. target: 0.8 – 1.2</span>',
  ],
];
for (const f of files) {
  const raw = fs.readFileSync(f, 'utf8');
  const crlf = raw.includes('\r\n');
  let c = raw.replace(/\r\n/g, '\n');
  for (const [a, b] of reps) {
    if (!c.includes(a)) { console.error(`MISSING in ${f}: ${a}`); process.exit(1); }
    c = c.split(a).join(b);
  }
  fs.writeFileSync(f, crlf ? c.replace(/\n/g, '\r\n') : c, 'utf8');
  console.log('patched', f);
}
// Mark target bands as reference values in the presentation layer
const p = 'src/lib/telemetry-presentation.ts';
let t = fs.readFileSync(p, 'utf8');
const anchor = 'export const AGRONOMIC_TARGET_BANDS';
if (!t.includes(anchor)) { console.error('anchor missing'); process.exit(1); }
if (!t.includes('GENERIC REFERENCE VALUES')) {
  t = t.replace(anchor, '/**\n * GENERIC REFERENCE VALUES for UI guidance corridors only — not crop-specific,\n * not used by any control logic. Verify against the grown crop / growth stage.\n */\n' + anchor);
  fs.writeFileSync(p, t, 'utf8');
  console.log('annotated', p);
}

