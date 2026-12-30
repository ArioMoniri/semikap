import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CornerDownLeft,
  History,
  Search,
  ListChecks,
  Settings2,
  type LucideIcon,
} from 'lucide-react';
import { useAppStore } from '../../lib/state/store';
import { profileModelHashes } from '../../lib/state/model-cache-index';
import {
  GROUP_LABELS,
  bestHit,
  commandsWith,
  matchRange,
  nextFilter,
  searchCommands,
  shortcutLabel,
  type Command,
  type CommandAction,
  type CommandFilter,
  type CommandGroup,
  type NavTarget,
  type SettingId,
} from '../../lib/ui/commands';
import { DOCS_BASE, GLOSSARY, directionText, termLabel } from '../../lib/ui/glossary';
import { cn } from '../../lib/ui/cn';
import { ExternalLink } from '../ExternalLink';
import { IS_MAC } from './useNav';
import { useComparisonStore } from '../../lib/state/comparisonStore';
import { summarize } from '../../lib/benchmark/comparisons';

const ICONS: Record<CommandGroup, LucideIcon> = {
  tasks: ListChecks,
  recent: History,
  goto: ArrowRight,
  settings: Settings2,
  help: BookOpen,
};

const FOCUSABLE =
  'a[href], button:not([disabled]):not([tabindex="-1"]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-line-control bg-raised px-1 font-sans text-caption text-muted">
      {children}
    </kbd>
  );
}

/** The title with the typed text highlighted. */
function Highlighted({ text, query }: { text: string; query: string }) {
  const r = matchRange(text, query);
  if (!r) return <>{text}</>;
  return (
    <>
      {text.slice(0, r[0])}
      <mark className="bg-transparent font-medium text-accent">{text.slice(r[0], r[1])}</mark>
      {text.slice(r[1])}
    </>
  );
}

/** Put focus back where it was when the palette opened (the viewer frame included). */
function restoreFocus(el: Element | null): void {
  const target = el as (HTMLElement & { contentWindow?: Window | null }) | null;
  if (!target?.isConnected || typeof target.focus !== 'function') return;
  target.focus({ preventScroll: true });
  if (target.tagName === 'IFRAME') {
    try {
      target.contentWindow?.focus();
    } catch {
      /* cross-origin frame: focusing the element is all we can do */
    }
  }
}

/** A glossary definition, shown in place of the results (the palette's Help sheet). */
function HelpSheet({ id, onBack }: { id: string; onBack(): void }) {
  const t = GLOSSARY.find((x) => x.id === id);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  if (!t) return null;
  const meta = [directionText(t.direction), t.range].filter(Boolean).join(' · ');
  return (
    <section aria-labelledby="palette-help-title" className="space-y-2 px-4 py-3">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1 rounded-sm text-body-sm text-muted hover:text-fg"
      >
        <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" /> Back to results
      </button>
      <h2
        ref={headingRef}
        id="palette-help-title"
        tabIndex={-1}
        className="text-title font-semibold text-fg outline-none"
      >
        {termLabel(t)}
      </h2>
      <p className="text-body text-fg">{t.definition}</p>
      {meta && <p className="text-body-sm text-muted">{meta}.</p>}
      {t.whenToUse && <p className="text-body-sm text-muted">{t.whenToUse}</p>}
      {t.docs && (
        <ExternalLink
          href={`${DOCS_BASE}${t.docs}`}
          className="inline-block text-body-sm text-accent hover:underline"
        >
          Learn more
        </ExternalLink>
      )}
    </section>
  );
}

interface PaletteProps {
  onClose(): void;
  onGo(to: NavTarget): void;
  onSetting(id: SettingId): void;
  /** Open the profile picker. */
  onProfiles(): void;
  /** Show the Getting started checklist on Home again. */
  onGettingStarted(): void;
  onShortcuts(): void;
  /** Open a recent file again. */
  onReopen(action: Extract<CommandAction, { kind: 'reopen' }>): void;
  /** Open the Add model sheet. */
  onAddModel(): void;
}

/** What the live region says: the number of results and the group shown. */
function announce(count: number, filter: CommandFilter): string {
  const n = count === 0 ? 'No results' : count === 1 ? '1 result' : `${count} results`;
  return filter === 'all' ? `${n}.` : `${n} in ${GROUP_LABELS[filter]}.`;
}

function PaletteDialog({
  onClose,
  onGo,
  onSetting,
  onProfiles,
  onGettingStarted,
  onShortcuts,
  onReopen,
  onAddModel,
  onAnnounce,
}: PaletteProps & { onAnnounce(text: string): void }) {
  const recentFiles = useAppStore((s) => s.recentFiles);
  const recentFor = useAppStore((s) => s.recentFilesProfile);
  const comparisons = useComparisonStore((s) => s.list);
  const commands = useMemo(
    () =>
      commandsWith(recentFiles, {
        cachedModels: recentFor ? profileModelHashes(recentFor) : [],
        comparisons: comparisons.map(summarize),
      }),
    [recentFiles, recentFor, comparisons]
  );
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<CommandFilter>('all');
  // null: the best match (what Enter runs until the user moves).
  const [active, setActive] = useState<number | null>(null);
  const [help, setHelp] = useState<string | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Where focus was when the palette opened; it goes back there on close,
  // unless a command moved it somewhere on purpose.
  const opener = useRef<Element | null>(document.activeElement);
  const restore = useRef(true);
  const uid = useId();
  const listId = `${uid}-list`;
  const hintId = `${uid}-hint`;
  const optionId = (c: Command) => `${uid}-opt-${encodeURIComponent(c.id)}`;

  const groups = useMemo(() => searchCommands(commands, query, filter), [commands, query, filter]);
  const flat = useMemo(() => groups.flatMap((g) => g.items.map((i) => i.command)), [groups]);
  const best = useMemo(() => bestHit(groups), [groups]);
  const current = flat.length ? Math.min(active ?? best, flat.length - 1) : -1;
  const activeId = !help && current >= 0 ? optionId(flat[current]!) : undefined;
  const announcement = help ? '' : announce(flat.length, filter);

  useEffect(() => onAnnounce(announcement), [announcement, onAnnounce]);

  useLayoutEffect(() => {
    inputRef.current?.focus();
  }, []);

  // The shell behind is inert while the palette is open; on close, focus
  // goes back to where it was (after the shell is live again).
  useEffect(() => {
    const from = opener.current;
    const overlay = overlayRef.current;
    const behind = Array.from(overlay?.parentElement?.children ?? []).filter(
      (el) => el !== overlay && !el.hasAttribute('inert') && !el.hasAttribute('data-palette-live')
    );
    for (const el of behind) el.setAttribute('inert', '');
    return () => {
      for (const el of behind) el.removeAttribute('inert');
      if (restore.current) restoreFocus(from);
    };
  }, []);

  // Focus stays in the dialog while it is open (a click elsewhere closes it).
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      if (dialogRef.current && !dialogRef.current.contains(e.target as Node))
        inputRef.current?.focus();
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const run = (c: Command | undefined) => {
    if (!c) return;
    const a = c.action;
    if (a.kind === 'term') {
      setHelp(a.term);
      return;
    }
    restore.current = false;
    onClose();
    if (a.kind === 'go') onGo(a.to);
    else if (a.kind === 'setting') onSetting(a.setting);
    else if (a.kind === 'getting-started') onGettingStarted();
    else if (a.kind === 'shortcuts') onShortcuts();
    else if (a.kind === 'reopen') onReopen(a);
    else if (a.kind === 'add-model') onAddModel();
    else onProfiles();
  };

  const onInputKey = (e: KeyboardEvent<HTMLInputElement>) => {
    // With a definition open, keys behave as in any dialog.
    if (e.nativeEvent.isComposing || help) return;
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault();
        if (!flat.length) return;
        const d = e.key === 'ArrowDown' ? 1 : -1;
        setActive((current + d + flat.length) % flat.length);
        return;
      }
      case 'PageDown':
      case 'PageUp':
        e.preventDefault();
        if (flat.length) setActive(e.key === 'PageDown' ? flat.length - 1 : 0);
        return;
      case 'Enter':
        e.preventDefault();
        run(flat[current]);
        return;
      case 'Tab':
        // Tab narrows the results to one group (spec 6); focus stays in the field.
        e.preventDefault();
        setFilter((f) => nextFilter(f, e.shiftKey ? -1 : 1));
        setActive(null);
        return;
    }
  };

  const onDialogKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      // From a definition, Esc goes back to the results first.
      if (help) {
        setHelp(null);
        inputRef.current?.focus();
      } else onClose();
      return;
    }
    if (e.key !== 'Tab' || (e.target === inputRef.current && !help)) return;
    // Trap Tab inside the dialog (the help sheet's controls).
    const els = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    if (!els.length) return;
    const i = els.indexOf(document.activeElement as HTMLElement);
    const next = e.shiftKey ? (i <= 0 ? els.length - 1 : i - 1) : i === els.length - 1 ? 0 : i + 1;
    e.preventDefault();
    els[next]?.focus();
  };

  let index = -1;
  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-[90] flex items-start justify-center bg-canvas/70 px-4 pt-[10vh]"
      onMouseDown={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        data-command-palette=""
        onKeyDown={onDialogKey}
        onMouseDown={(e) => e.stopPropagation()}
        className="flex max-h-[70vh] w-full max-w-[640px] flex-col overflow-hidden rounded-md border border-line glass-float text-fg"
      >
        <div className="flex items-center gap-2 border-b border-line px-4">
          <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-muted" />
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded={!help}
            aria-controls={help ? undefined : listId}
            aria-describedby={hintId}
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            aria-label="Search or run a command"
            placeholder="Search or run a command"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(null);
              setHelp(null);
            }}
            onKeyDown={onInputKey}
            className="h-12 min-w-0 flex-1 !bg-transparent text-body text-fg outline-none placeholder:text-subtle"
          />
          <span id={hintId} className="sr-only">
            Up and down arrows move, Enter opens, Tab changes the group, Escape closes.
          </span>
          <button
            type="button"
            tabIndex={-1}
            onClick={() => {
              setFilter((f) => nextFilter(f, 1));
              setActive(null);
              inputRef.current?.focus();
            }}
            aria-label={`Showing ${filter === 'all' ? 'all results' : GROUP_LABELS[filter]}. Tab changes it.`}
            className="shrink-0 rounded-sm bg-accent-soft px-1.5 py-0.5 text-caption text-accent"
          >
            {filter === 'all' ? 'All' : GROUP_LABELS[filter]}
          </button>
        </div>

        {help ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <HelpSheet
              id={help}
              onBack={() => {
                setHelp(null);
                inputRef.current?.focus();
              }}
            />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            {groups.length === 0 && (
              <p className="px-3 py-6 text-center text-body-sm text-muted">
                Nothing matches “{query.trim()}”. Try another word, or press Tab to search one
                group.
              </p>
            )}
            <div id={listId} role="listbox" aria-label="Results" className="p-1.5">
              {groups.map((g) => (
                <div
                  key={g.group}
                  role="group"
                  aria-labelledby={`${uid}-g-${g.group}`}
                  className="pb-1"
                >
                  <div
                    id={`${uid}-g-${g.group}`}
                    role="presentation"
                    className="px-2.5 pb-1 pt-2 text-caption text-muted"
                  >
                    {GROUP_LABELS[g.group]}
                  </div>
                  {g.items.map(({ command: c }) => {
                    index += 1;
                    const i = index;
                    const selected = i === current;
                    const Icon = ICONS[c.group];
                    return (
                      <div
                        key={c.id}
                        id={optionId(c)}
                        role="option"
                        aria-selected={selected}
                        onMouseMove={() => !selected && setActive(i)}
                        onClick={() => run(c)}
                        className={cn(
                          'flex cursor-pointer items-center gap-3 rounded-sm px-2.5 py-2',
                          selected ? 'bg-accent-soft' : 'hover:bg-hover'
                        )}
                      >
                        <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-muted" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-body text-fg" title={c.title}>
                            <Highlighted text={c.title} query={query} />
                          </span>
                          {c.description && (
                            // Two lines before it is cut, and the whole text on hover.
                            <span className="line-clamp-2 break-words text-body-sm text-muted" title={c.description}>
                              {c.description}
                            </span>
                          )}
                        </span>
                        {selected ? (
                          <Kbd>
                            <CornerDownLeft aria-label="Enter" className="h-3 w-3" />
                          </Kbd>
                        ) : (
                          <span className="shrink-0 text-body-sm text-subtle">
                            {c.shortcut ? (
                              // A key chip, as in the footer and the top bar (#270).
                              <Kbd>{shortcutLabel(c.shortcut, IS_MAC)}</Kbd>
                            ) : (
                              c.where
                            )}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        )}

        <div
          className="flex items-center gap-3 border-t border-line px-4 py-2 text-caption text-muted"
          aria-hidden="true"
        >
          <span className="flex items-center gap-1">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> move
          </span>
          <span className="flex items-center gap-1">
            <Kbd>↵</Kbd> open
          </span>
          <span className="flex items-center gap-1">
            <Kbd>Tab</Kbd> filter
          </span>
          <span className="ml-auto flex items-center gap-1">
            <Kbd>Esc</Kbd> close
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * The command palette (UX spec 6): Ctrl+K (⌘K on a Mac), or the top-bar
 * Search button. An accessible combobox in a modal dialog: the field keeps
 * focus, ↑ ↓ move through the options (aria-activedescendant), ↵ runs the
 * selected one (the best match until you move), Tab filters by group, Esc
 * closes and returns focus to where it was, the OHIF viewer included. The
 * dialog mounts only while open, so each opening starts empty; the polite
 * live region stays mounted so screen readers hear the result count.
 */
export function CommandPalette({ open, ...props }: PaletteProps & { open: boolean }) {
  const [announcement, setAnnouncement] = useState('');
  return (
    <>
      <div role="status" aria-live="polite" className="sr-only" data-palette-live="">
        {open ? announcement : ''}
      </div>
      {open && <PaletteDialog {...props} onAnnounce={setAnnouncement} />}
    </>
  );
}
