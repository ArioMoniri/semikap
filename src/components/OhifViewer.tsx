import { useCallback, useEffect, useRef, useState } from 'react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useAppStore } from '../lib/state/store';
import { attachOhifFrame, ohifBridge } from '../lib/ohif/instance';
import { convertLocalStudyAs, onViewerLoaded, syncActiveSeries, syncSegmentations } from '../lib/ohif/session';
import { readDroppedFiles, type PickedFile } from '../lib/fs/filesystem';

interface Props {
  sidebarCollapsed: boolean;
  onToggleSidebar(): void;
  /** Files dropped anywhere on the viewer. */
  onFilesDropped(files: PickedFile[]): void;
}

/**
 * The radiology viewer: OHIF, embedded from /ohif/ in a same-origin iframe.
 * The shell drives it through `ohifBridge`; this component owns the iframe,
 * keeps the store in sync with OHIF events, and adds a slim header with the
 * study name. OHIF stays in its segmentation mode: the measurement tools
 * TAMIAS uses for SAM prompts are added to that mode by ohif/app-config.js,
 * so there is no mode switch that could drop unsaved labelmaps.
 */
export function OhifViewer({ sidebarCollapsed, onToggleSidebar, onFilesDropped }: Props) {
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
          if (msg && !cancelled) pushError(msg);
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

  const meta = volume?.meta;
  // NIfTI / NRRD files carry no modality: the converter guesses CT or MR
  // (window, storage class). Let the user correct the guess.
  const converted = volume?.origin === 'local' && volume.sourceFormat !== 'dicom';
  const convertedAs = meta?.modality === 'CT' || meta?.modality === 'MR' ? meta.modality : null;
  return (
    <section
      id="viewer"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-black"
      aria-label="Image viewer"
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes('Files')) setDragging(true);
      }}
    >
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-white/10 bg-slate-950 px-2 text-[11px] text-white/75">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
          title={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
          className="inline-flex h-6 w-6 items-center justify-center rounded border border-white/15 bg-white/5 hover:bg-white/15"
        >
          {sidebarCollapsed ? <PanelLeftOpen className="h-3.5 w-3.5" /> : <PanelLeftClose className="h-3.5 w-3.5" />}
        </button>
        <div className="min-w-0 flex-1 truncate" role="status" aria-label="Study">
          {volume ? (
            <>
              <span className="font-medium text-white/90">{volume.name}</span>
              {meta && (
                <span className="ml-2 tabular-nums text-white/50">
                  {meta.dims.join(' × ')} · {meta.spacing.map((s) => s.toFixed(2)).join(' × ')} mm
                </span>
              )}
            </>
          ) : (
            <span className="text-white/50">{ready ? 'No study open' : 'Starting viewer…'}</span>
          )}
        </div>
        {converted && convertedAs && (
          <label className="flex shrink-0 items-center gap-1 text-white/60" title="NIfTI and NRRD files do not record the modality. Change it if the guess is wrong; the study is reopened.">
            Converted as
            <select
              aria-label="Modality of the converted series"
              value={convertedAs}
              onChange={(e) => {
                convertLocalStudyAs(e.target.value as 'CT' | 'MR').catch((err: Error) => pushError(`Viewer: ${err.message}`));
              }}
              className="rounded border border-white/15 bg-slate-900 px-1 py-0.5 text-[11px] text-white/85"
            >
              <option value="CT">CT</option>
              <option value="MR">MR</option>
            </select>
          </label>
        )}
      </div>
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
          <div className="pointer-events-none absolute inset-0 grid place-items-center bg-black text-sm text-white/55">
            <div className="space-y-2 text-center">
              <div className="text-base font-semibold text-white/75">{ready ? 'No image loaded' : 'Starting viewer…'}</div>
              <div>Open a DICOM series, NIfTI or NRRD file on the left, or drop files here.</div>
              <div className="text-xs text-white/40">Images are processed on this device and are not uploaded.</div>
            </div>
          </div>
        )}
        {dragging && (
          <div
            className="absolute inset-0 z-10 grid place-items-center border-2 border-dashed border-tamias-accent bg-black/60 text-sm text-white"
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
