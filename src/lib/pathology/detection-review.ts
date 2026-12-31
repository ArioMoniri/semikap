/**
 * Reviewing a product's detections on a slide (#370): a list of classes with
 * colours and markers, and a review that steps through each detection or
 * region and records a decision on it (accept, reject, or relabel to a
 * class), each as a change with who made it and when, which can be undone.
 *
 * - The review never edits the detections, the overlay file or any study:
 *   decisions are kept beside them and saved as their own file
 *   ({@link reviewFile}). A locked study's results are not touched.
 * - The file names the layer by its place ("Product 1") and holds item
 *   numbers, classes and decisions: no file name, product name or slide id.
 *
 * Pure: no DOM.
 */
import type { Marker } from './vector-layer';

/** How the detection under review is outlined on the slide: white, dashed. */
export const CURRENT_STYLE = { color: '#ffffff', lineDash: '4,3', lineWidth: 2, marker: 'circle' as Marker };

/** One class a detection can be given. */
export interface ReviewClass {
  name: string;
  /** "#rrggbb". */
  color: string;
  marker: Marker;
}

/** Okabe–Ito colours (colour-blind safe), in order, for new classes. */
const CLASS_COLOURS = ['#0072b2', '#d55e00', '#009e73', '#cc79a7', '#e69f00', '#56b4e9', '#f0e442'] as const;
const MARKERS: readonly Marker[] = ['circle', 'square', 'diamond', 'triangle'];
/** Classes a list holds at most. */
export const MAX_CLASSES = 16;

/** The next class for a list: the next colour and marker, named "Class n". */
export function newClass(list: readonly ReviewClass[]): ReviewClass {
  const n = list.length;
  return { name: `Class ${n + 1}`, color: CLASS_COLOURS[n % CLASS_COLOURS.length]!, marker: MARKERS[n % MARKERS.length]! };
}

export const DEFAULT_CLASSES: readonly ReviewClass[] = [newClass([]), newClass([newClass([])])];

const CLASS_FORMAT = 'tamias.class-list.v1';

/** A class list as a file. */
export function classListFile(list: readonly ReviewClass[]): string {
  return `${JSON.stringify({ format: CLASS_FORMAT, classes: list.map(({ name, color, marker }) => ({ name, color, marker })) }, null, 2)}\n`;
}

/** Read a class list file. Throws with the reason it cannot be used. */
export function parseClassList(text: string): ReviewClass[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('The class list is not valid JSON.');
  }
  const o = raw as { format?: unknown; classes?: unknown };
  if (!o || typeof o !== 'object' || o.format !== CLASS_FORMAT || !Array.isArray(o.classes)) {
    throw new Error(`The file is not a class list (it needs "format": "${CLASS_FORMAT}" and a "classes" list).`);
  }
  if (o.classes.length === 0 || o.classes.length > MAX_CLASSES) throw new Error(`A class list holds 1 to ${MAX_CLASSES} classes; this one has ${o.classes.length}.`);
  const out = o.classes.map((c: unknown, i: number): ReviewClass => {
    const k = (c ?? {}) as { name?: unknown; color?: unknown; marker?: unknown };
    const name = typeof k.name === 'string' ? k.name.trim() : '';
    if (!name || name.length > 60) throw new Error(`Class ${i + 1} needs a name of 1 to 60 characters.`);
    if (typeof k.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(k.color)) throw new Error(`Class ${i + 1} ("${name}") needs a colour as #rrggbb.`);
    const marker = (MARKERS as readonly unknown[]).includes(k.marker) ? (k.marker as Marker) : MARKERS[i % MARKERS.length]!;
    return { name, color: k.color.toLowerCase(), marker };
  });
  const names = out.map((c) => c.name.toLowerCase());
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) throw new Error(`Two classes are named "${out[names.indexOf(twice)]!.name}".`);
  return out;
}

/** What a reviewer decided about one detection. `cls` is a class's index, for a relabel. */
export type Decision = { action: 'accept' } | { action: 'reject' } | { action: 'relabel'; cls: number };

/** One change to the review: a decision made, changed or taken back. */
export interface Change {
  /** The detection's number in its layer, from 0. */
  item: number;
  before: Decision | null;
  after: Decision | null;
  /** The reader's name, as entered on this device. */
  author: string;
  /** ISO 8601. */
  at: string;
}

export interface ReviewSummary {
  accepted: number;
  rejected: number;
  relabelled: number;
  /** Not decided yet. */
  open: number;
}

const same = (a: Decision | null, b: Decision | null) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The decisions on one layer's `count` detections, and the changes that made
 * them, in order. An undo is itself kept as a change (the decision put back),
 * so the list says everything that happened.
 */
export class DetectionReview {
  private readonly decisions: (Decision | null)[];
  readonly changes: Change[] = [];
  /** Changes that can still be undone, newest last (indices into `changes`). */
  private readonly undoable: number[] = [];

  constructor(
    readonly count: number,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    if (!(Number.isInteger(count) && count >= 0)) throw new Error('A review needs a whole number of detections.');
    this.decisions = new Array<Decision | null>(count).fill(null);
  }

  decision(item: number): Decision | null {
    return this.decisions[item] ?? null;
  }

  /** Decide about a detection; returns the change, or null when it is the decision it already had. */
  decide(item: number, after: Decision | null, author: string): Change | null {
    if (!(Number.isInteger(item) && item >= 0 && item < this.count)) throw new Error(`There is no detection ${item + 1}.`);
    if (!author.trim()) throw new Error('Enter your name as the reader first: each decision records who made it.');
    const before = this.decisions[item]!;
    if (same(before, after)) return null;
    this.decisions[item] = after;
    const change = { item, before, after, author: author.trim(), at: this.now() };
    this.changes.push(change);
    this.undoable.push(this.changes.length - 1);
    return change;
  }

  /** Take back the last decision not yet undone: the detection gets the decision it had before. Returns that change, or null. */
  undo(author: string): Change | null {
    const k = this.undoable.pop();
    if (k === undefined) return null;
    const last = this.changes[k]!;
    this.decisions[last.item] = last.before;
    const change = { item: last.item, before: last.after, after: last.before, author: author.trim() || last.author, at: this.now() };
    this.changes.push(change);
    return change;
  }

  canUndo(): boolean {
    return this.undoable.length > 0;
  }

  summary(): ReviewSummary {
    const s = { accepted: 0, rejected: 0, relabelled: 0, open: 0 };
    for (const d of this.decisions) {
      if (!d) s.open++;
      else if (d.action === 'accept') s.accepted++;
      else if (d.action === 'reject') s.rejected++;
      else s.relabelled++;
    }
    return s;
  }

  /** The next detection after `from` (or before it, `step` −1), wrapping; with `open`, the next not decided. Null when there is none. */
  next(from: number, step: 1 | -1 = 1, open = false): number | null {
    for (let i = 1; i <= this.count; i++) {
      const k = (((from + step * i) % this.count) + this.count) % this.count;
      if (!open || !this.decisions[k]) return k;
    }
    return null;
  }

  /** Every decision made, by item. */
  decided(): { item: number; decision: Decision }[] {
    const out: { item: number; decision: Decision }[] = [];
    this.decisions.forEach((d, item) => d && out.push({ item, decision: d }));
    return out;
  }
}

const REVIEW_FORMAT = 'tamias.detection-review.v1';

/** The review as a file: the layer by its place, the classes, each decision and every change. */
export function reviewFile(r: DetectionReview, layer: string, classes: readonly ReviewClass[]): string {
  const name = (d: Decision | null) => (d ? (d.action === 'relabel' ? { action: d.action, class: classes[d.cls]?.name ?? `Class ${d.cls + 1}` } : { action: d.action }) : null);
  return `${JSON.stringify(
    {
      format: REVIEW_FORMAT,
      layer,
      detections: r.count,
      classes: classes.map(({ name, color, marker }) => ({ name, color, marker })),
      summary: r.summary(),
      decisions: r.decided().map(({ item, decision }) => ({ item, ...name(decision) })),
      changes: r.changes.map((c) => ({ item: c.item, before: name(c.before), after: name(c.after), author: c.author, at: c.at })),
    },
    null,
    2,
  )}\n`;
}
