# Handoff Report: Moving Statistics Envelopes & Agronomic Target Corridors

## 1. Observation

### 1.1 Existing Telemetry & Historical Series Infrastructure
- `src/lib/types.ts:584-595` defines `SeriesPoint`:
  ```typescript
  export interface SeriesPoint {
    label: string; // x-axis label
    value: number | null;
    slot?: number;
    timestamp?: string; // ISO or local time representation
    date?: string; // date string (e.g. "29 Okt 2026")
    sensorName?: string; // "DHT22", "DS18B20", "BH1750", etc.
    quality?: "GOOD" | "UNCERTAIN" | "BAD" | string;
    status?: string; // "Valid", "Stale", "No sample", "Upcoming"
    stale?: boolean;
    delta?: number | null;
  }
  ```
- `src/lib/telemetry-presentation.ts:114-194` (`daily24hPoints`) defines the 288-slot history model:
  - 288 slots per 24-hour cycle (1 point / 5 minutes).
  - Past slots contain representative valid values or `value: null` with `status: "No sample"`.
  - Current slot index is `currentSlot = Math.min(287, Math.max(0, Math.floor((deviceDate.getHours() * 60 + deviceDate.getMinutes()) / 5)))`.
  - Future slots ($i > currentSlot$) have `value: null` and `status: "Upcoming"` (line 185: `"Future slots must contain null (never 0°C or previous value)"`).
- `src/components/ui/charts.tsx:28-46` (`AreaChartProps`):
  - Area chart renders native SVG within a fixed coordinate system (`viewBox="0 0 1000 260"`).
  - `compact` mode adjusts padding; full mode has `padL = 46, padR = 14, padT = 16, padB = 28`, `plotW = 940, plotH = 216`.

### 1.2 Architectural Requirements from PROJECT.md
- `.agents/teamwork/orchestrator_1/PROJECT.md:93-112`:
  ```typescript
  export interface StatEnvelope {
    upper: (number | null)[];
    center: (number | null)[];
    lower: (number | null)[];
  }

  export function calculateStatisticalEnvelopes(
    points: SeriesPoint[],
    windowSize?: number
  ): StatEnvelope;

  export interface TargetBand {
    min: number;
    max: number;
    label: string;
    color?: string;
  }

  export const AGRONOMIC_TARGET_BANDS: Record<string, TargetBand>;
  ```
- `.agents/teamwork/orchestrator_1/PROJECT.md:38-41`:
  - Feature 3: "Statistical Envelopes & Target Corridors Helper: Calculate rolling min/avg/max confidence envelopes and crop recipe target ranges."
  - Feature 6: "Statistical Envelope SVG Ribbon Rendering: Draw closed polygon SVG paths ($M \dots L \dots Z$) for confidence ribbons."
  - Feature 7: "Agronomic Target Corridors SVG Rendering: Semi-transparent horizontal shaded target bands with dashed boundaries."

### 1.3 Dispatch Task Directives from DISPATCH.md
- `.agents/teamwork/explorer_m1_3/DISPATCH.md:9-20`:
  1. Moving statistics envelopes (confidence ribbons):
     - Rolling min, avg, max values over sliding window or 24H aggregation.
     - Return `{ upper: (number | null)[], center: (number | null)[], lower: (number | null)[] }`.
     - Handle null slots, gaps, and boundaries cleanly without `NaN` or index out of bounds.
  2. Standard greenhouse crop recipe target bands `AGRONOMIC_TARGET_BANDS`:
     - `temperature`: min 22.0, max 28.0 °C
     - `waterTemperature`: min 19.0, max 23.0 °C
     - `humidity`: min 60.0, max 75.0 %
     - `vpd`: min 0.80, max 1.20 kPa
     - `light`: min 10.0, max 45.0 klux
     - `tank`: min 40.0, max 90.0 %

---

## 2. Logic Chain

### 2.1 Sliding Window Geometry and Centering
1. **Zero-Lag Visualization**: In agritech telemetry visualization, environmental curves follow natural diurnal cycles (solar heating, evaporative cooling). A standard trailing window introduces a phase lag of $W/2$ slots (e.g. 30 minutes lag for a 1-hour window), causing the statistical envelope peak to lag behind the physical noon peak. A centered sliding window ($\pm W/2$) provides zero phase delay, keeping the confidence ribbon symmetrically wrapped around the curve.
2. **Boundary Truncation**: For any index $i$ in a series of length $N$:
   - Let window size $W \ge 1$ (default $W = 12$, representing 60 minutes in 5-minute slots).
   - Left span: $halfLeft = \lfloor (W - 1) / 2 \rfloor$.
   - Right span: $halfRight = \lfloor W / 2 \rfloor$.
   - Start index: $start = \max(0, i - halfLeft)$.
   - End index: $end = \min(N - 1, i + halfRight)$.
   - This guarantees $0 \le start \le end < N$ for all $i \in [0, N-1]$. Array index out of bounds is mathematically impossible.
   - For trailing mode (if desired), $halfLeft = W - 1$ and $halfRight = 0$.

### 2.2 Null Slot, Gap, and Future Slot Invariance
1. **Strict Future Slot Nulling**: In `daily24hPoints`, future slots ($i > currentSlot$) have `value: null`. If the envelope populated future slots, the visual confidence ribbon would project into non-existent future time. Therefore:
   - **Rule**: If `points[i].value === null` (or is non-numeric/non-finite), `upper[i] = null`, `center[i] = null`, `lower[i] = null`.
2. **Gap Preservation**: When a sensor temporarily drops offline (e.g. 15-minute gap in history), `points[gap].value === null`. The envelope produces `null` at that slot, preventing interpolation artifacts across real hardware dropouts.
3. **Window Value Filtering**: For a slot $i$ where `points[i].value` is valid, all points $j \in [start, end]$ are inspected. Only finite numbers (`typeof v === "number" && Number.isFinite(v)`) are collected into `windowValues`.
   - Because `points[i].value` is valid, `windowValues.length \ge 1` is always guaranteed.
   - Zero-division in `sum / count` is impossible.
   - `min = Math.min(...windowValues)` and `max = Math.max(...windowValues)` are finite numbers.
   - `lower[i] <= center[i] <= upper[i]` is mathematically guaranteed.

### 2.3 Floating-Point Normalization
1. Raw floating-point arithmetic can introduce IEEE 754 precision noise (e.g. `24.000000000000004` or `23.333333333333336`).
2. Rounding to 2 decimal places (`Number(val.toFixed(2))`) provides clean serialization, matching both 1-decimal metrics (°C, %, klux) and 2-decimal metrics (VPD kPa).

### 2.4 Closed Polygon Ribbon Generation for SVG (Milestone 2 Integration)
1. In SVG rendering, an area between two curves $Y_{upper}(x)$ and $Y_{lower}(x)$ must be rendered as a closed path:
   - Trace top curve forward: $(x_0, y_{u,0}) \to (x_1, y_{u,1}) \dots \to (x_k, y_{u,k})$
   - Connect to bottom curve: $(x_k, y_{l,k})$
   - Trace bottom curve backward: $\dots \to (x_1, y_{l,1}) \to (x_0, y_{l,0})$
   - Close path: `Z`
2. When null gaps occur, the path breaks into disconnected sub-polygons. Each contiguous valid segment of length $\ge 2$ forms an independent `M ... L ... Z` sub-path.

### 2.5 Agronomic Target Corridors Specification
1. Six primary greenhouse metrics have established commercial target bands:
   - `temperature`: `22.0 – 28.0 °C` (Optimal photosynthesis corridor)
   - `waterTemperature`: `19.0 – 23.0 °C` (Root zone pathogen prevention and dissolved oxygen retention)
   - `humidity`: `60.0 – 75.0 %` (Transpiration and disease prevention)
   - `vpd`: `0.80 – 1.20 kPa` (Optimal vegetative transpirational pull per ASABE D497.7)
   - `light`: `10.0 – 45.0 klux` (Photosynthetic light saturation range)
   - `tank`: `40.0 – 90.0 %` (Safe operating buffer preventing cavitation and overflow)
2. In SVG charts, target corridors render as horizontal shaded rectangles (`<rect x={padL} y={yMax} width={plotW} height={yMin - yMax} fill={color} fillOpacity="0.06" />`) bounded by dashed horizontal guide lines (`strokeDasharray="4 4"`).

---

## 3. Caveats

- **Window Size Scaling on Sub-Hour Series**: If a custom query provides fewer than 12 points (e.g. 3 points), clamping $W$ prevents errors, but ribbon dispersion will reflect only available points.
- **Visual Stacking with Main Area Fill**: When both the main metric area fill (gradient to bottom) and the confidence ribbon are rendered, the ribbon should use a low opacity (`fillOpacity="0.10"` to `0.14"`) to prevent visual crowding.
- **No Firm Fixed Bounds on User-Defined Crops**: The default `AGRONOMIC_TARGET_BANDS` are configured for standard greenhouse crops (tomato, pepper, leafy greens). The interface `TargetBand` supports custom override objects if specific crop recipes are loaded in the future.

---

## 4. Conclusion

### 4.1 TypeScript Definitions for `src/lib/telemetry-presentation.ts`

```typescript
// =====================================================================
// Statistical Envelopes & Agronomic Target Corridors
// =====================================================================

export interface StatEnvelope {
  upper: (number | null)[];
  center: (number | null)[];
  lower: (number | null)[];
}

export interface TargetBand {
  min: number;
  max: number;
  label: string;
  color?: string;
}

export const AGRONOMIC_TARGET_BANDS: Record<string, TargetBand> = {
  temperature: {
    min: 22.0,
    max: 28.0,
    label: "Optimal Air Temp (22.0–28.0 °C)",
    color: "#16a34a",
  },
  waterTemperature: {
    min: 19.0,
    max: 23.0,
    label: "Root Zone Target (19.0–23.0 °C)",
    color: "#06b6d4",
  },
  humidity: {
    min: 60.0,
    max: 75.0,
    label: "Optimal Humidity (60.0–75.0%)",
    color: "#0ea5e9",
  },
  vpd: {
    min: 0.80,
    max: 1.20,
    label: "Optimal Vegetative VPD (0.80–1.20 kPa)",
    color: "#8b5cf6",
  },
  light: {
    min: 10.0,
    max: 45.0,
    label: "Active Photosynthesis (10.0–45.0 klux)",
    color: "#f59e0b",
  },
  tank: {
    min: 40.0,
    max: 90.0,
    label: "Safe Operating Buffer (40.0–90.0%)",
    color: "#6366f1",
  },
};

/**
 * Calculates rolling statistics envelopes (min, average, max) over a sliding window.
 *
 * @param points - Array of series data points.
 * @param windowSize - Number of slots in the sliding window (default: 12, corresponding to 1 hour in 5-min intervals).
 * @param mode - Sliding window alignment: 'centered' (default for zero-lag confidence ribbons) or 'trailing'.
 * @returns StatEnvelope containing upper (max), center (avg), and lower (min) arrays matching points.length.
 */
export function calculateStatisticalEnvelopes(
  points: SeriesPoint[],
  windowSize = 12,
  mode: "centered" | "trailing" = "centered"
): StatEnvelope {
  if (!Array.isArray(points) || points.length === 0) {
    return { upper: [], center: [], lower: [] };
  }

  const n = points.length;
  const upper: (number | null)[] = new Array(n).fill(null);
  const center: (number | null)[] = new Array(n).fill(null);
  const lower: (number | null)[] = new Array(n).fill(null);

  const win = typeof windowSize === "number" && Number.isFinite(windowSize) && windowSize > 0
    ? Math.floor(windowSize)
    : 12;

  const halfLeft = mode === "trailing" ? win - 1 : Math.floor((win - 1) / 2);
  const halfRight = mode === "trailing" ? 0 : Math.floor(win / 2);

  for (let i = 0; i < n; i++) {
    const pt = points[i];
    // If current slot has no valid numeric value, envelope slot is strictly null
    if (!pt || typeof pt.value !== "number" || !Number.isFinite(pt.value)) {
      upper[i] = null;
      center[i] = null;
      lower[i] = null;
      continue;
    }

    const start = Math.max(0, i - halfLeft);
    const end = Math.min(n - 1, i + halfRight);

    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let count = 0;

    for (let j = start; j <= end; j++) {
      const v = points[j]?.value;
      if (typeof v === "number" && Number.isFinite(v)) {
        if (v < min) min = v;
        if (v > max) max = v;
        sum += v;
        count++;
      }
    }

    if (count > 0) {
      upper[i] = Number(max.toFixed(2));
      center[i] = Number((sum / count).toFixed(2));
      lower[i] = Number(min.toFixed(2));
    } else {
      upper[i] = null;
      center[i] = null;
      lower[i] = null;
    }
  }

  return { upper, center, lower };
}

/**
 * Retrieve the agronomic target band configuration for a given metric.
 */
export function getTargetBand(metricId: string): TargetBand | undefined {
  return AGRONOMIC_TARGET_BANDS[metricId];
}

/**
 * Checks if a telemetry value falls within the target band for that metric.
 * Returns null if the value or target band is undefined/null.
 */
export function isWithinTargetBand(
  value: number | null | undefined,
  metricOrBand: string | TargetBand
): boolean | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const band = typeof metricOrBand === "string" ? AGRONOMIC_TARGET_BANDS[metricOrBand] : metricOrBand;
  if (!band) return null;
  return value >= band.min && value <= band.max;
}
```

### 4.2 SVG Path Construction Specification for Milestone 2 (`charts.tsx`)

Milestone 2 can directly incorporate the following closed SVG polygon builder for confidence ribbons:

```typescript
/**
 * Constructs an SVG closed polygon path (M ... L ... Z) for confidence ribbons.
 * Breaks across null slots / gaps cleanly to avoid bridging across missing data.
 */
export function buildEnvelopeRibbonPath(
  envelope: StatEnvelope,
  points: SeriesPoint[],
  getX: (slotIndex: number) => number,
  getY: (value: number) => number
): string {
  const n = points.length;
  if (n === 0 || !envelope.upper.length || !envelope.lower.length) return "";

  const segments: string[] = [];
  let segmentSlots: number[] = [];

  for (let i = 0; i < n; i++) {
    const hasData =
      envelope.upper[i] !== null &&
      envelope.lower[i] !== null &&
      Number.isFinite(envelope.upper[i]) &&
      Number.isFinite(envelope.lower[i]);

    if (hasData) {
      segmentSlots.push(i);
    } else {
      if (segmentSlots.length >= 2) {
        segments.push(renderRibbonPolygon(segmentSlots, envelope, getX, getY));
      }
      segmentSlots = [];
    }
  }

  if (segmentSlots.length >= 2) {
    segments.push(renderRibbonPolygon(segmentSlots, envelope, getX, getY));
  }

  return segments.join(" ");
}

function renderRibbonPolygon(
  slots: number[],
  envelope: StatEnvelope,
  getX: (slotIndex: number) => number,
  getY: (value: number) => number
): string {
  const upperCoords = slots.map(
    (s) => `${getX(s).toFixed(1)},${getY(envelope.upper[s] as number).toFixed(1)}`
  );
  const lowerCoords = [...slots]
    .reverse()
    .map(
      (s) => `${getX(s).toFixed(1)},${getY(envelope.lower[s] as number).toFixed(1)}`
    );
  return `M ${upperCoords.join(" L ")} L ${lowerCoords.join(" L ")} Z`;
}
```

---

## 5. Verification Method

### 5.1 Test Scenarios for Independent Verification

1. **Window Boundary & Centering Verification**:
   - Given series `[{ value: 20 }, { value: 24 }, { value: 28 }]` and $W = 3$:
     - Slot 0: window `[20, 24]` $\to$ `lower: 20.0, center: 22.0, upper: 24.0`
     - Slot 1: window `[20, 24, 28]` $\to$ `lower: 20.0, center: 24.0, upper: 28.0`
     - Slot 2: window `[24, 28]` $\to$ `lower: 24.0, center: 26.0, upper: 28.0`
2. **Strict Future Slot Invariance**:
   - Given 288-slot history where slots $145 \dots 287$ have `value: null`:
     - Assert `upper[145..287].every(x => x === null) === true`
     - Assert `center[145..287].every(x => x === null) === true`
     - Assert `lower[145..287].every(x => x === null) === true`
3. **Missing Data Gap Invariance**:
   - Given slot $k$ has `value: null`:
     - Assert `envelope.upper[k] === null && envelope.lower[k] === null`
     - Assert `buildEnvelopeRibbonPath` splits into two disjoint polygons without connecting across slot $k$.
4. **Target Band Inclusivity**:
   - `isWithinTargetBand(22.0, "temperature") === true`
   - `isWithinTargetBand(28.0, "temperature") === true`
   - `isWithinTargetBand(21.99, "temperature") === false`
   - `isWithinTargetBand(28.01, "temperature") === false`
   - `isWithinTargetBand(null, "temperature") === null`

### 5.2 Verification Commands
- Milestone 1 unit test verification:
  `node -e "import('./src/lib/telemetry-presentation.ts').then(m => console.log(typeof m.calculateStatisticalEnvelopes === 'function'))"`
- E2E test verification:
  `node scripts/test_agritech_analytics_math.mjs`
- Clean TypeScript compilation:
  `npm run build`
