import { forwardRef, useId, type ButtonHTMLAttributes } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/ui/cn';

/**
 * Buttons (spec 5.1). One primary per panel; secondary for everything else
 * that matters; ghost for toolbars and row actions; danger for destructive
 * verbs. Labels are verb + object. `default`, `outline` and `ink` are kept as
 * aliases for callers written before the design pass (pathology panels).
 */
// Filled buttons have no border of their own; forced colours (Windows
// contrast themes) drop the fill, so they get one there (as the bordered
// variants already have).
const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-sm font-medium transition-colors ease-out ' +
    // Disabled: one look for every variant (raised fill, subtle text, a line
    // border), no hover change, and pointer events kept so the title
    // tooltip with the reason still shows.
    'disabled:cursor-not-allowed disabled:border disabled:border-line disabled:bg-raised disabled:text-subtle ' +
    'disabled:hover:bg-raised disabled:hover:text-subtle ' +
    '[&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.5]',
  {
    variants: {
      variant: {
        primary: 'bg-accent-fill text-accent-contrast hover:bg-accent-fill-hover forced-colors:border forced-colors:border-[color:ButtonText]',
        secondary: 'border border-line-control bg-raised text-fg hover:bg-hover',
        ghost: 'bg-transparent text-muted hover:bg-hover hover:text-fg',
        danger: 'border border-line-control bg-raised text-danger hover:bg-hover',
        // Aliases.
        default: 'bg-accent-fill text-accent-contrast hover:bg-accent-fill-hover forced-colors:border forced-colors:border-[color:ButtonText]',
        outline: 'border border-line-control bg-raised text-fg hover:bg-hover',
        ink: 'bg-accent-fill text-accent-contrast hover:bg-accent-fill-hover forced-colors:border forced-colors:border-[color:ButtonText]',
      },
      size: {
        default: 'h-7 px-2.5 text-body',
        sm: 'h-7 px-2.5 text-body',
        xs: 'h-6 px-2 text-body-sm [&_svg]:h-3.5 [&_svg]:w-3.5',
        md: 'h-8 px-3 text-body',
        icon: 'h-7 w-7 p-0',
        'icon-sm': 'h-6 w-6 p-0 [&_svg]:h-3.5 [&_svg]:w-3.5',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'default' },
  }
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, asChild = false, type, ...props },
  ref
) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      className={cn(buttonVariants({ variant, size }), className)}
      ref={ref}
      {...(asChild ? {} : { type: type ?? 'button' })}
      {...props}
    />
  );
});

/**
 * A button that says why it is disabled: the reason is shown next to it in
 * subtle text, is its accessible description and its tooltip. Use it for a
 * panel's primary action whenever it can be unavailable.
 */
export function ActionButton({
  reason,
  wrapperClassName,
  ...props
}: ButtonProps & { reason?: string | null; wrapperClassName?: string }) {
  const id = useId();
  const show = Boolean(props.disabled && reason);
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-x-2 gap-y-1', wrapperClassName)}>
      <Button
        {...props}
        aria-describedby={show ? id : props['aria-describedby']}
        title={show ? (reason ?? undefined) : props.title}
      />
      {show && (
        <span id={id} className="text-caption text-subtle">
          {reason}
        </span>
      )}
    </span>
  );
}
