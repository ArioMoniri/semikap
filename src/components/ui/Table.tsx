import type { HTMLAttributes, TableHTMLAttributes, TdHTMLAttributes, ThHTMLAttributes } from 'react';
import { cn } from '../../lib/ui/cn';

/**
 * Data tables (spec 5.3): sticky raised header, 12px body, 28px rows, 1px
 * row dividers, no zebra stripes, numbers right-aligned and tabular.
 * Only numeric cells use tabular figures: with them a hyphen gets a digit's
 * width, so a name such as "nnUNet-3d" or a date in a header or a text cell
 * would read "nnUNet - 3d".
 */
export function Table({
  className,
  flush,
  ...props
}: TableHTMLAttributes<HTMLTableElement> & {
  /** Inside a bordered card: edge to edge with only a top line, so there is no second border (#270). */
  flush?: boolean;
}) {
  return (
    <div className={cn('w-full overflow-x-auto', flush ? 'border-t border-line' : 'rounded-sm border border-line')}>
      <table className={cn('w-full border-collapse text-left text-body-sm tabular-nums', className)} {...props} />
    </div>
  );
}

export function THead({ className, ...props }: HTMLAttributes<HTMLTableSectionElement>) {
  return <thead className={cn('sticky top-0 z-[1] bg-raised', className)} {...props} />;
}

export function Th({ className, numeric, ...props }: ThHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean }) {
  return (
    <th
      scope="col"
      className={cn(
        // 4 px above and below: a header button's focus ring is not cut by the table's scroll box (#270).
        'h-7 whitespace-nowrap border-b border-line-strong px-2 py-1 text-body-sm font-medium normal-nums text-muted',
        numeric && 'text-right',
        className
      )}
      {...props}
    />
  );
}

export function Tr({ className, ...props }: HTMLAttributes<HTMLTableRowElement>) {
  return <tr className={cn('border-b border-line last:border-b-0', className)} {...props} />;
}

export function Td({ className, numeric, ...props }: TdHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean }) {
  return (
    <td
      className={cn('h-7 px-2 align-middle text-fg', numeric ? 'whitespace-nowrap text-right tabular-nums' : 'normal-nums', className)}
      {...props}
    />
  );
}
