import { useRef, useState, type ReactNode } from 'react';
import { Download, FlaskConical } from 'lucide-react';
import { cn } from '../../lib/ui/cn';
import { downloadText } from '../../lib/ui/download';
import { failureMessage, type TemplateFile } from '../../lib/ui/templates';
import { Button } from './Button';
import { InlineMessage } from './Panel';

/** "Try with example data": loads a bundled example through the normal import path. */
export interface EmptyStateExample {
  label?: string;
  onLoad(): void | Promise<void>;
  /**
   * Where keyboard focus goes once the example has loaded and replaced the
   * empty state: the loaded content's heading or first result (it is given
   * tabIndex -1 when it is not focusable). Without it, focus goes to the
   * section or region the button was in.
   */
  focusTarget?: () => HTMLElement | null | undefined;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function focusHere(el: HTMLElement): void {
  if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
  el.focus();
}

/**
 * After an example loads, the button that loaded it usually unmounts and
 * focus falls to <body>. Move it to the loaded content instead (UX spec §8:
 * the action leads into the result). Waits up to ~3 s for the content to
 * render; leaves focus alone once the user has moved it elsewhere.
 */
async function focusLoaded(button: HTMLElement | null, target: EmptyStateExample['focusTarget'], scope: HTMLElement | null) {
  const lost = () => {
    const a = document.activeElement;
    return !a || a === document.body || a === button;
  };
  for (let i = 0; i < 60; i++) {
    await wait(50);
    if (!lost()) return;
    const el = target?.();
    if (el?.isConnected) {
      focusHere(el);
      return;
    }
    if (!target && button && !button.isConnected) break;
  }
  if (document.activeElement === document.body && scope?.isConnected) focusHere(scope);
}

/** "Download a template": a file that carries the import format. */
export interface EmptyStateTemplate {
  label?: string;
  file: TemplateFile | (() => Promise<TemplateFile>);
}

/**
 * The "Try with example data" and "Download a template" buttons, after the
 * primary action. A failure is said under the buttons ("Could not load the
 * example: …"), never swallowed. Exported for panels whose primary action
 * (a file picker) must stay mounted while the copy around it changes.
 */
export function EmptyStateActions({
  actions,
  example,
  template,
  className,
}: {
  actions?: ReactNode;
  example?: EmptyStateExample;
  template?: EmptyStateTemplate;
  className?: string;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const exampleButton = useRef<HTMLButtonElement>(null);

  async function onExample() {
    if (!example || loading) return;
    setLoading(true);
    setError(null);
    const button = exampleButton.current;
    const scope = button?.parentElement?.closest<HTMLElement>('section, [role="region"], main') ?? null;
    let loaded = false;
    try {
      await example.onLoad();
      loaded = true;
    } catch (e) {
      setError(failureMessage('load the example', e));
    } finally {
      setLoading(false);
    }
    if (loaded) void focusLoaded(button, example.focusTarget, scope);
  }

  async function onTemplate() {
    if (!template) return;
    setError(null);
    try {
      const f = typeof template.file === 'function' ? await template.file() : template.file;
      downloadText(f.name, f.text, f.type);
    } catch (e) {
      setError(failureMessage('prepare the template', e));
    }
  }

  if (!actions && !example && !template) return null;
  return (
    <div className="space-y-1">
      <div className={cn('flex flex-wrap items-end gap-2 pt-1', className)}>
        {actions}
        {example && (
          <Button ref={exampleButton} onClick={() => void onExample()} aria-busy={loading || undefined}>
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
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
    </div>
  );
}

/**
 * Empty state (spec 5.8, UX spec §8.1): a title that says what will be here,
 * one sentence on what to do, the primary action, then "Try with example
 * data" and "Download a template" when the screen takes files. No forms and
 * no illustrations. On a page it starts at the page's left edge like the
 * rest of the page, with no box around it; `centered` is for the middle of
 * the image area of a viewer, where nothing else is.
 */
export function EmptyState({
  title,
  children,
  actions,
  example,
  template,
  className,
  compact,
  centered,
}: {
  title: ReactNode;
  children?: ReactNode;
  /** The primary action (the real task). */
  actions?: ReactNode;
  example?: EmptyStateExample;
  template?: EmptyStateTemplate;
  className?: string;
  /** Tight spacing, for use inside a panel group. */
  compact?: boolean;
  /** In the middle of a viewer's image area. */
  centered?: boolean;
}) {
  return (
    <div
      className={cn(
        compact ? 'space-y-1 py-1' : centered ? 'mx-auto max-w-[44ch] space-y-2 py-8 text-center' : 'max-w-[60ch] space-y-2 py-6',
        className
      )}
    >
      <div className="text-title font-semibold text-fg">{title}</div>
      {children && <p className="text-body text-muted">{children}</p>}
      <EmptyStateActions
        actions={actions}
        example={example}
        template={template}
        className={centered ? 'justify-center' : undefined}
      />
    </div>
  );
}
