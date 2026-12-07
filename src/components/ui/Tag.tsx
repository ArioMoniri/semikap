import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '../../lib/ui/cn';

/**
 * Tag (spec 5.7): 20px, 4px radius, neutral. Used for task type, modality,
 * "Reference", "Locked". Semantic colour belongs on a StatusDot, not here.
 */
export function Tag({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-sm border border-line bg-raised px-1.5 text-caption font-medium text-muted [&_svg]:h-3 [&_svg]:w-3',
        className
      )}
      {...props}
    />
  );
}

export type Status = 'neutral' | 'running' | 'success' | 'warning' | 'danger';

const DOT: Record<Status, string> = {
  neutral: 'bg-subtle',
  running: 'bg-accent',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
};

/** A 6px dot carries the semantic colour; the word next to it stays neutral. */
export function StatusDot({
  status,
  children,
  className,
  title,
}: {
  status: Status;
  children?: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span className={cn('inline-flex items-center gap-1.5', className)} title={title}>
      <span aria-hidden="true" className={cn('h-1.5 w-1.5 shrink-0 rounded-full', DOT[status])} />
      {children}
    </span>
  );
}
