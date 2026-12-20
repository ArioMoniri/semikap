import { useCallback, useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import {
  DOWNLOAD_STOPPED,
  PACK_PARTS,
  STORAGE_FULL,
  cacheStorageLookup,
  downloadLine,
  formatMegabytes,
  freeStorage,
  offlineStatusLine,
  packStatus,
  pruneStaleCaches,
  storageWarning,
  warmOfflinePack,
  type WarmProgress,
} from '../lib/offline/assets';
import { useOfflineAvailability } from '../lib/offline/useOfflineAvailability';
import { useNotices } from '../lib/ui/notice-store';
import { failureMessage } from '../lib/ui/templates';
import { Button } from './ui/Button';
import { DemoPackSection } from './DemoPackSection';
import { settingsSizeLine } from '../lib/offline/demo-pack';
import { InlineMessage } from './ui/Panel';
import { Progress } from './ui/Progress';
import { DATA_SAVER_VIEWER, savesData } from '../lib/offline/data-saver';

/** "Save everything for a demo" sits under the row's own control, set off by a line. */
const DEMO_PLACE = 'border-t border-line pt-2';

/**
 * Settings › Storage › Offline use. The service worker installs only the small
 * app shell; this fetches the viewer, the model runtime and Transformers.js
 * from the app's own origin, once, when the user asks.
 */
export function OfflineAvailabilitySection() {
  const [state, refresh] = useOfflineAvailability();
  const otherSaving = useNotices((s) => s.offlineSaving !== null);
  const [progress, setProgress] = useState<WarmProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  // The start button and Stop replace each other: when the one with focus goes, focus moves to the other.
  const stopRef = useRef<HTMLButtonElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const [refocus, setRefocus] = useState(0);
  useEffect(() => {
    if (refocus) (startRef.current ?? statusRef.current)?.focus();
  }, [refocus]);
  const focusStop = useRef(false);
  const downloading = progress !== null;
  useEffect(() => {
    if (downloading && focusStop.current) stopRef.current?.focus();
    focusStop.current = false;
  }, [downloading]);

  const start = useCallback(async () => {
    if (state.kind !== 'ready') return;
    const lookup = cacheStorageLookup();
    if (!lookup) return;
    // Whether the button had the focus is read when it is pressed: while the free space is read,
    // the demo list beside it can arrive and put it in a new row (a new element), and the focus
    // with it is gone (seen under load in CI).
    focusStop.current = !!startRef.current && startRef.current === document.activeElement;
    const ctl = new AbortController();
    abort.current = ctl;
    setError(null);
    setWarning(storageWarning(await freeStorage(), state.remaining));
    // The status bar's "Offline use" item shows the same percentage while this runs (L5).
    const show = (p: WarmProgress) => {
      setProgress(p);
      useNotices.setState({ offlineSaving: p.total > 0 ? (p.done / p.total) * 100 : -1 });
    };
    show({ done: 0, total: 0 });
    try {
      const status = await warmOfflinePack(state.pack, { lookup, signal: ctl.signal, onProgress: show });
      if (!PACK_PARTS.every((p) => status[p])) setError(STORAGE_FULL);
      else setWarning(null);
      // Copies an earlier version left behind are no longer needed.
      await pruneStaleCaches(state.pack);
    } catch (e) {
      if (ctl.signal.aborted) {
        // A late Stop: the last files may have arrived anyway. Say "Stopped" only if something is still missing.
        const after = await packStatus(state.pack, lookup).catch(() => null);
        if (!after || !PACK_PARTS.every((p) => after[p])) setError(DOWNLOAD_STOPPED);
        else setWarning(null);
      } else {
        setError(failureMessage('make the app available offline', e));
      }
    } finally {
      abort.current = null;
      const hadFocus = !!stopRef.current && stopRef.current === document.activeElement;
      setProgress(null);
      useNotices.setState({ offlineSaving: null });
      await refresh();
      if (hadFocus) setRefocus((n) => n + 1);
    }
  }, [state, refresh]);

  if (state.kind === 'checking') return <p className="text-body-sm text-muted">Checking…</p>;
  if (state.kind === 'desktop') {
    return (
      <div className="space-y-2">
        <p className="text-body text-fg">The desktop app includes the viewer and model runtime, so everything works offline.</p>
        <DemoPackSection className={DEMO_PLACE} />
      </div>
    );
  }
  if (state.kind === 'unsupported') {
    return (
      <p className="text-body text-fg">
        Not available in this window: it cannot keep files for offline use (a private window, or a development server).
      </p>
    );
  }

  const { status, remaining: size, parts } = state;
  const missing = PACK_PARTS.filter((p) => !status[p]);
  // "Save everything for a demo" is saving these same files: this waits for it.
  const demoSaving = !progress && otherSaving;
  const pct = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div className="space-y-2">
      <p ref={statusRef} tabIndex={-1} className="text-body text-fg" role="status" data-testid="offline-status">
        {offlineStatusLine(parts)}
      </p>
      {missing.length === 0 ? (
        <p className="text-body-sm text-muted">The viewer and both model runtimes are kept in this browser.</p>
      ) : progress ? (
        <div className="space-y-1">
          <Progress value={pct} aria-label="Downloading for offline use" />
          <div className="flex items-center gap-2 text-body-sm text-muted">
            <span>
              {formatMegabytes(progress.done)} of {formatMegabytes(progress.total || size)}
            </span>
            <Button ref={stopRef} size="sm" variant="ghost" onClick={() => abort.current?.abort()}>
              Stop
            </Button>
          </div>
        </div>
      ) : null}
      {!status.viewer && !progress && savesData() && (
        <p className="text-body-sm text-muted" data-testid="offline-data-saver">
          {DATA_SAVER_VIEWER}
        </p>
      )}
      {warning && !error && (
        <InlineMessage tone="warning" role="status">
          {warning}
        </InlineMessage>
      )}
      {error && (
        <InlineMessage tone="danger" role="alert">
          {error}
        </InlineMessage>
      )}
      {missing.length > 0 && !progress ? (
        // "Make available offline" and "Save everything for a demo" side by side, with one short line
        // of sizes; each button's full sentence is its description.
        <DemoPackSection
          disabled={progress !== null}
          beside={
            <Button ref={startRef} onClick={() => void start()} disabled={demoSaving} aria-describedby="offline-pack-help">
              <Download />
              Make available offline
            </Button>
          }
          besideHelp={
            <span id="offline-pack-help" className="sr-only">
              {downloadLine(parts)}
            </span>
          }
          sharedLine={(demoLeft) => settingsSizeLine(size, demoLeft)}
        />
      ) : (
        <DemoPackSection className={DEMO_PLACE} disabled={progress !== null} />
      )}
    </div>
  );
}
