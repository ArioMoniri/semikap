import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '../lib/state/store';
import { attachOhifFrame, ohifBridge } from '../lib/ohif/instance';
import { onViewerLoaded, syncActiveSeries, syncSegmentations } from '../lib/ohif/session';
import { pickFiles, readDroppedFiles, type PickedFile } from '../lib/fs/filesystem';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';
import { CONNECT_ONCE, cacheStorageLookup, loadOfflinePack, offlineExplanation, packStatus } from '../lib/offline/assets';
import { isTauri } from '../lib/desktop/updater';

/** How long the viewer may take to start offline before the shell checks why. */
const OFFLINE_START_CHECK_MS = 6_000;

const VIEWER_LOAD_FAILED = 'The viewer could not load. Check the connection, then reload the page.';

/**
 * Offline and not every viewer file is cached, so OHIF cannot finish starting.
 * Never true in the desktop app, which ships the viewer.
 */
async function viewerMissingOffline(): Promise<boolean> {
  if (isTauri() || navigator.onLine !== false) return false;
  const pack = await loadOfflinePack();
  const lookup = cacheStorageLookup();
  if (!pack || !lookup) return true;
  return !(await packStatus(pack, lookup).catch(() => ({ viewer: false }))).viewer;
}

interface Props {
  /** Files dropped anywhere on the viewer, or chosen from the empty state. */
  onFilesDropped(files: PickedFile[]): void;
  onOpenExamples(): void;
  onSearchIdc(): void;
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
export function OhifViewer({ onFilesDropped, onOpenExamples, onSearchIdc }: Props) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const volume = useAppStore((s) => s.volume);
  const ready = useAppStore((s) => s.viewerReady);
  const setViewerReady = useAppStore((s) => s.setViewerReady);
  const unavailable = useAppStore((s) => s.viewerUnavailable);
  const pushError = useAppStore((s) => s.pushError);
  const [dragging, setDragging] = useState(false);
  const [loadKey, setLoadKey] = useState(0);

  // Offline before /ohif/ was ever downloaded: say so (CONNECT_ONCE) instead of
  // "Starting viewer…" forever or the browser's cross-origin error.
  const markUnavailable = useCallback((on: boolean) => {
    ohifBridge.setUnavailable(on);
    useAppStore.getState().setViewerUnavailable(on);
  }, []);
  const retry = useCallback(() => {
    markUnavailable(false);
    const frame = frameRef.current;
    if (frame) frame.src = '/ohif/';
  }, [markUnavailable]);
  useEffect(() => {
    if (!unavailable) return;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [unavailable, retry]);

  const setFrame = useCallback((el: HTMLIFrameElement | null) => {
    frameRef.current = el;
    attachOhifFrame(el);
  }, []);

  // Wait for OHIF's services after every (re)load of the iframe, then
  // subscribe to the events the shell mirrors.
  useEffect(() => {
    let cancelled = false;
    let off: (() => void) | undefined;
    setViewerReady(false);
    ohifBridge
      .waitForReady(120_000)
      .then(() => {
        if (cancelled) return;
        setViewerReady(true);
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
    const check = window.setTimeout(() => {
      void viewerMissingOffline().then((missing) => {
        if (missing && !cancelled && !ohifBridge.isReady()) markUnavailable(true);
      });
    }, OFFLINE_START_CHECK_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(check);
      off?.();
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
      if (navigator.onLine === false) markUnavailable(true);
      else pushError(VIEWER_LOAD_FAILED);
      return;
    }
    setLoadKey((k) => k + 1);
    try {
      const doc = frameRef.current?.contentDocument;
      doc?.addEventListener('dragenter', (e) => {
        if (e.dataTransfer?.types.includes('Files')) setDragging(true);
      });
    } catch {
      /* cross-origin (should not happen): drop target still works from the shell */
    }
  }, [markUnavailable, pushError]);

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
            {unavailable && !ready ? (
              <EmptyState
                title="Viewer not available offline yet"
                actions={
                  <Button variant="primary" onClick={retry}>
                    Try again
                  </Button>
                }
              >
                {CONNECT_ONCE}
              </EmptyState>
            ) : ready ? (
              <EmptyState
                title="No series open"
                actions={
                  <>
                    <Button variant="primary" onClick={() => void chooseFiles()}>
                      Choose files
                    </Button>
                    <Button onClick={onOpenExamples}>Open an example</Button>
                    <Button onClick={onSearchIdc}>Search IDC</Button>
                  </>
                }
              >
                Drop DICOM, NIfTI or NRRD files here, or open one from the Data panel.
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
