import { memo, useCallback, useEffect, useLayoutEffect, useRef, type ComponentProps } from 'react';
import { useAppStore } from '../../lib/state/store';
import { selectVolume, useAppStoreLater } from '../../lib/state/use-app-store-later';
import { openLocalFiles } from '../../lib/ohif/session';
import { ohifBridge } from '../../lib/ohif/instance';
import type { PickedFile } from '../../lib/fs/filesystem';
import type { NavState, PanelId } from '../../lib/ui/workspace';
import { LocalFilePicker } from '../LocalFilePicker';
import { ExamplesPanel } from '../ExamplesPanel';
import { IdcBrowser } from '../IdcBrowser';
import { RadiologyRun } from '../library/RadiologyRun';
import { SamPanel } from '../SamPanel';
import { ExportPanel } from '../ExportPanel';
import { OhifViewer } from '../OhifViewer';
import { Segmented, Tabs, tabPanelProps } from '../ui/Tabs';
import {
  watchReopen,
  exampleOfPicker,
  examplePicker,
  panelNav,
  pendingReopenPicker,
  requestReopen,
  takeReopen,
  type ReopenPicker,
} from '../../lib/ui/commands';
import { SHIPPED_EXAMPLE } from '../../lib/fs/shipped-example';
import type { OpenSource } from '../../lib/ui/open-source';
import { useOpenSource } from './useOpenSource';
import { cn } from '../../lib/ui/cn';
import { savesData } from '../../lib/offline/data-saver';
import { leaveReview } from '../../lib/inference/worker-runs';
import { LeftPanel } from './LeftPanel';
import { RadiologyInspector } from './Inspector';

const PANEL_TABS = panelNav('radiology').map(({ id, label }) => ({ id, label }));

type DataSource = OpenSource;

const SOURCE_PICKERS = ['radiology-data', 'radiology-examples', 'radiology-idc'] as const;
const SOURCE_OF: Record<(typeof SOURCE_PICKERS)[number], DataSource> = {
  'radiology-data': 'local',
  'radiology-examples': 'examples',
  'radiology-idc': 'idc',
};
function sourceFor(picker: ReopenPicker | null): DataSource | null {
  // One example asked for by name: Examples shows it; the list itself takes the request and opens it.
  if (exampleOfPicker(picker) !== null) return 'examples';
  return picker && Object.hasOwn(SOURCE_OF, picker) ? SOURCE_OF[picker as keyof typeof SOURCE_OF] : null;
}

/**
 * `inert` (React 18 has no prop for it) with `aria-hidden`: nothing inside
 * can be focused, clicked or read, and that reaches into the viewer's frame.
 */
const inertProps = (on: boolean): Record<string, unknown> => (on ? { inert: '', 'aria-hidden': true } : {});

/**
 * A hidden workspace keeps its place and size under the view on screen
 * (#139). OHIF measures its panels in px: hidden with `display: none` its
 * frame has no layout, the panel group measures 0 wide, and the layout it
 * computes from that (a 787 px left panel, a 9 px right one) stays after the
 * workspace is shown again. So the workspace is only made invisible, which
 * also takes it out of the tab order, hit testing and the accessibility
 * tree; `aria-hidden` says the same. (Not `inert` here: the modal layers
 * count on no element of the page being inert once they close.) The viewer's
 * own document is made inert, below. The panels' own content is not laid out (as before), only their
 * columns, so the viewer keeps exactly the width it has on screen.
 */
// `pointer-events-none` is a safety net no test can see: `invisible` already takes the workspace out of hit testing.
const HIDDEN_LAID_OUT = 'invisible pointer-events-none absolute inset-0 [&_aside>*]:hidden';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Focusable, and on screen (not in a hidden or inert part of the page). */
const canFocus = (el: Element | null): el is HTMLElement =>
  el instanceof HTMLElement && el.isConnected && el.getClientRects().length > 0 && !el.closest('[inert], [aria-hidden="true"]');

/**
 * Review › Radiology: the four steps (Open, Run, Segment, Export) in the left
 * panel, as in Pathology; OHIF in the centre; Details on the right (closed by
 * default so it does not stack with OHIF's own segmentation panel).
 *
 * In a narrow window (`drawer`) the side panel and Details open over the
 * viewer instead of beside it, with a scrim: a click on it, or Escape,
 * closes the one that is open. The viewer under the scrim is inert.
 */
export const RadiologyWorkspace = memo(function RadiologyWorkspace({
  nav,
  hidden,
  width,
  maxWidth,
  onWidth,
  drawer,
  panelDrawer,
  detailsDrawer,
  onClosePanel,
  inspectorOpen,
  onCloseDetails,
  onOpenPanel,
  onResultReady,
}: {
  nav: NavState;
  hidden: boolean;
  width: number;
  /** The widest the docked side panel can be dragged in this window. */
  maxWidth: number;
  onWidth(w: number): void;
  /** A narrow window: the side panel and Details open over the viewer (lib/ui/review-layout.ts). */
  drawer: boolean;
  /** The side panel opens over the viewer: a narrow window, or docked it would squeeze the image. */
  panelDrawer: boolean;
  /** Details opens over the viewer, likewise. */
  detailsDrawer: boolean;
  /** Close the side panel (the drawer's scrim and Escape). */
  onClosePanel(): void;
  inspectorOpen: boolean;
  onCloseDetails(): void;
  onOpenPanel(p: PanelId<'radiology'>): void;
  /** A model run finished (readies the Export panel without switching view). */
  onResultReady(): void;
}) {
  const result = useAppStore((s) => s.result);
  useOpenCodeWarm();
  const pushError = useAppStore((s) => s.pushError);
  // Leaving Review ends its model worker, and the memory it holds (#162); the next run starts another.
  useEffect(() => {
    if (hidden) leaveReview();
  }, [hidden]);
  // A recent image opened again from Home or the palette is chosen from Local;
  // an example (and "Open an example study") from Examples; "Search the public
  // archive (IDC)" and `#/radiology/idc` show the IDC source. On a first visit
  // the request came before this mounted, so it is taken here.
  // Otherwise the source used last comes back (kept for the profile).
  // The initializer only reads the request: a render can be thrown away and
  // run again (this workspace mounts lazily, #160). It is taken after mount,
  // with any request made between this render and its effects.
  const [source, setSource] = useOpenSource(() => sourceFor(pendingReopenPicker()));
  useEffect(
    () =>
      watchReopen((picker) => {
        const s = sourceFor(picker);
        if (!s) return;
        takeReopen(SOURCE_PICKERS);
        setSource(s);
      }),
    [setSource]
  );
  const panel = nav.panel.radiology ?? 'open';
  /** Open › Examples, with focus on the list. */
  const showExamples = useCallback(() => {
    requestReopen('radiology-examples');
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('[data-reopen="radiology-examples"]')?.focus({ preventScroll: true })
      )
    );
  }, []);

  /** Open picked / dropped files (one volume or a DICOM series) in OHIF. */
  const openFiles = useCallback(
    async (files: PickedFile[]) => {
      try {
        const warnings = await openLocalFiles(files);
        for (const w of warnings) pushError(w, { kind: 'study' });
      } catch (e) {
        pushError(`Could not open the image: ${(e as Error).message}`, { kind: 'study' });
      }
    },
    [pushError]
  );

  // A finished run readies the Export panel, where the result can be saved.
  const lastResult = useRef(result);
  useEffect(() => {
    if (result && result !== lastResult.current) onResultReady();
    lastResult.current = result;
  }, [result, onResultReady]);

  const mainRef = useRef<HTMLElement>(null);
  const collapsed = nav.collapsed.radiology;
  // A drawer is open over the viewer: Details, or the side panel.
  const detailsOver = detailsDrawer && inspectorOpen;
  const over = !hidden && (detailsOver || (panelDrawer && !collapsed));
  const closeDrawer = useCallback(() => {
    if (detailsOver) onCloseDetails();
    else onClosePanel();
  }, [detailsOver, onCloseDetails, onClosePanel]);

  // Escape closes the drawer wherever focus is on the page (the rail button
  // that opened it, say), unless a layer above took it (the palette, a sheet).
  useEffect(() => {
    if (!over) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest('[role="dialog"], [aria-modal="true"]')) return;
      e.preventDefault();
      closeDrawer();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [over, closeDrawer]);

  // The viewer did not start (#190): in a narrow window the drawer covers the viewer and its
  // message, and nothing in the panel works without the viewer: close the drawer, once per
  // failure (the first time it covers the message). Opened again by the reader, it stays open.
  // Focus that was in it goes to Try again (below).
  const startFailed = useAppStore((s) => s.viewerStartFailed);
  const closedForFailure = useRef(false);
  useEffect(() => {
    if (!startFailed) {
      closedForFailure.current = false;
      return;
    }
    // Shown, with no drawer left over the viewer (Details, then the side panel): done for this failure.
    if (hidden || closedForFailure.current) return;
    if (over) closeDrawer();
    else closedForFailure.current = true;
  }, [startFailed, over, hidden, closeDrawer]);

  // A drawer opened (the rail, the Details button) takes focus, and gives it
  // back to what opened it when it closes; failing that, to the workspace.
  // Not when it is only the window or the view that changed.
  const opener = useRef<HTMLElement | null>(null);
  const drawers = `${panelDrawer}/${detailsDrawer}`;
  const was = useRef({ over, drawers, hidden });
  useEffect(() => {
    const prev = was.current;
    was.current = { over, drawers, hidden };
    if (prev.drawers !== drawers || prev.hidden !== hidden || prev.over === over) return;
    const main = mainRef.current;
    if (!main) return;
    if (over) {
      const from = document.activeElement;
      opener.current = from instanceof HTMLElement && !main.contains(from) ? from : null;
      const box = main.querySelector(detailsOver ? '[data-drawer="details"]' : 'aside[aria-label="Radiology panel"]');
      const first = Array.from(box?.querySelectorAll(FOCUSABLE) ?? []).find(canFocus);
      first?.focus({ preventScroll: true });
      return;
    }
    // Closed: focus that was in it (or on the scrim, or lost) goes back.
    const a = document.activeElement;
    if (a && a !== document.body && canFocus(a) && !main.contains(a)) return;
    const tryAgain = startFailed ? main.querySelector<HTMLElement>('[data-viewer-try-again]') : null;
    const back = canFocus(tryAgain) ? tryAgain : canFocus(opener.current) ? opener.current : main;
    opener.current = null;
    back.focus({ preventScroll: true });
  }, [over, drawers, hidden, detailsOver, startFailed]);

  // Neither `visibility: hidden` nor `inert` on an ancestor reaches into a
  // frame's document: a script in the viewer could still take
  // focus (OHIF focuses its viewport after an open), and keys would then go
  // to a viewer nobody sees. So the viewer's own document is made inert too,
  // again on each load (a viewer restart replaces the document).
  const columnRef = useRef<HTMLDivElement>(null);
  const viewerInert = hidden || over;

  // A study that finishes opening while the workspace is hidden does not
  // focus the viewer then, but once it is shown (#139 review, H1): after the
  // shell has focused the workspace, as when the open finished on screen.
  useLayoutEffect(() => {
    if (hidden) {
      ohifBridge.setViewerShown(false);
      return;
    }
    const raf = requestAnimationFrame(() => ohifBridge.setViewerShown(true));
    return () => cancelAnimationFrame(raf);
  }, [hidden]);

  // And if the viewer takes focus anyway while hidden (a script in it calls
  // its window's focus()), focus goes straight back to where it was on the
  // page, else to the view on screen. Keys never reach a viewer nobody sees.
  // (Chromium can give the frame the keys while this page still reports the
  // field as its active element: the frame's own document says so.)
  useEffect(() => {
    if (!hidden) return;
    const column = columnRef.current;
    const frame = () => column?.querySelector('iframe') ?? null;
    const frameHasFocus = () => {
      const f = frame();
      if (!f) return false;
      if (document.activeElement === f) return true;
      try {
        return !!f.contentDocument?.hasFocus();
      } catch {
        return false;
      }
    };
    let last: Element | null = document.activeElement;
    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof Element && e.target !== frame() && !mainRef.current?.contains(e.target)) last = e.target;
    };
    const takeBack = () => {
      if (!frameHasFocus()) return;
      const view = Array.from(document.querySelectorAll('main[data-view]')).find((m) => m !== mainRef.current && canFocus(m));
      const to = canFocus(last) ? last : view;
      // This window first: focusing the element that is already active would not move the keys back from the frame.
      window.focus();
      if (to instanceof HTMLElement && document.activeElement !== to) to.focus({ preventScroll: true });
      if (document.activeElement === frame()) (document.activeElement as HTMLElement).blur();
    };
    // Inside the frame's focus event this window cannot take focus back yet: as soon as that script is done.
    const soon = () => {
      takeBack();
      queueMicrotask(takeBack);
      setTimeout(takeBack);
    };
    // The frame's window gets `focus`; listen again on each load (a viewer restart replaces it).
    // Offline it can hold the browser's error page, another origin: any call on that window
    // throws, which in this effect's cleanup took the whole app down. Nothing there takes focus.
    let win: Window | null = null;
    const listen = (on: boolean) => {
      try {
        if (on) win?.addEventListener('focus', soon);
        else win?.removeEventListener('focus', soon);
      } catch {
        /* not our document */
      }
    };
    const watch = () => {
      listen(false);
      win = frame()?.contentWindow ?? null;
      listen(true);
    };
    watch();
    column?.addEventListener('load', watch, true);
    document.addEventListener('focusin', onFocusIn, true);
    window.addEventListener('blur', soon);
    takeBack();
    return () => {
      listen(false);
      column?.removeEventListener('load', watch, true);
      document.removeEventListener('focusin', onFocusIn, true);
      window.removeEventListener('blur', soon);
    };
  }, [hidden]);
  useEffect(() => {
    const column = columnRef.current;
    if (!column) return;
    const apply = () => {
      try {
        column.querySelector('iframe')?.contentDocument?.documentElement.toggleAttribute('inert', viewerInert);
      } catch {
        /* not our document (the browser's error page): nothing to focus in it */
      }
    };
    apply();
    // load does not bubble; catch it on the way down.
    column.addEventListener('load', apply, true);
    return () => column.removeEventListener('load', apply, true);
  }, [viewerInert]);

  return (
    <main
      ref={mainRef}
      data-view="radiology"
      data-layout={drawer ? 'drawer' : 'docked'}
      tabIndex={-1}
      className={cn('relative flex min-h-0 min-w-0 flex-1 outline-none', hidden && HIDDEN_LAID_OUT)}
      aria-label="Radiology"
      {...(hidden ? { 'aria-hidden': true } : {})}
    >
      <LeftPanel
        width={width}
        // A drawer has one width: no resize handle.
        {...(panelDrawer ? {} : { onWidth, max: maxWidth })}
        collapsed={collapsed}
        // Kept while collapsed: the shell can close this panel to make room, and reopening shows it as it was.
        keepMounted
        label="Radiology panel"
        {...(panelDrawer ? { className: 'absolute inset-y-0 left-0 z-20 shadow-overlay' } : {})}
      >
        <Tabs
          items={PANEL_TABS}
          value={panel}
          onChange={(id) => onOpenPanel(id)}
          label="Radiology steps"
          idBase="rad"
        />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div {...tabPanelProps('rad', 'open', panel === 'open')}>
            <div className="px-3 pt-3">
              <Segmented<DataSource>
                label="Data source"
                className="w-full [&>button]:flex-auto [&>button]:whitespace-nowrap"
                items={[
                  { id: 'local', label: 'Local' },
                  { id: 'examples', label: 'Examples' },
                  { id: 'idc', label: 'Public archive (IDC)' },
                ]}
                value={source}
                onChange={setSource}
              />
            </div>
            {source === 'local' && <OpenStudyPicker onPicked={(f) => void openFiles(f)} />}
            {source === 'examples' && <ExamplesPanel onOpenPanel={onOpenPanel} />}
            {source === 'idc' && <IdcBrowser />}
          </div>
          <div {...tabPanelProps('rad', 'run', panel === 'run')}>
            <RadiologyRun onOpenData={() => onOpenPanel('open')} />
          </div>
          <div {...tabPanelProps('rad', 'segment', panel === 'segment')}>
            <SamPanel />
          </div>
          <div {...tabPanelProps('rad', 'export', panel === 'export')}>
            <ExportPanel
              onOpenAnotherExample={() => {
                onOpenPanel('open');
                showExamples();
              }}
            />
          </div>
        </div>
      </LeftPanel>
      <div ref={columnRef} className="relative flex min-h-0 min-w-0 flex-1" data-testid="viewer-column" {...inertProps(over)}>
        <OhifViewer
          onFilesDropped={(f) => void openFiles(f)}
          onOpenExample={() => {
            onOpenPanel('open');
            requestReopen(examplePicker(SHIPPED_EXAMPLE.id));
          }}
          onMoreExamples={() => {
            onOpenPanel('open');
            showExamples();
          }}
          examplesListShown={panel === 'open' && source === 'examples' && !nav.collapsed.radiology}
        />
      </div>
      {over && (
        // Not a control for assistive technology: Escape and the panel's own toggle do the same.
        // Dark in both themes: the viewer under it stays a dark picture, and the drawer's edge stands out.
        <div aria-hidden="true" data-testid="drawer-scrim" onClick={closeDrawer} className="absolute inset-0 z-10 bg-viewer/60" />
      )}
      {inspectorOpen &&
        (detailsDrawer ? (
          <div data-drawer="details" className="absolute inset-y-0 right-0 z-20 flex shadow-overlay">
            <RadiologyInspector />
          </div>
        ) : (
          <RadiologyInspector />
        ))}
    </main>
  );
});

/**
 * Open › Local with the open study's details. It reads the study itself, so
 * opening one re-renders this, not the whole workspace, and in a render after
 * the one that names the study (#240).
 */
function OpenStudyPicker({ onPicked }: Pick<ComponentProps<typeof LocalFilePicker>, 'onPicked'>) {
  const volume = useAppStoreLater(selectVolume);
  return <LocalFilePicker onPicked={onPicked} current={volume} />;
}

/**
 * Load the code that opens local files (and its DICOM reader) while the
 * page is idle, not when the first file is dropped: loading and running it
 * then was the drop's own long task on a slow machine (#240). Not with Data
 * Saver on: then it loads on first use, as before.
 */
function useOpenCodeWarm(): void {
  useEffect(() => {
    if (savesData()) return;
    const warm = () => void import('../../lib/ohif/local-study').catch(() => undefined);
    if (typeof window.requestIdleCallback === 'function') {
      const idle = window.requestIdleCallback(warm, { timeout: 5000 });
      return () => window.cancelIdleCallback(idle);
    }
    const timer = window.setTimeout(warm, 1000);
    return () => window.clearTimeout(timer);
  }, []);
}
