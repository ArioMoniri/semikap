/**
 * RankDiagram: mean ranks of several models on one axis (1 = best), one row
 * per model, with a bar under the axis for each group the Nemenyi test does
 * not tell apart and the critical difference drawn to scale. The released
 * line drew this with its own figure code (v0.16.2 BenchmarkFigures); this
 * one is drawn in the chart kit's tokens (ChartParts INK, AXIS, GRID,
 * MARK_FILL), so it follows the theme and exports like the kit's charts.
 *
 * The drawing keeps its size (one SVG unit is one CSS px) and its box
 * scrolls sideways when narrower, as the kit's charts do.
 */
import { AXIS, GRID, INK, INK_MUTED, LABEL, MARK_FILL, MARK_STROKE, TICK } from './ChartParts';
import { maxOf } from '../../lib/stats/extent';

export interface RankDiagramProps {
  /** Best first. */
  models: { label: string; rank: number }[];
  /** Nemenyi critical difference, or null when not known. */
  cd: number | null;
  /** Groups not told apart, as [first, last] indices into `models`. */
  cliques: [number, number][];
  /** The chart's accessible name. */
  summary: string;
  width?: number;
}

const ROW = 22;
const TOP = 34;
const PAD_RIGHT = 16;
/** Room for model names: about 0.6 em per character, at most half the drawing. */
const nameRoom = (labels: string[], width: number) =>
  Math.min(width / 2, Math.max(80, maxOf(labels.map((l) => l.length * LABEL * 0.6 + 12))));

export function RankDiagram({ models, cd, cliques, summary, width = 560 }: RankDiagramProps) {
  const k = models.length;
  const left = nameRoom(
    models.map((m) => m.label),
    width
  );
  const right = width - PAD_RIGHT;
  const sx = (r: number) => left + ((r - 1) / Math.max(1, k - 1)) * (right - left);
  const rowsBottom = TOP + k * ROW;
  const barTop = rowsBottom + 10;
  const height = barTop + cliques.length * 8 + (cd !== null ? 30 : 8);
  const ticks = Array.from({ length: k }, (_, i) => i + 1);
  return (
    <div className="w-full overflow-x-auto" style={{ maxWidth: width }}>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="block max-w-none"
        role="img"
        aria-label={summary}
        data-chart=""
      >
        <text x={left} y={12} fontSize={TICK} className={INK_MUTED}>
          Mean rank (1 = best)
        </text>
        <g strokeWidth={1}>
          {ticks.map((t) => (
            <line key={`g${t}`} x1={sx(t)} x2={sx(t)} y1={TOP - 6} y2={rowsBottom} className={GRID} />
          ))}
          <line x1={left} x2={right} y1={TOP - 6} y2={TOP - 6} className={AXIS} />
        </g>
        <g fontSize={TICK} className={INK_MUTED} style={{ fontVariantNumeric: 'tabular-nums' }}>
          {ticks.map((t) => (
            <text key={`t${t}`} x={sx(t)} y={TOP - 10} textAnchor="middle">
              {t}
            </text>
          ))}
        </g>
        {models.map((m, i) => {
          const y = TOP + i * ROW + ROW / 2;
          return (
            <g key={i}>
              <text x={left - 8} y={y + 4} textAnchor="end" fontSize={LABEL} className={INK}>
                {m.label}
              </text>
              <line x1={left} x2={sx(m.rank)} y1={y} y2={y} strokeWidth={1} className={GRID} />
              <circle cx={sx(m.rank)} cy={y} r={4.5} className={MARK_FILL}>
                <title>{`${m.label}: mean rank ${m.rank.toFixed(2)}`}</title>
              </circle>
            </g>
          );
        })}
        <g strokeWidth={3} strokeLinecap="round">
          {cliques.map(([a, b], i) => (
            <line
              key={`c${i}`}
              x1={sx(models[a]!.rank)}
              x2={sx(models[b]!.rank)}
              y1={barTop + i * 8}
              y2={barTop + i * 8}
              className={MARK_STROKE}
            />
          ))}
        </g>
        {cd !== null && (
          <g>
            <line
              x1={left}
              x2={Math.min(right, sx(1 + cd))}
              y1={height - 20}
              y2={height - 20}
              strokeWidth={2}
              className={AXIS}
            />
            <text x={left} y={height - 5} fontSize={TICK} className={INK_MUTED}>
              {`Critical difference ${cd.toFixed(2)}`}
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}
