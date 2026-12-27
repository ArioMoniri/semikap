/**
 * Library › Models (UX spec §3.5): one list of every model a profile has,
 * whatever it is and wherever it came from.
 *
 *  - Task models for Radiology (the registry in ./registry),
 *  - task models for Pathology (./pathology-models),
 *  - foundation models: encoders, world models and vision-language models
 *    (the index in ./catalog).
 *
 * The three stores keep their formats; this module only reads them, merges
 * them into rows, filters them by kind and search text, and works out which
 * comparisons and monitored models name a model before it is removed.
 * Models kept in browser storage before Library existed (the Model picker's
 * old "Cached models" list) are added to the registry on read by
 * `migrateCachedModels`; nothing is ever removed by it.
 *
 * Pure apart from `migrateCachedModels` (which reads bytes through the
 * function it is given), so it is unit-tested: tests/library.test.ts.
 */

import { profileScope, type KVStore } from '../workspace/profiles';
import { visibleCachedModels } from '../state/model-cache-index';
import type { ModelManifest } from '../../types';
import { licenseAttention } from '../foundation/manifest';
import { ATTENTION_TEXT, flagsFromSpdx, type FoundationRegistryEntry } from './catalog';
import type { PathologyRegistryEntry } from './pathology-models';
import { entrySource, getEntry, listRegistry, MODEL_SOURCE_LABELS, registerModel, type RegistryEntry } from './registry';
import { validateOnnx } from './onnx-validate';
import { LIBRARY_KINDS, KIND_LABELS, type LibraryKind } from '../ui/library-route';

// ---------------------------------------------------------------- kinds


/** The viewer a task model runs in; foundation models run on a radiology series. */
export type LibraryViewer = 'radiology' | 'pathology';

export type CheckState = 'passed' | 'warnings' | 'failed' | 'not-checked';

export interface LibraryModel {
  /** SHA-256 of the model file (for Transformers.js folders, a fingerprint). */
  key: string;
  family: 'task' | 'foundation';
  kind: LibraryKind;
  viewer: LibraryViewer;
  name: string;
  version: string;
  /** One phrase: "Segmentation, CT", "Image encoder", "Patch classification". */
  what: string;
  license: string;
  /** Restrictions to show: "non-commercial", "gated", "no derivatives". */
  licenseFlags: string[];
  /** How it came in, as shown. */
  sourceLabel: string;
  sourceUrl?: string;
  hfRepo?: string;
  addedAt: string;
  check: CheckState;
  /** A made-up model that comes with the app (the foundation toy demo). */
  toyDemo: boolean;
  /** Earlier `name@version` ids of the same file (added again under another name). */
  aliases: string[];
  entry?: RegistryEntry;
  pathology?: PathologyRegistryEntry;
  foundation?: FoundationRegistryEntry;
}

function checkOf(v: RegistryEntry['validation']): CheckState {
  if (!v.ok || v.errorCount > 0) return 'failed';
  return v.warningCount > 0 ? 'warnings' : 'passed';
}

const PATHOLOGY_KIND: Record<PathologyRegistryEntry['task'], LibraryKind> = {
  segmentation: 'segmentation',
  classification: 'classification',
  heatmap: 'classification',
  detection: 'detection',
  'instance-segmentation': 'segmentation',
};

const PATHOLOGY_WHAT: Record<PathologyRegistryEntry['task'], string> = {
  segmentation: 'Patch segmentation',
  classification: 'Patch classification',
  heatmap: 'Patch heatmap',
  detection: 'Patch detection',
  'instance-segmentation': 'Patch instance segmentation',
};

const FOUNDATION_WHAT: Record<FoundationRegistryEntry['task'], string> = {
  embedding: 'Image encoder',
  'world-model': 'World model (JEPA)',
  vlm: 'Vision-language model',
};

/** Names the foundation toy demo gives its encoders (lib/foundation/toy-demo.ts). */
const TOY_SUFFIX = ' (toy demo)';

/** Where a model that is part of the app comes from, in the table and in Details alike. */
const COMES_WITH_APP = 'Comes with the app';

function fromRegistry(e: RegistryEntry): LibraryModel {
  const modality = e.modality && e.modality !== 'Other' ? `, ${e.modality}` : '';
  const boxes = e.task === 'detection';
  return {
    key: e.hash,
    family: 'task',
    kind: boxes ? 'detection' : 'segmentation',
    // An instance segmenter is listed with the segmentation models.
    viewer: 'radiology',
    name: e.name,
    version: e.version,
    what: `${boxes ? 'Box detection' : e.task === 'instance-segmentation' ? 'Instance segmentation' : 'Segmentation'}${modality}`,
    license: e.license || 'Not stated',
    licenseFlags: flagsFromSpdx(e.license ?? ''),
    sourceLabel: MODEL_SOURCE_LABELS[entrySource(e)],
    ...(e.sourceUrl ? { sourceUrl: e.sourceUrl } : {}),
    addedAt: e.addedAt,
    check: checkOf(e.validation),
    toyDemo: false,
    aliases: e.aliases ?? [],
    entry: e,
  };
}

function fromPathology(e: PathologyRegistryEntry): LibraryModel {
  return {
    key: e.hash,
    family: 'task',
    kind: PATHOLOGY_KIND[e.task] ?? 'classification',
    viewer: 'pathology',
    name: e.name,
    version: e.version,
    what: PATHOLOGY_WHAT[e.task] ?? 'Patch model',
    license: e.license || 'Not stated',
    licenseFlags: flagsFromSpdx(e.license ?? ''),
    sourceLabel: 'Pathology',
    addedAt: e.addedAt,
    check: checkOf(e.validation),
    toyDemo: false,
    aliases: e.aliases ?? [],
    pathology: e,
  };
}

function fromFoundation(e: FoundationRegistryEntry): LibraryModel {
  return {
    key: e.hash,
    family: 'foundation',
    kind: e.task === 'vlm' ? 'vlm' : 'encoder',
    viewer: 'radiology',
    name: e.name,
    version: e.version,
    what: FOUNDATION_WHAT[e.task] ?? 'Foundation model',
    license: e.license.spdx ?? e.license.name,
    licenseFlags: licenseAttention(e.license).map((w) => ATTENTION_TEXT[w.kind] ?? w.kind),
    sourceLabel: e.hfRepo ? 'Hugging Face' : e.name.endsWith(TOY_SUFFIX) ? COMES_WITH_APP : 'Files',
    ...(e.hfRepo ? { hfRepo: e.hfRepo } : {}),
    ...(e.license.url ? { sourceUrl: e.license.url } : {}),
    addedAt: e.addedAt,
    check: 'not-checked',
    toyDemo: e.name.endsWith(TOY_SUFFIX),
    aliases: [],
    foundation: e,
  };
}

/**
 * One list of the profile's models, newest first. A file listed in more than
 * one store (the same bytes added as two kinds) is shown once per store.
 */
export function libraryModels(input: {
  registry: readonly RegistryEntry[];
  pathology?: readonly PathologyRegistryEntry[];
  foundation?: readonly FoundationRegistryEntry[];
}): LibraryModel[] {
  const rows = [
    ...input.registry.map(fromRegistry),
    ...(input.pathology ?? []).map(fromPathology),
    ...(input.foundation ?? []).map(fromFoundation),
  ];
  const seen = new Set<string>();
  const out: LibraryModel[] = [];
  for (const r of rows) {
    const id = `${r.family}:${r.viewer}:${r.key}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(r);
  }
  return out.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
}

/** How many models of each kind. */
export function kindCounts(models: readonly LibraryModel[]): Record<LibraryKind, number> {
  const out = Object.fromEntries(LIBRARY_KINDS.map((k) => [k, 0])) as Record<LibraryKind, number>;
  for (const m of models) out[m.kind] += 1;
  return out;
}

/** The kinds that have models: only those get a chip. */
export function shownKinds(models: readonly LibraryModel[]): LibraryKind[] {
  const n = kindCounts(models);
  return LIBRARY_KINDS.filter((k) => n[k] > 0);
}

function matches(m: LibraryModel, q: string): boolean {
  return [m.name, m.version, m.what, KIND_LABELS[m.kind], m.license, m.hfRepo ?? '', m.entry?.modality ?? '']
    .join(' ')
    .toLowerCase()
    .includes(q);
}

/** Models of the chosen kinds (all when none is chosen) whose name or details contain the search text. */
export function filterLibrary(models: readonly LibraryModel[], kinds: readonly LibraryKind[], query: string): LibraryModel[] {
  const q = query.trim().toLowerCase();
  return models.filter((m) => (kinds.length === 0 || kinds.includes(m.kind)) && (!q || matches(m, q)));
}

// ---------------------------------------------------------------- Review's picker

/** The models a viewer can run: Radiology runs its task models and foundation models; Pathology its patch models. */
export function modelsForViewer(models: readonly LibraryModel[], viewer: LibraryViewer): LibraryModel[] {
  return models.filter((m) => m.viewer === viewer);
}

/**
 * What Review's Run picker lists: with no search text, the models used most
 * recently (then the newest added) up to `limit`; with text, every match.
 */
export function pickerModels(
  models: readonly LibraryModel[],
  opts: { recent: readonly string[]; query: string; limit?: number }
): LibraryModel[] {
  const q = opts.query.trim();
  if (q) return filterLibrary(models, [], q);
  const rank = (m: LibraryModel) => {
    const i = opts.recent.indexOf(m.key);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  return [...models]
    .sort((a, b) => rank(a) - rank(b) || b.addedAt.localeCompare(a.addedAt))
    .slice(0, opts.limit ?? 5);
}

const RECENT_KEY = 'tamias.library.recent.v1';
const MAX_RECENT = 20;

function defaultStore(): KVStore | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* sandboxed */
  }
  return null;
}

/** Keys of the models the profile used, most recent first. */
export function recentModelKeys(profileId: string, store: KVStore | null = defaultStore()): string[] {
  try {
    const parsed = JSON.parse(store?.getItem(profileScope(profileId).key(RECENT_KEY)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

/** Record that the profile used a model (loaded it in Review). */
export function markModelUsed(profileId: string, key: string, store: KVStore | null = defaultStore()): void {
  try {
    const next = [key, ...recentModelKeys(profileId, store).filter((k) => k !== key)].slice(0, MAX_RECENT);
    store?.setItem(profileScope(profileId).key(RECENT_KEY), JSON.stringify(next));
  } catch {
    /* storage full or blocked: the picker falls back to the newest models */
  }
}

/** Forget a removed model in the recent list. */
export function forgetModelUse(profileId: string, key: string, store: KVStore | null = defaultStore()): void {
  const keys = recentModelKeys(profileId, store);
  if (!keys.includes(key)) return;
  try {
    store?.setItem(profileScope(profileId).key(RECENT_KEY), JSON.stringify(keys.filter((k) => k !== key)));
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------- Details

/** The words on the Details button that runs a model in Review. */
export function tryLabel(m: Pick<LibraryModel, 'viewer' | 'toyDemo'>, open: { series: boolean; slide: boolean }): string {
  if (m.viewer === 'pathology') return open.slide ? 'Try on the open slide' : 'Try in Review';
  if (open.series) return 'Try on the open series';
  return m.toyDemo ? 'Try on the example images' : 'Try in Review';
}

/** Where a model's file is kept, as Details says it. */
export function storedWhere(
  m: Pick<LibraryModel, 'family' | 'toyDemo'>,
  state: { inBrowser: boolean; loaded?: boolean; bundled?: boolean }
): string {
  if (m.toyDemo) return COMES_WITH_APP;
  if (state.inBrowser) return 'Browser storage on this device';
  if (state.bundled) return COMES_WITH_APP;
  if (m.family === 'foundation' && state.loaded) return 'In memory until the page is closed';
  return 'Not on this device; add its files again to run it';
}

export interface ModelUsage {
  /** Names of saved comparisons that include the model. */
  comparisons: string[];
  /** Monitored models with the same name. */
  monitored: string[];
}

const norm = (s: string) => s.trim().toLowerCase();
const nameOf = (id: string) => (id.includes('@') ? id.slice(0, id.lastIndexOf('@')) : id);

/**
 * Which saved comparisons and monitored models use a model. A comparison uses
 * it when one of its benchmark records ran this file (by SHA-256, through
 * `recordHashes`), or when it names the model by any name the file has had in
 * this Library (`name@version` ids in benchmark records, or the trace's own
 * id); any version of those names counts, since imported results carry their
 * own version. Monitoring records name the AI model by name only. The warning
 * errs on the side of naming one too many.
 */
export function modelUsage(
  m: Pick<LibraryModel, 'key' | 'name' | 'version'> & { aliases?: readonly string[] },
  comparisons: readonly {
    name: string;
    models: readonly { id: string; name: string }[];
    results?: { store: string; recordIds?: readonly string[] };
  }[],
  monitored: readonly string[],
  recordHashes: ReadonlyMap<string, string> = new Map()
): ModelUsage {
  const names = new Set([m.name, ...(m.aliases ?? []).map(nameOf)].map(norm));
  const usesIt = (x: { id: string; name: string }) => names.has(norm(nameOf(x.id))) || names.has(norm(x.name));
  const ranIt = (c: (typeof comparisons)[number]) =>
    c.results?.store === 'benchmark-records' && (c.results.recordIds ?? []).some((id) => recordHashes.get(id) === m.key);
  return {
    comparisons: comparisons.filter((c) => c.models.some(usesIt) || ranIt(c)).map((c) => c.name),
    monitored: [...new Set(monitored.filter((x) => names.has(norm(x))))],
  };
}

/** The sentence the remove confirmation shows. */
export function usageSentence(u: ModelUsage): string {
  const parts: string[] = [];
  const list = (xs: string[]) => (xs.length <= 2 ? xs.map((x) => `“${x}”`).join(' and ') : `“${xs[0]}”, “${xs[1]}” and ${xs.length - 2} more`);
  if (u.comparisons.length) {
    parts.push(`${u.comparisons.length === 1 ? 'comparison' : `${u.comparisons.length} comparisons`} ${list(u.comparisons)}`);
  }
  if (u.monitored.length) parts.push(`monitored model ${list(u.monitored)}`);
  if (!parts.length) return 'No comparison or monitored model uses it.';
  return `Used by ${parts.join(' and ')}. They keep their results.`;
}

// ---------------------------------------------------------------- migration

/** A model in the browser's model cache (lib/fs/opfs.ts CachedModelMeta). */
export interface CachedModel {
  hash: string;
  name: string;
  cachedAt: string;
  manifest: ModelManifest;
}

/**
 * The cached models the profile can see (the old "Cached models" list) that
 * are not in its registry yet.
 */
export function unlistedCachedModels<T extends CachedModel>(
  profileId: string,
  cached: readonly T[],
  store: KVStore | null = defaultStore()
): T[] {
  const registry = listRegistry(profileId, store);
  // An ensemble's member files belong to its entry: they are not models of their own.
  const listed = new Set([...registry.map((e) => e.hash), ...registry.flatMap((e) => (e.manifest?.ensemble?.members ?? []).map((m) => m.sha256))]);
  return visibleCachedModels(cached, profileId, store).filter((m) => !listed.has(m.hash));
}

/**
 * The size of each Library model's kept files, by its key: a file's own size, and for an
 * ensemble the sum of its members' when every member is kept.
 */
export function librarySizes(
  registry: readonly Pick<RegistryEntry, 'hash' | 'manifest'>[],
  cached: readonly { hash: string; bytes: number }[]
): Map<string, number> {
  const sizes = new Map(cached.map((c) => [c.hash, c.bytes]));
  for (const e of registry) {
    const members = e.manifest?.ensemble?.members;
    if (!members) continue;
    const each = members.map((m) => sizes.get(m.sha256));
    if (each.every((n) => n !== undefined)) sizes.set(e.hash, each.reduce((a, n) => a! + n!, 0)!);
  }
  return sizes;
}

/**
 * Add the profile's cached models to its registry, so Library and Review's
 * picker list them. Each file is read and checked like a new model; one that
 * cannot be read is left where it is (and listed again on a later try).
 * Never removes or rewrites an entry; returns how many were added.
 */
export async function migrateCachedModels(
  profileId: string,
  cached: readonly CachedModel[],
  readBytes: (hash: string) => Promise<Uint8Array | null>,
  store: KVStore | null = defaultStore()
): Promise<number> {
  let added = 0;
  for (const m of unlistedCachedModels(profileId, cached, store)) {
    const bytes = await readBytes(m.hash).catch(() => null);
    if (!bytes) continue;
    // Checking a model parses its whole graph: give the page a turn first.
    await new Promise((r) => setTimeout(r, 0));
    // Added meanwhile (the Add model sheet, a model loaded in Review): that entry stays as it is.
    if (getEntry(profileId, m.hash, store)) continue;
    try {
      registerModel(
        profileId,
        { hash: m.hash, manifest: m.manifest, validation: validateOnnx(bytes), source: 'viewer', addedAt: m.cachedAt },
        store
      );
      added += 1;
    } catch (e) {
      console.warn(`[TAMIAS] Could not add the cached model ${m.name} to Library:`, e);
    }
  }
  return added;
}

// ---------------------------------------------------------------- inputs and outputs

function tensorText(t: { name: string; elemTypeName: string; shape: (number | string)[] }): string {
  return `${t.name} [${t.shape.join('×')}] ${t.elemTypeName}`.trim();
}

function validationIO(v: RegistryEntry['validation']): { inputs: string; outputs: string } {
  return {
    inputs: (v.inputTensors ? v.inputTensors.map(tensorText) : v.inputs).join(', ') || 'Not declared',
    outputs: (v.outputTensors ? v.outputTensors.map(tensorText) : v.outputs).join(', ') || 'Not declared',
  };
}

/** What a model takes and gives, as Details shows it. */
export function modelIO(m: Pick<LibraryModel, 'entry' | 'pathology' | 'foundation'>): { inputs: string; outputs: string } | null {
  if (m.entry) return validationIO(m.entry.validation);
  if (m.pathology) return validationIO(m.pathology.validation);
  const f = m.foundation?.manifest;
  if (!f) return null;
  if (f.task === 'vlm') return { inputs: `Images and a text prompt (up to ${f.input.maxImages ?? 1} images)`, outputs: 'Text' };
  if (f.task === 'world-model') {
    const [t, h, w] = f.tokens.grid;
    return {
      inputs: `${f.input.name} [${f.input.frames} frames × ${f.input.size.join('×')}]`,
      outputs: `${f.tokens.output}: ${t}×${h}×${w} tokens of width ${f.tokens.dim}, and a predictor`,
    };
  }
  if (f.runtime === 'ort') {
    return {
      inputs: `${f.input.name} [${f.input.channels}×${f.input.size.join('×')}]`,
      outputs: `${f.output.name}: ${f.output.dim}-value embedding`,
    };
  }
  return { inputs: 'Images (size from the model folder)', outputs: f.output.dim ? `${f.output.dim}-value embedding` : 'Embedding' };
}
