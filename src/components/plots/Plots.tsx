/**
 * Dependency-free SVG plot primitives for the benchmark views (doc §5 plots).
 * Pure data in, from `src/lib/plots/*`; no chart library.
 *
 * Every chart has a fixed aspect and a maximum width: it shrinks with a narrow
 * panel but never grows past its natural size, so axis text stays at the type
 * scale (11px ticks, 12px axis titles). Colours come from the theme tokens
 * (`--data-1…6`, `--data-ref` for reference lines), which keep 3:1 against
 * the panel in both themes.
 */
import type { ReactNode } from 'react';
import { cn } from '../../lib/ui/cn';
import { maxOf, minOf } from '../../lib/stats/extent';

interface Pt {
  x: number;
  y: number;
  /** Point colour (Scatter); defaults to the first data colour. */
  color?: SeriesColor;
}

/** A chart colour: data series 1–6 in registry order, or the reference grey. */
export type SeriesColor = 1 | 2 | 3 | 4 | 5 | 6 | 'ref';

const colorVar = (c: SeriesColor) => `rgb(var(--data-${c}))`;

interface Series {
  label: string;
  points: Pt[];
  color: SeriesColor;
  /** Draw dashed (reference strategies such as treat-all, CI limits). */
  dash?: boolean;
}

/** Plot-area margins: room for tick labels left and below, the y title above. */
const M = { top: 22, right: 14, bottom: 40, left: 46 };
const TICK = 11; // caption
const TITLE = 12; // body-sm

/** Short tick label: up to 2 decimals, trailing zeros dropped. */
function tickLabel(v: number): string {
  if (Math.abs(v) < 1e-12) return '0';
  return String(Number(v.toFixed(2)));
}

/** About `count` round tick values covering [lo, hi]. */
function niceTicks(lo: number, hi: number, count = 5): number[] {
  const span = hi - lo || 1;
  const raw = span / Math.max(1, count - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

/** An SVG that scales down with its container but never past `width`. */
function ChartSvg({
  width,
  height,
  label,
  children,
}: {
  width: number;
  height: number;
  label: string;
  children: ReactNode;
}) {
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="block h-auto w-full"
      style={{ maxWidth: width }}
      role="img"
      aria-label={label}
    >
      {children}
    </svg>
  );
}

/** Axes, grid, ticks and titles shared by the line chart and the scatter. */
function Axes({
  width,
  height,
  xTicks,
  yTicks,
  sx,
  sy,
  xLabel,
  yLabel,
  xTickLabel = tickLabel,
}: {
  width: number;
  height: number;
  xTicks: number[];
  yTicks: number[];
  sx(x: number): number;
  sy(y: number): number;
  xLabel: string;
  yLabel: string;
  xTickLabel?: (v: number) => string;
}) {
  const bottom = height - M.bottom;
  const right = width - M.right;
  return (
    <>
      <g className="stroke-line" strokeWidth={1}>
        {yTicks.map((t, i) => (
          <line key={`gy${i}`} x1={M.left} x2={right} y1={sy(t)} y2={sy(t)} />
        ))}
        {xTicks.map((t, i) => (
          <line key={`gx${i}`} x1={sx(t)} x2={sx(t)} y1={M.top} y2={bottom} />
        ))}
      </g>
      <g className="stroke-subtle" strokeWidth={1}>
        <line x1={M.left} x2={right} y1={bottom} y2={bottom} />
        <line x1={M.left} x2={M.left} y1={M.top} y2={bottom} />
      </g>
      <g className="fill-muted" fontSize={TICK} style={{ fontVariantNumeric: 'tabular-nums' }}>
        {xTicks.map((t, i) => {
          const text = xTickLabel(t);
          // A label that would run past the right edge ends at its tick instead.
          const overflows = sx(t) + (text.length * TICK * 0.62) / 2 > width - 1;
          return (
            <text key={`x${i}`} x={sx(t)} y={bottom + 15} textAnchor={overflows ? 'end' : 'middle'}>
              {text}
            </text>
          );
        })}
        {yTicks.map((t, i) => (
          <text key={`y${i}`} x={M.left - 6} y={sy(t) + 4} textAnchor="end">
            {tickLabel(t)}
          </text>
        ))}
      </g>
      <g className="fill-muted" fontSize={TITLE}>
        <text x={(M.left + right) / 2} y={height - 6} textAnchor="middle">
          {xLabel}
        </text>
        {/* The y title sits above the axis, horizontal, so it is never clipped. */}
        <text x={M.left - 6} y={M.top - 9} textAnchor="start">
          {yLabel}
        </text>
      </g>
    </>
  );
}

/** Swatch legend under a chart with more than one series. */
function Legend({ items }: { items: { label: string; color: SeriesColor; dash?: boolean; dot?: boolean }[] }) {
  return (
    <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-caption text-muted">
      {items.map((s) => (
        <li key={s.label} className="inline-flex items-center gap-1.5">
          <svg width={16} height={8} aria-hidden="true" className="shrink-0">
            {s.dot ? (
              <circle cx={8} cy={4} r={3} style={{ fill: colorVar(s.color) }} />
            ) : (
              <line
                x1={0}
                x2={16}
                y1={4}
                y2={4}
                strokeWidth={2}
                strokeDasharray={s.dash ? '3 2' : undefined}
                style={{ stroke: colorVar(s.color) }}
              />
            )}
          </svg>
          {s.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * Line chart, in unit space by default (ROC, PR, calibration). Pass
 * `xDomain`/`yDomain` for other ranges (decision curves, monitoring); points
 * are clipped to the y domain and a zero line is drawn when 0 lies inside it.
 */
export function LineChart({
  series,
  xLabel,
  yLabel,
  diagonal = false,
  width = 320,
  height = 240,
  xDomain = [0, 1],
  yDomain = [0, 1],
  xTicks,
  xTickLabel,
  legend = series.length > 1,
  band,
  className,
}: {
  series: Series[];
  xLabel: string;
  yLabel: string;
  /** Draw the y=x reference line (ROC / calibration). */
  diagonal?: boolean;
  width?: number;
  height?: number;
  xDomain?: [number, number];
  yDomain?: [number, number];
  /** Where to put x ticks (default: about five round values). */
  xTicks?: number[];
  /** Text for an x tick (default: the number). */
  xTickLabel?: (v: number) => string;
  legend?: boolean;
  /** Shade an x range (a reference period), named in its tooltip. */
  band?: { from: number; to: number; label: string };
  className?: string;
}) {
  const [x0, x1] = xDomain;
  const [y0, y1] = yDomain;
  const sx = (x: number) => M.left + ((x - x0) / (x1 - x0 || 1)) * (width - M.left - M.right);
  const sy = (y: number) =>
    height - M.bottom - ((Math.min(y1, Math.max(y0, y)) - y0) / (y1 - y0 || 1)) * (height - M.top - M.bottom);
  return (
    <div className={cn('w-full', className)} style={{ maxWidth: width }}>
      <ChartSvg width={width} height={height} label={`${yLabel} vs ${xLabel}`}>
        <Axes
          width={width}
          height={height}
          xTicks={xTicks ?? niceTicks(x0, x1)}
          yTicks={niceTicks(y0, y1)}
          sx={sx}
          sy={sy}
          xLabel={xLabel}
          yLabel={yLabel}
          xTickLabel={xTickLabel}
        />
        {band && band.to >= band.from && (
          <rect
            data-testid="chart-band"
            x={sx(Math.max(x0, band.from))}
            y={M.top}
            width={Math.max(0, sx(Math.min(x1, band.to)) - sx(Math.max(x0, band.from)))}
            height={height - M.top - M.bottom}
            style={{ fill: 'rgb(var(--data-ref) / 0.16)' }}
          >
            <title>{band.label}</title>
          </rect>
        )}
        {diagonal && (
          <line
            x1={sx(Math.max(x0, y0))}
            y1={sy(Math.max(x0, y0))}
            x2={sx(Math.min(x1, y1))}
            y2={sy(Math.min(x1, y1))}
            strokeDasharray="4 3"
            style={{ stroke: colorVar('ref') }}
          />
        )}
        {y0 < 0 && y1 > 0 && <line x1={sx(x0)} y1={sy(0)} x2={sx(x1)} y2={sy(0)} className="stroke-subtle" />}
        {series.map((s) => (
          <polyline
            key={s.label}
            fill="none"
            strokeWidth={1.75}
            strokeLinejoin="round"
            strokeDasharray={s.dash ? '4 3' : undefined}
            style={{ stroke: colorVar(s.color) }}
            points={s.points.map((p) => `${sx(p.x)},${sy(p.y)}`).join(' ')}
          >
            <title>{s.label}</title>
          </polyline>
        ))}
      </ChartSvg>
      {legend && <Legend items={series} />}
    </div>
  );
}

/** 2×2 confusion matrix heat cells. */
export function ConfusionMatrix({ tp, fp, fn, tn }: { tp: number; fp: number; fn: number; tn: number }) {
  const cells: { label: string; v: number; good: boolean }[] = [
    { label: 'True positive', v: tp, good: true },
    { label: 'False positive', v: fp, good: false },
    { label: 'False negative', v: fn, good: false },
    { label: 'True negative', v: tn, good: true },
  ];
  return (
    <div className="grid w-full max-w-[240px] grid-cols-2 gap-1">
      {cells.map((c) => (
        <div
          key={c.label}
          className={cn(
            'rounded-sm border border-line bg-raised px-2 py-2 text-center',
            c.good ? 'text-success' : 'text-danger'
          )}
        >
          <div className="text-title font-semibold tabular-nums">{c.v}</div>
          <div className="text-caption text-muted">{c.label}</div>
        </div>
      ))}
    </div>
  );
}

/** Above this many points a scatter draws one path per colour instead of one element per point (#184). */
export const SCATTER_DOT_LIMIT = 2000;

/** Dots per path in a large scatter: overlaps between paths darken, as overlapping circles do. */
export const SCATTER_DOTS_PER_PATH = 500;

/**
 * Every point of a large scatter as paths of up to {@link SCATTER_DOTS_PER_PATH}
 * dots each: the same dots as one circle each (radius 2.5, centre exactly where
 * the circle would be), in far fewer elements, so the page stays quick with tens
 * of thousands of records. Each colour's points keep their order; the colours'
 * paths take turns, so no colour is drawn wholly over another. Dots in one path
 * cover each other without darkening, so a path is kept short: dots from
 * different paths still build up where many fall together. A point off the chart
 * (not a number) is left out, as a circle there would not show.
 */
function scatterLayers(points: Pt[], sx: (x: number) => number, sy: (y: number) => number): { key: string; color: SeriesColor; d: string }[] {
  const byColor = new Map<SeriesColor, string[][]>();
  for (const p of points) {
    const x = sx(p.x);
    const y = sy(p.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const color = p.color ?? 1;
    let chunks = byColor.get(color);
    if (!chunks) byColor.set(color, (chunks = []));
    let last = chunks[chunks.length - 1];
    if (!last || last.length === SCATTER_DOTS_PER_PATH) chunks.push((last = []));
    last.push(`M${x},${y}${DOT}`);
  }
  const out: { key: string; color: SeriesColor; d: string }[] = [];
  const most = Math.max(0, maxOf([...byColor.values()].map((c) => c.length)));
  for (let k = 0; k < most; k++) {
    for (const [color, chunks] of byColor) {
      if (chunks[k]) out.push({ key: `${color}-${k}`, color, d: chunks[k]!.join('') });
    }
  }
  return out;
}

/** A dot of radius 2.5 around the current point (the next dot starts with its own absolute move). */
const DOT = 'm-2.5,0a2.5,2.5 0 1,0 5,0a2.5,2.5 0 1,0 -5,0';

/** Scatter with optional horizontal reference lines (Bland-Altman bias/LoA). */
export function Scatter({
  points,
  xLabel,
  yLabel,
  refLines = [],
  groups = [],
  width = 320,
  height = 240,
}: {
  points: Pt[];
  xLabel: string;
  yLabel: string;
  refLines?: { y: number; color: SeriesColor; dash?: boolean; label?: string }[];
  /** Legend entries for coloured points. */
  groups?: { label: string; color: SeriesColor }[];
  width?: number;
  height?: number;
}) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y).concat(refLines.map((r) => r.y));
  const xMin = Math.min(minOf(xs), 0);
  const xMax = Math.max(maxOf(xs), 1);
  const yMin = Math.min(minOf(ys), 0);
  const yMax = Math.max(maxOf(ys), 0);
  const xT = niceTicks(xMin, xMax);
  const yT = niceTicks(yMin, yMax);
  const [ax0, ax1] = [Math.min(xMin, xT[0]!), Math.max(xMax, xT[xT.length - 1]!)];
  const [ay0, ay1] = [Math.min(yMin, yT[0]!), Math.max(yMax, yT[yT.length - 1]!)];
  const sx = (x: number) => M.left + ((x - ax0) / (ax1 - ax0 || 1)) * (width - M.left - M.right);
  const sy = (y: number) => height - M.bottom - ((y - ay0) / (ay1 - ay0 || 1)) * (height - M.top - M.bottom);
  const labelled = refLines.filter((r) => r.label);
  return (
    <div className="w-full" style={{ maxWidth: width }}>
      <ChartSvg width={width} height={height} label={`${yLabel} vs ${xLabel}`}>
        <Axes width={width} height={height} xTicks={xT} yTicks={yT} sx={sx} sy={sy} xLabel={xLabel} yLabel={yLabel} />
        {refLines.map((r, i) => (
          <line
            key={i}
            x1={sx(ax0)}
            y1={sy(r.y)}
            x2={sx(ax1)}
            y2={sy(r.y)}
            strokeWidth={1.5}
            strokeDasharray={r.dash ? '4 3' : undefined}
            style={{ stroke: colorVar(r.color) }}
          />
        ))}
        {points.length <= SCATTER_DOT_LIMIT
          ? points.map((p, i) => (
              <circle key={i} cx={sx(p.x)} cy={sy(p.y)} r={2.5} opacity={0.75} style={{ fill: colorVar(p.color ?? 1) }} />
            ))
          : scatterLayers(points, sx, sy).map((l) => (
              <path key={l.key} data-testid="scatter-dots" d={l.d} fillOpacity={0.75} style={{ fill: colorVar(l.color) }} />
            ))}
      </ChartSvg>
      {labelled.length + groups.length > 0 && (
        <Legend
          items={[
            ...groups.map((g) => ({ label: g.label, color: g.color, dot: true })),
            ...labelled.map((r) => ({ label: r.label!, color: r.color, dash: r.dash })),
          ]}
        />
      )}
    </div>
  );
}

/** Horizontal bar chart (the runtime histogram). */
export function BarChart({ bars, width = 360 }: { bars: { label: string; value: number }[]; width?: number }) {
  const max = Math.max(maxOf(bars.map((b) => b.value)), 1);
  return (
    <div className="w-full space-y-1" style={{ maxWidth: width }}>
      {bars.map((b) => (
        <div key={b.label} className="flex items-center gap-2 text-caption">
          <span className="w-16 shrink-0 truncate text-right tabular-nums text-muted">{b.label}</span>
          <div className="h-3 flex-1 rounded-sm bg-raised">
            <div className="h-3 rounded-sm bg-data-1" style={{ width: `${(b.value / max) * 100}%` }} />
          </div>
          <span className="w-8 text-right tabular-nums text-muted">{b.value}</span>
        </div>
      ))}
    </div>
  );
}

/** Forest plot: point estimate and CI whiskers per group, on a shared scale. */
export function ForestPlot({
  rows,
  size = 220,
}: {
  rows: { label: string; value: number; low: number; high: number; n: number }[];
  size?: number;
}) {
  const all = rows.flatMap((r) => [r.low, r.high, r.value]).filter((v) => Number.isFinite(v));
  const lo = Math.min(minOf(all), 0);
  const hi = Math.max(maxOf(all), 1);
  const sx = (x: number) => 4 + ((x - lo) / (hi - lo || 1)) * (size - 8);
  return (
    <div className="space-y-1">
      {rows.map((r) => (
        <div key={r.label} className="flex items-center gap-2 text-caption">
          <span className="w-32 shrink-0 truncate text-muted" title={r.label}>
            {r.label} <span className="text-subtle">(n = {r.n})</span>
          </span>
          <svg viewBox={`0 0 ${size} 12`} width={size} height={12} className="shrink-0" aria-hidden="true">
            <line x1={0} x2={size} y1={6} y2={6} className="stroke-line" />
            {Number.isFinite(r.low) && Number.isFinite(r.high) && (
              <line x1={sx(r.low)} y1={6} x2={sx(r.high)} y2={6} strokeWidth={1.5} className="stroke-muted" />
            )}
            {Number.isFinite(r.value) && <circle cx={sx(r.value)} cy={6} r={3.5} style={{ fill: colorVar(1) }} />}
          </svg>
          <span className="tabular-nums text-muted">
            {Number.isFinite(r.value) ? r.value.toFixed(3) : 'n/a'}
            {Number.isFinite(r.low) && Number.isFinite(r.high) && (
              <span className="text-subtle">
                {' '}
                ({r.low.toFixed(3)} to {r.high.toFixed(3)})
              </span>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}
