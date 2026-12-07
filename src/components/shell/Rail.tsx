import type { KeyboardEvent } from 'react';
import { Boxes, ChartColumn, Microscope, ScanLine, Settings, type LucideIcon } from 'lucide-react';
import type { NavState, View } from '../../lib/ui/workspace';
import { cn } from '../../lib/ui/cn';

const ITEMS: Array<{ view: View; label: string; icon: LucideIcon; key: string }> = [
  { view: 'radiology', label: 'Radiology', icon: ScanLine, key: 'Alt+Shift+1' },
  { view: 'pathology', label: 'Pathology', icon: Microscope, key: 'Alt+Shift+2' },
  { view: 'benchmark', label: 'Benchmark', icon: ChartColumn, key: 'Alt+Shift+3' },
  { view: 'models', label: 'Models', icon: Boxes, key: 'Alt+Shift+4' },
];

const SETTINGS = { view: 'settings' as const, label: 'Settings', icon: Settings, key: 'Alt+Shift+0' };

/** Up / Down move focus between rail buttons. */
function onRailKey(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
  const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (i < 0) return;
  e.preventDefault();
  buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
}

/**
 * 48px workspace rail. The active workspace's button toggles its left panel;
 * the others switch workspace. Labels show as a tooltip on hover and focus.
 */
export function Rail({ nav, onSelect }: { nav: NavState; onSelect(view: View): void }) {
  const button = (item: (typeof ITEMS)[number] | typeof SETTINGS) => {
    const active = nav.view === item.view;
    const Icon = item.icon;
    const isWorkspace = item.view !== 'settings';
    const expanded = isWorkspace && active ? !nav.collapsed[item.view as Exclude<View, 'settings'>] : undefined;
    return (
      <button
        key={item.view}
        type="button"
        onClick={() => onSelect(item.view)}
        aria-label={item.label}
        aria-current={active ? 'page' : undefined}
        aria-expanded={expanded}
        aria-keyshortcuts={item.key}
        className={cn(
          'group relative flex h-10 w-10 items-center justify-center rounded-sm transition-colors',
          active ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-hover hover:text-fg'
        )}
      >
        {active && <span aria-hidden="true" className="absolute -left-1 top-2 h-6 w-0.5 rounded-sm bg-accent" />}
        <Icon aria-hidden="true" className="h-[18px] w-[18px] stroke-[1.5]" />
        <span
          role="tooltip"
          className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 hidden -translate-y-1/2 whitespace-nowrap rounded-md border border-line bg-panel px-2 py-1 text-body-sm text-fg shadow-overlay group-hover:block group-focus-visible:block"
        >
          {item.label}
          <span className="ml-2 font-mono text-caption text-subtle">{item.key}</span>
        </span>
      </button>
    );
  };

  return (
    <nav
      aria-label="Workspaces"
      onKeyDown={onRailKey}
      className="flex w-12 shrink-0 flex-col items-center justify-between border-r border-line bg-panel py-2"
    >
      <div className="flex flex-col items-center gap-1">{ITEMS.map(button)}</div>
      <div className="flex flex-col items-center gap-1">{button(SETTINGS)}</div>
    </nav>
  );
}
