import { useEffect } from 'react';
import { TriangleAlert, X } from 'lucide-react';
import { STORAGE_UNAVAILABLE_NOTICE, onStorageStatus, probeStorage, storageStatusNow } from '../lib/fs/storage-probe';
import { useNotices } from '../lib/ui/notice-store';
import { Button } from './ui/Button';
import { StatusItem } from './ui/StatusItem';

/**
 * One strip, just above the status bar, when this browser window cannot keep
 * data (Safari Private Browsing, an insecure context): the app works, but
 * models and results last only until the window closes. Warning tone and an
 * icon. The app's first frame does not wait for the storage check, so the
 * strip comes a moment later; above the status bar it takes its room from the
 * bottom edge, and nothing in the workspace moves down (under the top bar it
 * pushed the page down). Dismissing it leaves "Not saving" in the status bar
 * ({@link StorageItem}): the state stays visible.
 */
export function StorageNotice() {
  // Known already when the check answered before this rendered.
  const canSave = useNotices((s) => s.canSave) ?? storageStatusNow()?.persistent ?? null;
  const closed = useNotices((s) => s.storageStripClosed);

  useEffect(() => {
    void probeStorage();
    return onStorageStatus((s) => useNotices.setState({ canSave: s.persistent }));
  }, []);

  if (canSave !== false || closed) return null;
  return (
    <div
      role="status"
      aria-label="Storage"
      data-notice="storage-strip"
      className="flex shrink-0 items-center gap-2 border-t border-warning/40 bg-warning/10 px-3 py-1 text-body-sm text-fg forced-colors:border-[color:CanvasText]"
    >
      <TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0 text-warning" />
      <span className="min-w-0 flex-1">{STORAGE_UNAVAILABLE_NOTICE}</span>
      <Button size="icon-sm" variant="ghost" aria-label="Dismiss" title="Dismiss" onClick={() => useNotices.setState({ storageStripClosed: true })}>
        <X />
      </Button>
    </div>
  );
}

/** "Not saving" in the status bar, once the strip has been dismissed. */
export function StorageItem() {
  const show = useNotices((s) => s.canSave === false && s.storageStripClosed);
  if (!show) return null;
  return (
    <StatusItem id="storage" label="Not saving" status="warning" help={STORAGE_UNAVAILABLE_NOTICE} flashOnAppear title="Not saving">
      {(close) => (
        <>
          <p className="text-muted">{STORAGE_UNAVAILABLE_NOTICE}</p>
          <p className="mt-1 text-muted">A private window does this, and so does a browser set to block site data.</p>
          <div className="mt-3 flex gap-2">
            <Button size="xs" onClick={close}>
              Close
            </Button>
          </div>
        </>
      )}
    </StatusItem>
  );
}
