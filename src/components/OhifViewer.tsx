import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '../lib/state/store';
import { attachOhifFrame, ohifBridge } from '../lib/ohif/instance';
import { onViewerLoaded, syncActiveSeries, syncSegmentations } from '../lib/ohif/session';
import { pickFiles, readDroppedFiles, type PickedFile } from '../lib/fs/filesystem';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';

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
  const pushError = useAppStore((s) => s.pushError);
  const [dragging, setDragging] = useState(false);
  const [loadKey, setLoadKey] = useState(0);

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
      .catch((e: Error) => {
        if (!cancelled) pushError(`Viewer: ${e.message}`);
      });
    return () => {
      cancelled = true;
      off?.();
    };
  }, [loadKey, setViewerReady, pushError]);

  // Drag-and-drop: drops over the iframe land in OHIF's document, so watch
  // it for dragenter and raise a drop target above the iframe.
  const onFrameLoad = useCallback(() => {
    setLoadKey((k) => k + 1);
    try {
      const doc = frameRef.current?.contentDocument;
      doc?.addEventListener('dragenter', (e) => {
        if (e.dataTransfer?.types.includes('Files')) setDragging(true);
      });
    } catch {
      /* cross-origin (should not happen): drop target still works from the shell */
    }
  }, []);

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
            {ready ? (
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
