import {
  cloneElement,
  forwardRef,
  isValidElement,
  useId,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';
import { Check, Search } from 'lucide-react';
import { cn } from '../../lib/ui/cn';

/**
 * Shared control look (spec 5.2): 28px, raised fill, 4px radius, and a 1px
 * border at 3:1 against every surface (WCAG 1.4.11). Disabled controls keep
 * their size and read as unavailable through subtle text and a quiet border.
 */
const CONTROL =
  'h-7 w-full min-w-0 rounded-sm border border-line-control bg-raised px-2 text-body text-fg ' +
  'placeholder:text-subtle hover:border-muted focus:border-muted ' +
  'disabled:cursor-not-allowed disabled:border-line disabled:text-subtle disabled:hover:border-line';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...props },
  ref
) {
  return <input ref={ref} className={cn(CONTROL, className)} {...props} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select(
  { className, ...props },
  ref
) {
  return <select ref={ref} className={cn(CONTROL, 'pr-6', className)} {...props} />;
});

/** Search field with a leading icon. */
export const SearchInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function SearchInput({ className, ...props }, ref) {
    return (
      <div className={cn('relative', className)}>
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 stroke-[1.5] text-subtle"
        />
        <input ref={ref} type="search" className={cn(CONTROL, 'pl-7')} {...props} />
      </div>
    );
  }
);

/**
 * Label above, help text below (12px muted / 11px subtle). Renders a
 * <label> around the control so the accessible name comes for free, and
 * points the control's aria-describedby at the help text.
 */
export function Field({
  label,
  help,
  children,
  className,
}: {
  label: ReactNode;
  help?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  let control = children;
  if (help && isValidElement(children)) {
    const el = children as ReactElement<{ 'aria-describedby'?: string }>;
    const own = el.props['aria-describedby'];
    control = cloneElement(el, { 'aria-describedby': own ? `${own} ${id}` : id });
  }
  return (
    <label className={cn('flex min-w-0 flex-col gap-1', className)}>
      <span className="text-body-sm text-muted">{label}</span>
      {control}
      {help && (
        <span id={id} className="text-caption text-subtle">
          {help}
        </span>
      )}
    </label>
  );
}

/**
 * Checkbox with its label to the right: a 16px box with the control border,
 * filled with the accent and a check mark when on. The native input keeps
 * keyboard, form and screen-reader behaviour.
 */
export function Checkbox({
  label,
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label: ReactNode }) {
  return (
    <label
      className={cn(
        'inline-flex min-h-6 items-center gap-2 text-body text-fg has-[:disabled]:cursor-not-allowed has-[:disabled]:text-subtle',
        className
      )}
    >
      <span className="relative inline-flex h-4 w-4 shrink-0">
        <input
          type="checkbox"
          className={cn(
            'peer h-4 w-4 cursor-pointer appearance-none rounded-sm border border-line-control bg-raised',
            'checked:border-accent-fill checked:bg-accent-fill hover:border-muted',
            'disabled:cursor-not-allowed disabled:border-line disabled:checked:bg-line'
          )}
          {...props}
        />
        <Check
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 m-auto hidden h-3 w-3 stroke-[2.5] text-accent-contrast peer-checked:block"
        />
      </span>
      <span>{label}</span>
    </label>
  );
}
