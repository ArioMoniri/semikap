import * as CollapsiblePrimitive from '@radix-ui/react-collapsible';
import { ChevronRight } from 'lucide-react';
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef, type ReactNode } from 'react';
import { cn } from '../../lib/ui/cn';

type RootProps = Omit<ComponentPropsWithoutRef<typeof CollapsiblePrimitive.Root>, 'title'>;

interface SectionProps extends RootProps {
  /** Group heading shown in the trigger row. */
  title: ReactNode;
  /** Optional right-side adornment (the object's name, not a status word). */
  trailing?: ReactNode;
  contentClassName?: string;
  /** Keep the content mounted while closed (hidden), so its state survives collapsing. */
  keepMounted?: boolean;
}

/**
 * Collapsible property group (spec 5.6): a 32px header with a chevron and a
 * 1px divider, no card chrome. Used in the inspector and pathology panels.
 */
export const CollapsibleSection = forwardRef<ElementRef<typeof CollapsiblePrimitive.Root>, SectionProps>(
  function CollapsibleSection({ title, trailing, children, className, contentClassName, keepMounted, ...props }, ref) {
    return (
      <CollapsiblePrimitive.Root ref={ref} className={cn('border-b border-line', className)} {...props}>
        {/* Full width in a scrolling panel: the focus ring is drawn just inside the edge, where nothing cuts it (#270). */}
        <CollapsiblePrimitive.Trigger className="group flex h-8 w-full items-center justify-between gap-2 px-3 text-left hover:bg-hover focus-visible:-outline-offset-2">
          <span className="flex items-center gap-1.5 text-body font-medium text-fg">
            <ChevronRight
              aria-hidden="true"
              className="h-3.5 w-3.5 stroke-[1.5] text-subtle transition-transform group-data-[state=open]:rotate-90"
            />
            {title}
          </span>
          {trailing && <span className="truncate text-body-sm text-muted">{trailing}</span>}
        </CollapsiblePrimitive.Trigger>
        {/*
          Never a scroll container (#274). An overflow-hidden box can still be scrolled by code: a
          focus or a scroll to a button in a section that was still opening scrolled the box, which
          scrolled back as it grew and took the button from under a press that had begun on it, and
          the first item of a menu that drops below the section was scrolled into the box by its
          focus, moving the whole section up. So the box is clipped only across (overflow-x: clip),
          and only while it opens or closes, by the accordion keyframes' clip-path
          (tailwind.config.js): once open, a menu drops over what follows.
        */}
        <CollapsiblePrimitive.Content
          forceMount={keepMounted || undefined}
          className={cn(
            'overflow-x-clip px-3 pb-3 pt-1 text-body',
            'data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down',
            keepMounted && 'data-[state=closed]:hidden',
            contentClassName
          )}
        >
          {children}
        </CollapsiblePrimitive.Content>
      </CollapsiblePrimitive.Root>
    );
  }
);
