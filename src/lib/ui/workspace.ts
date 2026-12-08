/**
 * Shell navigation state: which workspace (or Settings) is shown, which
 * panel is open inside it, and whether its left panel is collapsed.
 *
 * Pure functions over a small key-value store, so the routing rules are
 * unit-tested (tests/workspace-nav.test.ts). The URL hash mirrors the view
 * (`#/monitor/agreement`) so a workspace can be linked or reloaded.
 */

/**
 * The workspaces, in shortcut order: Alt+Shift+1 is the first. Monitor came
 * last (Alt+Shift+5) so the digits people already know keep their meaning;
 * the rail shows it after Evaluate (src/components/shell/Rail.tsx).
 * Evaluate was called Benchmark and Library was called Models (UX spec §9.2);
 * they kept their digits, 3 and 4. LEGACY_VIEWS maps the old ids.
 */
export const WORKSPACES = ['radiology', 'pathology', 'evaluate', 'library', 'monitor'] as const;
export type WorkspaceId = (typeof WORKSPACES)[number];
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
  radiology: ['data', 'model', 'segment', 'export'],
  pathology: [],
  evaluate: ['score', 'import', 'leaderboard', 'tasks', 'analysis', 'traces'],
  library: ['registry', 'foundation'],
  monitor: ['overview', 'agreement', 'inputs', 'alerts', 'subgroups'],
} as const satisfies Record<WorkspaceId, readonly string[]>;

export type PanelId<W extends WorkspaceId = WorkspaceId> = (typeof PANELS)[W][number];

/**
 * Other names people type or link for a panel (`#/evaluate/classification`
 * opens the page whose slug is `tasks`). Lower case; slugs match case-insensitively.
 */
const PANEL_ALIASES: { [W in WorkspaceId]: Record<string, PanelId<W>> } = {
  radiology: {
    open: 'data',
    files: 'data',
    examples: 'data',
    idc: 'data',
    inference: 'model',
    run: 'model',
    models: 'model',
    sam: 'segment',
    segmentation: 'segment',
    save: 'export',
  },
  pathology: {},
  evaluate: {
    scoring: 'score',
    cases: 'score',
    batch: 'score',
    results: 'import',
    spreadsheet: 'import',
    compare: 'leaderboard',
    comparison: 'leaderboard',
    stats: 'leaderboard',
    statistics: 'leaderboard',
    classification: 'tasks',
    detection: 'tasks',
    roc: 'tasks',
    froc: 'tasks',
    governance: 'analysis',
    subgroups: 'analysis',
    'model-card': 'analysis',
    trace: 'traces',
    agents: 'traces',
    // Tab name from UX spec §3.3 (Report); Analysis holds it until PR 11.
    report: 'analysis',
  },
  library: {
    // §3.5 calls this tab Models (#/library/models); until it exists it is Task models.
    models: 'registry',
    tasks: 'registry',
    'task-models': 'registry',
    onnx: 'registry',
    'foundation-models': 'foundation',
    encoders: 'foundation',
    vlm: 'foundation',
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
  // Older link to the stand-alone foundation-model page.
  foundation: { view: 'library', panel: 'foundation' },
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
  panel: { [W in WorkspaceId]: PanelId<W> | null };
  collapsed: Record<WorkspaceId, boolean>;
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
    panel: { radiology: 'data', pathology: null, evaluate: 'score', library: 'registry', monitor: 'overview' },
    collapsed: { radiology: false, pathology: false, evaluate: false, library: false, monitor: false },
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
 */
export function sanitizeNav(raw: unknown): NavState {
  const nav = defaultNav();
  if (!raw || typeof raw !== 'object') return nav;
  const r = raw as Partial<Record<keyof NavState, unknown>>;
  const view = currentViewId(r.view);
  const last = currentViewId(r.lastWorkspace);
  if (isView(view)) nav.view = view;
  if (isPlace(last)) nav.lastWorkspace = last;
  if (nav.view !== 'settings') nav.lastWorkspace = nav.view;
  const panel = (r.panel ?? {}) as Record<string, unknown>;
  const collapsed = (r.collapsed ?? {}) as Record<string, unknown>;
  for (const ws of WORKSPACES) {
    const p = storedFor(panel, ws);
    const c = storedFor(collapsed, ws);
    if (isPanel(ws, p)) (nav.panel as Record<WorkspaceId, string | null>)[ws] = p;
    if (typeof c === 'boolean') nav.collapsed[ws] = c;
  }
  // Stored before Monitoring left Benchmark: it reopens where it lives now.
  if (panel.benchmark === 'monitoring') {
    nav.panel.monitor = 'agreement';
    if (nav.view === 'evaluate') nav.view = 'monitor';
    if (nav.lastWorkspace === 'evaluate') nav.lastWorkspace = 'monitor';
  }
  return nav;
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
    store?.setItem(KEY, JSON.stringify(nav));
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
    return { ...nav, collapsed: { ...nav.collapsed, [target]: !nav.collapsed[target] } };
  }
  return { ...nav, view: target, lastWorkspace: target };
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
  return {
    ...nav,
    view: ws,
    lastWorkspace: ws,
    panel: { ...nav.panel, [ws]: panel },
    collapsed: { ...nav.collapsed, [ws]: false },
  };
}

/**
 * `#/monitor/agreement` → the view and (optional) panel it names. A page
 * that moved (`#/benchmark/monitoring`) names its new place, and a renamed
 * workspace (`#/benchmark/leaderboard`) its new name.
 */
export function parseHash(hash: string): { view: View; panel: string | null } | null {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  // Own keys only: `#/constructor` is not a page.
  const movedTo = (k: string) => (Object.hasOwn(MOVED, k) ? MOVED[k] : undefined);
  const moved = movedTo(parts.slice(0, 2).join('/').toLowerCase()) ?? movedTo((parts[0] ?? '').toLowerCase());
  if (moved) return { ...moved };
  const head = parts[0] ?? '';
  const view = isView(head) ? head : legacyView(head.toLowerCase());
  if (!view) return null;
  return { view, panel: parts[1] ?? null };
}

export function navToHash(nav: NavState): string {
  if (nav.view === 'settings' || nav.view === 'home') return `#/${nav.view}`;
  const panel = nav.panel[nav.view];
  return panel ? `#/${nav.view}/${panel}` : `#/${nav.view}`;
}

/** Apply a URL hash on top of the stored state; unknown parts are ignored. */
export function navFromHash(nav: NavState, hash: string): NavState {
  const parsed = parseHash(hash);
  if (!parsed) return nav;
  if (parsed.view === 'settings') return { ...nav, view: 'settings' };
  if (parsed.view === 'home') return { ...nav, view: 'home', lastWorkspace: 'home' };
  const ws = parsed.view;
  const next: NavState = { ...nav, view: ws, lastWorkspace: ws };
  const panel = resolvePanel(ws, parsed.panel);
  return panel ? selectPanel(next, ws, panel) : next;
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
 * Settings (Option+Shift on a Mac). Home has no digit, so the digits mean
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
