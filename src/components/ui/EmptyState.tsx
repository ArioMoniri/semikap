import { useState, type ReactNode } from 'react';
import { Download, FlaskConical } from 'lucide-react';
import { cn } from '../../lib/ui/cn';
import { downloadText } from '../../lib/ui/download';
import type { TemplateFile } from '../../lib/ui/templates';
import { Button } from './Button';

/** "Try with example data": loads a bundled example through the normal import path. */
export interface EmptyStateExample {
  label?: string;
  onLoad(): void | Promise<void>;
}

/** "Download a template": a file that carries the import format. */
export interface EmptyStateTemplate {
  label?: string;
  file: TemplateFile | (() => Promise<TemplateFile>);
}

/**
 * Empty state (spec 5.8, UX spec §8.1): a title that says what will be here,
 * one sentence on what to do, the primary action, then "Try with example
 * data" and "Download a template" when the screen takes files. No forms and
 * no illustrations.
 */
export function EmptyState({
  title,
  children,
  actions,
  example,
  template,
  className,
  compact,
}: {
  title: ReactNode;
  children?: ReactNode;
  /** The primary action (the real task). */
  actions?: ReactNode;
  example?: EmptyStateExample;
  template?: EmptyStateTemplate;
  className?: string;
  /** Left-aligned, for use inside a panel group. */
  compact?: boolean;
}) {
  const [loading, setLoading] = useState(false);

  async function onExample() {
    if (!example || loading) return;
    setLoading(true);
    try {
      await example.onLoad();
    } finally {
      setLoading(false);
    }
  }

  async function onTemplate() {
    if (!template) return;
    const f = typeof template.file === 'function' ? await template.file() : template.file;
    downloadText(f.name, f.text, f.type);
  }

  const any = actions || example || template;
  return (
    <div
      className={cn(
        compact ? 'space-y-1 py-1' : 'mx-auto max-w-[44ch] space-y-2 py-8 text-center',
        className
      )}
    >
      <div className="text-title font-semibold text-fg">{title}</div>
      {children && <p className="text-body text-muted">{children}</p>}
      {any && (
        <div className={cn('flex flex-wrap items-end gap-2 pt-1', !compact && 'justify-center')}>
          {actions}
          {example && (
            <Button onClick={() => void onExample()} aria-busy={loading || undefined}>
              <FlaskConical aria-hidden />{' '}
              {loading ? 'Loading example…' : (example.label ?? 'Try with example data')}
            </Button>
          )}
          {template && (
            <Button variant="ghost" onClick={() => void onTemplate()}>
              <Download aria-hidden /> {template.label ?? 'Download a template'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
