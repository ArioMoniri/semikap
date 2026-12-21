import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '../lib/state/store';
import { attachOhifFrame, ohifBridge } from '../lib/ohif/instance';
import { onViewerLoaded, syncActiveSeries, syncSegmentations } from '../lib/ohif/session';
import { pickFiles, readDroppedFiles, type PickedFile } from '../lib/fs/filesystem';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';
import { offlineExplanation, viewerMissingOffline, viewerReloadDelayMs, watchViewerStart } from '../lib/offline/assets';
import { VIEWER_NOT_SAVED, VIEWER_OFFLINE_NOTE_ID } from '../lib/ui/example-copy';
import { isTauri } from '../lib/desktop/updater';
import { SHIPPED_EXAMPLE } from '../lib/fs/shipped-example';
import { VIEWER_START_BOUNDS, ViewerStart, type ViewerStartBounds } from '../lib/ohif/viewer-start';
import { recordCrash } from '../lib/diagnostics/crash-log';
import { watchViewerPanels } from '../lib/ohif/viewer-panels';

/** How long the viewer may take to start offline before the shell checks why. */
const OFFLINE_START_CHECK_MS = 6_000;

const VIEWER_LOAD_FAILED = 'The viewer could not load. Check the connection, then reload the page.';

/**
 * Browser tests (e2e/viewer-start.spec.ts) shorten the start's bounds by
 * setting `window.__tamiasViewerStartMs` (no progress) and, optionally,
 * `window.__tamiasViewerStartBounds` (the others, see ViewerStartBounds)
 * before the page loads, so they do not have to wait minutes or fake the
 * page's clock (a fake clock in the viewer's document changes how it draws).
 * Each is taken only within 1 s and its real value; nothing else reads them.
 */
function testStartBound(): { bounds?: Partial<ViewerStartBounds>; tickMs?: number } {
  if (typeof window === 'undefined') return {};
  const w = window as { __tamiasViewerStartMs?: unknown; __tamiasViewerStartBounds?: unknown };
  const bounds: Partial<ViewerStartBounds> = {};
  const take = (key: keyof ViewerStartBounds, ms: unknown) => {
    if (typeof ms === 'number' && ms >= 1_000 && ms <= VIEWER_START_BOUNDS[key]) bounds[key] = ms;
  };
  take('attemptMs', w.__tamiasViewerStartMs);
  const more = w.__tamiasViewerStartBounds;
  if (more && typeof more === 'object') {
    for (const key of ['loadingQuietMs', 'attemptCapMs', 'deadlineMs'] as const) take(key, (more as Record<string, unknown>)[key]);
  }
  return Object.keys(bounds).length ? { bounds, tickMs: 250 } : {};
}

interface Props {
  /** Files dropped anywhere on the viewer, or chosen from the empty state. */
  onFilesDropped(files: PickedFile[]): void;
  /** Open the example that comes with the app, at once. */
  onOpenExample(): void;
  /** Show the list of examples in the side panel. */
  onMoreExamples(): void;
  /** Open › Examples is on screen: its first row already shows the example's credit. */
  examplesListShown?: boolean;
}

const IMAGE_ACCEPT: Record<string, string[]> = {
  'application/dicom': ['.dcm', '.dicom'],
  'application/octet-stream': ['.nii', '.nii.gz', '.nrrd', '.gz'],
};

/**
 * The radiology viewer: OHIF, embedded from /ohif/ in a same-origin iframe.
 * The shell drives it through `ohifBridge`; this component owns the iframe
 * and keeps the store in sync with OHIF events. The study name lives in the
 * top bar. OHIF stays in its segmentation mode: the measurement tools TAMIAS
 * uses for SAM prompts are added to that mode by ohif/app-config.js, so there
 * is no mode switch that could drop unsaved labelmaps.
 */
export function OhifViewer({ onFilesDropped, onOpenExample, onMoreExamples, examplesListShown = false }: Props) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const volume = useAppStore((s) => s.volume);
  const ready = useAppStore((s) => s.viewerReady);
  const setViewerReady = useAppStore((s) => s.setViewerReady);
  const unavailable = useAppStore((s) => s.viewerUnavailable);
  const pushError = useAppStore((s) => s.pushError);
  const startFailed = useAppStore((s) => s.viewerStartFailed);
  // "Did not start" is shown instead of everything else but the offline message.
  const showStartFailed = startFailed && !unavailable;
  const tryAgainRef = useRef<HTMLButtonElement | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [loadKey, setLoadKey] = useState(0);

  // Offline before /ohif/ was ever downloaded, or the connection dropped
  // before the parts a study needs were: say so (CONNECT_ONCE) instead of
  // "Starting viewer…" forever or the browser's cross-origin error. The bridge
  // also marks the viewer unavailable when an open fails that way.
  const markUnavailable = useCallback((on: boolean) => ohifBridge.setUnavailable(on), []);
  useEffect(() => ohifBridge.onUnavailableChange((on) => useAppStore.getState().setViewerUnavailable(on)), []);
  // Reloads of the viewer that failed since the last retry (null: no retry in progress).
  const reloadFailures = useRef<number | null>(null);
  const reloadTimer = useRef<number | undefined>(undefined);
  // A fresh viewer document: one whose lazily loaded parts failed offline stays broken.
  // The old document is going away: not ready until the new one is.
  const reload = useCallback(
    (navigate = true) => {
      window.clearTimeout(reloadTimer.current);
      markUnavailable(false);
      setViewerReady(false);
      const frame = frameRef.current;
      if (frame && navigate) frame.src = '/ohif/';
    },
    [markUnavailable, setViewerReady]
  );
  // Bumped for a new iframe element (the start's reload, #190).
  const [frameKey, setFrameKey] = useState(0);
  const retry = useCallback(() => {
    reloadFailures.current = 0;
    reload();
  }, [reload]);
  useEffect(() => {
    if (!unavailable) return;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [unavailable, retry]);
  useEffect(() => () => window.clearTimeout(reloadTimer.current), []);

  const setFrame = useCallback((el: HTMLIFrameElement | null) => {
    frameRef.current = el;
    attachOhifFrame(el);
  }, []);

  // The viewer's start has a bound (#190): a document that does not report
  // ready in time is reloaded once on its own, and when that start fails too
  // the viewer says it did not start and offers "Try again". Opens asked for
  // meanwhile wait for the start (the bridge holds them) and go ahead after a
  // successful retry.
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  // Counts documents that reached ready; 0 while one is starting.
  const [readyDoc, setReadyDoc] = useState(0);
  const readyCount = useRef(0);
  const [start] = useState(
    () =>
      new ViewerStart({
        ...testStartBound(),
        wait: (signal) => ohifBridge.waitForReady(Number.POSITIVE_INFINITY, { ownClock: true, signal }),
        progress: () => ohifBridge.startProgress(),
        // A new frame, not a new src: setting the same src again is ignored while the frame
        // still waits for a document that never arrives.
        reload: () => {
          reloadRef.current(false);
          setFrameKey((k) => k + 1);
        },
        offline: (e) => offlineExplanation(e as Error).then(Boolean),
        diagnose: () => ohifBridge.startDiagnostics(),
        // Each change of the watchdog's decision, for the e2e output and a person's console (#237).
        onDecision: (d) => {
          const line = `[TAMIAS] viewer start: ${d.decision} (document ${d.attempt}, ${(d.elapsedMs / 1000).toFixed(1)} s, last file ${(d.quietMs / 1000).toFixed(1)} s ago)`;
          console.info(line);
          // The last few, kept for a browser test that timed out (e2e/fixtures/ohif.ts waitForViewer).
          const w = window as { __tamiasViewerStartLog?: string[] };
          w.__tamiasViewerStartLog = [...(w.__tamiasViewerStartLog ?? []), line].slice(-30);
        },
        onPhase: (phase, detail) => {
          const store = useAppStore.getState();
          if (phase === 'starting') {
            ohifBridge.setStartState('starting');
            store.setViewerReady(false);
            store.setViewerStartFailed(false);
            setReadyDoc(0);
          } else if (phase === 'ready') {
            ohifBridge.setStartState('none');
            store.setViewerStartFailed(false);
            store.setViewerReady(true);
            setReadyDoc(++readyCount.current);
          } else if (phase === 'unavailable') {
            ohifBridge.setStartState('none');
            ohifBridge.setUnavailable(true);
          } else {
            // A study asked for still opens once the viewer starts; Run says it did not start.
            ohifBridge.setStartState('failed');
            store.setViewerStartFailed(true);
            const d = detail?.diagnostics;
            const flat: Record<string, string | number | boolean> = d
              ? {
                  readyState: d.readyState,
                  bootRan: d.bootRan,
                  assetFailures: d.assetFailures,
                  webglContextLost: d.webglContextLost,
                  globals:
                    Object.entries(d.globals)
                      .filter(([, on]) => on)
                      .map(([k]) => k)
                      .join(',') || 'none',
                }
              : {};
            console.warn('[TAMIAS] The viewer did not start after one automatic reload', flat);
            recordCrash({
              source: 'viewer',
              message: 'The viewer did not start after one automatic reload.',
              detail: flat,
            });
          }
        },
      })
  );
  useEffect(
    () => () => {
      start.stop();
      ohifBridge.setStartState('none');
    },
    [start]
  );
  const tryAgain = useCallback(() => void start.retry(), [start]);

  // Every (re)load of the iframe is a start of a viewer document.
  useEffect(() => {
    const attempt = start.begin();
    // Only until this document has started: a restart for the next study is not a viewer that cannot start.
    const stopCheck = watchViewerStart({
      delayMs: OFFLINE_START_CHECK_MS,
      started: attempt.done,
      isReady: () => ohifBridge.isReady(),
      missing: viewerMissingOffline,
      document: () => {
        try {
          return frameRef.current?.contentDocument ?? null;
        } catch {
          return null;
        }
      },
      onCannotStart: () => markUnavailable(true),
    });
    return () => {
      attempt.cancel();
      stopCheck();
    };
  }, [loadKey, start, markUnavailable]);

  // Once a document is ready: subscribe to the events the shell mirrors.
  useEffect(() => {
    if (!readyDoc) return;
    let cancelled = false;
    // The viewer's own panels keep their width, and the shell knows what they take (#158). Per
    // ready document: a new start (reload, Try again, a new frame) stops it, the next ready
    // document starts it on its own window.
    const win = frameRef.current?.contentWindow;
    const stopPanels = win ? watchViewerPanels(win) : undefined;
    const off = ohifBridge.subscribe((e) => {
      if (e.type === 'segmentations-changed') syncSegmentations();
      else if (e.type === 'active-display-set-changed' || e.type === 'display-sets-added') {
        void syncActiveSeries();
        syncSegmentations();
      }
    });
    // After a reload OHIF rebuilds its display sets (new UIDs) and may
    // have shown them before we subscribed: re-sync, or reopen the study.
    void onViewerLoaded().then((msg) => {
      if (msg && !cancelled) pushError(msg, { kind: 'study' });
    });
    return () => {
      cancelled = true;
      off();
      stopPanels?.();
    };
  }, [readyDoc, pushError]);

  // Drag-and-drop: drops over the iframe land in OHIF's document, so watch
  // it for dragenter and raise a drop target above the iframe.
  const onFrameLoad = useCallback(() => {
    // The browser's own error page (another origin, so no document): /ohif/
    // could not be fetched. Offline, that means it was never downloaded;
    // online, it is a server or network error, so say that plainly.
    let page: Document | null = null;
    try {
      page = frameRef.current?.contentDocument ?? null;
    } catch {
      page = null;
    }
    if (!page && !isTauri()) {
      setViewerReady(false);
      if (navigator.onLine === false) {
        markUnavailable(true);
        return;
      }
      // Back online, but the reload did not get through yet: try again shortly.
      const delay = reloadFailures.current === null ? null : viewerReloadDelayMs(++reloadFailures.current);
      if (delay !== null) reloadTimer.current = window.setTimeout(reload, delay);
      else {
        reloadFailures.current = null;
        pushError(VIEWER_LOAD_FAILED);
      }
      return;
    }
    reloadFailures.current = null;
    setLoadKey((k) => k + 1);
    try {
      const doc = frameRef.current?.contentDocument;
      doc?.addEventListener('dragenter', (e) => {
        if (e.dataTransfer?.types.includes('Files')) setDragging(true);
      });
    } catch {
      /* cross-origin (should not happen): drop target still works from the shell */
    }
  }, [markUnavailable, pushError, reload, setViewerReady]);

  // "Did not start": the one thing to do next gets the focus, but only from the viewer itself.
  // The Radiology workspace stays mounted while another view is open: a start that fails there
  // must not take the focus from what the person is doing (Settings, a dialog, a field).
  // When a late start clears the message while Try again had the focus, the focus goes to the
  // viewer, not to the page (a removed element fires no blur: tracked with onFocus/onBlur).
  const tryAgainFocused = useRef(false);
  useEffect(() => {
    if (!showStartFailed) {
      if (tryAgainFocused.current) {
        tryAgainFocused.current = false;
        const active = document.activeElement;
        if (!active || active === document.body) sectionRef.current?.focus({ preventScroll: true });
      }
      return;
    }
    const button = tryAgainRef.current;
    if (!button || button.getClientRects().length === 0) return;
    const active = document.activeElement;
    const free = !active || active === document.body || !!sectionRef.current?.contains(active);
    if (free) button.focus();
  }, [showStartFailed]);

  const chooseFiles = useCallback(async () => {
    const files = await pickFiles(IMAGE_ACCEPT, { anyFile: true });
    if (files.length) onFilesDropped(files);
  }, [onFilesDropped]);

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      id="viewer"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-viewer outline-none"
      aria-label="Image viewer"
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes('Files')) setDragging(true);
      }}
    >
      <div className="relative min-h-0 flex-1">
        <iframe
          key={frameKey}
          ref={setFrame}
          src="/ohif/"
          title="OHIF viewer"
          onLoad={onFrameLoad}
          className="absolute inset-0 h-full w-full border-0"
          allow="fullscreen; clipboard-write"
        />
        {showStartFailed && (
          // In a narrow window the side panel's drawer closes to show this (RadiologyWorkspace).
          <div className="dark absolute inset-0 grid place-items-center overflow-auto bg-viewer p-4">
            <EmptyState
              title="The viewer did not start"
              actions={
                <Button
                  ref={tryAgainRef}
                  variant="primary"
                  onClick={tryAgain}
                  onFocus={() => (tryAgainFocused.current = true)}
                  onBlur={() => (tryAgainFocused.current = false)}
                  data-viewer-try-again=""
                >
                  Try again
                </Button>
              }
            >
              It was restarted once and still did not start. If Try again does not help, reload the page.
            </EmptyState>
          </div>
        )}
        {!volume && !showStartFailed && (
          // The viewer area stays dark in both themes, so this uses the dark tokens.
          <div className="dark absolute inset-0 grid place-items-center bg-viewer">
            {unavailable ? (
              // The one place that says so: the side panel only disables its Open buttons (and points here).
              <EmptyState
                title="Viewer not available offline"
                actions={
                  <Button variant="primary" onClick={retry}>
                    Try again
                  </Button>
                }
              >
                <span id={VIEWER_OFFLINE_NOTE_ID}>{VIEWER_NOT_SAVED}</span>
              </EmptyState>
            ) : ready ? (
              <EmptyState
                title="No series open"
                actions={
                  <>
                    <Button variant="primary" onClick={() => void chooseFiles()}>
                      Choose files
                    </Button>
                    <Button onClick={onOpenExample} data-testid="viewer-open-example">
                      Open the example
                    </Button>
                    <button
                      type="button"
                      onClick={onMoreExamples}
                      className="h-7 rounded-sm px-1 text-body-sm text-accent underline-offset-2 hover:underline"
                    >
                      More examples
                    </button>
                  </>
                }
              >
                Drop DICOM, NIfTI or NRRD files here, or choose Open in the side panel.
                {/* The example is a CC BY image: its credit is shown where it is offered. While the
                    examples list is shown beside the viewer, the list's first row carries it. */}
                {!examplesListShown && (
                  <span data-testid="viewer-example-credit" className="mt-2 block text-caption text-subtle">
                    The example is a chest CT. Credit: {SHIPPED_EXAMPLE.shortCredit}
                  </span>
                )}
              </EmptyState>
            ) : (
              <p className="text-body text-muted">Starting viewer…</p>
            )}
          </div>
        )}
        {dragging && (
          <div
            className="absolute inset-0 z-10 grid place-items-center border-2 border-dashed border-accent bg-viewer/70 text-body text-fg"
            onDragOver={(e) => e.preventDefault()}
            onDragLeave={() => setDragging(false)}
            onDrop={async (e) => {
              e.preventDefault();
              setDragging(false);
              const files = await readDroppedFiles(e.nativeEvent);
              if (files.length) onFilesDropped(files);
            }}
          >
            Drop to open in the viewer
          </div>
        )}
      </div>
    </section>
  );
}
