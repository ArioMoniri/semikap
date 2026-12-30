import { memo, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  Activity,
  Boxes,
  ChartColumn,
  House,
  ScanEye,
  Settings,
  type LucideIcon,
} from 'lucide-react';
import { REVIEW_TITLE, VIEW_TITLES, railItemLabel, shortcutLabel } from '../../lib/ui/commands';
import {
  REVIEW_MODES,
  isReviewMode,
  workspaceShortcut,
  type NavState,
  type View,
  type WorkspaceId,
} from '../../lib/ui/workspace';
import { cn } from '../../lib/ui/cn';
import { useNotices } from '../../lib/ui/notice-store';
import { IS_MAC } from './useNav';

/** A rail destination: a view, or Review (its two viewers, Radiology and Pathology). */
type Destination = Exclude<View, 'radiology' | 'pathology'> | 'review';

interface RailItem {
  id: Destination;
  icon: LucideIcon;
  /** Alt+Shift digits (lib/ui/workspace.ts viewForShortcut); Home has none. */
  keys: string[];
}

const ws = (view: WorkspaceId, icon: LucideIcon): RailItem => ({
  id: view as Destination,
  icon,
  keys: [workspaceShortcut(view)],
});

/**
 * One item per job (UX spec §3.1): Review holds both viewers and answers to
 * both of their digits. Monitor sits after Evaluate (the job that follows it)
 * but keeps the next free digit, 5.
 */
const ITEMS: RailItem[] = [
  { id: 'home', icon: House, keys: [] },
  { id: 'review', icon: ScanEye, keys: REVIEW_MODES.map(workspaceShortcut) },
  ws('evaluate', ChartColumn),
  ws('monitor', Activity),
  ws('library', Boxes),
];

const SETTINGS: RailItem = { id: 'settings', icon: Settings, keys: ['Alt+Shift+0'] };

/** The rail item that shows a view as current. */
const destinationOf = (v: View): Destination => (isReviewMode(v) ? 'review' : (v as Destination));

/** The view a rail item opens: Review opens the viewer shown last (or the one shown now). */
const viewOf = (id: Destination, nav: NavState): View =>
  id === 'review' ? (isReviewMode(nav.view) ? nav.view : nav.review) : id;

const isWorkspace = (v: View): v is WorkspaceId => v !== 'home' && v !== 'settings';

/** "⌥⇧1 Radiology · ⌥⇧2 Pathology" for Review; the one shortcut elsewhere. */
function tooltip(item: RailItem, isMac: boolean): string {
  if (item.id !== 'review') return item.keys.map((k) => shortcutLabel(k, isMac)).join(' ');
  return REVIEW_MODES.map((m) => `${shortcutLabel(workspaceShortcut(m), isMac)} ${VIEW_TITLES[m]}`).join(' · ');
}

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
 * nothing has to be recalled from a tooltip. Items are 56 px wide, so the
 * 2 px focus ring (1 px out) stays inside the window on the left (#270). The active workspace's button
 * toggles its left panel; the others switch view. On hover and keyboard focus
 * the status bar, under the rail, gives the keyboard shortcut: a tooltip
 * beside the rail lay on the side panel's first rows (issue #138, F-23). A
 * click puts it away until the pointer has left the item and come back, so it
 * does not stay while the panel the click opened is used (#139, L-05).
 * Monitor carries a warning dot while stop-rule alarms wait for a decision
 * (`alerts`).
 */
// Memoised: the shell re-renders for its own state; the rail's props rarely change (#240).
export const Rail = memo(function Rail({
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
  const [stop, setStop] = useState<Destination | null>(null);
  useEffect(() => setStop(null), [nav.view]);
  // The item whose tooltip a click put away, until the pointer leaves it. A
  // click moves focus to the page it opens, so blur does not bring the
  // tooltip back; after Enter or Space (no pointer to leave) blur does.
  const [quiet, setQuiet] = useState<{ id: Destination; byKey: boolean } | null>(null);
  // On hover the hint waits 600 ms, so passing over the rail does not flash it (#139, L-05).
  const hoverTimer = useRef<number | undefined>(undefined);
  const stopHover = () => window.clearTimeout(hoverTimer.current);
  useEffect(() => stopHover, []);
  const current = destinationOf(nav.view);
  const tabStop = stop ?? current;
  const button = (item: RailItem) => {
    const active = current === item.id;
    const Icon = item.icon;
    const label = item.id === 'review' ? REVIEW_TITLE : VIEW_TITLES[item.id];
    const dot = item.id === 'monitor' && alerts > 0;
    const expanded = isWorkspace(nav.view) && active ? !nav.collapsed[nav.view] : undefined;
    const hint = item.keys.length > 0 ? tooltip(item, IS_MAC) : '';
    return (
      <button
        key={item.id}
        type="button"
        onClick={(e) => {
          // A click from the keyboard has no click count.
          setQuiet({ id: item.id, byKey: e.detail === 0 });
          stopHover();
          if (hint) useNotices.getState().setHint('');
          onSelect(viewOf(item.id, nav));
        }}
        onPointerLeave={() => setQuiet((q) => (q?.id === item.id ? null : q))}
        aria-label={item.id === 'review' ? REVIEW_TITLE : railItemLabel(item.id, alerts)}
        aria-current={active ? 'page' : undefined}
        aria-expanded={expanded}
        aria-keyshortcuts={item.keys.length ? item.keys.join(' ') : undefined}
        tabIndex={tabStop === item.id ? 0 : -1}
        onFocus={(e) => {
          setStop(item.id);
          // On keyboard focus at once.
          if (hint && quiet?.id !== item.id && e.currentTarget.matches(':focus-visible')) useNotices.getState().setHint(hint);
        }}
        onBlur={() => {
          setQuiet((q) => (q?.id === item.id && q.byKey ? null : q));
          if (hint) useNotices.getState().setHint('');
        }}
        onMouseEnter={() => {
          stopHover();
          if (hint && quiet?.id !== item.id) hoverTimer.current = window.setTimeout(() => useNotices.getState().setHint(hint), 600);
        }}
        onMouseLeave={(e) => {
          stopHover();
          if (hint && !e.currentTarget.matches(':focus-visible')) useNotices.getState().setHint('');
        }}
        data-rail-item={item.id}
        className={cn(
          'group relative flex h-12 w-14 flex-col items-center justify-center gap-0.5 rounded-md transition-colors motion-reduce:transition-none',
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
      </button>
    );
  };

  return (
    <nav
      aria-label="Workspaces"
      data-rail=""
      onKeyDown={onRailKey}
      className="flex w-16 shrink-0 flex-col items-center justify-between border-r border-line glass py-2"
    >
      <div className="flex flex-col items-center gap-1">{ITEMS.map(button)}</div>
      <div className="flex flex-col items-center gap-1">{button(SETTINGS)}</div>
    </nav>
  );
});
