import { useEffect, useState, type KeyboardEvent } from 'react';
import {
  Activity,
  Boxes,
  ChartColumn,
  House,
  Microscope,
  ScanLine,
  Settings,
  type LucideIcon,
} from 'lucide-react';
import { VIEW_TITLES, railItemLabel, shortcutLabel } from '../../lib/ui/commands';
import { workspaceShortcut, type NavState, type View, type WorkspaceId } from '../../lib/ui/workspace';
import { cn } from '../../lib/ui/cn';
import { IS_MAC } from './useNav';

interface RailItem {
  view: View;
  icon: LucideIcon;
  /** Alt+Shift digit (lib/ui/workspace.ts viewForShortcut); Home has none. */
  key?: string;
}

const ws = (view: WorkspaceId, icon: LucideIcon): RailItem => ({ view, icon, key: workspaceShortcut(view) });

/** Monitor sits after Benchmark (the job that follows it) but keeps the next free digit, 5. */
const ITEMS: RailItem[] = [
  { view: 'home', icon: House },
  ws('radiology', ScanLine),
  ws('pathology', Microscope),
  ws('benchmark', ChartColumn),
  ws('monitor', Activity),
  ws('models', Boxes),
];

const SETTINGS: RailItem = { view: 'settings', icon: Settings, key: 'Alt+Shift+0' };

const isWorkspace = (v: View): v is WorkspaceId => v !== 'home' && v !== 'settings';

/**
 * The rail is one Tab stop (the item focused last, else the active one).
 * Up / Down move focus between its buttons and wrap; Home / End go to the
 * first and last. Moving focus does not switch: Enter or Space does.
 */
function onRailKey(e: KeyboardEvent<HTMLElement>) {
  const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
  const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (i < 0) return;
  let next: number;
  if (e.key === 'ArrowDown') next = (i + 1) % buttons.length;
  else if (e.key === 'ArrowUp') next = (i - 1 + buttons.length) % buttons.length;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = buttons.length - 1;
  else return;
  e.preventDefault();
  buttons[next]?.focus();
}

/**
 * 64px labelled rail (UX spec §3.1): an icon with its name under it, so
 * nothing has to be recalled from a tooltip. The active workspace's button
 * toggles its left panel; the others switch view. The tooltip on hover and
 * focus gives the keyboard shortcut. Monitor carries a warning dot while
 * stop-rule alarms wait for a decision (`alerts`).
 */
export function Rail({
  nav,
  onSelect,
  alerts = 0,
}: {
  nav: NavState;
  onSelect(view: View): void;
  /** Stop-rule alarms waiting for a decision in the active profile. */
  alerts?: number;
}) {
  // Roving tab stop: the button focused last, or else the active one.
  const [stop, setStop] = useState<View | null>(null);
  useEffect(() => setStop(null), [nav.view]);
  const tabStop = stop ?? nav.view;
  const button = (item: RailItem) => {
    const active = nav.view === item.view;
    const Icon = item.icon;
    const label = VIEW_TITLES[item.view];
    const dot = item.view === 'monitor' && alerts > 0;
    const expanded = isWorkspace(item.view) && active ? !nav.collapsed[item.view] : undefined;
    return (
      <button
        key={item.view}
        type="button"
        onClick={() => onSelect(item.view)}
        aria-label={railItemLabel(item.view, alerts)}
        aria-current={active ? 'page' : undefined}
        aria-expanded={expanded}
        aria-keyshortcuts={item.key}
        tabIndex={tabStop === item.view ? 0 : -1}
        onFocus={() => setStop(item.view)}
        data-rail-item={item.view}
        className={cn(
          'group relative flex h-12 w-[60px] flex-col items-center justify-center gap-0.5 rounded-md transition-colors motion-reduce:transition-none',
          active
            ? // In forced colours (Windows contrast themes) the fill is dropped:
              // a 2px outline in the system highlight colour marks the active item.
              'bg-accent-soft text-accent forced-colors:outline forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:[outline-color:Highlight]'
            : 'text-muted hover:bg-hover hover:text-fg'
        )}
      >
        {active && (
          <span
            aria-hidden="true"
            className="absolute -left-0.5 top-3 h-6 w-0.5 rounded-sm bg-accent forced-colors:[background-color:Highlight] forced-colors:[forced-color-adjust:none]"
          />
        )}
        <Icon aria-hidden="true" className="h-[18px] w-[18px] shrink-0 stroke-[1.5]" />
        {dot && (
          <span
            aria-hidden="true"
            data-rail-dot=""
            className="absolute right-3 top-1.5 h-2 w-2 rounded-full bg-warning ring-2 ring-panel forced-colors:[background-color:Mark] forced-colors:[forced-color-adjust:none]"
          />
        )}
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
      data-rail=""
      onKeyDown={onRailKey}
      className="flex w-16 shrink-0 flex-col items-center justify-between border-r border-line bg-panel py-2"
    >
      <div className="flex flex-col items-center gap-1">{ITEMS.map(button)}</div>
      <div className="flex flex-col items-center gap-1">{button(SETTINGS)}</div>
    </nav>
  );
}
