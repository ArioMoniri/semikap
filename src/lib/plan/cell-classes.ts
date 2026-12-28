/**
 * Cell classes of an immunostain detection plan (#288 E5): every reference
 * and product point is a cell of one class, `positive`, `negative` or
 * `excluded` (Ki-67 or ER nuclei: a stained tumour cell, an unstained one,
 * and a cell the plan's rule does not count, such as a lymphocyte or a
 * stromal cell).
 *
 * A plan holds this as the optional `detection.cellClasses`. A detection
 * plan without classes has no such key at all, so it hashes exactly as it
 * did before.
 *
 * Pure module: no DOM, no storage, no network.
 */

/** The three classes a cell can be, in the order every table lists them. */
export type CellClass = 'positive' | 'negative' | 'excluded';
export const CELL_CLASSES: readonly CellClass[] = ['positive', 'negative', 'excluded'];

export interface CellClassPlan {
  /**
   * Where each point's class is read in the point files: a key of the
   * GeoJSON feature's `properties`. A dot reads inside an object, so
   * `classification.name` is QuPath's class name.
   */
  property: string;
  /** The values of that key for each class, as the files write them. A value belongs to one class only. */
  values: { positive: string[]; negative: string[]; excluded: string[] };
  /**
   * How a product cell is paired with a reference cell.
   * - `class-blind` (the default): by position only, with the plan's
   *   matching rule; the class agreement of the matched pairs is reported
   *   beside it. A cell found in the right place with the wrong class is a
   *   match with a class error, counted once.
   * - `same-class`: a pair must also agree on class. A cell found with the
   *   wrong class is then both a missed reference cell and a false
   *   positive, and the matched pairs agree on class by construction.
   */
  matching: 'class-blind' | 'same-class';
  /**
   * The per-slide index: positive cells over positive and negative cells,
   * in percent (the Ki-67 or ER index). Excluded cells are left out of both
   * counts. The only rule in this version; it is written in the plan so the
   * rule is part of what is locked.
   */
  index: 'positive-of-positive-and-negative';
  /** Which part of the results by cell class is primary: the index agreement, the class agreement, or the detection by class. */
  primary: 'index-agreement' | 'class-agreement' | 'detection-by-class';
}

/** The class a file value stands for, or null when the plan lists it for no class. */
export function classOfValue(p: Pick<CellClassPlan, 'values'>, value: string): CellClass | null {
  const v = value.normalize('NFC').trim();
  for (const c of CELL_CLASSES) if (p.values[c].some((x) => x.normalize('NFC').trim() === v)) return c;
  return null;
}

/** The value at `property` of a feature's properties: `a.b` reads `props.a.b`. Undefined when it is missing. */
export function readClassProperty(props: unknown, property: string): unknown {
  let v: unknown = props;
  for (const k of property.split('.')) {
    if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.hasOwn(v, k)) return undefined;
    v = (v as Record<string, unknown>)[k];
  }
  return v;
}

/**
 * Problems with a plan's cell classes, in plain words naming the plan field.
 * `ignoreLabels` are the matching rule's labels of areas to ignore: a class
 * value cannot also be one.
 */
export function validateCellClasses(p: CellClassPlan, ignoreLabels: readonly string[]): string[] {
  const out: string[] = [];
  const at = 'detection.cellClasses';
  if (p.property.split('.').some((k) => k.trim() === '')) out.push(`${at}.property: name a properties key, with dots only between keys (classification.name)`);
  if (p.values.positive.length === 0) out.push(`${at}.values.positive: list at least one value for a positive cell`);
  if (p.values.negative.length === 0) out.push(`${at}.values.negative: list at least one value for a negative cell`);
  const seen = new Map<string, string>();
  for (const c of CELL_CLASSES) {
    for (const raw of p.values[c]) {
      const v = raw.normalize('NFC').trim();
      const before = seen.get(v);
      if (before !== undefined) out.push(`${at}.values: the value ${JSON.stringify(v)} is listed ${before === c ? 'twice' : `for both ${before} and ${c}`}`);
      else seen.set(v, c);
    }
  }
  const ignored = new Set(ignoreLabels.map((l) => l.normalize('NFC').trim()));
  for (const v of seen.keys()) if (ignored.has(v)) out.push(`${at}.values: ${JSON.stringify(v)} is also an area to ignore (matching.ignoreLabels); a value is a cell class or an area to ignore, not both`);
  if (p.matching === 'same-class' && p.primary === 'class-agreement') {
    out.push(`${at}.primary: with same-class matching every matched pair agrees on class, so class agreement cannot be primary`);
  }
  return out;
}

/** The plan's cell classes in words, for the results page. */
export function cellClassWords(p: CellClassPlan): string[] {
  const list = (xs: readonly string[]) => (xs.length === 0 ? 'none' : xs.map((x) => `“${x}”`).join(', '));
  return [
    `Each cell’s class is read from properties.${p.property}: positive ${list(p.values.positive)}; negative ${list(p.values.negative)}; excluded ${list(p.values.excluded)}.`,
    p.matching === 'class-blind'
      ? 'Cells are matched by position only (class-blind); the class agreement of the matched pairs is reported beside it.'
      : 'A product cell matches a reference cell only when both have the same class (same-class matching).',
    'The index of a slide is its positive cells over its positive and negative cells, in percent; excluded cells are left out of it.',
  ];
}
