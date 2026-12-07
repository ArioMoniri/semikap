import type { HTMLAttributes } from 'react';
import { Tag } from './Tag';
import { cn } from '../../lib/ui/cn';

type Variant = 'default' | 'outline' | 'accent' | 'warn' | 'ok';

const TEXT: Record<Variant, string> = {
  default: '',
  outline: '',
  accent: 'text-accent',
  warn: 'text-warning',
  ok: 'text-success',
};

/**
 * Compatibility wrapper for code written before the design pass (the
 * pathology panels). New code uses Tag and StatusDot directly.
 */
export function Badge({
  variant = 'default',
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { variant?: Variant }) {
  return <Tag className={cn(TEXT[variant], className)} {...props} />;
}
