import { cn } from '../../lib/ui/cn';

/**
 * Secondary navigation inside a workspace's left panel: a titled list of
 * pages, one active. Each item can carry a one-line hint.
 */
export function SideNav<T extends string>({
  title,
  items,
  value,
  onChange,
}: {
  title: string;
  items: ReadonlyArray<{ id: T; label: string; hint?: string }>;
  value: T;
  onChange(id: T): void;
}) {
  return (
    <nav aria-label={title} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex h-8 shrink-0 items-center border-b border-line px-3 text-title font-semibold text-fg max-lg:hidden">{title}</div>
      <ul className="space-y-0.5 p-2 max-lg:flex max-lg:gap-1 max-lg:space-y-0 max-lg:overflow-x-auto">
        {items.map((it) => {
          const active = it.id === value;
          return (
            <li key={it.id} className="max-lg:shrink-0">
              <button
                type="button"
                onClick={() => onChange(it.id)}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex w-full flex-col items-start rounded-sm px-2 py-1.5 text-left transition-colors',
                  active ? 'bg-accent-soft text-fg' : 'text-muted hover:bg-hover hover:text-fg'
                )}
              >
                <span className={cn('text-body', active && 'font-medium')}>{it.label}</span>
                {it.hint && <span className="text-caption text-subtle max-lg:hidden">{it.hint}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
