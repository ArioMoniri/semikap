import {
  forwardRef,
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { Search } from 'lucide-react';
import { cn } from '../../lib/ui/cn';

/** Shared control look (spec 5.2): 28px, raised fill, 1px border, 4px radius. */
const CONTROL =
  'h-7 w-full min-w-0 rounded-sm border border-line bg-raised px-2 text-body text-fg ' +
  'placeholder:text-subtle hover:border-line-strong focus:border-line-strong disabled:opacity-50';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...props },
  ref
) {
  return <input ref={ref} className={cn(CONTROL, className)} {...props} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...props }, ref) {
    return <textarea ref={ref} className={cn(CONTROL, 'h-auto py-1.5', className)} {...props} />;
  }
);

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
 * <label> around the control so the accessible name comes for free.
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
  return (
    <label className={cn('flex min-w-0 flex-col gap-1', className)} aria-describedby={help ? id : undefined}>
      <span className="text-body-sm text-muted">{label}</span>
      {children}
      {help && (
        <span id={id} className="text-caption text-subtle">
          {help}
        </span>
      )}
    </label>
  );
}

/** Checkbox with its label to the right. */
export function Checkbox({
  label,
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label: ReactNode }) {
  return (
    <label className={cn('inline-flex items-center gap-2 text-body text-fg', className)}>
      <input type="checkbox" className="h-3.5 w-3.5" {...props} />
      <span>{label}</span>
    </label>
  );
}
