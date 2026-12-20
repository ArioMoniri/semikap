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
import { watchViewerPanels } from '../lib/ohif/viewer-panels';

/** How long the viewer may take to start offline before the shell checks why. */
const OFFLINE_START_CHECK_MS = 6_000;

const VIEWER_LOAD_FAILED = 'The viewer could not load. Check the connection, then reload the page.';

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
  const reload = useCallback(() => {
    window.clearTimeout(reloadTimer.current);
    markUnavailable(false);
    setViewerReady(false);
    const frame = frameRef.current;
    if (frame) frame.src = '/ohif/';
  }, [markUnavailable, setViewerReady]);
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

  // Wait for OHIF's services after every (re)load of the iframe, then
  // subscribe to the events the shell mirrors.
  useEffect(() => {
    let cancelled = false;
    let off: (() => void) | undefined;
    let stopPanels: (() => void) | undefined;
    setViewerReady(false);
    const started = ohifBridge.waitForReady(120_000);
    started
      .then(() => {
        if (cancelled) return;
        setViewerReady(true);
        // The viewer's own panels keep their width, and the shell knows what they take (#158).
        const win = frameRef.current?.contentWindow;
        if (win) stopPanels = watchViewerPanels(win);
        off = ohifBridge.subscribe((e) => {
          if (e.type === 'segmentations-changed') syncSegmentations();
          else if (e.type === 'active-display-set-changed' || e.type === 'display-sets-added') {
            void syncActiveSeries();
            syncSegmentations();
          }
        });
        // After a reload OHIF rebuilds its display sets (new UIDs) and may
        // have shown them before we subscribed: re-sync, or reopen the study.
        return onViewerLoaded().then((msg) => {
          if (msg && !cancelled) pushError(msg, { kind: 'study' });
        });
      })
      .catch(async (e: Error) => {
        if (cancelled) return;
        if (await offlineExplanation(e)) markUnavailable(true);
        else pushError(`Viewer: ${e.message}`);
      });
    // Only until this document has started: a restart for the next study is not a viewer that cannot start.
    const stopCheck = watchViewerStart({
      delayMs: OFFLINE_START_CHECK_MS,
      started,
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
      cancelled = true;
      stopCheck();
      off?.();
      stopPanels?.();
    };
  }, [loadKey, setViewerReady, pushError, markUnavailable]);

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

  const chooseFiles = useCallback(async () => {
    const files = await pickFiles(IMAGE_ACCEPT, { anyFile: true });
    if (files.length) onFilesDropped(files);
  }, [onFilesDropped]);

  return (
    <section
      id="viewer"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-viewer"
      aria-label="Image viewer"
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes('Files')) setDragging(true);
      }}
    >
      <div className="relative min-h-0 flex-1">
        <iframe
          ref={setFrame}
          src="/ohif/"
          title="OHIF viewer"
          onLoad={onFrameLoad}
          className="absolute inset-0 h-full w-full border-0"
          allow="fullscreen; clipboard-write"
        />
        {!volume && (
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
