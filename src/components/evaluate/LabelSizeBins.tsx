/**
 * The size strip for a label with many cases (#134): instead of one dot per
 * case, a bar per bin counts the cases whose volume falls there, on the same
 * log axis the dot strip uses, with the median tick and (from 10 cases) the
 * 10th to 90th percentile bar. Outliers are still drawn as hollow rings, up to
 * `ringCap` a label; the text under the section names them and says how many
 * more there are. A drawing of a few hundred elements at any number of cases,
 * so a set of 25,000 cases does not hold up the page.
 *
 * Built from the chart kit's parts (surface, key, scales); the kit itself is
 * not changed. The table view and the CSV of the frame around it list every
 * case. Not interactive: the table is the way to each case.
 */
import { useMemo, useRef, type SVGProps } from 'react';
import { axisScale, axisTicks, fitLabel, flowItems, paddedDomain, spacedTicks, tickLabel, wrapText } from '../../lib/plots/kit';
import type { Measure } from '../../lib/plots/kit';
import {
  AXIS,
  ChartKey,
  ChartSurface,
  GRID,
  INK,
  INK_MUTED,
  KEY_GAP,
  KEY_LINE,
  KEY_SWATCH,
  LABEL,
  MARK_FILL,
  MARK_STROKE,
  TICK,
  type KeyEntry,
  type KeyShape,
} from '../plots/ChartParts';
import { useChartWidth, useMeasure } from '../plots/useMarks';
import { maxOf } from '../../lib/stats/extent';

export interface BinRow {
  id: string;
  label: string;
  /** Every case's size, in any order. */
  values: ArrayLike<number>;
  median: number;
  /** Left out (no bar) below 10 cases. */
  spread?: [number, number];
  /** Outlier sizes; the first `ringCap` are drawn. */
  outliers: readonly number[];
}

const TOP = 6;
const ROW_H = 52;
const BAR_TOP = 4;
const BAR_H = 26;
const RING_Y = BAR_TOP + BAR_H + 7;
const SPREAD_Y = RING_Y + 9;
const AXIS_H = 40;
const MIN_WIDTH = 320;
/** About this many px a bin. */
const BIN_PX = 6;

function layOut(
  rows: readonly BinRow[],
  room: number,
  measure: Measure,
  t: { valueTitle: string; spreadTitle: string; outlierTitle: string; ringCap: number }
) {
  const counted = rows.map((r) => `${r.values.length.toLocaleString('en-US')} cases`);
  const labelW = Math.round(Math.min(150, Math.max(40, maxOf(rows.map((r) => measure(r.label, LABEL)))) + 16, Math.max(64, room * 0.3)));
  const countW = Math.ceil(Math.max(0, maxOf(counted.map((c) => measure(c, TICK))))) + 10;
  const [x0, x1] = [labelW, Math.max(labelW + 120, room - countW)];
  const width = x1 + countW;
  let [lo, hi] = [Infinity, -Infinity];
  let offScale = 0;
  for (const r of rows) {
    for (let i = 0; i < r.values.length; i++) {
      const v = r.values[i]!;
      if (!(v > 0) || !Number.isFinite(v)) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  const dom = paddedDomain(lo <= hi ? [lo, hi] : [], 'log');
  const sx = axisScale('log', dom, [x0, x1]);
  const [a, b] = [Math.log10(dom[0]), Math.log10(dom[1])];
  const bins = Math.max(20, Math.min(120, Math.floor((x1 - x0) / BIN_PX)));
  const binW = (x1 - x0) / bins;
  const at = (v: number) => (v > 0 && Number.isFinite(v) ? x0 + ((Math.log10(v) - a) / (b - a || 1)) * (x1 - x0) : NaN);

  const drawn = rows.map((r, k) => {
    const n = new Uint32Array(bins);
    for (let i = 0; i < r.values.length; i++) {
      const v = r.values[i]!;
      if (!(v > 0) || !Number.isFinite(v)) {
        offScale++;
        continue;
      }
      n[Math.min(bins - 1, Math.max(0, Math.floor((Math.log10(v) - a) / (b - a || 1) * bins)))]!++;
    }
    const most = Math.max(1, maxOf(n));
    const y = TOP + k * ROW_H;
    const bars: { x: number; h: number }[] = [];
    n.forEach((c, i) => {
      if (c) bars.push({ x: x0 + i * binW, h: Math.max(1, (c / most) * BAR_H) });
    });
    const sp = r.spread && r.spread.every((v) => v > 0 && Number.isFinite(v)) ? r.spread.map(at) : null;
    return {
      y,
      text: fitLabel(r.label, labelW - 12, LABEL, measure),
      count: counted[k]!,
      bars,
      median: r.median > 0 ? at(r.median) : null,
      spread: sp ? { x1: sp[0]!, x2: sp[1]! } : null,
      rings: r.outliers.slice(0, t.ringCap).map(at).filter(Number.isFinite),
    };
  });

  const bottom = TOP + rows.length * ROW_H;
  const tickAt = axisTicks('log', dom, Math.max(2, Math.floor((x1 - x0) / 90)));
  const ticks = spacedTicks(
    tickAt.map((v) => ({ x: sx(v), text: tickLabel(v) })),
    (v) => v.x,
    (v) => measure(v.text, TICK)
  );
  const shapes: { shape: KeyShape; label: string }[] = [
    { shape: 'solid', label: 'Cases per bin (bar height)' },
    ...(drawn.some((d) => d.rings.length) ? [{ shape: 'ring' as const, label: t.outlierTitle }] : []),
    ...(drawn.some((d) => d.median !== null) ? [{ shape: 'median' as const, label: 'Median' }] : []),
    ...(drawn.some((d) => d.spread) ? [{ shape: 'spread' as const, label: t.spreadTitle }] : []),
  ];
  const titled = shapes.map((s) => ({ ...s, label: fitLabel(s.label, width - KEY_SWATCH, TICK, measure) }));
  const places = flowItems(
    titled.map((s) => KEY_SWATCH + measure(s.label, TICK)),
    width,
    KEY_GAP
  );
  const key: KeyEntry[] = titled.map((s, i) => ({ ...s, ...places[i]! }));
  const keyLines = maxOf(key.map((k) => k.line)) + 1;
  const said = [
    `Each bar counts the cases whose volume falls in its bin. The table lists every case.`,
    ...(offScale ? [`${offScale} ${offScale === 1 ? 'value is' : 'values are'} not above 0 and not drawn.`] : []),
  ];
  const notes = said.flatMap((s) => wrapText(s, width, TICK, measure));
  const keyY = bottom + AXIS_H;
  return {
    width,
    height: keyY + (keyLines + notes.length) * KEY_LINE + 2,
    x0,
    x1,
    binW,
    bottom,
    drawn,
    grid: tickAt.map(sx),
    ticks,
    axisTitle: fitLabel(`${t.valueTitle}, log scale`, width, LABEL, measure),
    key,
    keyY,
    notes,
  };
}

export function LabelSizeBins({
  rows,
  summary,
  valueTitle,
  spreadTitle,
  outlierTitle,
  ringCap,
  width: maxWidth = 720,
}: {
  rows: readonly BinRow[];
  /** The chart's accessible name. */
  summary: string;
  valueTitle: string;
  spreadTitle: string;
  outlierTitle: string;
  /** Rings drawn a label at most. */
  ringCap: number;
  width?: number;
}) {
  const { box, width: room, ready } = useChartWidth(maxWidth, MIN_WIDTH);
  const measure = useMeasure();
  const svg = useRef<SVGSVGElement>(null);
  const L = useMemo(
    () => layOut(rows, room, measure, { valueTitle, spreadTitle, outlierTitle, ringCap }),
    [rows, room, measure, valueTitle, spreadTitle, outlierTitle, ringCap]
  );
  return (
    <ChartSurface
      box={box}
      width={L.width}
      height={L.height}
      maxWidth={maxWidth}
      summary={summary}
      hint="Counts per bin. Show as table lists every case."
      tip={null}
      svgRef={svg}
      svgProps={{ 'data-testid': 'label-size-bins' } as SVGProps<SVGSVGElement>}
    >
      {ready && (
        <g aria-hidden="true">
          {L.grid.map((x) => (
            <line key={x} x1={x} x2={x} y1={TOP} y2={L.bottom} className={GRID} strokeWidth={1} />
          ))}
          <line x1={L.x0} x2={L.x1} y1={L.bottom} y2={L.bottom} className={AXIS} strokeWidth={1} />
          <g fontSize={TICK} className={INK_MUTED} style={{ fontVariantNumeric: 'tabular-nums' }}>
            {L.ticks.map((t) => (
              <text key={t.text} x={t.x} y={L.bottom + 14} textAnchor="middle">
                {t.text}
              </text>
            ))}
          </g>
          <text x={(L.x0 + L.x1) / 2} y={L.bottom + 30} textAnchor="middle" fontSize={LABEL} className={INK_MUTED}>
            {L.axisTitle}
          </text>
          {L.drawn.map((d, k) => (
            <g key={rows[k]!.id} data-row={rows[k]!.id}>
              <text x={0} y={d.y + BAR_TOP + BAR_H / 2} dominantBaseline="central" fontSize={LABEL} className={INK}>
                {d.text}
              </text>
              <text
                x={L.width}
                y={d.y + BAR_TOP + BAR_H / 2}
                textAnchor="end"
                dominantBaseline="central"
                fontSize={TICK}
                className={INK_MUTED}
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {d.count}
              </text>
              <path
                data-kind="bins"
                d={d.bars.map((bar) => `M${bar.x.toFixed(1)} ${(d.y + BAR_TOP + BAR_H).toFixed(1)}h${Math.max(1, L.binW - 1).toFixed(1)}v${(-bar.h).toFixed(1)}h${(-Math.max(1, L.binW - 1)).toFixed(1)}z`).join('')}
                className={MARK_FILL}
              />
              {d.rings.map((x, i) => (
                <circle
                  key={i}
                  data-kind="ring"
                  cx={x}
                  cy={d.y + RING_Y}
                  r={3.25}
                  strokeWidth={1.5}
                  className={`fill-panel forced-colors:fill-[Canvas] ${MARK_STROKE}`}
                />
              ))}
              {d.spread && (
                <line
                  x1={d.spread.x1}
                  x2={d.spread.x2}
                  y1={d.y + SPREAD_Y}
                  y2={d.y + SPREAD_Y}
                  strokeWidth={2}
                  strokeLinecap="round"
                  className="stroke-muted forced-colors:stroke-[color:CanvasText]"
                />
              )}
              {d.median !== null && (
                <line
                  data-testid="dot-median"
                  x1={d.median}
                  x2={d.median}
                  y1={d.y + 1}
                  y2={d.y + SPREAD_Y + 3}
                  strokeWidth={2}
                  className="stroke-fg forced-colors:stroke-[color:CanvasText]"
                />
              )}
            </g>
          ))}
          <ChartKey entries={L.key} notes={L.notes} y={L.keyY} />
        </g>
      )}
    </ChartSurface>
  );
}
