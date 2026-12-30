import { lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../lib/state/store';
import { isTauri } from '../lib/desktop/updater';
import { askBeforeLeaving, measurementsPart, registerWorkProbe, type WorkPart } from '../lib/state/unsaved-work';
import { ohifBridge } from '../lib/ohif/instance';
import { detectBackend } from '../lib/diagnostics/gpu';
import { appendAudit } from '../lib/fs/audit';
import {
  chooseAgainText,
  requestReopen,
  setting,
  settingAnchorId,
  type Command,
  type CommandAction,
  type NavTarget,
  type SettingId,
} from '../lib/ui/commands';
import { CONFIRM_SETTINGS, loadTaskModel } from '../lib/registry/library-actions';
import { addProfileModel } from '../lib/state/model-cache-index';
import { markStepDoneLater, updateChecklist, withHidden, withStepDone } from '../lib/ui/getting-started';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { isReviewMode, type PanelId, type ReviewMode, type View } from '../lib/ui/workspace';
import { followActiveProfile } from '../lib/state/comparisonStore';
import { Home } from './Home';
import { AddModelSheet } from './library/AddModelSheet';
import { openAddModel, openConfirmModel, type AddModelFrom } from '../lib/state/libraryStore';
import { usePendingAlarms } from '../lib/monitor/usePendingAlarms';
import { StorageNotice } from './StorageNotice';
import { RestoreWorkNotice } from './RestoreWorkNotice';
import { CloseAppDialog } from './CloseAppDialog';
import { AskDialog } from './AskDialog';
import { checkRestoreOffer, masksKeptForRestore, startWorkAutosave } from '../lib/ohif/work-restore';
import { startDesktopCloseGuard } from '../lib/desktop/close-guard';
import { CommandPalette } from './shell/CommandPalette';
import { Rail } from './shell/Rail';
import { ShortcutsDialog } from './shell/ShortcutsDialog';
import { StatusBar } from './shell/StatusBar';
import { StudyContext, TopBar } from './shell/TopBar';

import { useNav } from './shell/useNav';
import { usePanelWidth } from './shell/usePanelWidth';
import { useReviewLayout } from './shell/useReviewLayout';
import { LAYOUT_NOTES } from '../lib/ui/review-layout';
import { Toaster, toast } from './ui/Toast';
import { useNotices } from '../lib/ui/notice-store';
import { useViewerPrewarm } from './shell/useViewerPrewarm';
import { WorkspaceBoundary } from './shell/WorkspaceBoundary';
import { UpdateBanner } from './UpdatePrompt';
import { settingsGroupOf } from '../lib/ui/settings-pages';
import { importWithRetry } from '../lib/offline/import-retry';

/** One element for the top bar's study name: a new one each render would render the top bar again. */
const studyContext = <StudyContext />;

/*
 * Each workspace is its own chunk (#160): Home, the page a first run lands
 * on, loads only the shell and itself. The service worker precaches every
 * chunk, so they all open offline as before. A load that fails (a stopped
 * service worker, #255) is asked again a few times before the workspace says
 * it could not be opened.
 */
const RadiologyWorkspace = lazy(() => importWithRetry(() => import('./shell/RadiologyWorkspace')).then((m) => ({ default: m.RadiologyWorkspace })));
const PathologyShell = lazy(() => importWithRetry(() => import('./pathology/PathologyShell')).then((m) => ({ default: m.PathologyShell })));
const BenchmarkWorkspace = lazy(() => importWithRetry(() => import('./BenchmarkWorkspace')).then((m) => ({ default: m.BenchmarkWorkspace })));
const MonitorWorkspace = lazy(() => importWithRetry(() => import('./MonitorWorkspace')).then((m) => ({ default: m.MonitorWorkspace })));
const LibraryWorkspace = lazy(() => importWithRetry(() => import('./library/LibraryWorkspace')).then((m) => ({ default: m.LibraryWorkspace })));
const SettingsPage = lazy(() => importWithRetry(() => import('./SettingsPage')).then((m) => ({ default: m.SettingsPage })));

/**
 * Focus an element once it is on screen: a command can open a view that
 * mounts (or is un-hidden) on the next render, or loads its code first the
 * first time it is shown (#160). Gives up after about five seconds.
 * A hidden Radiology workspace keeps its layout (so it has a box) but is
 * invisible and `aria-hidden`, and the page behind the palette is inert
 * while it closes: neither takes focus yet.
 */
function focusWhenReady(selector: string, then?: (el: HTMLElement) => void, frames = 300): void {
  const el = document.querySelector<HTMLElement>(selector);
  if (el && el.getClientRects().length > 0 && !el.closest('[inert], [aria-hidden="true"]')) {
    el.focus({ preventScroll: true });
    then?.(el);
    return;
  }
  if (frames > 0) requestAnimationFrame(() => focusWhenReady(selector, then, frames - 1));
}

/** The nearest ancestor that scrolls its content vertically. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if ((overflowY === 'auto' || overflowY === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/**
 * Centre an element in its own scroll container. Not scrollIntoView: that
 * also scrolls every ancestor that can move, the document included, which
 * pushed the top bar out of view.
 */
function scrollIntoContainer(el: HTMLElement): void {
  const box = scrollParent(el);
  if (!box) return;
  const r = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  box.scrollTop += r.top - b.top - Math.max(0, (b.height - r.height) / 2);
}

/** The row highlighted last and its timer: a new highlight ends the old one. */
let highlighted: { el: HTMLElement; timer: number } | null = null;

/** Scroll a settings row into view and highlight it briefly. */
function highlightRow(el: HTMLElement): void {
  if (highlighted) {
    window.clearTimeout(highlighted.timer);
    delete highlighted.el.dataset.highlight;
  }
  scrollIntoContainer(el);
  el.dataset.highlight = 'true';
  const timer = window.setTimeout(() => {
    delete el.dataset.highlight;
    highlighted = null;
  }, 2000);
  highlighted = { el, timer };
}

/**
 * The open study's work a reload would lose: each segmentation with labels
 * drawn or written in it (a model result is one), and its measurements
 * (saved by Measurements › Download). What came with the study is saved.
 */
function radiologyWork(): WorkPart[] {
  const s = useAppStore.getState();
  if (!s.volume) return [];
  const parts = s.segmentations.map((g) => ohifBridge.segmentationWork(g.segmentationId)).filter((p) => p !== null);
  const marks = measurementsPart(ohifBridge.marksForWork());
  if (marks) parts.push(marks);
  return parts;
}

/** Open the profile picker in the top bar (focus on its button, then its menu). */
function openProfilePicker(): void {
  focusWhenReady('[data-profile-picker]', (el) => {
    if (el.getAttribute('aria-expanded') !== 'true') el.click();
  });
}

/** Record a Getting started step as done for the active profile. */
function markStepDone(id: Parameters<typeof withStepDone>[1]): void {
  const profileId = useBenchmarkStore.getState().currentProfileId;
  if (profileId) updateChecklist(profileId, (s) => withStepDone(s, id));
}

/**
 * Open a recent file again (Home and the palette). A radiology model still
 * in browser storage loads from there by its hash; otherwise, or when it is
 * gone, its page opens with the file picker focused to choose the file again.
 */
async function reopenRecent(
  a: Extract<CommandAction, { kind: 'reopen' }>,
  show: (to: NavTarget) => void
): Promise<void> {
  // The page opens at once, in the click; loading a cached model follows.
  show(a.to);
  const focusPicker = () => {
    requestReopen(a.picker);
    requestAnimationFrame(() => focusWhenReady(`[data-reopen="${a.picker}"]`));
  };
  // A file of one's own the app has no lasting access to, or a model no longer stored.
  const sayWhy = () => {
    if (a.chooseAgain) toast(chooseAgainText(a.chooseAgain, { desktop: isTauri() }));
  };
  if (!a.modelHash) {
    sayWhy();
    focusPicker();
    return;
  }
  // The profile's own manifest for the file (its Library entry), as Review's picker loads it.
  const profileId = useBenchmarkStore.getState().currentProfileId;
  const r = profileId ? await loadTaskModel(profileId, a.modelHash).catch(() => null) : null;
  if (r?.kind === 'confirm') {
    toast(CONFIRM_SETTINGS);
    openConfirmModel('radiology', r.file, CONFIRM_SETTINGS);
    return;
  }
  if (r?.kind !== 'loaded' || !profileId) {
    sayWhy();
    focusPicker();
    return;
  }
  addProfileModel(profileId, a.modelHash);
  useAppStore.getState().setModel(r.model);
  toast(`Loaded ${r.model.manifest.name} again.`, 'success');
}

/**
 * The application shell (spec 3.2): top bar, workspace rail, one workspace
 * at a time, status bar. Home is the first-run view. Review's two viewers
 * share the rail item, the left panel width, its collapsed state and the
 * Details toggle (UX spec §3.2, §7). Radiology mounts on first use, or once
 * the page has loaded and the browser is idle (useViewerPrewarm), and then
 * stays mounted while hidden so the OHIF viewer keeps its study and
 * segmentations; Pathology and the other
 * workspaces mount on first visit and then stay, so switching between
 * Radiology and Pathology keeps the open study and slide.
 *
 * A hidden Radiology workspace also keeps its size (#139): it is laid out
 * under the view on screen, invisible and out of reach, because the viewer saves a
 * broken panel layout when its frame is measured with no size.
 *
 * Review's columns follow lib/ui/review-layout.ts so the image always has
 * room: where the side panel and Details do not fit together the shell keeps
 * the one opened last and says so, and in a narrow window they are drawers.
 */
export function AppShell() {
  const setBackend = useAppStore((s) => s.setBackend);
  const pushError = useAppStore((s) => s.pushError);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const togglePalette = useCallback(() => setPaletteOpen((o) => !o), []);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const showShortcuts = useCallback(() => setShortcutsOpen(true), []);
  const { nav, select, exitSettings, openSettings, openPanel, setPanel, rememberRoute, go } = useNav({
    onPaletteKey: togglePalette,
    onShortcutsKey: showShortcuts,
  });
  const navRef = useRef(nav);
  navRef.current = nav;
  const [width, setWidth] = usePanelWidth();
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const layout = useReviewLayout(width, inspectorOpen, nav.view === 'radiology');
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  // What the shell closed to keep the image wide enough (a polite live region).
  const [layoutNote, setLayoutNote] = useState('');
  const [visited, setVisited] = useState<Set<View>>(() => new Set([nav.view]));

  useEffect(() => {
    setVisited((v) => (v.has(nav.view) ? v : new Set(v).add(nav.view)));
  }, [nav.view]);

  // Leaving or reloading with masks or measurements not yet exported asks first (#152).
  useEffect(() => {
    const off = registerWorkProbe(radiologyWork);
    window.addEventListener('beforeunload', askBeforeLeaving);
    // The desktop window's close button asks by the same rule.
    const offClose = startDesktopCloseGuard({ keptForRestore: masksKeptForRestore });
    // Unsaved masks are kept on this computer as they change, and offered back after a reload.
    const offKeep = startWorkAutosave();
    void checkRestoreOffer();
    return () => {
      off();
      offClose();
      offKeep();
      window.removeEventListener('beforeunload', askBeforeLeaving);
    };
  }, []);

  useEffect(() => {
    detectBackend()
      .then((b) => {
        setBackend(b);
        void appendAudit({
          kind: 'app-start',
          message: `Booted on ${b.provider.toUpperCase()}${b.adapter ? ` (${b.adapter.vendor})` : ''}`,
          details: { provider: b.provider, isolated: b.crossOriginIsolated },
        });
      })
      .catch((e: Error) => pushError(`Could not detect the compute backend: ${e.message}`));
  }, [setBackend, pushError]);

  const openRadiology = useCallback((p: PanelId<'radiology'>) => openPanel('radiology', p), [openPanel]);
  // A finished run readies the Export panel but never pulls you out of
  // another workspace; there, a toast says where the result is.
  const viewRef = useRef(nav.view);
  viewRef.current = nav.view;
  const onResultReady = useCallback(() => {
    setPanel('radiology', 'export');
    // A model result lasts until reload; the checklist keeps the step done.
    markStepDone('run-model');
    if (viewRef.current !== 'radiology') {
      toast('Model run finished.', 'success', { action: { label: 'Show result', run: () => openPanel('radiology', 'export') }, durationMs: 10_000 });
    }
  }, [setPanel, openPanel]);
  const openEvaluate = useCallback((p: PanelId<'evaluate'>) => openPanel('evaluate', p), [openPanel]);
  // A step of New comparison, or a saved comparison (`#/evaluate/<id>`).
  const routeEvaluate = useCallback(
    (panel: 'new' | 'result', sub: string) => go({ view: 'evaluate', panel, sub }),
    [go]
  );
  // The same, while Evaluate is hidden: its page changes, the view and the address do not.
  const rememberEvaluate = useCallback(
    (panel: 'new' | 'result', sub: string) => rememberRoute('evaluate', panel, sub),
    [rememberRoute]
  );
  // Saved comparisons follow the active profile (the palette lists them by name).
  useEffect(() => followActiveProfile(), []);
  const openMonitor = useCallback((p: PanelId<'monitor'>) => openPanel('monitor', p), [openPanel]);
  // The rail's warning dot on Monitor: stop-rule alarms waiting for a decision.
  const alerts = usePendingAlarms(useBenchmarkStore((s) => s.currentProfileId)) ?? 0;
  const openPathology = useCallback((p: PanelId<'pathology'>) => openPanel('pathology', p), [openPanel]);
  const readyPathology = useCallback((p: PanelId<'pathology'>) => setPanel('pathology', p), [setPanel]);
  const switchReview = useCallback((m: ReviewMode) => select(m), [select]);

  // Collapse the side panel of the Review viewer on screen (the rail's own toggle, once).
  const collapseReviewPanel = useCallback(() => {
    const n = navRef.current;
    if (isReviewMode(n.view) && !n.collapsed[n.view]) select(n.view);
  }, [select]);
  // Details opened where it does not fit beside the side panel: the side panel gives way.
  const toggleDetails = useCallback(() => {
    const n = navRef.current;
    const opening = !inspectorOpen;
    if (opening && !layoutRef.current.fitsBoth && isReviewMode(n.view) && !n.collapsed[n.view]) {
      collapseReviewPanel();
      setLayoutNote(LAYOUT_NOTES.panelClosedForDetails);
    } else setLayoutNote('');
    setInspectorOpen(opening);
  }, [inspectorOpen, collapseReviewPanel]);
  const closeDetails = useCallback(() => setInspectorOpen(false), []);
  // The side panel opened (rail, palette, a link, Home) or the window got
  // narrower, and the two no longer fit together: Details gives way.
  const reviewPanelOpen = isReviewMode(nav.view) && !nav.collapsed[nav.view];
  useEffect(() => {
    if (!reviewPanelOpen || !inspectorOpen || layout.fitsBoth) return;
    setInspectorOpen(false);
    setLayoutNote(LAYOUT_NOTES.detailsClosedForPanel);
  }, [reviewPanelOpen, inspectorOpen, layout.fitsBoth]);
  // The shell's own note in the status bar when it closed a panel for the image: one at a time
  // (crossing the width back and forth does not pile up the same note), gone once it is undone.
  const closedNote = useRef<number | null>(null);
  const sayClosed = useCallback((message: string) => {
    const shown = useNotices.getState().toasts.find((t) => t.message === message);
    if (shown) {
      closedNote.current = shown.id;
      return;
    }
    toast(message, 'neutral', { durationMs: 10_000 });
    closedNote.current = useNotices.getState().toasts.at(-1)?.id ?? null;
  }, []);
  const unsayClosed = useCallback(() => {
    if (closedNote.current !== null) useNotices.getState().dismissToast(closedNote.current);
    closedNote.current = null;
  }, []);
  // The window got narrow enough for drawers with a study on screen, or the
  // viewer needs more room beside the image (its segmentation panel opened
  // for a result): what was docked beside it closes rather than lie over it
  // under a scrim, or squeeze the image (#158).
  const wasOver = useRef({ drawer: layout.drawer, panel: layout.panelDrawer, details: layout.detailsDrawer });
  useEffect(() => {
    const n = navRef.current;
    // Away from Radiology the layout is the other view's (no viewer panels): what is
    // remembered stays Radiology's, so coming back is not taken for a change (#158 review).
    if (n.view !== 'radiology') return;
    const prev = wasOver.current;
    wasOver.current = { drawer: layout.drawer, panel: layout.panelDrawer, details: layout.detailsDrawer };
    if (!useAppStore.getState().volume) return;
    const panel = layout.panelDrawer && !prev.panel && !n.collapsed.radiology;
    const details = layout.detailsDrawer && !prev.details && inspectorOpen;
    // Room again (a wider window, the segmentation panel closed): what the shell
    // closed for the image comes back, unless the reader has opened or closed it since.
    // Not when it would only push aside what the reader has open (they do not fit together).
    const back = shellClosed.current;
    if (back.panel && !layout.panelDrawer && prev.panel && n.collapsed.radiology && !(inspectorOpen && !layout.fitsBoth)) {
      justChanged.current.panel = true;
      select('radiology');
      unsayClosed();
    }
    if (back.details && !layout.detailsDrawer && prev.details && !inspectorOpen && (n.collapsed.radiology || layout.fitsBoth)) {
      justChanged.current.details = true;
      setInspectorOpen(true);
      unsayClosed();
    }
    if (!layout.panelDrawer) back.panel = false;
    if (!layout.detailsDrawer) back.details = false;
    if (!panel && !details) return;
    if (panel) collapseReviewPanel();
    if (details) setInspectorOpen(false);
    const which = panel && details ? 'both' : panel ? 'panel' : 'details';
    if (layout.drawer && !prev.drawer) {
      setLayoutNote(LAYOUT_NOTES[`${which}ClosedForWindow`]);
      return;
    }
    // Not something the reader did: said on screen (the status bar), which also reaches a screen reader.
    shellClosed.current = { panel: back.panel || panel, details: back.details || details };
    justChanged.current = { panel: justChanged.current.panel || panel, details: justChanged.current.details || details };
    sayClosed(LAYOUT_NOTES[`${which}ClosedForImage`]);
  }, [layout.drawer, layout.panelDrawer, layout.detailsDrawer, layout.fitsBoth, inspectorOpen, collapseReviewPanel, select, sayClosed, unsayClosed]);
  // What the shell closed to keep the image wide, to open again once there is room.
  const shellClosed = useRef({ panel: false, details: false });
  // The change the shell has just made (closed or opened again), not to be taken for the reader's.
  const justChanged = useRef({ panel: false, details: false });
  // The reader opened or closed one of them: the layout is theirs now, the shell leaves it alone.
  // Details opened or closed by the reader counts for the side panel too: it would be pushed aside.
  const radiologyCollapsed = nav.collapsed.radiology;
  useEffect(() => {
    if (justChanged.current.panel) justChanged.current.panel = false;
    else shellClosed.current.panel = false;
  }, [radiologyCollapsed]);
  useEffect(() => {
    if (justChanged.current.details) justChanged.current.details = false;
    else shellClosed.current = { panel: false, details: false };
  }, [inspectorOpen]);
  // The note is for the change just made: clear it so the same one can be said again.
  useEffect(() => {
    if (!layoutNote) return;
    const t = window.setTimeout(() => setLayoutNote(''), 8000);
    return () => window.clearTimeout(t);
  }, [layoutNote]);
  // The widest the side panel can be dragged in this window.
  const setPanelWidth = useCallback((w: number) => setWidth(Math.min(w, layoutRef.current.maxPanelWidth)), [setWidth]);

  // Commands from the palette: show the place, then put focus in it.
  const goFromPalette = useCallback(
    (to: NavTarget) => {
      go(to);
      requestAnimationFrame(() => focusWhenReady(`main[data-view="${to.view}"]`));
    },
    [go]
  );
  const openSetting = useCallback(
    (id: SettingId) => {
      go({ view: 'settings', place: setting(id).page });
      // After the view switch has focused the Settings page, move on to the row.
      requestAnimationFrame(() => focusWhenReady(`#${settingAnchorId(id)}`, highlightRow));
    },
    [go]
  );
  // "Show getting started": un-hide the profile's checklist and go Home.
  const showGettingStarted = useCallback(() => {
    const profileId = useBenchmarkStore.getState().currentProfileId;
    if (profileId) updateChecklist(profileId, (s) => withHidden(s, false));
    goFromPalette({ view: 'home' });
  }, [goFromPalette]);
  const goHome = useCallback(() => go({ view: 'home' }), [go]);
  // Restore your work: the study opens in Radiology, on Open.
  const showRadiology = useCallback(() => go({ view: 'radiology', panel: 'open' }), [go]);
  // "Add a model…" from Home or the palette: the one Add model sheet. Opened over a viewer, the model is loaded there once added.
  const addModel = useCallback(() => {
    const v = navRef.current.view;
    const from: AddModelFrom = v === 'radiology' || v === 'pathology' || v === 'library' || v === 'evaluate' ? v : 'home';
    openAddModel(from);
  }, []);
  // Home's cards, links and checklist run registry commands, as the palette does.
  const runCommand = useCallback(
    (c: Command) => {
      const a = c.action;
      if (a.kind === 'go') goFromPalette(a.to);
      else if (a.kind === 'setting') openSetting(a.setting);
      else if (a.kind === 'profiles') openProfilePicker();
      else if (a.kind === 'getting-started') showGettingStarted();
      else if (a.kind === 'shortcuts') showShortcuts();
      else if (a.kind === 'reopen') void reopenRecent(a, go);
      else if (a.kind === 'add-model') addModel();
    },
    [go, goFromPalette, openSetting, showGettingStarted, showShortcuts, addModel]
  );
  const reopen = useCallback(
    (a: Extract<CommandAction, { kind: 'reopen' }>) => void reopenRecent(a, go),
    [go]
  );

  // A study opened in Radiology completes "Open an example study" for the
  // profile it was opened in (the profile switch closes the study first).
  useEffect(
    () =>
      useAppStore.subscribe((s, prev) => {
        // After the task that shows the study (#240), for the profile it was opened in.
        if (s.volume && !prev.volume) void markStepDoneLater(useBenchmarkStore.getState().currentProfileId, 'open-example');
        // As a drawer the side panel covers the viewer: a study that has just
        // opened is shown by closing it.
        const opened = s.volume && s.volume.name !== prev.volume?.name;
        const n = navRef.current;
        if (opened && layoutRef.current.panelDrawer && n.view === 'radiology' && !n.collapsed.radiology) {
          collapseReviewPanel();
          setLayoutNote(LAYOUT_NOTES.panelClosedForStudy);
          requestAnimationFrame(() => focusWhenReady('main[data-view="radiology"]'));
        }
      }),
    [collapseReviewPanel]
  );

  const view = nav.view;
  const shown = (v: View) => view === v || visited.has(v);
  // A viewer on screen: menus, popovers and dialogs are solid, so no glass is drawn over the image (index.css).
  const viewerOnScreen = view === 'radiology' || view === 'pathology';
  useEffect(() => {
    document.documentElement.toggleAttribute('data-viewer', viewerOnScreen);
  }, [viewerOnScreen]);
  // Radiology (and its viewer) mounts on first use, or once Home has loaded
  // and the browser is idle, so the first study still opens quickly.
  const prewarmed = useViewerPrewarm();
  const radiologyOn = shown('radiology') || prewarmed;

  // Move focus to the workspace that was just shown (rail, shortcut, Back,
  // Settings and Exit settings), so keyboard and screen-reader users land in it.
  const focusView = useCallback((v: View) => {
    document.querySelector<HTMLElement>(`main[data-view="${v}"]`)?.focus({ preventScroll: true });
  }, []);
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) {
      firstView.current = false;
      return;
    }
    // A workspace shown for the first time loads its code first (#160): focus
    // it once it is there, unless the view changed or focus moved meanwhile.
    const from = document.activeElement;
    // The workspace left behind may drop focus to the page as it hides: that is not a move.
    const unmoved = () => {
      const now = document.activeElement;
      return now === from || now === null || now === document.body;
    };
    let frame = 0;
    const tryFocus = (left: number) => {
      if (navRef.current.view !== view || !unmoved()) return;
      const el = document.querySelector<HTMLElement>(`main[data-view="${view}"]`);
      if (el) el.focus({ preventScroll: true });
      else if (left > 0) frame = requestAnimationFrame(() => tryFocus(left - 1));
    };
    tryFocus(300);
    return () => cancelAnimationFrame(frame);
  }, [view]);

  // The top bar, rail, workspaces and status bar are memoised: what the
  // shell keeps for itself (the viewer's panel width, the layout note) must
  // not render the whole app again in one task (#240). Their props stay the
  // same objects while nothing they show changed.
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const reviewMode = isReviewMode(view);
  const inspector = useMemo(
    () => (reviewMode ? { open: inspectorOpen, toggle: toggleDetails } : undefined),
    [reviewMode, inspectorOpen, toggleDetails]
  );

  return (
    <div className="flex h-full w-full flex-col bg-canvas text-fg">
      <a
        href="#content"
        onClick={(e) => {
          e.preventDefault();
          focusView(view);
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[100] focus:rounded-sm focus:border focus:border-line-control focus:bg-panel focus:px-3 focus:py-2 focus:text-body focus:text-fg focus:no-underline focus:shadow-overlay"
      >
        Skip to content
      </a>
      <TopBar
        view={view}
        onHome={goHome}
        onSearch={openPalette}
        onReview={switchReview}
        context={view === 'radiology' ? studyContext : undefined}
        inspector={inspector}
      />
      <div className="flex min-h-0 flex-1">
        <Rail nav={nav} onSelect={select} alerts={alerts} />
        {/* `relative`: a hidden Radiology workspace is laid out under the view on screen. */}
        <div className="relative flex min-h-0 min-w-0 flex-1">
          {view === 'home' && <Home onRun={runCommand} />}
          {radiologyOn && (
            <WorkspaceBoundary view="radiology" label="Radiology" shown={view === 'radiology'}>
              <RadiologyWorkspace
                nav={nav}
                hidden={view !== 'radiology'}
                width={layout.panelDrawer ? layout.drawerWidth : layout.panelWidth}
                maxWidth={layout.maxPanelWidth}
                onWidth={setPanelWidth}
                drawer={layout.drawer}
                panelDrawer={layout.panelDrawer}
                detailsDrawer={layout.detailsDrawer}
                onClosePanel={collapseReviewPanel}
                inspectorOpen={inspectorOpen}
                onCloseDetails={closeDetails}
                onOpenPanel={openRadiology}
                onResultReady={onResultReady}
              />
            </WorkspaceBoundary>
          )}
          {/* One boundary each: a workspace loading for the first time, or failing to, never hides another. */}
          {shown('pathology') && (
            <WorkspaceBoundary view="pathology" label="Pathology" shown={view === 'pathology'}>
              <div hidden={view !== 'pathology'} className="flex min-h-0 min-w-0 flex-1">
                <PathologyShell
                  step={nav.panel.pathology ?? 'open'}
                  onStep={openPathology}
                  readyStep={readyPathology}
                  width={layout.panelWidth}
                  onWidth={setPanelWidth}
                  collapsed={nav.collapsed.pathology}
                  inspectorOpen={inspectorOpen}
                />
              </div>
            </WorkspaceBoundary>
          )}
          {shown('evaluate') && (
            <WorkspaceBoundary view="evaluate" label="Evaluate" shown={view === 'evaluate'}>
              <BenchmarkWorkspace
                nav={nav}
                hidden={view !== 'evaluate'}
                onOpenPanel={openEvaluate}
                onRoute={routeEvaluate}
                onRemember={rememberEvaluate}
              />
            </WorkspaceBoundary>
          )}
          {shown('monitor') && (
            <WorkspaceBoundary view="monitor" label="Monitor" shown={view === 'monitor'}>
              <MonitorWorkspace nav={nav} hidden={view !== 'monitor'} onOpenPanel={openMonitor} />
            </WorkspaceBoundary>
          )}
          {shown('library') && (
            <WorkspaceBoundary view="library" label="Library" shown={view === 'library'}>
              <LibraryWorkspace nav={nav} hidden={view !== 'library'} onGo={go} />
            </WorkspaceBoundary>
          )}
          {view === 'settings' && (
            <WorkspaceBoundary view="settings" label="Settings" shown>
              <SettingsPage
                place={nav.settings}
                onPlace={openSettings}
                onOpenSetting={openSetting}
                onShowShortcuts={showShortcuts}
                onExit={exitSettings}
              />
            </WorkspaceBoundary>
          )}
        </div>
      </div>
      {/* Above the status bar: it appears once the storage check answers, and moves nothing in the workspace. */}
      <RestoreWorkNotice onShowStudy={showRadiology} />
      <UpdateBanner
        onOpenUpdates={() => openSetting('about')}
        onUpdatesPage={view === 'settings' && settingsGroupOf(nav.settings).id === 'about'}
      />
      <StorageNotice />
      <StatusBar />
      <p role="status" aria-live="polite" data-testid="layout-note" className="sr-only">
        {layoutNote}
      </p>
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onGo={goFromPalette}
        onSetting={openSetting}
        onProfiles={openProfilePicker}
        onGettingStarted={showGettingStarted}
        onShortcuts={showShortcuts}
        onReopen={reopen}
        onAddModel={addModel}
      />
      <AddModelSheet />
      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
      <AskDialog />
      <CloseAppDialog />
      <Toaster view={nav.view} />
    </div>
  );
}
