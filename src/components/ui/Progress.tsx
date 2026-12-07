import * as ProgressPrimitive from '@radix-ui/react-progress';
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef } from 'react';
import { cn } from '../../lib/ui/cn';

/** 4px progress track. Omit `value` for an indeterminate bar. */
export const Progress = forwardRef<
  ElementRef<typeof ProgressPrimitive.Root>,
  ComponentPropsWithoutRef<typeof ProgressPrimitive.Root>
>(function Progress({ className, value, ...props }, ref) {
  const indeterminate = value === undefined || value === null;
  return (
    <ProgressPrimitive.Root
      ref={ref}
      value={value}
      className={cn('relative h-1 w-full overflow-hidden rounded-sm bg-raised', className)}
      {...props}
    >
      <ProgressPrimitive.Indicator
        className={cn('h-full bg-accent transition-transform', indeterminate && 'w-1/3 animate-indeterminate')}
        style={indeterminate ? undefined : { transform: `translateX(-${100 - (value ?? 0)}%)` }}
      />
    </ProgressPrimitive.Root>
  );
});
