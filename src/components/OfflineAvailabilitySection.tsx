import { useCallback, useRef, useState } from 'react';
import { Check, Download, X } from 'lucide-react';
import {
  PACK_PARTS,
  cacheStorageLookup,
  formatMegabytes,
  packSize,
  warmOfflinePack,
  type WarmProgress,
} from '../lib/offline/assets';
import { useOfflineAvailability } from '../lib/offline/useOfflineAvailability';
import { failureMessage } from '../lib/ui/templates';
import { Button } from './ui/Button';
import { InlineMessage } from './ui/Panel';
import { Progress } from './ui/Progress';

/** A tick or a cross, read out as "yes" or "not yet". */
function Mark({ ok }: { ok: boolean }) {
  return (
    <>
      {ok ? (
        <Check aria-hidden className="inline size-4 align-text-bottom text-success" />
      ) : (
        <X aria-hidden className="inline size-4 align-text-bottom text-muted" />
      )}
      <span className="sr-only">{ok ? 'yes' : 'not yet'}</span>
    </>
  );
}

/**
 * Settings › Storage › Offline use. The service worker installs only the small
 * app shell; this fetches the viewer, the model runtime and Transformers.js
 * from the app's own origin, once, when the user asks.
 */
export function OfflineAvailabilitySection() {
  const [state, refresh] = useOfflineAvailability();
  const [progress, setProgress] = useState<WarmProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const start = useCallback(async () => {
    if (state.kind !== 'ready') return;
    const lookup = cacheStorageLookup();
    if (!lookup) return;
    const ctl = new AbortController();
    abort.current = ctl;
    setError(null);
    setProgress({ done: 0, total: 0 });
    try {
      await warmOfflinePack(state.pack, { lookup, signal: ctl.signal, onProgress: setProgress });
    } catch (e) {
      setError(ctl.signal.aborted ? 'Stopped. What was downloaded is kept.' : failureMessage('make the app available offline', e));
    } finally {
      abort.current = null;
      setProgress(null);
      await refresh();
    }
  }, [state, refresh]);

  if (state.kind === 'checking') return <p className="text-body-sm text-muted">Checking…</p>;
  if (state.kind === 'desktop') {
    return <p className="text-body text-fg">The desktop app includes the viewer and model runtime, so everything works offline.</p>;
  }
  if (state.kind === 'unsupported') {
    return (
      <p className="text-body text-fg">
        Not available in this window: it cannot keep files for offline use (a private window, or a development server).
      </p>
    );
  }

  const { pack, status } = state;
  const missing = PACK_PARTS.filter((p) => !status[p]);
  const size = packSize(pack, missing);
  const pct = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div className="space-y-2">
      <p className="text-body text-fg" role="status" data-testid="offline-status">
        Available offline: viewer <Mark ok={status.viewer} />, model runtime <Mark ok={status.runtime} />
      </p>
      {missing.length === 0 ? (
        <p className="text-body-sm text-muted">The viewer, the model runtime and Transformers.js are kept in this browser.</p>
      ) : progress ? (
        <div className="space-y-1">
          <Progress value={pct} aria-label="Downloading for offline use" />
          <div className="flex items-center gap-2 text-body-sm text-muted">
            <span>
              {formatMegabytes(progress.done)} of {formatMegabytes(progress.total || size)}
            </span>
            <Button size="sm" variant="ghost" onClick={() => abort.current?.abort()}>
              Stop
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-1">
          <Button onClick={() => void start()}>
            <Download />
            Make available offline
          </Button>
          <p className="text-body-sm text-muted">
            Downloads {formatMegabytes(size)} once from this app's own site, then keeps it in this browser.
          </p>
        </div>
      )}
      {error && (
        <InlineMessage tone="danger" role="alert">
          {error}
        </InlineMessage>
      )}
    </div>
  );
}
