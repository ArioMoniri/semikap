/**
 * Rules of SAM annotate in Review › Segment (#153, #127), kept apart from the
 * panel so each is tested on its own (tests/sam-annotate.test.ts).
 */

/** Colours of structures made without a label list, by value (1 first). */
const STRUCTURE_COLORS = ['#22c55e', '#3b82f6', '#ef4444', '#eab308', '#a855f7', '#14b8a6', '#f97316', '#ec4899'];

/** Colours the live preview is drawn in: bright, and none of them a structure colour. */
const PREVIEW_COLORS = ['#ff00ff', '#00ffff', '#ffff00', '#ff8000'];

/** The name a structure gets without a label list (it can be renamed in place). */
export function structureName(value: number): string {
  return `Structure ${value}`;
}

/** The colour of structure `value` without a label list. */
export function structureColor(value: number): string {
  return STRUCTURE_COLORS[(Math.max(1, Math.round(value)) - 1) % STRUCTURE_COLORS.length]!;
}

/** The value a new structure takes: one above the highest segment of the working segmentation. */
export function nextStructureValue(segments: ReadonlyArray<{ index: number }>): number {
  return segments.reduce((m, s) => Math.max(m, s.index), 0) + 1;
}

/**
 * The colour of the live preview: the first preview colour not in `used`
 * (the label being kept and the segments on show), so the proposal never
 * looks like a kept result.
 */
export function previewColor(used: readonly string[]): string {
  const taken = new Set(used.map((c) => c.trim().toLowerCase()));
  return PREVIEW_COLORS.find((c) => !taken.has(c)) ?? PREVIEW_COLORS[0]!;
}

/** Keys 1 to 9 choose the first nine labels: the index of the label for `key`, or null. */
export function labelIndexForKey(key: string, count: number): number | null {
  if (!/^[1-9]$/.test(key)) return null;
  const i = Number(key) - 1;
  return i < count ? i : null;
}

/** A download size as people read it ("5.3 MB", "134 MB"); null for nothing yet, so "0.0 MB" is never shown. */
export function formatMegabytes(bytes: number | undefined): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  const mb = bytes / (1024 * 1024);
  if (mb < 0.1) return 'under 0.1 MB';
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

/** Progress of a propagation: slices done of the total, then the time left once it can be told. */
export function propagationText(done: number, total: number, timeLeft: string | null): string {
  const base = `${done} of ${total} ${total === 1 ? 'slice' : 'slices'} done`;
  return timeLeft ? `${base} · ${timeLeft}` : base;
}
