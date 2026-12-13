import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '../../lib/ui/cn';

/**
 * Panel header (spec 5.6): 32px, title left, at most one icon action right.
 */
export function PanelHeader({
  title,
  actions,
  className,
  id,
}: {
  title: ReactNode;
  actions?: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <div className={cn('flex h-8 shrink-0 items-center justify-between gap-2 border-b border-line px-3', className)}>
      <h2 id={id} className="truncate text-title font-semibold text-fg">
        {title}
      </h2>
      {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </div>
  );
}

/**
 * A group inside a panel: an 11px label and a 1px divider, no card. Groups
 * are 12px padded; the first one has no top border.
 */
export function Section({
  title,
  actions,
  children,
  className,
  ...props
}: Omit<HTMLAttributes<HTMLElement>, 'title'> & { title?: ReactNode; actions?: ReactNode }) {
  return (
    <section className={cn('space-y-2 border-t border-line px-3 py-3 first:border-t-0', className)} {...props}>
      {(title || actions) && (
        <div className="flex min-h-5 items-center justify-between gap-2">
          {title && <h3 className="text-caption font-medium tracking-[0.02em] text-muted">{title}</h3>}
          {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** Page title for full-width workspaces (Evaluate, Library, Settings). */
export function PageHeader({
  title,
  description,
  actions,
  titleId,
  wrapActions,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** id of the h1, for a region labelled by the page title. */
  titleId?: string;
  /** The actions move below the description when both do not fit on one line. */
  wrapActions?: boolean;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-x-4 pb-4', wrapActions && 'flex-wrap gap-y-3')}>
      <div className="min-w-0 space-y-1">
        <h1 id={titleId} className="text-heading font-semibold text-fg">
          {title}
        </h1>
        {description && (
          <p className="max-w-[72ch] text-body text-muted" data-testid="page-description">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Label / value rows (inspector): label muted left, value right-aligned. */
export function KeyValue({ rows, className }: { rows: Array<[ReactNode, ReactNode]>; className?: string }) {
  return (
    <dl className={cn('grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-body-sm', className)}>
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 truncate text-right text-fg tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Inline message under a control: what happened and what to do next. */
export function InlineMessage({
  tone = 'neutral',
  children,
  className,
  role,
}: {
  tone?: 'neutral' | 'success' | 'warning' | 'danger';
  children: ReactNode;
  className?: string;
  role?: 'alert' | 'status' | 'note';
}) {
  const colour = {
    neutral: 'text-muted',
    success: 'text-success',
    warning: 'text-warning',
    danger: 'text-danger',
  }[tone];
  return (
    <div
      role={role ?? (tone === 'danger' ? 'alert' : undefined)}
      className={cn('whitespace-pre-wrap break-words text-body-sm', colour, className)}
    >
      {children}
    </div>
  );
}
