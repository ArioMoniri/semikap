/**
 * Shell navigation state: which workspace (or Settings) is shown, which
 * panel is open inside it, and whether its left panel is collapsed.
 *
 * Pure functions over a small key-value store, so the routing rules are
 * unit-tested (tests/workspace-nav.test.ts). The URL hash mirrors the view
 * (`#/monitor/agreement`) so a workspace can be linked or reloaded.
 */

import { comparisonPath, isComparisonId, parseComparisonPath, parseSetupPath, setupPath } from './evaluate-route';
import { LEGACY_LIBRARY_TABS, kindsSub, parseKinds } from './library-route';
import {
  DEFAULT_SETTINGS_PLACE,
  isSettingsPlace,
  resolveSettingsPlace,
  type SettingsPlace,
} from './settings-pages';

/**
 * The workspaces, in shortcut order: Alt+Shift+1 is the first. Monitor came
 * last (Alt+Shift+5) so the digits people already know keep their meaning;
 * the rail shows it after Evaluate (src/components/shell/Rail.tsx).
 * Evaluate was called Benchmark and Library was called Models (UX spec §9.2);
 * they kept their digits, 3 and 4. LEGACY_VIEWS maps the old ids.
 *
 * Radiology and Pathology are the two viewers of one destination, Review
 * (UX spec §3.2): one rail item, one address (`#/review/<viewer>/<step>`),
 * the same four steps. They stay two workspaces here so each keeps its own
 * step, and Alt+Shift+1 and +2 still open them.
 */
export const WORKSPACES = ['radiology', 'pathology', 'evaluate', 'library', 'monitor'] as const;
export type WorkspaceId = (typeof WORKSPACES)[number];

/** Review's two viewers, in the order the switch lists them. */
export const REVIEW_MODES = ['radiology', 'pathology'] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];

export function isReviewMode(v: unknown): v is ReviewMode {
  return typeof v === 'string' && (REVIEW_MODES as readonly string[]).includes(v);
}

/** Review's step tabs, the same in both viewers (UX spec §3.2). */
export const REVIEW_STEPS = ['open', 'run', 'segment', 'export'] as const;
/**
 * Home (UX spec §4) is a view but not a workspace: it has no panels, no left
 * panel to collapse and no Alt+Shift digit, and the workspace list (and so
 * every shortcut) stays as it was.
 */
export type View = WorkspaceId | 'home' | 'settings';
/** A view Settings can return to. */
export type Place = Exclude<View, 'settings'>;

/** Panels each workspace offers, in display order; the first is the default. */
export const PANELS = {
  radiology: REVIEW_STEPS,
  pathology: REVIEW_STEPS,
  // `comparisons` is the list (UX spec §3.3); `new` and `result` are reached by
  // address only (ROUTE_PANELS): the setup and one saved comparison.
  evaluate: ['comparisons', 'score', 'import', 'study', 'reader-study', 'leaderboard', 'many-models', 'tasks', 'analysis', 'traces', 'new', 'result'],
  // One list of every model (UX spec §3.5); `?kind=` filters it (library-route.ts).
  library: ['models', 'datasets', 'slides', 'labels'],
  monitor: ['overview', 'agreement', 'inputs', 'alerts', 'subgroups'],
} as const satisfies Record<WorkspaceId, readonly string[]>;

export type PanelId<W extends WorkspaceId = WorkspaceId> = (typeof PANELS)[W][number];

/**
 * Panels that are places, not pages: a workspace's page list leaves them out,
 * and each takes a sub-path (Evaluate's `new/<step>`, a comparison's id and tab).
 */
const ROUTE_PANELS: Partial<Record<WorkspaceId, readonly string[]>> = { evaluate: ['new', 'result'] };

/** Whether a panel is reached by address only (not listed in its workspace's page list). */
export function isRoutePanel(ws: WorkspaceId, panel: string): boolean {
  return ROUTE_PANELS[ws]?.includes(panel) ?? false;
}

/**
 * Other names people type or link for a panel (`#/evaluate/classification`
 * opens the page whose slug is `tasks`). Lower case; slugs match case-insensitively.
 */
const REVIEW_ALIASES = {
  // The Radiology tabs were Data and Model (UX spec §9.2).
  data: 'open',
  model: 'run',
  files: 'open',
  examples: 'open',
  inference: 'run',
  models: 'run',
  sam: 'segment',
  segmentation: 'segment',
  annotate: 'segment',
  save: 'export',
} as const satisfies Record<string, PanelId<'radiology'>>;

const PANEL_ALIASES: { [W in WorkspaceId]: Record<string, PanelId<W>> } = {
  radiology: { ...REVIEW_ALIASES, idc: 'open' },
  // Pathology's accordion sections, now inside the four steps.
  pathology: { ...REVIEW_ALIASES, slide: 'open', tools: 'segment' },
  evaluate: {
    list: 'comparisons',
    'new-comparison': 'new',
    setup: 'new',
    scoring: 'score',
    cases: 'score',
    batch: 'score',
    results: 'import',
    spreadsheet: 'import',
    'product-evaluation': 'study',
    products: 'study',
    'study-import': 'study',
    compare: 'leaderboard',
    comparison: 'leaderboard',
    stats: 'leaderboard',
    statistics: 'leaderboard',
    'multi-model': 'many-models',
    'cross-dataset': 'many-models',
    figures: 'many-models',
    manuscript: 'many-models',
    classification: 'tasks',
    detection: 'tasks',
    roc: 'tasks',
    froc: 'tasks',
    governance: 'analysis',
    subgroups: 'analysis',
    'model-card': 'analysis',
    trace: 'traces',
    agents: 'traces',
    // Tab names from UX spec §3.3. A comparison's own tabs are under its id
    // (`#/evaluate/<id>/report`) and show its results only; without an id
    // these open the pages that show every result in the profile.
    report: 'analysis',
  },
  // Task models and Foundation models were two tabs; the old names open the
  // one list, filtered to what the tab showed (LEGACY_LIBRARY_TABS).
  library: {
    ...(Object.fromEntries(Object.keys(LEGACY_LIBRARY_TABS).map((k) => [k, 'models'])) as Record<string, PanelId<'library'>>),
    manifest: 'datasets',
    dataset: 'datasets',
    'label-lists': 'labels',
    'label-list': 'labels',
    'label-schema': 'labels',
  },
  monitor: {
    status: 'overview',
    summary: 'overview',
    monitoring: 'agreement',
    concordance: 'agreement',
    'over-time': 'agreement',
    records: 'agreement',
    drift: 'inputs',
    'input-change': 'inputs',
    embedding: 'inputs',
    'embedding-drift': 'inputs',
    scanners: 'inputs',
    alarms: 'alerts',
    'stop-rules': 'alerts',
    rules: 'alerts',
    history: 'alerts',
    sites: 'subgroups',
    subgroup: 'subgroups',
  },
};

/**
 * Workspaces that were renamed (UX spec §9.2): an old link or stored state
 * that names one opens the new one, on the same panel. Panel ids did not
 * change, so `#/benchmark/leaderboard` is `#/evaluate/leaderboard`.
 *
 * UX spec §3.7 sends some of these to pages later PRs add (`#/evaluate/new/…`,
 * a comparison's tabs, `#/library/models?kind=foundation`). Until those exist
 * each opens the current page that holds the same tool.
 */
export const LEGACY_VIEWS: Readonly<Record<string, WorkspaceId>> = {
  benchmark: 'evaluate',
  models: 'library',
};

/** The workspace an old id now names, if it is one. */
function legacyView(id: string): WorkspaceId | undefined {
  return Object.hasOwn(LEGACY_VIEWS, id) ? LEGACY_VIEWS[id] : undefined;
}

/** A view id as stored by any version: old ids become their new names. */
function currentViewId(v: unknown): unknown {
  return (typeof v === 'string' && legacyView(v)) || v;
}

/**
 * Pages that moved to another workspace (UX spec §3.7): an old link opens
 * the page in its new place. `#/benchmark/monitoring` was Monitoring before
 * it became its own workspace.
 */
const MOVED: Record<string, { view: WorkspaceId; panel: string | null }> = {
  'benchmark/monitoring': { view: 'monitor', panel: 'agreement' },
  'benchmark/drift': { view: 'monitor', panel: 'inputs' },
  'benchmark/stop-rules': { view: 'monitor', panel: 'alerts' },
  // Top-level names for the same pages.
  monitoring: { view: 'monitor', panel: 'agreement' },
  drift: { view: 'monitor', panel: 'inputs' },
  'stop-rules': { view: 'monitor', panel: 'alerts' },
  // Older link to the stand-alone foundation-model page (libraryFromHash adds the filter).
  foundation: { view: 'library', panel: 'models' },
};

/** The other names of a panel (the command palette matches them). */
export function panelAliases<W extends WorkspaceId>(ws: W, panel: PanelId<W>): string[] {
  return Object.entries(PANEL_ALIASES[ws] as Record<string, string>)
    .filter(([, p]) => p === panel)
    .map(([alias]) => alias);
}

/** The panel a URL slug names in a workspace (its id or an alias), or null. */
function resolvePanel<W extends WorkspaceId>(ws: W, slug: string | null): PanelId<W> | null {
  if (!slug) return null;
  const s = slug.toLowerCase();
  if (isPanel(ws, s)) return s;
  const aliases = PANEL_ALIASES[ws] as Record<string, PanelId<W>>;
  return Object.hasOwn(aliases, s) ? aliases[s]! : null;
}

export interface NavState {
  view: View;
  /** The view shown before Settings opened (Settings → Exit returns here). */
  lastWorkspace: Place;
  /** The Review viewer shown last: the rail's Review item and `#/review` open it. */
  review: ReviewMode;
  /** Settings' group or page shown last (`#/settings/storage`); the rail's Settings opens it. */
  settings: SettingsPlace;
  panel: { [W in WorkspaceId]: PanelId<W> | null };
  collapsed: Record<WorkspaceId, boolean>;
  /**
   * The address below a route panel (`new` → `models`, `result` → its id and tab, `cmp-…/cases`),
   * or Library's filter (`kind=foundation`).
   */
  sub: Partial<Record<WorkspaceId, string>>;
}

interface NavStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const KEY = 'tamias.nav.v1';

function isWorkspace(v: unknown): v is WorkspaceId {
  return typeof v === 'string' && (WORKSPACES as readonly string[]).includes(v);
}

function isPlace(v: unknown): v is Place {
  return v === 'home' || isWorkspace(v);
}

function isView(v: unknown): v is View {
  return v === 'settings' || isPlace(v);
}

function isPanel<W extends WorkspaceId>(ws: W, v: unknown): v is PanelId<W> {
  return typeof v === 'string' && (PANELS[ws] as readonly string[]).includes(v);
}

/** First run: Home. A stored state or the URL hash replaces it. */
export function defaultNav(): NavState {
  return {
    view: 'home',
    lastWorkspace: 'home',
    review: 'radiology',
    settings: DEFAULT_SETTINGS_PLACE,
    panel: { radiology: 'open', pathology: 'open', evaluate: 'comparisons', library: 'models', monitor: 'overview' },
    collapsed: { radiology: false, pathology: false, evaluate: false, library: false, monitor: false },
    sub: {},
  };
}

/** The stored value for a workspace, under its id or, from an older version, its old id. */
function storedFor(m: Record<string, unknown>, ws: WorkspaceId): unknown {
  if (ws in m) return m[ws];
  const old = Object.keys(LEGACY_VIEWS).find((k) => LEGACY_VIEWS[k] === ws);
  return old ? m[old] : undefined;
}

/**
 * Merge whatever is stored over the defaults, dropping unknown values. State
 * saved under the old ids (`benchmark`, `models`) is read as Evaluate and
 * Library, and written back under the new ids the next time it is stored.
 * A tab saved under an old name (Radiology's `data` and `model`) is read as
 * the step it became (`open`, `run`). Review's two viewers share one left
 * panel state, so switching between them never moves the layout.
 */
export function sanitizeNav(raw: unknown): NavState {
  const nav = defaultNav();
  if (!raw || typeof raw !== 'object') return nav;
  const r = raw as Partial<Record<keyof NavState, unknown>>;
  const view = currentViewId(r.view);
  const last = currentViewId(r.lastWorkspace);
  if (isView(view)) nav.view = view;
  if (isPlace(last)) nav.lastWorkspace = last;
  if (isSettingsPlace(r.settings)) nav.settings = r.settings;
  if (nav.view !== 'settings') nav.lastWorkspace = nav.view;
  const panel = (r.panel ?? {}) as Record<string, unknown>;
  const collapsed = (r.collapsed ?? {}) as Record<string, unknown>;
  for (const ws of WORKSPACES) {
    const p = storedFor(panel, ws);
    const c = storedFor(collapsed, ws);
    const id = typeof p === 'string' ? resolvePanel(ws, p) : null;
    if (id) (nav.panel as Record<WorkspaceId, string | null>)[ws] = id;
    if (typeof c === 'boolean') nav.collapsed[ws] = c;
  }
  // A route panel keeps its sub-path only when the sub-path is valid; without
  // one it falls back to the list.
  const sub = (r.sub ?? {}) as Record<string, unknown>;
  const evalSub = validSub(nav.panel.evaluate, sub.evaluate);
  if (evalSub) nav.sub.evaluate = evalSub;
  else if (nav.panel.evaluate === 'result') nav.panel.evaluate = 'comparisons';
  // Library's filter is for one visit and is not stored (storeNav); a stored
  // old tab (Foundation models) opens the list filtered to it this once.
  const storedLibrary = storedFor(panel, 'library');
  const libSub = typeof storedLibrary === 'string' ? validSub('models', LEGACY_LIBRARY_TABS[storedLibrary.toLowerCase()]) : null;
  if (libSub) nav.sub.library = libSub;
  if (isReviewMode(nav.lastWorkspace)) nav.review = nav.lastWorkspace;
  else if (isReviewMode(r.review)) nav.review = r.review;
  nav.collapsed = withCollapsed(nav.collapsed, nav.review, nav.collapsed[nav.review]);
  // Stored before Monitoring left Benchmark: it reopens where it lives now.
  if (panel.benchmark === 'monitoring') {
    nav.panel.monitor = 'agreement';
    if (nav.view === 'evaluate') nav.view = 'monitor';
    if (nav.lastWorkspace === 'evaluate') nav.lastWorkspace = 'monitor';
  }
  return nav;
}

/** The sub-path a route panel keeps, normalised; null when it has none or it is not valid. */
function validSub(panel: string | null, sub: unknown): string | null {
  if (typeof sub !== 'string') return null;
  if (panel === 'models') return kindsSub(parseKinds(sub)) || null;
  if (panel === 'result') {
    const r = parseComparisonPath(sub);
    return r ? comparisonPath(r.id, r.tab) : null;
  }
  if (panel === 'new') {
    const r = parseSetupPath(sub);
    return setupPath(r.step, r.query);
  }
  return null;
}

/** A copy of `sub` without the workspace's entry. */
function withoutSub(sub: NavState['sub'], ws: WorkspaceId): NavState['sub'] {
  if (!(ws in sub)) return sub;
  const next = { ...sub };
  delete next[ws];
  return next;
}

function defaultStore(): NavStore | null {
  return typeof window === 'undefined' ? null : window.localStorage;
}

export function readNav(store: NavStore | null = defaultStore()): NavState {
  try {
    return sanitizeNav(JSON.parse(store?.getItem(KEY) ?? 'null'));
  } catch {
    return defaultNav();
  }
}

export function storeNav(nav: NavState, store: NavStore | null = defaultStore()): void {
  try {
    // Library's kind filter (from a chip or an old Foundation link) lasts for the visit only.
    store?.setItem(KEY, JSON.stringify({ ...nav, sub: withoutSub(nav.sub, 'library') }));
  } catch {
    /* storage full or blocked: navigation still works for this session */
  }
}

/**
 * Rail click. Choosing another workspace switches to it with its own panel
 * state; choosing the workspace already shown toggles its left panel. Home
 * has no left panel: choosing it again changes nothing.
 */
export function selectView(nav: NavState, target: View): NavState {
  if (target === 'settings') {
    return nav.view === 'settings' ? closeSettings(nav) : { ...nav, view: 'settings' };
  }
  if (target === 'home') return nav.view === 'home' ? nav : { ...nav, view: 'home', lastWorkspace: 'home' };
  if (nav.view === target) {
    return { ...nav, collapsed: withCollapsed(nav.collapsed, target, !nav.collapsed[target]) };
  }
  return enter(nav, target);
}

/**
 * A workspace's collapsed flag changed. Review's viewers change together:
 * one left panel state, so switching between them never moves the layout.
 */
function withCollapsed(c: Record<WorkspaceId, boolean>, ws: WorkspaceId, value: boolean): Record<WorkspaceId, boolean> {
  if (!isReviewMode(ws)) return c[ws] === value ? c : { ...c, [ws]: value };
  return c.radiology === value && c.pathology === value ? c : { ...c, radiology: value, pathology: value };
}

/** Show a workspace as it was left (its panel, collapsed or not). */
function enter(nav: NavState, ws: WorkspaceId): NavState {
  return { ...nav, view: ws, lastWorkspace: ws, review: isReviewMode(ws) ? ws : nav.review };
}

/** Show a workspace with its left panel expanded (the palette, Home, a link to a step). */
export function showWorkspace(nav: NavState, ws: WorkspaceId): NavState {
  const next = enter(nav, ws);
  return { ...next, collapsed: withCollapsed(next.collapsed, ws, false) };
}

/** Show Settings on a group or page (its nav, a search result, a settings command). */
export function openSettings(nav: NavState, place: SettingsPlace = nav.settings): NavState {
  return nav.view === 'settings' && nav.settings === place ? nav : { ...nav, view: 'settings', settings: place };
}

export function closeSettings(nav: NavState): NavState {
  return { ...nav, view: nav.lastWorkspace };
}

/**
 * Change a workspace's panel without showing it: a model run that finishes
 * while you are in Evaluate readies Radiology's Export panel for when you
 * come back, but does not pull you there.
 */
export function setPanel<W extends WorkspaceId>(nav: NavState, ws: W, panel: PanelId<W>): NavState {
  return nav.panel[ws] === panel ? nav : { ...nav, panel: { ...nav.panel, [ws]: panel } };
}

/** Open a panel inside a workspace (and show the workspace, expanded). */
export function selectPanel<W extends WorkspaceId>(nav: NavState, ws: W, panel: PanelId<W>): NavState {
  return { ...showWorkspace(nav, ws), panel: { ...nav.panel, [ws]: panel }, sub: withoutSub(nav.sub, ws) };
}

/**
 * Open a route panel at a sub-path: a step of New comparison (`models`,
 * `cases?source=import`) or a saved comparison (its id and tab: `cmp-…/cases`). An invalid sub-path
 * opens the setup's first step, or the comparisons list.
 */
export function selectRoute<W extends WorkspaceId>(nav: NavState, ws: W, panel: PanelId<W>, sub: string): NavState {
  const next = selectPanel(nav, ws, panel);
  const valid = validSub(panel, sub);
  if (valid) return { ...next, sub: { ...next.sub, [ws]: valid } };
  return panel === 'result' ? selectPanel(nav, ws, 'comparisons' as PanelId<W>) : next;
}

/**
 * Like selectRoute, but without showing the workspace: a hidden workspace
 * keeps its page valid (a redirect of New comparison after a profile switch
 * or a reload) and the view and the address stay where they are.
 */
export function rememberRoute<W extends WorkspaceId>(nav: NavState, ws: W, panel: PanelId<W>, sub: string): NavState {
  const valid = validSub(panel, sub);
  if (!valid && panel === 'result') return setPanel(nav, ws, 'comparisons' as PanelId<W>);
  return {
    ...nav,
    panel: { ...nav.panel, [ws]: panel },
    sub: valid ? { ...nav.sub, [ws]: valid } : withoutSub(nav.sub, ws),
  };
}

/**
 * `#/monitor/agreement` → the view and (optional) panel it names. A page
 * that moved (`#/benchmark/monitoring`) names its new place, and a renamed
 * workspace (`#/benchmark/leaderboard`) its new name. Review's addresses
 * name the viewer (`#/review/pathology/run`); `#/review` alone, or with a
 * step and no viewer, is the viewer shown last (view `review`). The old
 * addresses (`#/radiology/data`, `#/pathology`) name the viewer directly.
 * A query is ignored here; `?annotate=1` is read by `hashAsksAnnotate`.
 */
export function parseHash(hash: string): { view: View | 'review'; panel: string | null } | null {
  const parts = hashPath(hash);
  // Own keys only: `#/constructor` is not a page.
  const movedTo = (k: string) => (Object.hasOwn(MOVED, k) ? MOVED[k] : undefined);
  const moved = movedTo(parts.slice(0, 2).join('/').toLowerCase()) ?? movedTo((parts[0] ?? '').toLowerCase());
  if (moved) return { ...moved };
  const head = parts[0] ?? '';
  const lower = head.toLowerCase();
  if (lower === 'review') {
    const mode = (parts[1] ?? '').toLowerCase();
    if (isReviewMode(mode)) return { view: mode, panel: parts[2] ?? null };
    return { view: 'review', panel: parts[1] ?? null };
  }
  if (isReviewMode(lower)) return { view: lower, panel: parts[1] ?? null };
  const view = isView(head) ? head : legacyView(lower);
  if (!view) return null;
  return { view, panel: parts[1] ?? null };
}

/** The path parts of a hash, without its `?query`. */
function hashPath(hash: string): string[] {
  return hash.replace(/^#\/?/, '').split('?', 1)[0]!.split('/').filter(Boolean);
}

/**
 * Whether a link names Radiology's public-archive source (`#/radiology/idc`,
 * `#/review/radiology/idc`). The address becomes `…/open`; the caller shows
 * the IDC source, which makes no request until the user searches.
 */
export function hashPicksIdc(hash: string): boolean {
  const parsed = parseHash(hash);
  return parsed?.view === 'radiology' && parsed.panel?.toLowerCase() === 'idc';
}

/**
 * Whether a link is Home's Annotate entry (`#/review/radiology/segment?annotate=1`,
 * or the `annotate` alias): Segment opens with the label list chooser focused.
 */
export function hashAsksAnnotate(hash: string): boolean {
  const parsed = parseHash(hash);
  if (parsed?.view !== 'radiology') return false;
  const slug = parsed.panel?.toLowerCase();
  if (slug === 'annotate') return true;
  const query = new URLSearchParams(hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : '');
  return resolvePanel('radiology', slug ?? null) === 'segment' && query.get('annotate') === '1';
}

export function navToHash(nav: NavState): string {
  if (nav.view === 'home') return '#/home';
  if (nav.view === 'settings') return `#/settings/${nav.settings}`;
  const base = isReviewMode(nav.view) ? `#/review/${nav.view}` : `#/${nav.view}`;
  const panel = nav.panel[nav.view];
  if (nav.view === 'evaluate') {
    // The list is Evaluate's own address; the setup and a comparison have theirs.
    const sub = nav.sub.evaluate;
    if (panel === 'comparisons' || (panel === 'result' && !sub)) return '#/evaluate';
    if (panel === 'new') return `#/evaluate/new/${sub ?? setupPath('type')}`;
    if (panel === 'result') return `#/evaluate/${sub}`;
  }
  if (nav.view === 'library' && panel === 'models' && nav.sub.library) return `#/library/models?${nav.sub.library}`;
  return panel ? `${base}/${panel}` : base;
}

/**
 * Evaluate's addresses (UX spec §3.3): `#/evaluate` is the comparisons list,
 * `#/evaluate/new/<step>` the setup and `#/evaluate/<id>/<tab>` a comparison
 * (`#/evaluate/<id>` is its Summary). Null
 * when the hash names one of its pages (or nothing), which the usual rules handle.
 */
function evaluateFromHash(nav: NavState, hash: string): NavState | null {
  const parts = hashPath(hash);
  const head = (parts[0] ?? '').toLowerCase();
  if (head !== 'evaluate' && legacyView(head) !== 'evaluate') return null;
  const slug = parts[1]?.toLowerCase();
  if (!slug) return selectPanel(nav, 'evaluate', 'comparisons');
  if (isComparisonId(slug)) return selectRoute(nav, 'evaluate', 'result', [slug, ...parts.slice(2)].join('/'));
  const panel = resolvePanel('evaluate', slug);
  // A comparison needs its id.
  if (panel === 'result') return selectPanel(nav, 'evaluate', 'comparisons');
  if (panel === 'new') {
    const query = hash.includes('?') ? `?${hash.split('?').slice(1).join('?')}` : '';
    return selectRoute(nav, 'evaluate', 'new', `${parts.slice(2).join('/')}${query}`);
  }
  return null;
}

/**
 * Library's addresses (UX spec §3.5, §3.7): `#/library/models?kind=…`, and the
 * old tabs and the stand-alone Foundation page (`#/library/foundation`,
 * `#/models/foundation`, `#/foundation`), which open the list filtered to
 * foundation models. Null when the hash is not Library's.
 */
function libraryFromHash(nav: NavState, hash: string): NavState | null {
  const parts = hashPath(hash).map((p) => p.toLowerCase());
  const head = parts[0] ?? '';
  const query = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : '';
  if (head === 'foundation') return selectRoute(nav, 'library', 'models', 'kind=foundation');
  if (head !== 'library' && legacyView(head) !== 'library') return null;
  const slug = parts[1];
  if (!slug) return showWorkspace(nav, 'library');
  const panel = resolvePanel('library', slug);
  if (!panel) return null;
  if (panel !== 'models') return selectPanel(nav, 'library', panel);
  const sub = Object.hasOwn(LEGACY_LIBRARY_TABS, slug) ? LEGACY_LIBRARY_TABS[slug]! : kindsSub(parseKinds(query));
  return sub ? selectRoute(nav, 'library', 'models', sub) : selectPanel(nav, 'library', 'models');
}

/** Apply a URL hash on top of the stored state; unknown parts are ignored. */
export function navFromHash(nav: NavState, hash: string): NavState {
  const parsed = parseHash(hash);
  if (!parsed) return nav;
  // `#/settings` alone, or a place it does not know, is General (UX spec §3.7).
  if (parsed.view === 'settings') {
    const place = resolveSettingsPlace(parsed.panel) ?? DEFAULT_SETTINGS_PLACE;
    // Label lists moved to Library (#94); Settings keeps a row that links there.
    if (place === 'labels') return selectPanel(nav, 'library', 'labels');
    return { ...nav, view: 'settings', settings: place };
  }
  if (parsed.view === 'home') return { ...nav, view: 'home', lastWorkspace: 'home' };
  const evaluate = parsed.view === 'evaluate' ? evaluateFromHash(nav, hash) : null;
  if (evaluate) return evaluate;
  const library = parsed.view === 'library' ? libraryFromHash(nav, hash) : null;
  if (library) return library;
  const ws = parsed.view === 'review' ? nav.review : parsed.view;
  const next = enter(nav, ws);
  const panel = resolvePanel(ws, parsed.panel);
  return panel ? selectPanel(next, ws, panel) : next;
}

/**
 * The page as it comes back after a load: nothing is open yet, so a viewer
 * that was on Export (the address, or the stored state) opens on Open
 * instead of an empty Export step (#152). Anything else stays as it was.
 */
export function navAfterLoad(nav: NavState): NavState {
  let next = nav;
  for (const ws of REVIEW_MODES) if (next.panel[ws] === 'export') next = setPanel(next, ws, 'open');
  return next;
}

/**
 * What to do with the browser history after navigation state changes:
 * - `push` when the view or panel changed, so Back returns to it;
 * - `replace` to normalise the address (first load, an alias, a bad hash)
 *   without adding an entry;
 * - nothing when the hash already says the same (collapse, Back/Forward).
 * `prev` is null on first load.
 */
export function historyUpdate(
  currentHash: string,
  prev: NavState | null,
  next: NavState
): { mode: 'push' | 'replace'; hash: string } | null {
  const hash = navToHash(next);
  if (currentHash === hash) return null;
  if (prev && navToHash(prev) !== hash) return { mode: 'push', hash };
  return { mode: 'replace', hash };
}

/** A workspace's Alt+Shift digit ("Alt+Shift+5" for Monitor). */
export function workspaceShortcut(ws: WorkspaceId): string {
  return `Alt+Shift+${WORKSPACES.indexOf(ws) + 1}`;
}

/**
 * Keyboard shortcut for a workspace: Alt+Shift+1…5, Alt+Shift+0 for
 * Settings (Option+Shift on a Mac). Review has two: 1 opens its Radiology
 * viewer and 2 its Pathology viewer, as before the two became one place. Home has no digit, so the digits mean
 * what they always did; the wordmark, the rail and the palette go Home. Plain Alt+digit is left to the browser,
 * which switches tabs with it on Linux and Windows. Matched on the physical
 * key, so it works on any layout, and ignored while typing in a field.
 */
export function viewForShortcut(e: {
  altKey: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  code: string;
  targetIsEditable: boolean;
}): View | null {
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.targetIsEditable) return null;
  const m = new RegExp(`^Digit([0-${WORKSPACES.length}])$`).exec(e.code);
  if (!m) return null;
  const n = Number(m[1]);
  return n === 0 ? 'settings' : WORKSPACES[n - 1]!;
}
