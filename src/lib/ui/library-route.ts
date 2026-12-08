/**
 * Library's address (UX spec §3.5, §3.7): `#/library/models` lists every
 * model; `?kind=` keeps the filter chips chosen, so a link can open the
 * foundation models (`#/library/models?kind=foundation`). The router in
 * workspace.ts keeps the query as the Library workspace's sub-path.
 *
 * Pure, so the rules are unit-tested (tests/library.test.ts, tests/legacy-links.test.ts).
 */

/** What a model does: the filter chips, in display order. */
export const LIBRARY_KINDS = ['segmentation', 'classification', 'detection', 'encoder', 'vlm'] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

export const KIND_LABELS: Record<LibraryKind, string> = {
  segmentation: 'Segmentation',
  classification: 'Classification',
  detection: 'Detection',
  encoder: 'Encoders',
  vlm: 'Vision-language',
};

/** Shorter names an address may use (`?kind=foundation`, `?kind=encoders`). */
const KIND_ALIASES: Record<string, readonly LibraryKind[]> = {
  foundation: ['encoder', 'vlm'],
  encoders: ['encoder'],
  'vision-language': ['vlm'],
  vlms: ['vlm'],
  'world-model': ['encoder'],
};

/**
 * The kinds named by Library's sub-path (`kind=foundation`, `?kind=segmentation,vlm`),
 * in chip order. Unknown names are dropped.
 */
export function parseKinds(sub: string | null | undefined): LibraryKind[] {
  const s = sub ?? '';
  const params = new URLSearchParams(s.includes('?') ? s.slice(s.indexOf('?') + 1) : s);
  const out = new Set<LibraryKind>();
  for (const raw of params.getAll('kind').flatMap((v) => v.split(','))) {
    const k = raw.trim().toLowerCase();
    if ((LIBRARY_KINDS as readonly string[]).includes(k)) out.add(k as LibraryKind);
    else if (Object.hasOwn(KIND_ALIASES, k)) for (const a of KIND_ALIASES[k]!) out.add(a);
  }
  return LIBRARY_KINDS.filter((k) => out.has(k));
}

/** The sub-path for a set of kinds: '' for all, `kind=foundation` for encoders and VLMs together. */
export function kindsSub(kinds: readonly LibraryKind[]): string {
  const set = LIBRARY_KINDS.filter((k) => kinds.includes(k));
  if (set.length === 0 || set.length === LIBRARY_KINDS.length) return '';
  if (set.length === 2 && set[0] === 'encoder' && set[1] === 'vlm') return 'kind=foundation';
  return `kind=${set.join(',')}`;
}

/**
 * Old Library tabs (Task models was `registry`, Foundation models was
 * `foundation`) and the names they answered to: each is the one Models
 * list now, filtered to what the tab showed.
 */
export const LEGACY_LIBRARY_TABS: Readonly<Record<string, string>> = {
  registry: '',
  tasks: '',
  'task-models': '',
  onnx: '',
  foundation: 'kind=foundation',
  'foundation-models': 'kind=foundation',
  encoders: 'kind=encoder',
  vlm: 'kind=vlm',
};
