import type { ReactNode } from 'react';
import { cn } from '../../lib/ui/cn';

/**
 * Empty state (spec 5.8): one short title, one sentence that says what to
 * do, one or two actions. No illustrations.
 */
export function EmptyState({
  title,
  children,
  actions,
  className,
  compact,
}: {
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
  /** Left-aligned, for use inside a panel group. */
  compact?: boolean;
}) {
  return (
    <div className={cn(compact ? 'space-y-1 py-1' : 'mx-auto max-w-[44ch] space-y-2 py-8 text-center', className)}>
      <div className="text-title font-semibold text-fg">{title}</div>
      {children && <p className="text-body text-muted">{children}</p>}
      {actions && (
        <div className={cn('flex flex-wrap gap-2 pt-1', !compact && 'justify-center')}>{actions}</div>
      )}
    </div>
  );
}
