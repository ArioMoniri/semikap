import { useState } from 'react';
import { Copy } from 'lucide-react';
import { Button } from '../ui/Button';

/**
 * A full SHA-256 with a copy button: the person records it outside TAMIAS
 * (#258, decision 1). The button says whether the copy worked; when the
 * browser refuses the clipboard (no permission, an insecure page) it says so
 * and how to copy by hand, instead of saying nothing (UI test 2, finding 17).
 */
export function HashLine({ label, hash, testId }: { label: string; hash: string; testId?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = () => {
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clip) {
      setState('failed');
      return;
    }
    clip.writeText(hash).then(
      () => setState('copied'),
      () => setState('failed'),
    );
  };
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body-sm">
      <span className="text-muted">{label}</span>
      <code data-testid={testId} className="min-w-0 select-all break-all font-mono text-caption text-fg">
        {hash}
      </code>
      <Button size="xs" variant="ghost" aria-label={`Copy ${label.toLowerCase()}`} onClick={copy}>
        <Copy /> {state === 'copied' ? 'Copied' : 'Copy'}
      </Button>
      <span role="status" className={state === 'failed' ? 'text-caption text-danger' : 'sr-only'} data-testid={testId ? `${testId}-copy-status` : undefined}>
        {state === 'failed' ? 'Could not copy: the browser refused the clipboard. Select the hash and copy it by hand.' : state === 'copied' ? `${label} copied.` : ''}
      </span>
    </div>
  );
}
