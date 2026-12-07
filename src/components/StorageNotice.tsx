import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { STORAGE_UNAVAILABLE_NOTICE, onStorageStatus, probeStorage } from '../lib/fs/storage-probe';
import { Button } from './ui/Button';

/**
 * One notice, under the top bar, when this browser window cannot keep data
 * (Safari Private Browsing, an insecure context): the app works, but models
 * and results last only until the window closes. Dismissible.
 */
export function StorageNotice() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    void probeStorage();
    return onStorageStatus((s) => setShow(!s.persistent));
  }, []);

  if (!show) return null;
  return (
    <div
      role="status"
      aria-label="Storage"
      className="flex shrink-0 items-center gap-2 border-b border-line bg-raised px-3 py-1 text-body-sm text-fg"
    >
      <span className="min-w-0 flex-1">{STORAGE_UNAVAILABLE_NOTICE}</span>
      <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={() => setShow(false)}>
        <X />
      </Button>
    </div>
  );
}
