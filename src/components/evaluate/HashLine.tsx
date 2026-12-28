import { useState } from 'react';
import { Copy } from 'lucide-react';
import { Button } from '../ui/Button';

/** A full SHA-256 with a copy button: the person records it outside TAMIAS (#258, decision 1). */
export function HashLine({ label, hash, testId }: { label: string; hash: string; testId?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body-sm">
      <span className="text-muted">{label}</span>
      <code data-testid={testId} className="min-w-0 select-all break-all font-mono text-caption text-fg">
        {hash}
      </code>
      <Button
        size="xs"
        variant="ghost"
        aria-label={`Copy ${label.toLowerCase()}`}
        onClick={() =>
          void navigator.clipboard
            ?.writeText(hash)
            .then(() => setCopied(true))
            .catch(() => undefined)
        }
      >
        <Copy /> {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}
