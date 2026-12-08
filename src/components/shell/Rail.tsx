import type { KeyboardEvent } from 'react';
import {
  Boxes,
  ChartColumn,
  House,
  Microscope,
  ScanLine,
  Settings,
  type LucideIcon,
} from 'lucide-react';
import { VIEW_TITLES, shortcutLabel } from '../../lib/ui/commands';
import type { NavState, View, WorkspaceId } from '../../lib/ui/workspace';
import { cn } from '../../lib/ui/cn';
import { IS_MAC } from './useNav';

interface RailItem {
  view: View;
  icon: LucideIcon;
  /** Alt+Shift digit (lib/ui/workspace.ts viewForShortcut); Home has none. */
  key?: string;
}

const ITEMS: RailItem[] = [
  { view: 'home', icon: House },
  { view: 'radiology', icon: ScanLine, key: 'Alt+Shift+1' },
  { view: 'pathology', icon: Microscope, key: 'Alt+Shift+2' },
  { view: 'benchmark', icon: ChartColumn, key: 'Alt+Shift+3' },
  { view: 'models', icon: Boxes, key: 'Alt+Shift+4' },
];

const SETTINGS: RailItem = { view: 'settings', icon: Settings, key: 'Alt+Shift+0' };

const isWorkspace = (v: View): v is WorkspaceId => v !== 'home' && v !== 'settings';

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
 * 64px labelled rail (UX spec §3.1): an icon with its name under it, so
 * nothing has to be recalled from a tooltip. The active workspace's button
 * toggles its left panel; the others switch view. The tooltip on hover and
 * focus gives the keyboard shortcut.
 */
export function Rail({ nav, onSelect }: { nav: NavState; onSelect(view: View): void }) {
  const button = (item: RailItem) => {
    const active = nav.view === item.view;
    const Icon = item.icon;
    const label = VIEW_TITLES[item.view];
    const expanded = isWorkspace(item.view) && active ? !nav.collapsed[item.view] : undefined;
    return (
      <button
        key={item.view}
        type="button"
        onClick={() => onSelect(item.view)}
        aria-label={label}
        aria-current={active ? 'page' : undefined}
        aria-expanded={expanded}
        aria-keyshortcuts={item.key}
        className={cn(
          'group relative flex h-12 w-[60px] flex-col items-center justify-center gap-0.5 rounded-md transition-colors motion-reduce:transition-none',
          active ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-hover hover:text-fg'
        )}
      >
        {active && (
          <span
            aria-hidden="true"
            className="absolute -left-0.5 top-3 h-6 w-0.5 rounded-sm bg-accent"
          />
        )}
        <Icon aria-hidden="true" className="h-[18px] w-[18px] shrink-0 stroke-[1.5]" />
        <span
          aria-hidden="true"
          data-rail-label=""
          className="max-w-full whitespace-nowrap text-caption tracking-tight"
        >
          {label}
        </span>
        {item.key && (
          <span
            role="tooltip"
            className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 hidden -translate-y-1/2 whitespace-nowrap rounded-md border border-line bg-panel px-2 py-1 font-mono text-caption text-muted shadow-overlay group-hover:block group-focus-visible:block"
          >
            {shortcutLabel(item.key, IS_MAC)}
          </span>
        )}
      </button>
    );
  };

  return (
    <nav
      aria-label="Workspaces"
      onKeyDown={onRailKey}
      className="flex w-16 shrink-0 flex-col items-center justify-between border-r border-line bg-panel py-2"
    >
      <div className="flex flex-col items-center gap-1">{ITEMS.map(button)}</div>
      <div className="flex flex-col items-center gap-1">{button(SETTINGS)}</div>
    </nav>
  );
}
