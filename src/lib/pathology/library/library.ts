// Local slide library for Pathology (#377): the slides a person works on,
// grouped into studies, with a worklist status, tags and AI scores for
// ordering by priority.
//
// A slide is kept by its SHA-256 and its neutral name (`slide-<sha>`,
// neutral-name.ts) with its format, size, pixel size and µm/px: never its file
// name, a path, or anything from its label or header. Kept per profile in
// profile data (IndexedDB through `profileScope`), so deleting the profile
// deletes it; nothing leaves the device.
//
// The pure functions take and return a list; the store functions below read
// and write it in one transaction.

import { profileDataKV, updateKey, type AsyncKV } from '../../state/profile-data';
import { profileScope } from '../../workspace/profiles';
import { neutralSlideName } from '../neutral-name';
import { maxOf } from '../../stats/extent';
import type { PathologyRunOutput } from '../../../types';
import type { PathologyFormat } from '../../../types/pathology';

const LIBRARY_SCHEMA = 'tamias.slide-library.v1' as const;

export type WorklistStatus = 'todo' | 'in-review' | 'done';
export const WORKLIST_STATUSES: readonly WorklistStatus[] = ['todo', 'in-review', 'done'];
export const STATUS_LABELS: Record<WorklistStatus, string> = { todo: 'To do', 'in-review': 'In review', done: 'Done' };

/** How a slide's score was taken from a model's output. */
export type ScoreRule = 'labelled-share' | 'highest-score';
export const SCORE_RULE_LABELS: Record<ScoreRule, string> = {
  'labelled-share': 'share of the region labelled',
  'highest-score': 'highest score',
};

export interface ModelRef {
  name: string;
  version: string;
  sha256: string;
}

export interface SlideScore {
  /** `name@version#sha12`: one score per model version per slide. */
  key: string;
  model: ModelRef;
  /** 0 to 1. */
  value: number;
  rule: ScoreRule;
  at: string;
}

export interface LibrarySlide {
  sha256: string;
  /** `slide-` and the first 12 hex digits of the SHA-256. */
  name: string;
  format: PathologyFormat;
  bytes: number;
  width: number | null;
  height: number | null;
  mpp: number | null;
  /** Typed by the user; null: not in a study. */
  study: string | null;
  tags: string[];
  status: WorklistStatus;
  scores: SlideScore[];
  addedAt: string;
  updatedAt: string;
}

export interface NewSlide {
  sha256: string;
  format: PathologyFormat;
  bytes: number;
  width?: number | null;
  height?: number | null;
  mpp?: number | null;
  study?: string | null;
  tags?: string[];
}

class LibraryError extends Error {}

const isSha = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);

/** A study name or tag as kept: trimmed, spaces collapsed, at most 60 characters. */
function cleanLabel(s: string): string {
  return s.replace(/\s+/g, ' ').trim().slice(0, 60);
}

export function modelKey(m: ModelRef): string {
  return `${m.name}@${m.version}#${m.sha256.slice(0, 12)}`;
}

/** The list with the slide added, or its study and tags merged in when it is already there. */
export function addSlide(list: readonly LibrarySlide[], s: NewSlide, now: string): LibrarySlide[] {
  if (!isSha(s.sha256)) throw new LibraryError('A slide is kept by its SHA-256, which is not ready yet.');
  const study = s.study ? cleanLabel(s.study) || null : null;
  const tags = [...new Set((s.tags ?? []).map(cleanLabel).filter(Boolean))];
  const old = list.find((x) => x.sha256 === s.sha256);
  if (old) {
    return list.map((x) =>
      x === old ? { ...x, study: study ?? x.study, tags: [...new Set([...x.tags, ...tags])], updatedAt: now } : x
    );
  }
  return [
    ...list,
    {
      sha256: s.sha256,
      name: neutralSlideName(s.sha256),
      format: s.format,
      bytes: s.bytes,
      width: s.width ?? null,
      height: s.height ?? null,
      mpp: s.mpp ?? null,
      study,
      tags,
      status: 'todo',
      scores: [],
      addedAt: now,
      updatedAt: now,
    },
  ];
}

function change(list: readonly LibrarySlide[], sha256: string, now: string, fn: (s: LibrarySlide) => Partial<LibrarySlide>): LibrarySlide[] {
  if (!list.some((s) => s.sha256 === sha256)) throw new LibraryError('That slide is not in the library.');
  return list.map((s) => (s.sha256 === sha256 ? { ...s, ...fn(s), updatedAt: now } : s));
}

export const setStatus = (list: readonly LibrarySlide[], sha256: string, status: WorklistStatus, now: string) =>
  change(list, sha256, now, () => ({ status }));

export const setStudy = (list: readonly LibrarySlide[], sha256: string, study: string | null, now: string) =>
  change(list, sha256, now, () => ({ study: study ? cleanLabel(study) || null : null }));

export const addTag = (list: readonly LibrarySlide[], sha256: string, tag: string, now: string) =>
  change(list, sha256, now, (s) => ({ tags: cleanLabel(tag) ? [...new Set([...s.tags, cleanLabel(tag)])] : s.tags }));

export const removeTag = (list: readonly LibrarySlide[], sha256: string, tag: string, now: string) =>
  change(list, sha256, now, (s) => ({ tags: s.tags.filter((t) => t !== tag) }));

export const removeSlide = (list: readonly LibrarySlide[], sha256: string): LibrarySlide[] => list.filter((s) => s.sha256 !== sha256);

/** The list with a model's score on a slide recorded; the same model version replaces its earlier score. */
export function recordScore(
  list: readonly LibrarySlide[],
  sha256: string,
  score: { model: ModelRef; value: number; rule: ScoreRule },
  now: string
): LibrarySlide[] {
  if (!Number.isFinite(score.value) || score.value < 0 || score.value > 1) throw new LibraryError('A score must be between 0 and 1.');
  const key = modelKey(score.model);
  return change(list, sha256, now, (s) => ({
    scores: [...s.scores.filter((x) => x.key !== key), { key, model: score.model, value: score.value, rule: score.rule, at: now }],
  }));
}

/** A slide score from a run in the app: the labelled share for a label mask, else the highest score. */
export function runScore(output: Pick<PathologyRunOutput, 'kind' | 'buffer' | 'transparentLabel' | 'patches'>): { value: number; rule: ScoreRule } | null {
  if (output.patches?.length) {
    return { value: Math.max(0, Math.min(1, maxOf(output.patches.map((p) => p.score)))), rule: 'highest-score' };
  }
  if (output.kind === 'heatmap') {
    if (!output.buffer.length) return null;
    let max = 0;
    for (const v of output.buffer) if (v > max) max = v;
    return { value: max / 255, rule: 'highest-score' };
  }
  if (!output.buffer.length) return null;
  let labelled = 0;
  for (const v of output.buffer) if (v !== output.transparentLabel) labelled += 1;
  return { value: labelled / output.buffer.length, rule: 'labelled-share' };
}

/**
 * A slide score from a result JSON this app exported
 * (`tamias-pathology-result`, pathology/export.ts). Null when the file holds
 * no score (a heatmap's scores are in its PNG, not in the JSON).
 */
export function scoreFromResultJson(v: unknown): { sha256: string; model: ModelRef; value: number; rule: ScoreRule } | null {
  const j = v as {
    format?: string;
    slide?: { sha256?: unknown };
    model?: { name?: unknown; version?: unknown; sha256?: unknown };
    result?: { width?: number; height?: number; transparentLabel?: number | null; labelCounts?: Record<string, number>; patches?: { score?: number }[] };
  } | null;
  if (!j || j.format !== 'tamias-pathology-result') throw new LibraryError('This is not a result JSON exported by TAMIAS.');
  const sha256 = j.slide?.sha256;
  if (!isSha(sha256)) throw new LibraryError('The result JSON has no slide SHA-256.');
  const m = j.model ?? {};
  if (typeof m.name !== 'string' || typeof m.sha256 !== 'string') throw new LibraryError('The result JSON names no model.');
  const model: ModelRef = { name: m.name, version: typeof m.version === 'string' ? m.version : 'unknown', sha256: m.sha256 };
  const r = j.result ?? {};
  const scores = (r.patches ?? []).map((p) => p.score).filter((s): s is number => typeof s === 'number' && Number.isFinite(s));
  if (scores.length) return { sha256, model, value: Math.max(0, Math.min(1, maxOf(scores))), rule: 'highest-score' };
  if (r.labelCounts && r.width && r.height) {
    const total = r.width * r.height;
    let unlabelled = 0;
    for (const [k, n] of Object.entries(r.labelCounts)) if (r.transparentLabel !== null && r.transparentLabel !== undefined && Number(k) === r.transparentLabel) unlabelled += n;
    return { sha256, model, value: total > 0 ? (total - unlabelled) / total : 0, rule: 'labelled-share' };
  }
  return null;
}

export interface LibraryFilter {
  /** Matches the neutral name, the study or a tag (case ignored). */
  query?: string;
  study?: string | null;
  tag?: string | null;
  status?: WorklistStatus | null;
  format?: PathologyFormat | null;
}

export function filterSlides(list: readonly LibrarySlide[], f: LibraryFilter): LibrarySlide[] {
  const q = (f.query ?? '').trim().toLowerCase();
  return list.filter(
    (s) =>
      (!q || s.name.includes(q) || (s.study ?? '').toLowerCase().includes(q) || s.tags.some((t) => t.toLowerCase().includes(q))) &&
      (!f.study || s.study === f.study) &&
      (!f.tag || s.tags.includes(f.tag)) &&
      (!f.status || s.status === f.status) &&
      (!f.format || s.format === f.format)
  );
}

export type LibraryOrder = { by: 'added' } | { by: 'name' } | { by: 'status' } | { by: 'score'; model: string };

/**
 * The list in order. By score: highest first, slides without a score from
 * that model last (by when they were added); ties by when they were added.
 */
export function orderSlides(list: readonly LibrarySlide[], o: LibraryOrder): LibrarySlide[] {
  const added = (a: LibrarySlide, b: LibrarySlide) => a.addedAt.localeCompare(b.addedAt) || a.sha256.localeCompare(b.sha256);
  const out = [...list];
  if (o.by === 'name') return out.sort((a, b) => a.name.localeCompare(b.name));
  if (o.by === 'status') return out.sort((a, b) => WORKLIST_STATUSES.indexOf(a.status) - WORKLIST_STATUSES.indexOf(b.status) || added(a, b));
  if (o.by === 'score') {
    const score = (s: LibrarySlide) => s.scores.find((x) => x.key === o.model)?.value ?? null;
    return out.sort((a, b) => {
      const x = score(a);
      const y = score(b);
      if (x === null && y === null) return added(a, b);
      if (x === null) return 1;
      if (y === null) return -1;
      return y - x || added(a, b);
    });
  }
  return out.sort(added);
}

/** Models with a score on at least one slide, by key, with how many slides. */
export function scoredModels(list: readonly LibrarySlide[]): { key: string; model: ModelRef; slides: number }[] {
  const m = new Map<string, { key: string; model: ModelRef; slides: number }>();
  for (const s of list) for (const x of s.scores) m.set(x.key, { key: x.key, model: x.model, slides: (m.get(x.key)?.slides ?? 0) + 1 });
  return [...m.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export const studiesOf = (list: readonly LibrarySlide[]) => [...new Set(list.map((s) => s.study).filter((s): s is string => !!s))].sort();
export const tagsOf = (list: readonly LibrarySlide[]) => [...new Set(list.flatMap((s) => s.tags))].sort();

// ---------------------------------------------------------------- store

const KEY = 'tamias.data.slide-library.v1';
const keyFor = (profileId: string) => profileScope(profileId).key(KEY);
const kv = (store?: AsyncKV) => store ?? profileDataKV();

function isSlide(v: unknown): v is LibrarySlide {
  const s = v as Partial<LibrarySlide> | null;
  return !!s && isSha(s.sha256) && typeof s.name === 'string' && Array.isArray(s.tags) && Array.isArray(s.scores) && WORKLIST_STATUSES.includes(s.status as WorklistStatus);
}

function slidesIn(v: unknown): LibrarySlide[] {
  const box = v as { schema?: string; slides?: unknown } | null;
  return box && box.schema === LIBRARY_SCHEMA && Array.isArray(box.slides) ? box.slides.filter(isSlide) : [];
}

/** Fired on `globalThis` (detail: the profile id) after the library changes. */
export const LIBRARY_EVENT = 'tamias:slide-library';

export async function listLibrary(profileId: string, store?: AsyncKV): Promise<LibrarySlide[]> {
  return slidesIn(await kv(store).get(keyFor(profileId)));
}

/** Change the profile's library in one transaction. */
export async function updateLibrary(profileId: string, fn: (list: LibrarySlide[]) => LibrarySlide[], store?: AsyncKV): Promise<void> {
  let failure: unknown = null;
  await updateKey(kv(store), keyFor(profileId), (v) => {
    try {
      return { schema: LIBRARY_SCHEMA, slides: fn(slidesIn(v)) };
    } catch (e) {
      failure = e;
      return v === null ? undefined : v;
    }
  });
  if (failure) throw failure;
  const g = globalThis as { dispatchEvent?: (e: Event) => boolean };
  if (typeof g.dispatchEvent === 'function' && typeof CustomEvent === 'function') g.dispatchEvent(new CustomEvent(LIBRARY_EVENT, { detail: profileId }));
}
