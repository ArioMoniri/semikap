/**
 * Shell navigation state: which workspace (or Settings) is shown, which
 * panel is open inside it, and whether its left panel is collapsed.
 *
 * Pure functions over a small key-value store, so the routing rules are
 * unit-tested (tests/workspace-nav.test.ts). The URL hash mirrors the view
 * (`#/benchmark/monitoring`) so a workspace can be linked or reloaded.
 */

export const WORKSPACES = ['radiology', 'pathology', 'benchmark', 'models'] as const;
export type WorkspaceId = (typeof WORKSPACES)[number];
export type View = WorkspaceId | 'settings';

/** Panels each workspace offers, in display order; the first is the default. */
export const PANELS = {
  radiology: ['data', 'model', 'segment', 'export'],
  pathology: [],
  benchmark: ['score', 'import', 'leaderboard', 'tasks', 'analysis', 'monitoring', 'traces'],
  models: ['registry', 'foundation'],
} as const satisfies Record<WorkspaceId, readonly string[]>;

export type PanelId<W extends WorkspaceId = WorkspaceId> = (typeof PANELS)[W][number];

export const SETTINGS_SECTIONS = ['appearance', 'compute', 'storage', 'privacy', 'profiles', 'about'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export interface NavState {
  view: View;
  /** The workspace shown before Settings opened (Settings → Exit returns here). */
  lastWorkspace: WorkspaceId;
  panel: { [W in WorkspaceId]: PanelId<W> | null };
  collapsed: Record<WorkspaceId, boolean>;
}

interface NavStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const KEY = 'tamias.nav.v1';

export function isWorkspace(v: unknown): v is WorkspaceId {
  return typeof v === 'string' && (WORKSPACES as readonly string[]).includes(v);
}

export function isView(v: unknown): v is View {
  return v === 'settings' || isWorkspace(v);
}

export function isPanel<W extends WorkspaceId>(ws: W, v: unknown): v is PanelId<W> {
  return typeof v === 'string' && (PANELS[ws] as readonly string[]).includes(v);
}

export function defaultNav(): NavState {
  return {
    view: 'radiology',
    lastWorkspace: 'radiology',
    panel: { radiology: 'data', pathology: null, benchmark: 'score', models: 'registry' },
    collapsed: { radiology: false, pathology: false, benchmark: false, models: false },
  };
}

/** Merge whatever is stored over the defaults, dropping unknown values. */
export function sanitizeNav(raw: unknown): NavState {
  const nav = defaultNav();
  if (!raw || typeof raw !== 'object') return nav;
  const r = raw as Partial<Record<keyof NavState, unknown>>;
  if (isView(r.view)) nav.view = r.view;
  if (isWorkspace(r.lastWorkspace)) nav.lastWorkspace = r.lastWorkspace;
  if (nav.view !== 'settings') nav.lastWorkspace = nav.view;
  const panel = (r.panel ?? {}) as Record<string, unknown>;
  const collapsed = (r.collapsed ?? {}) as Record<string, unknown>;
  for (const ws of WORKSPACES) {
    const p = panel[ws];
    if (isPanel(ws, p)) (nav.panel as Record<WorkspaceId, string | null>)[ws] = p;
    if (typeof collapsed[ws] === 'boolean') nav.collapsed[ws] = collapsed[ws] as boolean;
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
 * state; choosing the workspace already shown toggles its left panel.
 */
export function selectView(nav: NavState, target: View): NavState {
  if (target === 'settings') {
    return nav.view === 'settings' ? closeSettings(nav) : { ...nav, view: 'settings' };
  }
  if (nav.view === target) {
    return { ...nav, collapsed: { ...nav.collapsed, [target]: !nav.collapsed[target] } };
  }
  return { ...nav, view: target, lastWorkspace: target };
}

export function closeSettings(nav: NavState): NavState {
  return { ...nav, view: nav.lastWorkspace };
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

/** `#/benchmark/monitoring` → the view and (optional) panel it names. */
export function parseHash(hash: string): { view: View; panel: string | null } | null {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  // Older link to the stand-alone foundation-model page.
  if (parts[0] === 'foundation') return { view: 'models', panel: 'foundation' };
  if (!isView(parts[0])) return null;
  return { view: parts[0], panel: parts[1] ?? null };
}

export function navToHash(nav: NavState): string {
  if (nav.view === 'settings') return '#/settings';
  const panel = nav.panel[nav.view];
  return panel ? `#/${nav.view}/${panel}` : `#/${nav.view}`;
}

/** Apply a URL hash on top of the stored state; unknown parts are ignored. */
export function navFromHash(nav: NavState, hash: string): NavState {
  const parsed = parseHash(hash);
  if (!parsed) return nav;
  if (parsed.view === 'settings') return { ...nav, view: 'settings' };
  const ws = parsed.view;
  const next: NavState = { ...nav, view: ws, lastWorkspace: ws };
  return isPanel(ws, parsed.panel) ? selectPanel(next, ws, parsed.panel) : next;
}

/**
 * Keyboard shortcut for a workspace: Alt+1…4, Alt+0 for Settings. Ignored
 * while typing in a field so it never eats characters.
 */
export function viewForShortcut(e: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  code: string;
  targetIsEditable: boolean;
}): View | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.targetIsEditable) return null;
  const m = /^Digit([0-4])$/.exec(e.code);
  if (!m) return null;
  const n = Number(m[1]);
  return n === 0 ? 'settings' : WORKSPACES[n - 1]!;
}
