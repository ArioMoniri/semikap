import { History } from 'lucide-react';
import { discardRestoreOffer, restoreKeptWork, useRestoreOffer } from '../lib/ohif/work-restore';
import { Button } from './ui/Button';
import { toast } from './ui/Toast';

/**
 * After a reload or a crash: masks that were not exported were kept on this
 * computer (lib/ohif/work-restore.ts). One strip above the status bar offers
 * them back. Restore opens the study again and puts the masks back;
 * Discard removes the kept copy. The study's name is shown on screen only.
 * When the open study's masks cannot be kept (the device refused, or an
 * earlier copy waits to be restored), the strip says so.
 */
export function RestoreWorkNotice({ onShowStudy }: { onShowStudy(): void }) {
  const offer = useRestoreOffer((s) => s.offer);
  const busy = useRestoreOffer((s) => s.busy);
  const error = useRestoreOffer((s) => s.error);
  const note = useRestoreOffer((s) => s.note);
  if (!offer) {
    if (!note) return null;
    return (
      <div
        role="status"
        data-notice="keep-work"
        className="flex shrink-0 items-center gap-2 border-t border-warning/40 bg-warning/10 px-3 py-1.5 text-body-sm text-fg forced-colors:border-[color:CanvasText]"
      >
        <History aria-hidden="true" className="h-4 w-4 shrink-0 text-warning" />
        <span className="min-w-0 flex-1">{note}</span>
      </div>
    );
  }
  const n = offer.segmentations.length;
  const restore = async () => {
    onShowStudy();
    try {
      const done = await restoreKeptWork();
      if (done) toast(`Restored ${done === 1 ? '1 mask' : `${done} masks`} on ${offer.name}.`, 'success');
    } catch {
      /* the strip says why */
    }
  };
  return (
    <div
      role="region"
      aria-label="Restore your work"
      data-notice="restore-work"
      className="flex shrink-0 flex-wrap items-center gap-2 border-t border-accent/40 bg-accent-soft px-3 py-1.5 text-body-sm text-fg forced-colors:border-[color:CanvasText]"
    >
      <History aria-hidden="true" className="h-4 w-4 shrink-0 text-accent" />
      <span className="min-w-0 flex-1">
        <span className="font-medium">Restore your work on {offer.name}?</span>{' '}
        <span className="text-muted">
          {n === 1 ? '1 mask was' : `${n} masks were`} not exported when the page closed. {n === 1 ? 'It was' : 'They were'} kept on this computer.
        </span>
        {note && (
          <span role="status" className="block">
            {note}
          </span>
        )}
        {error && (
          <span role="alert" className="block text-danger">
            Could not restore: {error}
          </span>
        )}
      </span>
      <Button size="xs" variant="primary" onClick={() => void restore()} disabled={busy}>
        {busy ? 'Restoring…' : 'Restore'}
      </Button>
      <Button size="xs" variant="outline" onClick={() => void discardRestoreOffer()} disabled={busy}>
        Discard
      </Button>
    </div>
  );
}
