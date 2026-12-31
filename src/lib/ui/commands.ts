/**
 * The command registry (UX spec 6): one list of everything the command
 * palette can find, so the rail, the palette and Home cannot drift apart.
 * Home's task cards and links are entries here (HOME_TASKS, HOME_LINKS). Commands are data: what they are called, the words that find them,
 * and where they lead. The shell runs them (src/components/shell/CommandPalette.tsx).
 *
 * Pure, so ranking and coverage are unit-tested (tests/commands.test.ts).
 */

import { isNeutralSlideEntry, recentWorkspace, type RecentFile } from '../state/recent-files';
// The words only: this file is also loaded outside Vite, so nothing it imports may import an image or a model.
import { SHIPPED_EXAMPLE_TEXT } from '../fs/shipped-example-text';
import { formatLocalDateTime, relativeTime } from './format';
import { GLOSSARY, termLabel } from './glossary';
import type { ComparisonSummary } from '../benchmark/comparisons';
import {
  LEGACY_VIEWS,
  PANELS,
  WORKSPACES,
  isReviewMode,
  isRoutePanel,
  openSettings,
  panelAliases,
  selectPanel,
  selectRoute,
  showWorkspace,
  workspaceShortcut,
  type NavState,
  type PanelId,
  type View,
  type WorkspaceId,
} from './workspace';
import type { SettingsPlace } from './settings-pages';
import { maxOf } from '../stats/extent';

// ---------------------------------------------------------------- titles

/** Name of each view, as the rail and top bar show it. */
export const VIEW_TITLES: Record<View, string> = {
  home: 'Home',
  radiology: 'Radiology',
  pathology: 'Pathology',
  evaluate: 'Evaluate',
  library: 'Library',
  monitor: 'Monitor',
  settings: 'Settings',
};

/** Radiology and Pathology are the two viewers of Review (UX spec §3.2). */
export const REVIEW_TITLE = 'Review';

/** A view as a path: "Review › Pathology" for a Review viewer, else its title. */
function viewPath(view: View): string {
  return isReviewMode(view) ? `${REVIEW_TITLE} › ${VIEW_TITLES[view]}` : VIEW_TITLES[view];
}

/** "Monitor, 2 alerts waiting": a rail item's name with its warning dot said in words. */
export function railItemLabel(view: View, alerts: number): string {
  const label = VIEW_TITLES[view];
  if (view !== 'monitor' || alerts <= 0) return label;
  return `${label}, ${alerts === 1 ? '1 alert' : `${alerts} alerts`} waiting`;
}

/** Title and one-line hint of every panel, as its workspace lists it. */
const PANEL_INFO: { [W in WorkspaceId]: Record<PanelId<W>, { title: string; hint: string }> } = {
  // Review's four steps (UX spec §3.2); Open and Run were Data and Model.
  radiology: {
    open: {
      title: 'Open',
      hint: 'Open a study from this computer, the examples or the public archive',
    },
    run: { title: 'Run', hint: 'Run a segmentation model on the open study' },
    segment: { title: 'Segment', hint: 'Outline a structure with a click or a box (SAM)' },
    export: { title: 'Export', hint: 'Save the result and a report' },
  },
  pathology: {
    open: { title: 'Open', hint: 'Open a slide from this computer or the example' },
    run: { title: 'Run', hint: 'Run a tile model on the slide or the visible region' },
    segment: { title: 'Segment', hint: 'Outline a region with a click or a box (SAM)' },
    export: { title: 'Export', hint: 'Save the overlay, masks and a result file' },
  },
  evaluate: {
    comparisons: { title: 'Comparisons', hint: 'Your saved comparisons' },
    score: { title: 'Score cases', hint: 'Reference, score, batch' },
    import: { title: 'Import results', hint: 'From a spreadsheet' },
    study: { title: 'Product evaluation', hint: 'Cases, reference and product outputs' },
    'reader-study': { title: 'Reader study', hint: 'Unaided and aided reads, washout, agreement' },
    leaderboard: { title: 'Leaderboard', hint: 'Paired comparison' },
    'many-models': { title: 'Many models', hint: 'Rank many models, across datasets' },
    tasks: { title: 'Classification and detection', hint: 'ROC, FROC' },
    analysis: { title: 'Analysis and governance', hint: 'Subgroups, model cards' },
    traces: { title: 'Agent traces', hint: 'Step-level scoring' },
    new: { title: 'New comparison', hint: 'Guided setup in 4 steps' },
    result: { title: 'Comparison', hint: 'One saved comparison' },
  },
  library: {
    models: { title: 'Models', hint: 'Task models, encoders and vision-language models' },
    datasets: { title: 'Datasets', hint: 'Cases read on this device, with what each holds' },
    slides: { title: 'Pathology slides', hint: 'Slides by study, status, tag and model score' },
    labels: { title: 'Label lists', hint: 'Label names, colours and guidelines for segments' },
  },
  monitor: {
    overview: { title: 'Overview', hint: 'Status of each model' },
    agreement: { title: 'Agreement', hint: 'AI vs reader over time' },
    inputs: { title: 'Inputs', hint: 'Scanner mix and input change' },
    alerts: { title: 'Alerts', hint: 'Stop rules and decisions' },
    subgroups: { title: 'Subgroups', hint: 'Scanner, site, sex, age' },
  },
};

export const PANEL_TITLES = Object.fromEntries(
  WORKSPACES.map((ws) => [
    ws,
    Object.fromEntries(
      Object.entries(PANEL_INFO[ws]).map(([p, i]) => [p, (i as { title: string }).title])
    ),
  ])
) as { [W in WorkspaceId]: Record<PanelId<W>, string> };

/** A workspace's page list (title and hint per panel), in display order. Route panels are left out. */
export function panelNav<W extends WorkspaceId>(
  ws: W
): Array<{ id: PanelId<W>; label: string; hint: string }> {
  return (PANELS[ws] as readonly PanelId<W>[]).filter((id) => !isRoutePanel(ws, id)).map((id) => {
    const i = (PANEL_INFO[ws] as Record<string, { title: string; hint: string }>)[id]!;
    return { id, label: i.title, hint: i.hint };
  });
}

// ---------------------------------------------------------------- settings

/**
 * Settings rows, each with a stable anchor (`setting-<id>`) the palette jumps
 * to. SettingsPage takes each row's label and description from here.
 */
export const SETTINGS = [
  {
    id: 'theme',
    label: 'Theme',
    page: 'appearance',
    section: 'Appearance',
    description: 'Dark matches the viewer. The viewer itself stays dark in both.',
    keywords: ['dark', 'light', 'appearance', 'colour', 'color', 'mode'],
  },
  {
    id: 'shortcuts',
    label: 'Keyboard shortcuts',
    page: 'keyboard',
    section: 'Keyboard',
    description: 'Press ? anywhere outside a text field to see them.',
    keywords: ['keyboard', 'keys', 'hotkeys', 'shortcuts', 'show shortcuts'],
  },
  {
    id: 'label-schema',
    label: 'Label lists',
    page: 'labels',
    section: 'Labels',
    description: 'Label lists are in Library, next to models and datasets.',
    keywords: ['labels', 'label schema', 'label names', 'colours', 'colors', 'codes', 'snomed', 'annotation'],
  },
  {
    id: 'gpu',
    label: 'Graphics card',
    page: 'compute',
    section: 'Compute',
    description: 'Models use it when they can, else the CPU. Show says where each kind ran.',
    keywords: ['compute', 'webgpu', 'gpu', 'acceleration', 'backend', 'wasm', 'adapter', 'coreml', 'directml', 'graphics card', 'cpu only', 'turn off gpu', 'models', 'provider', 'fallback', 'segmentation', 'sam', 'pathology', 'foundation'],
  },

  {
    id: 'cpu-threads',
    label: 'CPU threads',
    page: 'compute',
    section: 'Compute',
    description: 'Multi-threaded WASM needs a cross-origin isolated page.',
    keywords: ['compute', 'wasm', 'performance', 'speed', 'isolation', 'threads', 'coop', 'coep'],
  },
  {
    id: 'model-download-folder',
    label: 'Model download folder',
    page: 'storage',
    section: 'Storage',
    description: 'Where downloaded model weights are kept.',
    keywords: ['storage', 'weights', 'directory', 'cache', 'disk'],
  },
  {
    id: 'files',
    label: 'Files',
    page: 'storage',
    section: 'Storage',
    description: 'Open files and cached model weights.',
    keywords: ['recent files', 'cached weights', 'browser storage', 'storage', 'sam weights', 'unsaved masks', 'restore your work', 'autosave', 'recover'],
  },
  {
    id: 'offline',
    label: 'Offline use',
    page: 'storage',
    section: 'Storage',
    description: 'Keep the viewer and the model runtimes in this browser so they work without a network.',
    keywords: ['offline', 'make available offline', 'save everything for a demo', 'demo', 'no network', 'cache', 'download', 'viewer', 'runtime', 'transformers.js'],
  },
  {
    id: 'huggingface-token',
    label: 'Hugging Face token',
    page: 'storage',
    section: 'Storage',
    description: 'Only for gated model repositories. Kept in this browser for this profile.',
    keywords: ['hf', 'huggingface', 'access token', 'gated', 'api key'],
  },
  {
    id: 'ohif-ai-tools',
    label: 'OHIF AI tools',
    page: 'viewer',
    section: 'Viewer tools',
    description: "SAM ViT-B files for the viewer's AI-assisted labelmap tools, loaded from disk.",
    keywords: ['viewer', 'labelmap', 'ai-assisted', 'sam vit-b', 'marker guided labelmap'],
  },
  {
    id: 'network',
    label: 'Network',
    page: 'network',
    section: 'Network',
    description: 'What leaves this device.',
    keywords: ['privacy', 'upload', 'offline', 'internet', 'requests'],
  },
  {
    id: 'audit-log',
    label: 'Activity log',
    page: 'activity',
    section: 'Activity log',
    description: 'Model runs, exports, cached models and errors, kept in this browser.',
    keywords: ['audit log', 'audit', 'history', 'events', 'privacy'],
  },
  {
    id: 'crash-reports',
    label: 'Crash reports',
    page: 'crash-reports',
    section: 'Crash reports',
    description:
      'Unhandled errors, with file names, IDs and dates removed. Save one to attach to a bug report.',
    keywords: ['errors', 'bug report', 'privacy'],
  },
  {
    id: 'about',
    label: 'About and updates',
    page: 'about',
    section: 'About',
    description: 'Version, licences and updates.',
    keywords: ['version', 'update', 'licence', 'license'],
  },
] as const satisfies ReadonlyArray<{
  id: string;
  label: string;
  title?: string;
  /** The settings page (or, for About, group) the row is on. */
  page: SettingsPlace;
  /** That page's name, as the palette shows it ("Settings › Storage"). */
  section: string;
  description: string;
  keywords: readonly string[];
}>;

export type SettingId = (typeof SETTINGS)[number]['id'];

/** DOM id of a settings row. */
export const settingAnchorId = (id: SettingId) => `setting-${id}`;

export function setting(id: SettingId): (typeof SETTINGS)[number] {
  return SETTINGS.find((s) => s.id === id)!;
}

// ---------------------------------------------------------------- commands

/** Result groups, in the order the palette shows them (spec 6). */
export const COMMAND_GROUPS = ['tasks', 'recent', 'goto', 'settings', 'help'] as const;
export type CommandGroup = (typeof COMMAND_GROUPS)[number];

export const GROUP_LABELS: Record<CommandGroup, string> = {
  tasks: 'Tasks',
  recent: 'Recent',
  goto: 'Go to',
  settings: 'Settings',
  help: 'Help',
};

/** A place in the app: Home, Settings, or a workspace and optionally one of its panels. */
export type NavTarget =
  | { view: 'home' }
  /** Settings, on a group or page (its last one when not given). */
  | { view: 'settings'; place?: SettingsPlace }
  | { [W in WorkspaceId]: { view: W; panel?: PanelId<W>; sub?: string } }[WorkspaceId];

export type CommandAction =
  | { kind: 'go'; to: NavTarget }
  | { kind: 'setting'; setting: SettingId }
  | { kind: 'term'; term: string }
  /** Open the profile picker in the top bar. */
  | { kind: 'profiles' }
  /** Show the Getting started checklist on Home again (after it was hidden). */
  | { kind: 'getting-started' }
  /** Open the Add model sheet (Library): the one place a model is added. */
  | { kind: 'add-model' }
  /** Open the Keyboard shortcuts dialog (also on `?`). */
  | { kind: 'shortcuts' }
  /**
   * Open a recent file again. A model still in browser storage (`modelHash`)
   * is loaded from there; anything else has to be chosen again, since the
   * browser keeps no handle to it: its page opens with the file picker focused.
   */
  | {
      kind: 'reopen';
      to: NavTarget;
      picker: ReopenPicker;
      modelHash?: string;
      /**
       * Why the file is not opened at once (#152): a file of one's own the
       * app keeps no access to, or a catalogue model no longer stored here.
       */
      chooseAgain?: ChooseAgain;
    };

/**
 * Dispatched on window (detail: the ReopenPicker) before a picker is focused,
 * so a page can show the part that holds it (Radiology's Local data source).
 */
const REOPEN_EVENT = 'tamias:reopen';

/** The last picker asked for, kept for a page that mounts after the event (first visit). */
let pendingReopen: ReopenPicker | null = null;

/** Ask for a picker: tells a mounted page now, and one that mounts later via `takeReopen`. */
export function requestReopen(picker: ReopenPicker): void {
  pendingReopen = picker;
  window.dispatchEvent(new CustomEvent(REOPEN_EVENT, { detail: picker }));
}

/**
 * Deliver open requests to a page, from an effect: `take` is called now with
 * the picker still pending (asked for before the page mounted, or between its
 * render and its effects, which a lazily loaded workspace makes likely, #160)
 * and then with every picker asked for later. `take` decides what it takes
 * (takeReopen). Returns a stop function for the effect's cleanup.
 */
export function watchReopen(take: (picker: ReopenPicker | null) => void): () => void {
  const onReopen = (e: Event) => take((e as CustomEvent<ReopenPicker>).detail);
  take(pendingReopen);
  window.addEventListener(REOPEN_EVENT, onReopen);
  return () => window.removeEventListener(REOPEN_EVENT, onReopen);
}

/** The picker asked for, if it is one of `pickers`; it is then forgotten. */
export function takeReopen<P extends ReopenPicker>(pickers: readonly P[]): P | null {
  const p = pendingReopen;
  if (!p || !(pickers as readonly ReopenPicker[]).includes(p)) return null;
  pendingReopen = null;
  return p as P;
}

/** The picker that opens one example of Review › Radiology › Open › Examples at once. */
export const examplePicker = (id: string): ExamplePicker => `radiology-example:${id}`;

/** The example a picker asks to open, or null when it asks for something else. */
export function exampleOfPicker(picker: ReopenPicker | null | undefined): string | null {
  return picker?.startsWith('radiology-example:') ? picker.slice('radiology-example:'.length) : null;
}

/**
 * The example asked for, if one is: it is then forgotten. Open › Examples
 * takes it when it mounts (a first visit) and on REOPEN_EVENT.
 */
export function takeExampleReopen(): string | null {
  const id = exampleOfPicker(pendingReopen);
  if (id !== null) pendingReopen = null;
  return id;
}

/** The picker asked for and not taken yet, left in place (the page that shows its part reads it). */
export function pendingReopenPicker(): ReopenPicker | null {
  return pendingReopen;
}

/**
 * Dispatched on window to run the loaded model on the open study as soon as
 * both are ready (Radiology's Run panel listens). "Run the example model".
 */
export const RUN_MODEL_EVENT = 'tamias:run-model';

/**
 * Review › Radiology › Open › Examples, one example: it is opened at once
 * (no second click), then focus goes to its next step. Home's "CT scan", the
 * empty viewer's "Open the example" and a recent example use it. When its
 * files are not on this device, its "Download and open" button is focused.
 */
export type ExamplePicker = `radiology-example:${string}`;

/** The file pickers a recent file is opened again from (`data-reopen` on the control). */
export type ReopenPicker =
  | 'radiology-data'
  /** Review › Radiology › Open › Examples: the list, with its first button focused. */
  | 'radiology-examples'
  | ExamplePicker
  /** Review › Radiology › Open › Public archive (IDC): its first search field. */
  | 'radiology-idc'
  | 'radiology-model'
  | 'radiology-segment'
  /** Review › Radiology › Segment: the label list chooser (Home's Annotate). */
  | 'radiology-annotate'
  | 'pathology-slide'
  /**
   * Review › Pathology: open the example slide and its model now, without a
   * further click, and put focus on the next step ("Run on whole slide").
   */
  | 'pathology-example'
  | 'pathology-model'
  /** Library › Datasets: the Add a dataset sheet's folder button. */
  | 'library-dataset';

export interface Command {
  id: string;
  title: string;
  /** One line under the title. */
  description?: string;
  group: CommandGroup;
  /** Other words that find it: aliases, old names (spec 9.2), technical names. */
  keywords: readonly string[];
  /** Where it leads, shown on the right ("Evaluate", "Settings"). */
  where: string;
  /** Keyboard shortcut that does the same, e.g. "Alt+Shift+1". */
  shortcut?: string;
  action: CommandAction;
}

/** Extra words for workspaces and panels: the renames of spec 9.2 and plain synonyms. */
const VIEW_KEYWORDS: Record<View, string[]> = {
  home: ['go to home', 'start', 'start page', 'what do you want to do', 'recent', 'continue'],
  radiology: ['review', 'viewer', 'ohif', 'ct', 'mr', 'scan', 'study'],
  pathology: ['review', 'slide', 'whole-slide', 'wsi', 'microscope', 'histology'],
  // The old names (Benchmark, Models) still find them.
  evaluate: ['benchmark', 'evaluation', 'compare', 'comparisons'],
  library: ['models', 'model library'],
  monitor: ['monitoring', 'over time', 'deployed model', 'alerts'],
  settings: ['preferences', 'options', 'configuration'],
};

const PANEL_KEYWORDS: { [W in WorkspaceId]: Record<PanelId<W>, string[]> } = {
  radiology: {
    open: ['load', 'dicom', 'nifti', 'example'],
    run: ['inference', 'segmentation model'],
    segment: ['annotate', 'click', 'box'],
    export: ['download', 'dicom seg', 'report'],
  },
  pathology: {
    open: ['load', 'whole-slide', 'wsi', 'svs', 'tiff', 'example'],
    run: ['tile model', 'tissue'],
    segment: ['brush', 'eraser', 'click', 'box'],
    export: ['download', 'overlay', 'label mask', 'png'],
  },
  evaluate: {
    comparisons: ['comparisons', 'saved comparisons', 'list', 'results', 'verdict'],
    score: [
      'score against a reference',
      'dice',
      'reference',
      'ground truth',
      'batch',
      'readers',
      'consensus',
    ],
    import: ['import results from a spreadsheet', 'csv', 'scores file'],
    study: ['study', 'product', 'vendor', 'case list', 'reference labels', 'product outputs', 'same exams', 'boxes'],
    leaderboard: [
      'ranking',
      'summary',
      'is the difference real',
      'paired comparison',
      'statistics',
      'more tests',
      'verdict',
    ],
    'many-models': [
      'multi-model',
      'rank models',
      'friedman',
      'nemenyi',
      'cross-dataset',
      'figures',
      'manuscript',
      'import records',
      'ndjson',
    ],
    tasks: ['comparison types', 'auroc', 'delong', 'mcnemar', 'classifier', 'detector'],
    analysis: [
      'subgroups',
      'report',
      'freeze',
      'lock',
      'model card',
      'concordance',
      'bland altman',
      'bundle',
    ],
    traces: ['agent work-ups', 'agent', 'reasoning'],
    'reader-study': ['reader study', 'readers', 'aided', 'unaided', 'washout', 'blinded', 'kappa', 'pathologists'],
    new: ['new comparison', 'compare two models', 'set up', 'setup', 'guided'],
    result: [],
  },
  library: {
    models: [
      'task models',
      'onnx',
      'segmentation models',
      'foundation models',
      'encoders and vision-language models',
      'encoders',
      'vlm',
      'jepa',
      'model registry',
      'cached models',
    ],
    datasets: ['open datasets', 'dataset manifest', 'cases', 'case list', 'dicom folder', 'reference set', 'test set'],
    slides: ['slide library', 'slides', 'worklist', 'whole-slide images', 'studies', 'tags', 'priority', 'pathology datasets'],
    // The Settings row Label schema moved here (#94).
    labels: ['labels', 'label list', 'label schema', 'label names', 'colours', 'colors', 'codes', 'snomed', 'guidelines'],
  },
  monitor: {
    overview: ['status', 'ok', 'watch', 'alert', 'last 30 days', 'monitored models', 'sample records'],
    agreement: ['monitoring', 'agreement over time', 'concordance', 'ppa', 'npa', 'kappa', 'readers', 'report labels'],
    inputs: ['input change', 'embedding drift', 'drift', 'scanner mix', 'protocol', 'dicom fields'],
    alerts: ['stop rule', 'stop rules', 'alarms', 'decision', 'pause the model', 'audit log', 'firings'],
    subgroups: ['scanner', 'site', 'sex', 'age band', 'manufacturer', 'fairness'],
  },
};

function gotoCommands(): Command[] {
  // Home has no shortcut digit (Alt+Shift+1… keep their workspaces).
  const out: Command[] = [
    {
      id: 'goto:home',
      title: VIEW_TITLES.home,
      group: 'goto',
      keywords: ['home', ...VIEW_KEYWORDS.home],
      where: 'Workspace',
      action: { kind: 'go', to: { view: 'home' } },
    },
  ];
  WORKSPACES.forEach((ws) => {
    out.push({
      id: `goto:${ws}`,
      title: VIEW_TITLES[ws],
      group: 'goto',
      keywords: [ws, ...VIEW_KEYWORDS[ws]],
      where: isReviewMode(ws) ? REVIEW_TITLE : 'Workspace',
      shortcut: workspaceShortcut(ws),
      action: { kind: 'go', to: { view: ws } as NavTarget },
    });
    for (const { id, label, hint } of panelNav(ws)) {
      const panel = id as PanelId<typeof ws>;
      out.push({
        id: `goto:${ws}/${panel}`,
        title: label,
        description: hint,
        group: 'goto',
        // The workspace name too, so "monitor alerts" finds Monitor › Alerts,
        // and its old name, so "benchmark leaderboard" finds Evaluate › Leaderboard.
        keywords: [
          panel,
          VIEW_TITLES[ws].toLowerCase(),
          ...(isReviewMode(ws) ? [REVIEW_TITLE.toLowerCase()] : []),
          ...Object.keys(LEGACY_VIEWS).filter((old) => LEGACY_VIEWS[old] === ws),
          ...panelAliases(ws, panel),
          ...((PANEL_KEYWORDS[ws] as Record<string, string[]>)[panel] ?? []),
        ],
        where: viewPath(ws),
        action: { kind: 'go', to: { view: ws, panel } as NavTarget },
      });
    }
  });
  // New comparison is reached by address, not from the page list.
  out.push({
    id: 'goto:evaluate/new',
    title: PANEL_INFO.evaluate.new.title,
    description: PANEL_INFO.evaluate.new.hint,
    group: 'goto',
    keywords: ['evaluate', 'benchmark', 'new', ...PANEL_KEYWORDS.evaluate.new],
    where: VIEW_TITLES.evaluate,
    action: { kind: 'go', to: { view: 'evaluate', panel: 'new' } },
  });
  out.push({
    id: 'goto:settings',
    title: VIEW_TITLES.settings,
    group: 'goto',
    keywords: VIEW_KEYWORDS.settings,
    where: 'Workspace',
    shortcut: 'Alt+Shift+0',
    action: { kind: 'go', to: { view: 'settings' } },
  });
  return out;
}

/** Tasks: verbs phrased as outcomes (spec 6). */
const TASKS: ReadonlyArray<Omit<Command, 'group' | 'where'>> = [
  {
    id: 'task:review-study',
    title: 'Review a study',
    description: 'Open a CT or MR scan, run a model on it and check the result in the viewer',
    keywords: [
      'open a study',
      'open',
      'load',
      'file',
      'folder',
      'dicom',
      'nifti',
      'image',
      'scan',
      'series',
    ],
    action: { kind: 'go', to: { view: 'radiology', panel: 'open' } },
  },
  {
    id: 'task:annotate',
    title: 'Annotate',
    description: 'Outline structures with a click or a box, then export the masks',
    keywords: ['label', 'draw', 'outline', 'mask', 'segment'],
    // Segment with the label list chooser focused (#94).
    action: { kind: 'reopen', to: { view: 'radiology', panel: 'segment' }, picker: 'radiology-annotate' },
  },
  {
    id: 'task:open-example',
    title: 'Open the example CT',
    description: 'A real CT that comes with the app, opened at once; no download',
    // "Threshold demo" is the example model's name (Examples, Get started step 2).
    keywords: ['example', 'example study', 'demo', 'try', 'offline', 'threshold demo', 'example model'],
    // Opens it in Review › Radiology; Open › Examples then shows its next step.
    action: { kind: 'reopen', to: { view: 'radiology', panel: 'open' }, picker: examplePicker(SHIPPED_EXAMPLE_TEXT.id) },
  },
  {
    id: 'task:more-examples',
    title: 'See all radiology examples',
    description: 'The example that comes with the app and the ones to download, with their sizes',
    keywords: ['examples', 'radiology examples', 'example list', 'download an example', 'demo'],
    // Shows Open › Examples with its first button focused.
    action: { kind: 'reopen', to: { view: 'radiology', panel: 'open' }, picker: 'radiology-examples' },
  },
  {
    id: 'task:search-idc',
    title: 'Search the public archive (IDC)',
    description: 'Stream public cancer imaging; nothing is uploaded',
    keywords: ['idc', 'public archive', 'imaging data commons', 'archive', 'tcia', 'download'],
    // Open › Public archive (IDC) with its first field focused; nothing is fetched until a search (#76).
    action: { kind: 'reopen', to: { view: 'radiology', panel: 'open' }, picker: 'radiology-idc' },
  },
  {
    id: 'task:run-model',
    title: 'Run a model',
    description: 'Segment the open study with a model, on this computer',
    keywords: ['run', 'inference', 'predict', 'segmentation', 'ai'],
    action: { kind: 'go', to: { view: 'radiology', panel: 'run' } },
  },
  {
    id: 'task:segment-sam',
    title: 'Outline a structure with a click (SAM)',
    description: 'Download a SAM model, then click or draw a box',
    keywords: ['sam', 'segment anything', 'annotate', 'download a sam model', 'mask'],
    action: { kind: 'go', to: { view: 'radiology', panel: 'segment' } },
  },
  {
    id: 'task:export',
    title: 'Export the result',
    description: 'Save the segmentation and a report',
    keywords: ['export', 'save', 'download', 'dicom seg', 'nifti', 'report', 'label volumes', 'volume', 'ml', 'labels file'],
    action: { kind: 'go', to: { view: 'radiology', panel: 'export' } },
  },
  {
    id: 'task:open-slide',
    title: 'Open a whole-slide image',
    description: 'View a pathology slide in this browser',
    keywords: ['pathology', 'slide', 'wsi', 'svs', 'tiff', 'histology'],
    action: { kind: 'go', to: { view: 'pathology', panel: 'open' } },
  },
  {
    id: 'task:open-example-slide',
    title: 'Open the example tissue slide',
    description: 'A real H&E section that comes with the app, with a tissue-mask model; no download',
    keywords: ['pathology', 'slide', 'example', 'demo', 'try', 'tissue', 'h&e', 'histology', 'offline'],
    // Opens the slide and its model at once; focus lands on "Run on whole slide".
    action: { kind: 'reopen', to: { view: 'pathology', panel: 'open' }, picker: 'pathology-example' },
  },
  {
    id: 'task:score-case',
    title: 'Score against a reference',
    description: "Compare a model's mask with a reference mask on the open study",
    keywords: ['score', 'dice', 'ground truth', 'reference', 'score cases'],
    action: { kind: 'go', to: { view: 'evaluate', panel: 'score' } },
  },
  {
    id: 'task:compare-models',
    title: 'Compare two models',
    description: 'Score both on the same cases and see whether they differ',
    // "Try with example data" and "verdict": the words the Leaderboard and Get started use.
    keywords: [
      'compare',
      'versus',
      'vs',
      'benchmark',
      'evaluate',
      'comparison',
      'new comparison',
      'try with example data',
      'example results',
      'verdict',
    ],
    action: { kind: 'go', to: { view: 'evaluate', panel: 'new' } },
  },
  {
    id: 'task:compare-examples',
    title: 'Compare the two example models',
    description: 'Two example models scored on 24 cases, enough for a verdict. The scores are made up; works offline',
    keywords: [
      'example pair',
      'example models',
      'try',
      'demo',
      'offline',
      'example comparison',
      'made-up',
      'example results',
      'example scores',
      'demo table',
    ],
    action: { kind: 'go', to: { view: 'evaluate', panel: 'new', sub: 'review?example=segmentation' } },
  },
  {
    id: 'task:compare-example-ct',
    title: 'Run two test models on the chest CT',
    description: 'Two test models run on the chest CT that comes with the app. One case: it shows the steps, too few for a verdict',
    keywords: ['chest ct', 'run on images', 'test models', 'masks'],
    action: { kind: 'go', to: { view: 'evaluate', panel: 'new', sub: 'review?example=chest-ct' } },
  },
  {
    id: 'task:compare-on-dataset',
    title: 'Compare models on a dataset',
    description: 'Use a case list from Library, scored with the results you have for it',
    keywords: ['dataset', 'case list', 'manifest', 'library dataset', 'compare on dataset', 'cohort'],
    action: { kind: 'go', to: { view: 'evaluate', panel: 'new', sub: 'cases?source=dataset' } },
  },
  {
    id: 'task:is-difference-real',
    title: 'See which model is better',
    description: 'Rank stored runs and test whether the difference is real',
    keywords: [
      'leaderboard',
      'ranking',
      'paired comparison',
      'significance',
      'statistics',
      'bootstrap',
      'confidence interval',
      'wilcoxon',
    ],
    action: { kind: 'go', to: { view: 'evaluate', panel: 'leaderboard' } },
  },
  {
    id: 'task:compare-auroc',
    title: "Compare two classifiers' AUROC (DeLong)",
    description: 'From a spreadsheet of scores',
    keywords: ['auroc', 'auc', 'delong', 'roc', 'mcnemar', 'classifier', 'scores file'],
    action: { kind: 'go', to: { view: 'evaluate', panel: 'leaderboard' } },
  },
  {
    id: 'task:readers',
    title: 'Compare readers with an AI',
    description: 'Readers and an AI on the same cases, placed against the readers’ range',
    // Reader masks and their consensus moved here from Score cases (#98).
    keywords: [
      'readers',
      'readers vs ai',
      'reader study',
      'inter-reader',
      'agreement',
      'consensus',
      'staple',
      'annotators',
      'kappa',
      'icc',
      'fleiss',
      'krippendorff',
      'inter-rater',
      'radiologists',
    ],
    action: { kind: 'go', to: { view: 'evaluate', panel: 'new', sub: 'cases?kind=readers' } },
  },
  {
    id: 'task:import-results',
    title: 'Import results from a spreadsheet',
    description: 'Per-case scores from another tool',
    keywords: ['import', 'csv', 'spreadsheet', 'results', 'excel'],
    action: { kind: 'go', to: { view: 'evaluate', panel: 'import' } },
  },
  {
    id: 'task:classify-detect',
    title: 'Score a classifier or a detector',
    description: 'ROC and FROC curves from per-case scores',
    keywords: ['classification', 'detection', 'roc', 'froc', 'sensitivity', 'specificity'],
    action: { kind: 'go', to: { view: 'evaluate', panel: 'tasks' } },
  },
  {
    id: 'task:check-over-time',
    title: 'Check a model over time',
    description: 'Track how a deployed model’s results and inputs change month by month',
    // Not "drift": that word finds Monitor › Inputs, its new name (spec 9.2).
    // Get started step 4: "Set up monitoring with the sample records".
    keywords: ['monitor', 'monitoring', 'agreement', 'over time', 'deployed', 'sample records', 'set up monitoring'],
    action: { kind: 'go', to: { view: 'monitor', panel: 'overview' } },
  },
  {
    id: 'task:stop-rule',
    title: 'Create a stop rule',
    description: 'Get an alert when agreement drops or the inputs change, and record what was decided',
    keywords: ['stop rule', 'alert', 'alarm', 'threshold', 'notify', 'pause', 'retrain'],
    action: { kind: 'go', to: { view: 'monitor', panel: 'alerts' } },
  },
  {
    id: 'task:freeze',
    title: 'Freeze this comparison',
    description: "Pin a comparison's results, reference set and settings, under its Report",
    keywords: [
      'freeze',
      'lock',
      'lock definition',
      'reference set',
      'reproducibility',
      'governance',
    ],
    action: { kind: 'go', to: { view: 'evaluate', panel: 'comparisons' } },
  },
  {
    id: 'task:bundle',
    title: 'Export a reproducibility bundle',
    description: "From a frozen comparison's Report: hashes, settings, statistics and method notes",
    keywords: ['bundle', 'reproducibility bundle', 'export bundle', 'zip', 'reproduce', 'archive'],
    action: { kind: 'go', to: { view: 'evaluate', panel: 'comparisons' } },
  },
  {
    id: 'task:model-card',
    title: 'Write a model card',
    description: 'Intended use, data and results in one document',
    keywords: ['model card', 'governance', 'report', 'documentation'],
    action: { kind: 'go', to: { view: 'evaluate', panel: 'analysis' } },
  },
  {
    id: 'task:agent-workups',
    title: "Score an agent's work-up",
    description: "Score each step of a diagnostic agent's reasoning",
    keywords: ['agent work-ups', 'agent', 'traces', 'reasoning', 'llm'],
    action: { kind: 'go', to: { view: 'evaluate', panel: 'traces' } },
  },
  {
    id: 'task:add-model',
    title: 'Add a model…',
    description: 'An ONNX model and its manifest, or a download; it is checked before it is added',
    keywords: [
      'add',
      'onnx',
      'upload model',
      'load a model',
      'register',
      'library',
      'task models',
      'check an onnx file',
      'onnx check',
      'validate',
      'foundation model',
      'hugging face',
    ],
    action: { kind: 'add-model' },
  },
  {
    id: 'task:add-dataset',
    title: 'Add a dataset…',
    description: 'A folder of DICOM cases, read on this device; pixel data and file names are not kept',
    keywords: ['add a dataset', 'dataset', 'cases', 'dicom folder', 'manifest', 'import a manifest', 'test set'],
    action: { kind: 'reopen', to: { view: 'library', panel: 'datasets' }, picker: 'library-dataset' },
  },
  {
    id: 'task:label-folder',
    title: 'Label a folder with a model',
    description: 'One mask per image of a folder, written on this device; from a segmentation model in Library',
    keywords: ['label a folder', 'pre-label', 'prelabel', 'batch masks', 'folder of images', 'masks for every image', 'auto-label'],
    action: { kind: 'go', to: { view: 'library', panel: 'models', sub: 'kind=segmentation' } },
  },
  {
    id: 'task:try-foundation',
    title: 'Try a foundation model',
    description: 'Embed an image with an encoder, ask a vision-language model about it, or benchmark encoders',
    keywords: [
      'encoder or vision-language model',
      'vision-language model',
      'foundation',
      'encoder',
      'vlm',
      'jepa',
      'embedding',
      'florence',
      'toy demo',
      'example data',
      'try with example data',
    ],
    action: { kind: 'go', to: { view: 'library', panel: 'models', sub: 'kind=foundation' } },
  },
  {
    id: 'task:profiles',
    title: 'Switch, create or delete a profile',
    description: 'Each profile keeps its own models, results and recent files',
    keywords: [
      'profile',
      'profiles',
      'switch profile',
      'create profile',
      'new profile',
      'delete profile',
      'user',
      'account',
      'sign out',
      'passphrase',
    ],
    action: { kind: 'profiles' },
  },
  {
    id: 'task:show-getting-started',
    title: 'Show getting started',
    description: 'Bring back the five-step checklist on Home',
    keywords: ['getting started', 'checklist', 'onboarding', 'tour', 'first steps'],
    action: { kind: 'getting-started' },
  },
  {
    id: 'task:show-shortcuts',
    title: 'Show keyboard shortcuts',
    description: 'Every key the app answers to, in one list',
    keywords: ['keyboard', 'shortcuts', 'hotkeys', 'keys', 'key bindings'],
    action: { kind: 'shortcuts' },
  },
];

/** The task cards on Home (UX spec §4), in order; the palette offers them before you type. */
const HOME_TASK_IDS = [
  'task:compare-models',
  'task:check-over-time',
  'task:review-study',
  'task:annotate',
];

/** The line of smaller links under Home's task cards. */
const HOME_LINK_IDS = [
  'task:import-results',
  'task:readers',
  'task:agent-workups',
  'task:try-foundation',
  'task:search-idc',
  'task:add-model',
];

function whereOf(a: CommandAction): string {
  if (a.kind === 'go' || a.kind === 'reopen') return viewPath(a.to.view);
  if (a.kind === 'setting') return 'Settings';
  if (a.kind === 'profiles') return 'Profiles';
  if (a.kind === 'getting-started') return VIEW_TITLES.home;
  if (a.kind === 'add-model') return VIEW_TITLES.library;
  if (a.kind === 'shortcuts') return 'Help';
  return 'Glossary';
}

function taskCommands(): Command[] {
  return TASKS.map((t) => ({ ...t, group: 'tasks', where: whereOf(t.action) }));
}

/** Settings rows that only point elsewhere; the palette goes there directly. */
const MOVED_SETTINGS: ReadonlySet<SettingId> = new Set(['label-schema']);

function settingCommands(): Command[] {
  return SETTINGS.filter((s) => !MOVED_SETTINGS.has(s.id)).map((s) => ({
    id: `setting:${s.id}`,
    title: s.label,
    description: s.description,
    group: 'settings',
    keywords: [s.label, s.section, ...s.keywords],
    where: `Settings › ${s.section}`,
    action: { kind: 'setting', setting: s.id },
  }));
}

/** Other names people search a glossary term by. */
const TERM_KEYWORDS: Record<string, string[]> = {
  hd95: ['hausdorff', 'hausdorff distance'],
  assd: ['surface distance'],
  brier: ['calibration', 'ece', 'expected calibration error'],
  alpha: ['p value', 'significance'],
  'paired-comparison': ['bootstrap', 'confidence interval', 'wilcoxon'],
  'input-change': ['drift'],
};

function helpCommands(): Command[] {
  return GLOSSARY.map((t) => ({
    id: `help:${t.id}`,
    title: termLabel(t),
    description: t.definition,
    group: 'help',
    keywords: [
      t.technical,
      t.label,
      ...(t.short ? [t.short] : []),
      t.id.replace(/-/g, ' '),
      ...(TERM_KEYWORDS[t.id] ?? []),
      'glossary',
      'help',
    ],
    where: 'Glossary',
    action: { kind: 'term', term: t.id },
  }));
}

/** Every command that does not depend on what the user has opened. */
export const STATIC_COMMANDS: readonly Command[] = [
  ...taskCommands(),
  ...gotoCommands(),
  ...settingCommands(),
  ...helpCommands(),
];

const byId = (id: string): Command => STATIC_COMMANDS.find((c) => c.id === id)!;

export const HOME_TASKS: readonly Command[] = HOME_TASK_IDS.map(byId);
export const HOME_LINKS: readonly Command[] = HOME_LINK_IDS.map(byId);

/** A static command by id (Home's checklist starts its steps with these). */
export function commandById(id: string): Command | undefined {
  return STATIC_COMMANDS.find((c) => c.id === id);
}

/**
 * Where a command leads, named as the app names the page: "Evaluate ›
 * Leaderboard", "Settings › Storage", "Home".
 */
export function commandPath(c: Command): string {
  const a = c.action;
  if (a.kind === 'go' || a.kind === 'reopen') {
    const to = a.to;
    if (to.view === 'home' || to.view === 'settings' || !('panel' in to) || !to.panel)
      return viewPath(to.view);
    const panel = (PANEL_TITLES[to.view] as Record<string, string>)[to.panel];
    return `${viewPath(to.view)} › ${panel}`;
  }
  if (a.kind === 'setting') return `Settings › ${setting(a.setting).section}`;
  return c.where;
}

const MAX_RECENT = 8;

const KIND: Record<RecentFile['kind'], string> = {
  image: 'Image',
  mask: 'Mask',
  model: 'Model',
  'sam-model': 'SAM model',
};

/** Where each kind of recent file is opened again, and from which picker. */
function reopenTarget(f: RecentFile): { to: NavTarget; picker: ReopenPicker } {
  const pathology = recentWorkspace(f) === 'pathology';
  switch (f.kind) {
    case 'image':
      // The example slide opens again by itself; any other slide has to be chosen again.
      if (pathology) {
        return {
          to: { view: 'pathology', panel: 'open' },
          picker: f.path.startsWith('example:') ? 'pathology-example' : 'pathology-slide',
        };
      }
      // An example (shipped, or downloaded into browser storage) is opened again at once.
      return {
        to: { view: 'radiology', panel: 'open' },
        picker: f.path.startsWith('example:') ? examplePicker(f.path.slice('example:'.length)) : 'radiology-data',
      };
    case 'model':
      if (pathology) return { to: { view: 'pathology', panel: 'run' }, picker: 'pathology-model' };
      // The bundled example model is loaded again by "Run the example model".
      if (f.path.startsWith('example:')) return { to: { view: 'radiology', panel: 'open' }, picker: 'radiology-examples' };
      return { to: { view: 'radiology', panel: 'run' }, picker: 'radiology-model' };
    default:
      // Masks and SAM models.
      return { to: { view: 'radiology', panel: 'segment' }, picker: 'radiology-segment' };
  }
}

/** A recent file as Home lists it: the command that opens it and when it was opened. */
export interface RecentEntry {
  file: RecentFile;
  command: Command;
  /** "Image", "Model". */
  kindLabel: string;
  /**
   * "Load again" for a model that reloads at once, "Open again" for an example
   * (it opens with no further step), "Open again…" for a file that has to be
   * chosen again: the ellipsis says there is one more step.
   */
  label: string;
  /** "2 h ago", "yesterday". */
  relative: string;
  /** Full local date and time, for the tooltip and screen readers. */
  full: string;
  /** The machine-readable time (`<time dateTime>`). */
  iso: string;
}

export interface RecentOptions {
  /** For "2 h ago" (tests fix it). */
  now?: number;
  /** Hashes of the models this profile has in browser storage (lib/state/model-cache-index.ts). */
  cachedModels?: readonly string[];
  /** The profile's saved comparisons, newest first (lib/benchmark/comparisons.ts). */
  comparisons?: readonly ComparisonSummary[];
}

/**
 * The profile's recent files, the same names Settings › Files lists. Each
 * opens the page it came from. Only a radiology model still in browser
 * storage loads at once (by its hash, as the Model page's cached list does);
 * the browser keeps no handle to any other file, so its page opens with the
 * file picker focused and the user chooses it again. Keeping file handles to
 * reopen those directly is a follow-up.
 */
export function recentEntries(files: readonly RecentFile[], opts: RecentOptions = {}): RecentEntry[] {
  const now = opts.now ?? Date.now();
  const cached = new Set(opts.cachedModels ?? []);
  return files.slice(0, MAX_RECENT).map((f) => {
    const target = reopenTarget(f);
    const reload =
      f.kind === 'model' && target.picker === 'radiology-model' && f.hash && cached.has(f.hash) ? f.hash : null;
    const relative = relativeTime(f.loadedAt, now);
    const kindLabel = KIND[f.kind] ?? 'File';
    const command: Command = {
      id: `recent:${f.id}`,
      title: f.name,
      description: `${kindLabel} · ${relative}`,
      group: 'recent',
      keywords: [f.kind],
      where: '',
      action: {
        kind: 'reopen',
        ...target,
        ...(reload ? { modelHash: reload } : {}),
        // Also for a model in storage: what to say should it have gone.
        ...(f.path.startsWith('example:') ? {} : { chooseAgain: chooseAgainOf(f) }),
      },
    };
    command.where = commandPath(command);
    return {
      file: f,
      command,
      kindLabel,
      label: reload ? 'Load again' : f.path.startsWith('example:') ? 'Open again' : 'Open again…',
      relative,
      full: formatLocalDateTime(f.loadedAt),
      iso: f.loadedAt,
    };
  });
}

/** A recent file that is not opened at once, and why. */
export interface ChooseAgain {
  name: string;
  /** A file of one's own, a slide of one's own listed by format and size (#262), or a model downloaded from the catalogue. */
  from: 'file' | 'slide' | 'catalogue';
}

/** Catalogue models are recorded as "<name> (catalogue)" from "huggingface.co · <repo>" (AddModelSheet). */
const CATALOGUE_SUFFIX = ' (catalogue)';

function chooseAgainOf(f: RecentFile): ChooseAgain {
  if (f.kind === 'model' && f.name.endsWith(CATALOGUE_SUFFIX)) {
    return { name: f.name.slice(0, -CATALOGUE_SUFFIX.length), from: 'catalogue' };
  }
  return { name: f.name, from: isNeutralSlideEntry(f) ? 'slide' : 'file' };
}

/** Why a recent file opens its picker instead of the file (#152). The desktop app is not a browser. */
export function chooseAgainText(c: ChooseAgain, opts: { desktop: boolean }): string {
  if (c.from === 'catalogue') return `${c.name} is no longer on this device. Download it again from Library › Add a model.`;
  // "this JPEG slide (2,560 × 1,024 px)": the slide's file name is not kept (#262).
  if (c.from === 'slide') {
    return opts.desktop
      ? `Choose this ${c.name} again to open it.`
      : `The browser no longer has access to this ${c.name}. Choose it again to open it.`;
  }
  return opts.desktop
    ? `Choose ${c.name} again to open it.`
    : `The browser no longer has access to ${c.name}. Choose it again to open it.`;
}

/** The profile's recent files as palette commands (see `recentEntries`). */
export function recentCommands(files: readonly RecentFile[], opts: RecentOptions = {}): Command[] {
  return recentEntries(files, opts).map((e) => e.command);
}

/** Most saved comparisons the palette lists. */
const MAX_COMPARISONS = 50;

/**
 * Each saved comparison by name (spec 6, Recent): opens `#/evaluate/<id>/summary`.
 * Its type and models find it too.
 */
export function comparisonCommands(list: readonly ComparisonSummary[], now = Date.now()): Command[] {
  return list.slice(0, MAX_COMPARISONS).map((c) => ({
    id: `comparison:${c.id}`,
    title: c.name,
    description: `${c.typeLabel} · ${c.models.join(' vs ')} · ${relativeTime(c.updatedAt, now)}`,
    group: 'recent',
    keywords: ['comparison', c.typeLabel, ...c.models],
    where: `${VIEW_TITLES.evaluate} › Comparisons`,
    action: { kind: 'go', to: { view: 'evaluate', panel: 'result', sub: c.id } },
  }));
}

/** Static commands plus the profile's recent files and saved comparisons. */
export function commandsWith(files: readonly RecentFile[], opts: RecentOptions = {}): Command[] {
  return [...STATIC_COMMANDS, ...comparisonCommands(opts.comparisons ?? [], opts.now), ...recentCommands(files, opts)];
}

// ---------------------------------------------------------------- matching

/** Lower case, accents and punctuation removed, single spaces. */
function normalize(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Words that carry no meaning in a question such as "what is HD95?". */
const STOP = new Set([
  'what',
  'is',
  'are',
  'the',
  'a',
  'an',
  'how',
  'do',
  'i',
  'to',
  'of',
  'does',
  'mean',
]);

/** Queries shorter than this match only whole words and word starts. */
const MIN_LOOSE = 4;
/** A typo match must span at most 1/0.6 of the query's length. */
const MIN_TIGHTNESS = 0.6;

/** 0..1: how well normalised query `q` matches normalised text `t`. */
function scoreText(q: string, t: string, fuzzy: boolean): number {
  if (!q || !t) return 0;
  if (t === q) return 1;
  if (t.startsWith(q)) return 0.9;
  if (t.includes(` ${q}`)) return 0.8;
  // Short queries match whole words and word starts only: "icc" is not "accuracy".
  if (q.length < MIN_LOOSE) return 0;
  if (t.includes(q)) return 0.6;
  if (!fuzzy) return 0;
  // Characters in order (a typo-tolerant subsequence), scored by how tight the match is.
  let best = 0;
  for (let start = t.indexOf(q[0]!); start >= 0; start = t.indexOf(q[0]!, start + 1)) {
    let j = 1;
    let end = start;
    for (let i = start + 1; i < t.length && j < q.length; i++) {
      if (t[i] === q[j]) {
        j++;
        end = i;
      }
    }
    if (j < q.length) break;
    best = Math.max(best, q.length / (end - start + 1));
  }
  // A loose subsequence ("undo" in "foundation") is not a match.
  return best >= MIN_TIGHTNESS ? 0.45 * best : 0;
}

/**
 * Best score of one query against a command's title and keywords, and (for
 * the whole query, not single words of it) its description at half weight.
 */
function scoreFields(c: Command, q: string, withDescription: boolean): number {
  let s = scoreText(q, normalize(c.title), true);
  for (const k of c.keywords) s = Math.max(s, 0.95 * scoreText(q, normalize(k), true));
  if (withDescription && c.description)
    s = Math.max(s, 0.5 * scoreText(q, normalize(c.description), false));
  return s;
}

/** 0..1: how well `query` finds `c`. The whole phrase, or every word on its own. */
export function scoreCommand(c: Command, query: string): number {
  const q = normalize(query);
  if (!q) return 0;
  let s = scoreFields(c, q, true);
  const words = q.split(' ');
  // Stop words and single letters ("p" in "p value") carry no meaning on their own.
  const meaningful = words.filter((w) => !STOP.has(w) && w.length > 1);
  const tokens = meaningful.length ? meaningful : words;
  if (tokens.length > 1 || tokens[0] !== q) {
    let sum = 0;
    for (const w of tokens) {
      const ws = scoreFields(c, w, false);
      if (ws === 0) return s;
      sum += ws;
    }
    s = Math.max(s, (0.9 * sum) / tokens.length);
  }
  return s;
}

export type CommandFilter = 'all' | CommandGroup;

export interface CommandHit {
  command: Command;
  score: number;
}

export interface CommandResultGroup {
  group: CommandGroup;
  items: CommandHit[];
}

/** Matches weaker than this, or than half the best match, are not shown. */
const MIN_SCORE = 0.2;
const RELATIVE_CUT = 0.5;
const PER_GROUP = 6;

/**
 * The palette's results, grouped in spec order, best match first in each
 * group. An empty query shows the Home tasks and Recent (spec 6); a filter
 * (Tab) narrows to one group and lifts the per-group cap.
 */
export function searchCommands(
  commands: readonly Command[],
  query: string,
  filter: CommandFilter = 'all'
): CommandResultGroup[] {
  const inFilter = (c: Command) => filter === 'all' || c.group === filter;
  let hits: CommandHit[];
  if (!normalize(query)) {
    hits =
      filter === 'all'
        ? [...HOME_TASKS, ...commands.filter((c) => c.group === 'recent')].map((command) => ({
            command,
            score: 1,
          }))
        : commands.filter(inFilter).map((command) => ({ command, score: 1 }));
  } else {
    hits = commands
      .filter(inFilter)
      .map((command) => ({ command, score: scoreCommand(command, query) }))
      .filter((h) => h.score >= MIN_SCORE);
    const top = Math.max(0, maxOf(hits.map((h) => h.score)));
    hits = hits.filter((h) => h.score >= top * RELATIVE_CUT);
  }
  const groups: CommandResultGroup[] = [];
  for (const group of COMMAND_GROUPS) {
    const items = hits
      .filter((h) => h.command.group === group)
      // Stable: equal scores keep registry order.
      .sort((a, b) => b.score - a.score);
    if (!items.length) continue;
    groups.push({
      group,
      items: filter === 'all' && normalize(query) ? items.slice(0, PER_GROUP) : items,
    });
  }
  return groups;
}

/**
 * Index (in display order) of the result Enter should run: the best match,
 * even when its group is listed below others. -1 when there are none.
 */
export function bestHit(groups: readonly CommandResultGroup[]): number {
  let best = -1;
  let bestScore = -Infinity;
  let i = 0;
  for (const g of groups)
    for (const h of g.items) {
      if (h.score > bestScore) {
        best = i;
        bestScore = h.score;
      }
      i++;
    }
  return best;
}

/** Tab / Shift+Tab: All → Tasks → … → Help → All. */
export function nextFilter(f: CommandFilter, dir: 1 | -1): CommandFilter {
  const all: CommandFilter[] = ['all', ...COMMAND_GROUPS];
  return all[(all.indexOf(f) + dir + all.length) % all.length]!;
}

/** Where `query` appears in `title` (case-insensitive), to highlight it; null if it does not. */
export function matchRange(title: string, query: string): [number, number] | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const i = title.toLowerCase().indexOf(q);
  return i < 0 ? null : [i, i + q.length];
}

// ---------------------------------------------------------------- running

/**
 * Navigation for a command: show the target view (never toggling it closed,
 * unlike a rail click) with its left panel expanded, on the named panel.
 */
export function goTo(nav: NavState, to: NavTarget): NavState {
  if (to.view === 'settings') return openSettings(nav, to.place);
  if (to.view === 'home') return nav.view === 'home' ? nav : { ...nav, view: 'home', lastWorkspace: 'home' };
  if ('panel' in to && to.panel && to.sub !== undefined) return selectRoute(nav, to.view, to.panel as never, to.sub);
  if ('panel' in to && to.panel === 'result') return selectPanel(nav, 'evaluate', 'comparisons');
  if ('panel' in to && to.panel) return selectPanel(nav, to.view, to.panel as never);
  return showWorkspace(nav, to.view);
}

/** Whether the browser runs on a Mac (or iPad): the palette uses ⌘K there. */
export function isMacPlatform(n: {
  platform?: string;
  userAgent?: string;
  userAgentData?: { platform?: string };
}): boolean {
  const p = n.userAgentData?.platform || n.platform || '';
  if (p) return /mac|iphone|ipad|ipod/i.test(p);
  return /Macintosh|Mac OS X|iPhone|iPad/.test(n.userAgent ?? '');
}

/**
 * The palette shortcut: ⌘K on a Mac, Ctrl+K elsewhere (the other one stays
 * with the system: Ctrl+K deletes to the end of a line in Mac text fields).
 * Matched on the letter, so Dvorak and Colemak use their own K; layouts
 * without Latin letters fall back to the physical key. A held key repeats
 * nothing ('ignore'), but the browser does not get it either.
 */
export function paletteKeyAction(
  e: {
    key: string;
    code: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    repeat?: boolean;
  },
  isMac: boolean
): 'toggle' | 'ignore' | null {
  const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey || e.shiftKey) return null;
  const key = e.key.toLowerCase();
  const isK = key === 'k' || (!/^[a-z]$/.test(key) && e.code === 'KeyK');
  if (!isK) return null;
  return e.repeat ? 'ignore' : 'toggle';
}

/** A shortcut as the platform names it: Option instead of Alt on a Mac. */
export function shortcutLabel(shortcut: string, isMac: boolean): string {
  return isMac ? shortcut.replace(/\bAlt\b/g, 'Option') : shortcut;
}

export function paletteShortcutLabel(isMac: boolean): string {
  return isMac ? '⌘K' : 'Ctrl K';
}
