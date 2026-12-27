/**
 * The slice map under the viewer (#129), the pure part: strip rows, the
 * table and the sentences, from each label's slice profile.
 *
 * Slice numbers in the data start at 0 (bridge numbering); everything a
 * person reads starts at 1, as the viewer shows it.
 */
import type { VoxelAxis } from '../ohif/planes';
import type { ChartTable, SliceStripCell, SliceStripRow } from '../plots/kit';
import { sliceNumber } from '../plots/kit';
import type { OriginWord } from '../export/stats';
import { gapText, type LabelSliceProfile } from './slice-profile';
import { sliceMarksFor } from './slice-marks';

/** Rows the strip draws at most; the table lists every label. */
export const MAX_ROWS = 7;

export interface SliceMapLabel {
  segmentationId: string;
  /** Shown before the label name when the map has more than one segmentation. */
  segmentationName?: string;
  segmentIndex: number;
  /** The segment's name in the viewer. */
  name: string;
  /** Null when the label has no voxel. */
  profile: LabelSliceProfile | null;
  /** Who made it; null while not read yet (the table shows a dash). */
  origin: OriginWord | null;
}

const GAP_NOTE = 'gap';

function rowLabel(l: SliceMapLabel, named: boolean): string {
  return named && l.segmentationName ? `${l.segmentationName} · ${l.name}` : l.name;
}

/** The strip's rows: the first {@link MAX_ROWS} labels, drawn slices solid, gaps hollow, marked slices hatched. */
export function sliceMapRows(labels: readonly SliceMapLabel[], axis: VoxelAxis): SliceStripRow[] {
  const named = new Set(labels.map((l) => l.segmentationId)).size > 1;
  return labels.slice(0, MAX_ROWS).map((l) => {
    const byIndex = new Map<number, SliceStripCell>();
    const p = l.profile;
    if (p) {
      for (const index of p.slices) byIndex.set(index, { index });
      for (const [from, to] of p.gaps) for (let index = from; index <= to; index++) byIndex.set(index, { index, mark: 'outline', note: GAP_NOTE });
    }
    const marked = sliceMarksFor(l.segmentationId, l.segmentIndex, axis);
    for (const index of marked?.slices ?? []) byIndex.set(index, { index, mark: 'hatch', note: marked!.note });
    return {
      id: `${l.segmentationId}:${l.segmentIndex}`,
      label: rowLabel(l, named),
      note: p ? gapText(p.gaps.length) : 'not drawn',
      cells: [...byIndex.values()].sort((a, b) => a.index - b.index),
    };
  });
}

/** "42–44", or "20" for a gap of one slice; a range is written low to high whichever way the viewer counts. */
function runText([from, to]: [number, number], number: (index: number) => number): string {
  const [a, b] = [number(from), number(to)].sort((x, y) => x - y);
  return a === b ? String(a) : `${a}–${b}`;
}

/**
 * What "Show as table" lists: one row per label. `number` is the slice
 * number a person reads for an index (default: one more, as a stack counts).
 */
export function sliceMapTable(labels: readonly SliceMapLabel[], number: (index: number) => number = sliceNumber): ChartTable {
  const named = new Set(labels.map((l) => l.segmentationId)).size > 1;
  return {
    columns: [
      { label: 'Label' },
      { label: 'First slice', numeric: true },
      { label: 'Last slice', numeric: true },
      { label: 'Slices', numeric: true },
      { label: 'Gaps' },
      { label: 'Origin' },
    ],
    rows: labels.map((l) => {
      const p = l.profile;
      const gaps = p?.gaps ?? [];
      return [
        rowLabel(l, named),
        p ? number(p.first) : null,
        p ? number(p.last) : null,
        p?.count ?? 0,
        gaps.length ? `${gaps.length} (${gaps.map((g) => runText(g, number)).join(', ')})` : '0',
        l.origin,
      ];
    }),
  };
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The strip's accessible name. */
export function sliceMapSummary(labels: readonly SliceMapLabel[], sliceCount: number): string {
  const gaps = labels.reduce((n, l) => n + (l.profile?.gaps.length ?? 0), 0);
  return `Where each label is drawn on ${sliceCount} slices: ${plural(labels.length, 'label')}, ${gapText(gaps)}.`;
}

/** The closed row's short summary: "2 labels, 1 gap". */
export function sliceMapTrailing(labels: readonly SliceMapLabel[]): string {
  const gaps = labels.reduce((n, l) => n + (l.profile?.gaps.length ?? 0), 0);
  return `${plural(labels.length, 'label')}, ${gapText(gaps)}`;
}
