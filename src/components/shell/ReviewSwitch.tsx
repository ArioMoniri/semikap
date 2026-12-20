import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { REVIEW_TITLE, VIEW_TITLES, shortcutLabel } from '../../lib/ui/commands';
import { REVIEW_MODES, workspaceShortcut, type ReviewMode } from '../../lib/ui/workspace';
import { cn } from '../../lib/ui/cn';
import { IS_MAC } from './useNav';

/**
 * The top bar's Review breadcrumb (UX spec §3.2): `Review › Radiology ▾`.
 * The viewer name is a menu button (WAI-ARIA menu button pattern): Enter,
 * Space or Down opens the menu on the current viewer, Up on the last; Up and
 * Down move, Home and End jump, Enter or Space switches, Escape closes and
 * returns focus to the button; Tab, focus moving elsewhere or a viewer switch
 * by shortcut closes it. Each item shows its Alt+Shift digit.
 */
export function ReviewSwitch({ mode, onSwitch }: { mode: ReviewMode; onSwitch(mode: ReviewMode): void }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const menuId = `${id}-menu`;

  useEffect(() => {
    if (open) menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[active]?.focus();
  }, [open, active]);

  // Switching viewer another way (Alt+Shift+1 or 2) closes the menu.
  useEffect(() => setOpen(false), [mode]);

  // A click anywhere else closes the menu without moving focus.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const openAt = (i: number) => {
    setActive(i);
    setOpen(true);
  };
  const close = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  const choose = (m: ReviewMode) => {
    close();
    if (m !== mode) onSwitch(m);
  };

  // Enter and Space click the button, which opens the menu on the current viewer.
  const onButtonKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown') openAt(REVIEW_MODES.indexOf(mode));
    else if (e.key === 'ArrowUp') openAt(REVIEW_MODES.length - 1);
    else return;
    e.preventDefault();
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const n = REVIEW_MODES.length;
    if (e.key === 'ArrowDown') setActive((i) => (i + 1) % n);
    else if (e.key === 'ArrowUp') setActive((i) => (i - 1 + n) % n);
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(n - 1);
    else if (e.key === 'Escape') close();
    else if (e.key === 'Enter') choose(REVIEW_MODES[active]!);
    // Space chooses on release, so the release does not click the button focus returns to.
    else if (e.key === ' ') e.preventDefault();
    else {
      // Tab leaves the menu and closes it; focus moves on as usual.
      if (e.key === 'Tab') setOpen(false);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-body">
      <span className="hidden text-muted sm:inline">{REVIEW_TITLE}</span>
      <span aria-hidden="true" className="hidden text-subtle sm:inline">
        ›
      </span>
      <div className="relative">
        <button
          ref={button}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          aria-label={`Viewer: ${VIEW_TITLES[mode]}. Switch viewer`}
          data-review-switch=""
          onClick={() => (open ? setOpen(false) : openAt(REVIEW_MODES.indexOf(mode)))}
          onKeyDown={onButtonKey}
          className="-mx-0.5 inline-flex h-7 items-center gap-1 rounded-sm px-1.5 text-fg transition-colors hover:bg-hover motion-reduce:transition-none"
        >
          {VIEW_TITLES[mode]}
          <ChevronDown
            aria-hidden="true"
            className={cn('h-3.5 w-3.5 text-muted transition-transform motion-reduce:transition-none', open && 'rotate-180')}
          />
        </button>
        {open && (
          <div
            ref={menu}
            id={menuId}
            role="menu"
            aria-label="Review viewer"
            onKeyDown={onMenuKey}
            onBlur={(e) => {
              // Focus left the menu (another control, the OHIF frame, another window): close it.
              const to = e.relatedTarget as Node | null;
              if (!to || (!menu.current?.contains(to) && !button.current?.contains(to))) setOpen(false);
            }}
            onKeyUp={(e) => {
              if (e.key === ' ') choose(REVIEW_MODES[active]!);
            }}
            className="absolute left-0 top-full z-50 mt-1 w-56 rounded-md border border-line bg-panel py-1 text-fg shadow-overlay"
          >
            {REVIEW_MODES.map((m, i) => {
              const checked = m === mode;
              return (
                <div
                  key={m}
                  role="menuitemradio"
                  aria-checked={checked}
                  aria-keyshortcuts={workspaceShortcut(m)}
                  tabIndex={i === active ? 0 : -1}
                  onClick={() => choose(m)}
                  onPointerMove={() => setActive(i)}
                  className="mx-1 flex h-8 cursor-default items-center gap-2 rounded-sm px-2 text-body outline-none focus:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                >
                  <span className="flex w-4 justify-center">
                    {checked && <Check aria-hidden="true" className="h-3.5 w-3.5 stroke-[1.5] text-accent" />}
                  </span>
                  <span className="flex-1">{VIEW_TITLES[m]}</span>
                  <kbd className="font-sans text-caption text-subtle">{shortcutLabel(workspaceShortcut(m), IS_MAC)}</kbd>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </nav>
  );
}
