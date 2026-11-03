# Handoff Report: Luxury Dark Glassmorphism, Specular Highlights & Dynamic Tooltip Clamping

## 1. Observation

### 1.1 Existing Chart Canvas & Container Structure in `src/components/ui/charts.tsx`
- **AreaChart Container & Viewport Setup** (`src/components/ui/charts.tsx:73-81`):
  ```typescript
  const isCompact = compact || height <= 60;
  const W = 1000;
  const H = 260;
  const padL = isCompact ? 2 : 46;
  const padR = isCompact ? 2 : 14;
  const padT = isCompact ? 2 : 16;
  const padB = isCompact ? 2 : 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  ```
- **Existing Container DOM Architecture** (`src/components/ui/charts.tsx:470-477` and `540`):
  ```tsx
  <div
    ref={containerRef}
    tabIndex={0}
    onKeyDown={handleKeyDown}
    className={`relative flex flex-col justify-between select-none outline-none focus:ring-1 focus:ring-emerald-500/30 rounded-xl ${className}`}
    style={{ height }}
    aria-label="Environmental Telemetry Interactive Chart"
  >
    {/* ... toolbar ... */}
    <div className="relative flex-1 w-full overflow-hidden">
      <svg ...>...</svg>
      {/* ... tooltip ... */}
    </div>
  </div>
  ```
  *Observed Issue A*: The outer `div` lacks physical depth, specular reflection, and machined bezel definition. It uses a flat, generic `rounded-xl` with no concentric borders or background framing.
  *Observed Issue B*: The inner SVG container `div` uses `overflow-hidden`. When the tooltip is rendered with rich multi-series items (height 160–210px) in a 155px tall card (`height={155}`), the tooltip's bottom section is physically clipped and truncated.

- **Existing Gridline & Milestone Rendering** (`src/components/ui/charts.tsx:560-585`):
  ```tsx
  {/* Horizontal Y-Gridlines & Labels */}
  {Array.from({ length: yTicks + 1 }, (_, i) => {
    const v = min + ((max - min) / yTicks) * i;
    return (
      <g key={i}>
        <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke="#1e293b" strokeWidth="1" strokeDasharray="3 3" opacity="0.6" />
        <text x={padL - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="#94a3b8">
          {fmtY(v)}
        </text>
      </g>
    );
  })}
  ```
  *Observed Issue C*: Flat `#1e293b` dashed lines run across the full width with uniform opacity (`0.6`), colliding with the Y-axis labels at `padL - 8` and producing visual vibration without depth of field.

- **Existing Area Fill Gradient** (`src/components/ui/charts.tsx:553-556`):
  ```tsx
  <linearGradient id={`grad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stopColor={color} stopOpacity="0.28" />
    <stop offset="100%" stopColor={color} stopOpacity="0.02" />
  </linearGradient>
  ```
  *Observed Issue D*: 2-stop linear ramp terminates at `stopOpacity="0.02"` abruptly, causing a perceptible horizontal cutoff seam at the bottom baseline.

- **Existing Tooltip Positioning & Clamping** (`src/components/ui/charts.tsx:425-428` and `698-706`):
  ```tsx
  const containerW = containerRef.current?.clientWidth || 600;
  const isRightSide = hoverSlot !== null && x(hoverSlot) > W * 0.55;
  const tooltipLeft = hoverSlot !== null ? (x(hoverSlot) / W) * containerW : 0;
  // ...
  style={{
    top: "8px",
    ...(isRightSide
      ? { right: `${Math.max(10, containerW - tooltipLeft + 12)}px` }
      : { left: `${Math.max(10, tooltipLeft + 12)}px` }),
  }}
  ```
  *Observed Issue E*: On cards with width 360–440px (common in 2-column or responsive grid views), when `hoverSlot` is near the center (e.g. slot 144, $x = 500$), `isRightSide` is `false` ($500 \le 550$). The tooltip width is up to 310px. `tooltipLeft` is $\approx 190\text{px}$. The right boundary of the tooltip reaches $190 + 12 + 310 = 512\text{px}$, which severely exceeds the card width (380px), overflowing the card or being clipped by `overflow-hidden`.

### 1.2 Call Sites and Backward Compatibility Inventory
- **Compact Sparklines**:
  - `src/app/page.tsx:1716`: `<AreaChart points={itemPoints} color={item.color} height={44} compact={true} />`
  - `src/app/greenhouse/[ghId]/page.tsx:2120`: `<AreaChart points={itemPoints} color={item.color} height={44} compact={true} />`
  - Line 437 returns a bare `<svg>` element with `preserveAspectRatio="none"`.
- **Single Focus Carousel**:
  - `src/app/page.tsx:1855`: `<AreaChart points={itemPoints} color={item.color} height={155} ... />`
  - `src/app/greenhouse/[ghId]/page.tsx:2257`: `<AreaChart points={itemPoints} color={item.color} height={155} ... />`
- **Matrix Grid View**:
  - `src/app/page.tsx:1919`: `<AreaChart points={activePoints} color="#22d3a1" height={245} ... multiSeries={...} />`
  - `src/app/greenhouse/[ghId]/page.tsx:2321`: `<AreaChart points={activePoints} color="#22d3a1" height={245} ... multiSeries={...} />`
- **DualLineChart & Donut**:
  - `src/app/page.tsx:2558` & `[ghId]/page.tsx:2799`: `<DualLineChart points={...} height={210} />`
  - `src/app/page.tsx:2523` & `[ghId]/page.tsx:2764`: `<Donut total={...} label="Plants" segments={...} />`
  - In `DualLineChart`, gridlines currently use hardcoded light-mode `#eef1f6`.
  - In `Donut`, track uses `#eef1f6` and total text uses `text-slate-900` (which causes dark mode inversion issues).

---

## 2. Logic Chain

### 2.1 Nested Double-Bezel (Doppelrand) Architecture
1. **Physical Machined Enclosure Premise** (`high-end-visual-design:41-45`):
   - High-end instrumentation does not float nakedly on the screen. It employs a two-tier nested enclosure: an outer structural shell (`border-white/10`, subtle backdrop tint, outer radius) and an inner core viewport (`rounded-[calc(r_outer - pad)]`, darker obsidian ground, specular inner highlight).
2. **Concentric Curvature Derivation**:
   - Let outer radius $R_o = 16\text{px}$ (`rounded-2xl`).
   - Let enclosure padding $P = 6\text{px}$ (`p-1.5`) or $8\text{px}$ (`p-2`).
   - The concentric inner radius is mathematically $R_i = R_o - P = 16 - 6 = 10\text{px}$ (or $16 - 8 = 8\text{px}$, `rounded-xl`).
   - Applying `rounded-2xl` to the outer shell and `rounded-xl` to the inner core maintains geometric concentricity without corner pinched artifacts.
3. **Inner Specular Edge Reflection**:
   - A box-shadow of `shadow-[inset_0_1px_1px_rgba(255,255,255,0.10)]` on the inner core simulates light striking the top chamfer of the glass instrument plate.
4. **Height Budget Invariance**:
   - The outer shell uses `flex flex-col` and absorbs the caller-provided `style={{ height }}`.
   - The zoom/preset toolbar sits in the header region with minimal vertical margin (`mb-1 px-1`).
   - The inner core uses `flex-1 w-full`, allowing the native SVG with `preserveAspectRatio="none"` to fluidly fill the exact remaining coordinate space.

### 2.2 Pure SVG Radial Opacity Gridlines & Specular Highlights
1. **Eliminating Uniform Opacity Harshness**:
   - Uniform gridlines across the entire viewBox distract from the curve telemetry and collide with axis numbers.
   - In native SVG 1.1 / 2.0, an SVG `<mask>` containing a `<radialGradient>` dynamically attenuates the stroke opacity of any element rendered within it without affecting DOM performance or JavaScript execution.
2. **Radial Mask Formula**:
   - Radial center: $(50\%, 50\%)$ of the plot area (`cx="50%" cy="50%" r="55%"`).
   - Radial stops:
     - $0\%$ (center): `#ffffff` with opacity $0.40$ (clearly defined grid near data curves).
     - $55\%$: `#ffffff` with opacity $0.20$.
     - $85\%$: `#ffffff` with opacity $0.06$.
     - $100\%$ (boundary): `#ffffff` with opacity $0.01$ (cleanly dissolves before reaching the axis numbers).
   - All horizontal Y-lines and vertical milestone guides are placed in a `<g mask={`url(#grid-radial-mask-${gradId})`}>`.
3. **SVG Specular Top Hairline**:
   - To match the physical glass aesthetic, a linear gradient `<linearGradient id={`specular-top-${gradId}`} x1="0" y1="0" x2="1" y2="0">` from transparent ($0\%$) $\to$ white $0.35$ ($50\%$) $\to$ transparent ($100\%$) renders a 1px line at `y={padT}`.
4. **Active Hover Specular Glow**:
   - A native `<filter id={`glow-${gradId}`}>` using `<feGaussianBlur stdDeviation="3">` and `<feColorMatrix>` creates an ethereal aura under the hover point. The active point renders as a concentric double circle: diffuse glowing outer ring + solid white inner core with colored hairline border.

### 2.3 Multi-Stop Gradient Fills
1. **Four-Stop Liquid Luminosity Ramp**:
   - Stop 0 ($0\%$): `stopOpacity="0.36"` (intense luminous aura directly beneath the stroke).
   - Stop 1 ($25\%$): `stopOpacity="0.18"` (smooth shoulder transition preserving hue).
   - Stop 2 ($70\%$): `stopOpacity="0.04"` (diffuse baseline glow).
   - Stop 3 ($100\%$): `stopOpacity="0.00"` (exact zero at bottom baseline $H - padB$, removing the harsh horizontal cutoff line).
2. **Target Corridor Gradient Fill**:
   - Agronomic target corridors (from M1/M2-2) use a dedicated 3-stop vertical gradient (`0.03 -> 0.08 -> 0.03`) bounded by dashed hairlines (`strokeDasharray="4 4" strokeOpacity="0.45"`).

### 2.4 Dynamic Viewport Boundary Clamping for Tooltips
1. **Container Width Sensing & Overflow Prevention**:
   - Let container width be $W_{cont}$ (from `containerRef.current?.clientWidth || 600`).
   - Let crosshair pixel X be $X_{crosshair} = \frac{x(hoverSlot)}{W} \times W_{cont}$.
   - Let maximum tooltip width be $W_{tip} = 270\text{px}$.
   - Let boundary safety margin be $M = 10\text{px}$.
2. **Three-Way Branching Placement Logic**:
   - **Case 1 (Right placement fits)**: If $X_{crosshair} + 14 + W_{tip} \le W_{cont} - M$:
     Place tooltip to the right of the crosshair:
     `left = X_crosshair + 14`
   - **Case 2 (Left placement fits)**: If $X_{crosshair} - 14 - W_{tip} \ge M$:
     Place tooltip to the left of the crosshair:
     `left = X_crosshair - 14 - W_tip`
   - **Case 3 (Constrained viewport / narrow card)**: If neither side has 14px clearance:
     Clamp strictly within $[M, W_{cont} - W_{tip} - M]$:
     `left = Math.max(M, Math.min(W_cont - W_tip - M, X_crosshair > W_cont / 2 ? M : W_cont - W_tip - M))`
3. **Proof of Zero Overflow**:
   - Under this formula, for all $X_{crosshair} \in [0, W_{cont}]$ and any $W_{cont} \ge W_{tip} + 2M$:
     $$M \le left \le W_{cont} - W_{tip} - M$$
   - The rightmost edge of the tooltip is $left + W_{tip} \le W_{cont} - M < W_{cont}$.
   - The tooltip **never breaches the container boundaries**, eliminating truncation and scrollbar triggers.
4. **Resolution of Vertical Clipping**:
   - Changing the SVG wrapper container from `overflow-hidden` to `overflow-visible` allows the tooltip to float cleanly at `z-40` without bottom truncation.

### 2.5 Ponytail Rule & Zero Dependency Invariance
1. **Zero New Packages**: No Recharts, no Chart.js, no Floating UI, no Popper.js. All math is standard arithmetic; all visual effects are standard SVG primitives and Tailwind CSS.
2. **Full Backward Compatibility**:
   - `compact === true || height <= 60` returns pure `<svg>`, strictly preserving sparkline behavior.
   - `DualLineChart` and `Donut` upgrade their internal grid/track colors to dark glassmorphism while preserving 100% of existing prop interfaces.

---

## 3. Caveats

1. **Initial SSR Container Width**:
   - Before hydration or before `containerRef.current` mounts, `containerW` falls back to `600px`. Because hovering requires client pointer events, `hoverSlot` is always `null` during SSR, so the tooltip is never mounted before `containerRef` is available.
2. **Very Narrow Mobile Viewports ($< 320\text{px}$)**:
   - If the viewport is smaller than $W_{tip} + 2M$ (e.g. 280px), the tooltip max-width is constrained via `max-w-[calc(100%-20px)]`, ensuring it dynamically scales down without horizontal page scroll.
3. **Coexistence with Multi-Series Overlays and Target Bands**:
   - The SVG layering order must strictly follow:
     `Corridor rect -> Ribbon polygon -> Main area gradient -> Secondary overlay areas -> Main line stroke -> Secondary overlay strokes -> Specular top hairline -> Event pins -> Active hover crosshair & glow -> Axis labels`.

---

## 4. Conclusion

### 4.1 Recommended Implementation for `src/components/ui/charts.tsx`

#### A. Pure SVG Defs (Radial Grid Mask, Multi-Stop Area Gradient & Specular Highlights)
```tsx
<defs>
  {/* 1. Multi-stop Primary Area Curve Gradient */}
  <linearGradient id={`grad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stopColor={color} stopOpacity="0.36" />
    <stop offset="25%" stopColor={color} stopOpacity="0.20" />
    <stop offset="70%" stopColor={color} stopOpacity="0.04" />
    <stop offset="100%" stopColor={color} stopOpacity="0.00" />
  </linearGradient>

  {/* 2. Specular Top Hairline Reflection */}
  <linearGradient id={`specular-top-${gradId}`} x1="0" y1="0" x2="1" y2="0">
    <stop offset="0%" stopColor="#ffffff" stopOpacity="0.00" />
    <stop offset="20%" stopColor="#ffffff" stopOpacity="0.25" />
    <stop offset="50%" stopColor="#ffffff" stopOpacity="0.45" />
    <stop offset="80%" stopColor="#ffffff" stopOpacity="0.25" />
    <stop offset="100%" stopColor="#ffffff" stopOpacity="0.00" />
  </linearGradient>

  {/* 3. Radial Opacity Gridline Mask */}
  <radialGradient id={`grid-radial-mask-${gradId}`} cx="50%" cy="50%" r="55%" fx="50%" fy="50%">
    <stop offset="0%" stopColor="#ffffff" stopOpacity="0.40" />
    <stop offset="55%" stopColor="#ffffff" stopOpacity="0.20" />
    <stop offset="85%" stopColor="#ffffff" stopOpacity="0.06" />
    <stop offset="100%" stopColor="#ffffff" stopOpacity="0.01" />
  </radialGradient>
  <mask id={`grid-mask-${gradId}`}>
    <rect x={padL} y={padT} width={plotW} height={plotH} fill={`url(#grid-radial-mask-${gradId})`} />
  </mask>

  {/* 4. Active Crosshair Glow Filter */}
  <filter id={`glow-${gradId}`} x="-50%" y="-50%" width="200%" height="200%">
    <feGaussianBlur stdDeviation="3" result="blur" />
    <feColorMatrix type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1.8 0" result="glow" />
    <feMerge>
      <feMergeNode in="glow" />
      <feMergeNode in="SourceGraphic" />
    </feMerge>
  </filter>
</defs>
```

#### B. Double-Bezel Enclosure Wrapper Hierarchy
```tsx
{/* Outer Shell: Machine-beveled frame with hairline border and subtle glass background */}
<div
  ref={containerRef}
  tabIndex={0}
  onKeyDown={handleKeyDown}
  className={`group relative flex flex-col justify-between select-none outline-none rounded-2xl border border-white/10 bg-slate-900/40 p-2 shadow-2xl backdrop-blur-md transition-all duration-300 focus:ring-1 focus:ring-emerald-500/40 ${className}`}
  style={{ height }}
  aria-label="Environmental Telemetry Interactive Chart"
>
  {/* Header: Zoom & Preset Toolbar */}
  {enableZoom && isDaily288 && (
    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5 px-1 text-[10px]">
      <div className="flex items-center gap-1">
        <span className="font-semibold text-slate-400 text-[10px] uppercase tracking-wider">Zoom:</span>
        {(["1H", "3H", "6H", "12H", "24H"] as const).map((r) => {
          const isSelected = activePreset === r || (!zoomRange && r === "24H");
          return (
            <button
              key={r}
              type="button"
              onClick={() => applyPreset(r)}
              className={`cursor-pointer rounded px-2 py-0.5 font-bold transition ${
                isSelected
                  ? "bg-emerald-500 text-white shadow-sm ring-1 ring-emerald-400/50"
                  : "bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
              }`}
            >
              {r}
            </button>
          );
        })}
      </div>
      {/* Pan & Reset Controls ... */}
    </div>
  )}

  {/* Inner Core: Obsidian display viewport with specular inner edge highlight */}
  <div className="relative flex-1 w-full overflow-visible rounded-xl border border-white/5 bg-[#051119]/80 shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]">
    <svg
      ref={svgRef}
      viewBox={`0 0 ${W} ${H}`}
      className="w-full h-full cursor-crosshair touch-none"
      preserveAspectRatio="none"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      onWheel={handleWheel}
    >
      {/* <defs> from A above */}

      {/* Gridlines wrapped in Radial Mask */}
      <g mask={`url(#grid-mask-${gradId})`}>
        {Array.from({ length: yTicks + 1 }, (_, i) => {
          const v = min + ((max - min) / yTicks) * i;
          return (
            <line
              key={`hgrid-${i}`}
              x1={padL}
              x2={W - padR}
              y1={y(v)}
              y2={y(v)}
              stroke="#38bdf8"
              strokeWidth="1"
              strokeDasharray="3 3"
              strokeOpacity="0.35"
            />
          );
        })}
        {milestones.map((m) => (
          <line
            key={`vgrid-${m.slot}`}
            x1={x(m.slot)}
            x2={x(m.slot)}
            y1={padT}
            y2={H - padB}
            stroke="#38bdf8"
            strokeWidth="1"
            strokeDasharray="2 4"
            strokeOpacity="0.30"
          />
        ))}
      </g>

      {/* Specular Top Line */}
      <line
        x1={padL}
        x2={W - padR}
        y1={padT}
        y2={padT}
        stroke={`url(#specular-top-${gradId})`}
        strokeWidth="1"
      />

      {/* ... [Target Corridors & Envelopes] ... */}
      {/* ... [Area Paths & Line Curves] ... */}

      {/* Active Crosshair Line & Specular Dot */}
      {enableTooltip && hoverSlot !== null && hoverSlot >= visibleStart && hoverSlot <= visibleEnd && (
        <g pointerEvents="none">
          <line
            x1={x(hoverSlot)}
            x2={x(hoverSlot)}
            y1={padT}
            y2={H - padB}
            stroke="#38bdf8"
            strokeWidth="1.5"
            strokeDasharray="3 3"
            strokeOpacity="0.9"
          />
          {activePt && typeof activePt.value === "number" && (
            <g>
              <circle
                cx={x(hoverSlot)}
                cy={y(activePt.value)}
                r="8"
                fill={color}
                fillOpacity="0.4"
                filter={`url(#glow-${gradId})`}
              />
              <circle
                cx={x(hoverSlot)}
                cy={y(activePt.value)}
                r="3.5"
                fill="#ffffff"
                stroke={color}
                strokeWidth="2.5"
              />
            </g>
          )}
        </g>
      )}

      {/* Axis Labels (outside mask so they remain crisp) */}
      {/* ... */}
    </svg>

    {/* Floating Dynamic Tooltip with Viewport Boundary Clamping */}
    {/* ... described in C below ... */}
  </div>
</div>
```

#### C. Dynamic Viewport Boundary Clamping Tooltip
```tsx
{/* Dynamic Viewport Clamping Calculation */}
{(() => {
  if (!enableTooltip || hoverSlot === null || hoverSlot < visibleStart || hoverSlot > visibleEnd) {
    return null;
  }

  const TOOLTIP_WIDTH = 270;
  const MARGIN = 10;
  const containerW = containerRef.current?.clientWidth || 600;
  const hoverSvgX = x(hoverSlot);
  const hoverPxX = (hoverSvgX / W) * containerW;

  const fitsOnRight = hoverPxX + 14 + TOOLTIP_WIDTH <= containerW - MARGIN;
  const fitsOnLeft = hoverPxX - 14 - TOOLTIP_WIDTH >= MARGIN;

  let computedLeft: number;
  if (fitsOnRight) {
    computedLeft = hoverPxX + 14;
  } else if (fitsOnLeft) {
    computedLeft = hoverPxX - 14 - TOOLTIP_WIDTH;
  } else {
    computedLeft = Math.max(
      MARGIN,
      Math.min(
        containerW - TOOLTIP_WIDTH - MARGIN,
        hoverPxX > containerW / 2 ? MARGIN : containerW - TOOLTIP_WIDTH - MARGIN
      )
    );
  }

  const isCompactHeight = height <= 180;

  return (
    <div
      className={`pointer-events-none absolute z-40 w-[270px] max-w-[calc(100%-20px)] rounded-xl border border-white/15 bg-[#071822]/95 shadow-[inset_0_1px_1px_rgba(255,255,255,0.15),0_12px_32px_rgba(0,0,0,0.6)] backdrop-blur-xl transition-all duration-75 text-white ${
        isCompactHeight ? "p-2.5 top-1" : "p-3 top-2"
      }`}
      style={{ left: `${Math.round(computedLeft)}px` }}
    >
      {/* Tooltip Header */}
      <div className="flex items-center justify-between border-b border-white/10 pb-2 text-[11px]">
        <div className="flex items-center gap-1.5 font-bold text-slate-200">
          <Clock className="h-3.5 w-3.5 text-emerald-400" />
          <span>{activePt?.label || points[hoverSlot]?.label}</span>
          <span className="text-slate-400 font-normal">
            • {activePt?.date || selectedDate || "Today"}
          </span>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-[9px] font-bold ${
            activePt?.value !== null && typeof activePt?.value === "number"
              ? "bg-emerald-500/20 text-emerald-400 ring-1 ring-emerald-400/30"
              : activePt?.status === "Upcoming"
              ? "bg-slate-700/40 text-slate-400"
              : "bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/30"
          }`}
        >
          {activePt?.value !== null && typeof activePt?.value === "number"
            ? "Valid"
            : activePt?.status || "No sample"}
        </span>
      </div>

      {/* Primary Focus Metric Reading */}
      <div className="mt-2 rounded-lg bg-white/[0.04] p-2 border border-white/5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span
              className="h-2.5 w-2.5 rounded-full ring-2 ring-white/20 shadow-sm"
              style={{ backgroundColor: color }}
            />
            <span className="text-[12px] font-bold text-white tracking-tight">
              {metricLabel || "Measured Telemetry"}
            </span>
          </div>
          <span className="text-[10px] text-slate-400 font-mono">
            {activePt?.sensorName || sensorName || "Sensor"}
          </span>
        </div>
        <div className="mt-1 flex items-baseline justify-between">
          <div className="text-[18px] font-black tracking-tight text-white font-mono">
            {activePt?.value !== null && typeof activePt?.value === "number" ? (
              `${formatMetricValue(activePt.value, metricId)} ${unit}`
            ) : (
              <span className="text-sm font-semibold text-slate-400 font-sans">No sample</span>
            )}
          </div>
          {typeof activePt?.delta === "number" && (
            <span
              className={`text-[11px] font-bold ${
                activePt.delta > 0
                  ? "text-emerald-400"
                  : activePt.delta < 0
                  ? "text-sky-400"
                  : "text-slate-400"
              }`}
            >
              {activePt.delta > 0 ? `+${activePt.delta}` : activePt.delta} {unit}{" "}
              {activePt.delta > 0 ? "▲" : activePt.delta < 0 ? "▼" : "•"}
            </span>
          )}
        </div>
      </div>

      {/* Synchronized Multi-Series Readings */}
      {multiSeries && multiSeries.length > 0 && (
        <div className="mt-2 space-y-1.5 border-t border-white/10 pt-2">
          <div className="text-[9px] uppercase tracking-wider text-slate-400 font-semibold">
            Synchronized Telemetry
          </div>
          {multiSeries
            .filter((s) => s.id !== metricId)
            .map((s) => {
              const sPt = s.points[hoverSlot];
              return (
                <div key={s.id} className="flex items-center justify-between text-[11px]">
                  <div className="flex items-center gap-1.5 truncate">
                    <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
                    <span className="text-slate-300 truncate">{s.label}</span>
                    {s.sensorName && (
                      <span className="text-[9px] text-slate-500 font-mono">({s.sensorName})</span>
                    )}
                  </div>
                  <span className="font-semibold text-white ml-2 shrink-0 font-mono">
                    {sPt?.value !== null && typeof sPt?.value === "number" ? (
                      `${formatMetricValue(sPt.value, s.id)} ${s.unit}`
                    ) : (
                      <span className="text-[10px] text-slate-500 font-sans">No sample</span>
                    )}
                  </span>
                </div>
              );
            })}
        </div>
      )}

      {/* Fertigation Event Alert Section */}
      {matchingEvent && (
        <div className="mt-2 rounded-lg border border-emerald-400/30 bg-emerald-950/40 p-2 text-white shadow-[inset_0_1px_0_rgba(16,185,129,0.2)]">
          <div className="flex items-center justify-between text-[10px]">
            <div className="flex items-center gap-1 font-bold text-emerald-400">
              <Droplets className="h-3 w-3" />
              <span>{matchingEvent.title}</span>
            </div>
            <span className="rounded bg-emerald-500/20 px-1 py-0.5 text-[9px] font-semibold uppercase text-emerald-300">
              {matchingEvent.status || "Event"}
            </span>
          </div>
          {matchingEvent.details && (
            <div className="mt-1 text-[10px] text-slate-300">{matchingEvent.details}</div>
          )}
        </div>
      )}
    </div>
  );
})()}
```

#### D. Backward Compatibility Upgrades for `DualLineChart` and `Donut`
- In `DualLineChart`:
  - Change line 864 from `stroke="#eef1f6"` to:
    `<line x1={padL} x2={W - padR} y1={ya(v)} y2={ya(v)} stroke="#334155" strokeWidth="1" strokeDasharray="3 3" strokeOpacity="0.35" />`
  - Update circle markers:
    `<circle cx={x(i)} cy={ya(p.a)} r="3.5" fill={colorA} stroke="#ffffff" strokeWidth="1.6" />`
- In `Donut`:
  - Change line 914 background ring from `stroke="#eef1f6"` to:
    `<circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#1e293b" strokeWidth={stroke} strokeOpacity="0.6" />`
  - Change line 936 center text from `text-slate-900` to:
    `<span className="text-2xl font-black tracking-tight text-white">{total}</span>`
    `<span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">{label}</span>`

---

## 5. Verification Method

### 5.1 Verification Commands
1. **Automated E2E Contract & Mock Server Verification**:
   ```powershell
   npm run test
   ```
   *Expected*: Passes all 4 phases and 28 REST endpoints.
2. **Agritech Mathematical & Analytics Verification**:
   ```powershell
   node scripts/test_agritech_analytics_math.mjs
   ```
   *Expected*: All 18 gates and 91 test assertions pass cleanly.
3. **TypeScript Build Verification**:
   ```powershell
   npm run build
   ```
   *Expected*: Zero TypeScript compilation errors, zero JSX/TSX lint issues.

### 5.2 Visual & Boundary Invalidation Conditions
- **Invalidation Condition 1**: If horizontal scrolling appears on a 360px viewport when hovering near the center of an AreaChart, tooltip clamping failed.
- **Invalidation Condition 2**: If the bottom of the tooltip is truncated in a 155px card height view, the outer container still has `overflow-hidden`.
- **Invalidation Condition 3**: If compact sparklines render any outer `<div>` or wrapper margins, compact mode backward compatibility is broken.
- **Invalidation Condition 4**: If third-party charting packages appear in `package.json`, ponytail zero-dependency mandate is violated.
