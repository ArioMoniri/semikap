import { KeptWorkSection } from './KeptWorkSection';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { ArrowLeft, Keyboard } from 'lucide-react';
import { useAppStore } from '../lib/state/store';
import { useHfTokenStore } from '../lib/state/hf-token';
import { writeStoredHandle, deleteStoredHandle, MODEL_DIR_KEY } from '../lib/fs/idb-handle';
import { readStoredTheme, setTheme, THEME_EVENT, type Theme } from '../lib/ui/theme';
import { setting, settingAnchorId, type SettingId } from '../lib/ui/commands';
import { cn } from '../lib/ui/cn';
import { requestAlertsFocus } from '../lib/monitor/focus-firing';
import {
  SETTINGS_GROUPS,
  settingsGroupOf,
  settingsSectionId,
  type SettingsGroupId,
  type SettingsPageId,
  type SettingsPlace,
} from '../lib/ui/settings-pages';
import { searchSettings } from '../lib/ui/settings-search';
import { Button } from './ui/Button';
import { SearchInput } from './ui/Input';
import { Segmented } from './ui/Tabs';
import { AboutPanel } from './AboutPanel';
import { OhifAiModelSection } from './OhifAiModelSection';
import { OfflineAvailabilitySection } from './OfflineAvailabilitySection';
import {
  AuditLogSection,
  CrashReportsSection,
  FilesBrowserSection,
  GpuStatus,
  HuggingFaceTokenSection,
  ModelDownloadFolderSection,
  NetworkSummary,
  WasmIsolationStatus,
} from './SettingsSections';

/**
 * A settings row: label and one-line description left, control right. Label
 * and description come from the command registry, and the row's id is the
 * anchor the command palette and the settings search jump to (they focus
 * and highlight the row).
 */
function Row({ id, children }: { id: SettingId; children: ReactNode }) {
  const { label, description } = setting(id);
  return (
    <div
      id={settingAnchorId(id)}
      tabIndex={-1}
      role="group"
      aria-labelledby={`${settingAnchorId(id)}-label`}
      className="grid scroll-mt-4 gap-x-6 gap-y-2 border-t border-line px-4 py-2 transition-colors [@media(min-height:820px)]:py-2.5 first:border-t-0 data-[highlight=true]:bg-accent-soft md:grid-cols-[minmax(0,240px)_1fr]"
    >
      <div>
        <div id={`${settingAnchorId(id)}-label`} className="text-body font-medium text-fg">
          {label}
        </div>
        <p className="text-body-sm text-muted">{description}</p>
      </div>
      <div className="min-w-0 self-center">{children}</div>
    </div>
  );
}

/**
 * One page of a group's screen: a small heading and its rows. A page whose
 * one row has the page's own name (Network, Activity log) keeps the heading
 * for screen readers only, so the name is not shown twice.
 */
function Section({ id, children, quiet }: { id: SettingsPageId; children: ReactNode; quiet?: boolean }) {
  return (
    <section
      id={settingsSectionId(id)}
      tabIndex={-1}
      aria-labelledby={`${settingsSectionId(id)}-h`}
      className="scroll-mt-4 space-y-1.5 outline-none"
    >
      <h3 id={`${settingsSectionId(id)}-h`} className={quiet ? 'sr-only' : 'text-title font-semibold text-fg'}>
        {pageLabel(id)}
      </h3>
      <div className="rounded-sm border border-line bg-panel">{children}</div>
    </section>
  );
}

function pageLabel(id: SettingsPageId): string {
  for (const g of SETTINGS_GROUPS) for (const p of g.pages) if (p.id === id) return p.label;
  return id;
}

/** The nav entry that stands for a place: a page itself, or its group's first page (the screen's top). */
function navEntryFor(place: SettingsPlace): SettingsPlace {
  const g = settingsGroupOf(place);
  return g.id === place && g.pages.length ? g.pages[0]!.id : place;
}

function NavLink({
  place,
  label,
  current,
  onOpen,
}: {
  place: SettingsPlace;
  label: string;
  current: boolean;
  onOpen(place: SettingsPlace): void;
}) {
  return (
    <a
      href={`#/settings/${place}`}
      aria-current={current ? 'page' : undefined}
      onClick={(e) => {
        e.preventDefault();
        onOpen(place);
      }}
      className={cn(
        'block rounded-sm px-2 py-1 text-body no-underline transition-colors',
        // The current page in the accent colour, as on the rail, so a hovered page never looks current too.
        current ? 'bg-accent-soft font-medium text-accent' : 'text-muted hover:bg-hover hover:text-fg'
      )}
    >
      {label}
    </a>
  );
}

/** The search results that replace the nav while the field has text. */
function SearchResults({ query, onOpenSetting }: { query: string; onOpenSetting(id: SettingId): void }) {
  const hits = searchSettings(query);
  if (!hits.length) {
    return (
      <p className="px-2 py-2 text-body-sm text-muted" role="status">
        No settings match &lsquo;{query.trim()}&rsquo;
      </p>
    );
  }
  return (
    <>
      <p className="sr-only" role="status">
        {hits.length === 1 ? '1 setting' : `${hits.length} settings`}
      </p>
      <ul aria-label="Matching settings" className="space-y-0.5">
        {hits.map((h) => (
          <li key={h.id}>
            <button
              type="button"
              onClick={() => onOpenSetting(h.id)}
              className="flex w-full flex-col items-start rounded-sm px-2 py-1 text-left hover:bg-hover"
            >
              <span className="text-body text-fg">{h.label}</span>
              <span className="text-caption text-subtle">{h.path}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function SettingsNav({
  place,
  onPlace,
  onOpenSetting,
  onExit,
}: {
  place: SettingsPlace;
  onPlace(place: SettingsPlace): void;
  onOpenSetting(id: SettingId): void;
  onExit(): void;
}) {
  const [query, setQuery] = useState('');
  const headingId = useId();
  const current = navEntryFor(place);
  const searching = query.trim().length > 0;
  return (
    <nav
      aria-label="Settings sections"
      className="flex w-60 shrink-0 flex-col gap-2 overflow-y-auto border-r border-line bg-panel p-2"
    >
      <Button variant="ghost" className="justify-start" onClick={onExit}>
        <ArrowLeft /> Exit settings
      </Button>
      <h1 className="px-2 text-title font-semibold text-fg">Settings</h1>
      <SearchInput
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            const first = searchSettings(query)[0];
            if (first) {
              e.preventDefault();
              onOpenSetting(first.id);
            }
          } else if (e.key === 'Escape' && query) {
            e.preventDefault();
            e.stopPropagation();
            setQuery('');
          }
        }}
        placeholder="Search settings"
        aria-label="Search settings"
        autoComplete="off"
        spellCheck={false}
      />
      {searching ? (
        <SearchResults query={query} onOpenSetting={onOpenSetting} />
      ) : (
        <div className="space-y-3 pt-1">
          {SETTINGS_GROUPS.map((g) =>
            g.pages.length ? (
              <div key={g.id} role="group" aria-labelledby={`${headingId}-${g.id}`}>
                <p id={`${headingId}-${g.id}`} className="px-2 pb-0.5 text-caption font-medium text-subtle">
                  {g.label}
                </p>
                <ul className="space-y-0.5">
                  {g.pages.map((p) => (
                    <li key={p.id}>
                      <NavLink place={p.id} label={p.label} current={current === p.id} onOpen={onPlace} />
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div key={g.id} className="border-t border-line pt-2">
                <NavLink place={g.id} label={g.label} current={current === g.id} onOpen={onPlace} />
              </div>
            )
          )}
        </div>
      )}
    </nav>
  );
}

function GeneralScreen({ onShowShortcuts }: { onShowShortcuts(): void }) {
  const [theme, setThemeState] = useState<Theme>(readStoredTheme);
  // The top-bar toggle changes the theme too; follow it.
  useEffect(() => {
    const sync = () => setThemeState(readStoredTheme());
    window.addEventListener(THEME_EVENT, sync);
    return () => window.removeEventListener(THEME_EVENT, sync);
  }, []);
  return (
    <>
      <Section id="appearance">
        <Row id="theme">
          <Segmented
            label="Colour theme"
            items={[
              { id: 'dark', label: 'Dark' },
              { id: 'light', label: 'Light' },
              { id: 'system', label: 'System' },
            ]}
            value={theme}
            onChange={(t) => {
              setThemeState(t);
              setTheme(t);
            }}
          />
        </Row>
      </Section>
      <Section id="keyboard">
        <Row id="shortcuts">
          <Button onClick={onShowShortcuts} aria-keyshortcuts="?">
            <Keyboard /> Show shortcuts
          </Button>
        </Row>
      </Section>
      <Section id="labels">
        <Row id="label-schema">
          {/* Label lists moved to Library (#94). */}
          <a href="#/library/labels" className="text-body text-accent underline-offset-2 hover:underline">
            Open Label lists
          </a>
        </Row>
      </Section>
    </>
  );
}

function ComputerScreen() {
  const prefs = useAppStore((s) => s.prefs);
  const setPrefs = useAppStore((s) => s.setPrefs);
  const hfToken = useHfTokenStore((s) => s.token);
  const setHfToken = useHfTokenStore((s) => s.setToken);
  return (
    <>
      <Section id="compute">
        <Row id="gpu">
          <GpuStatus />
        </Row>
        <Row id="cpu-threads">
          <WasmIsolationStatus />
        </Row>
      </Section>
      <Section id="storage">
        <Row id="model-download-folder">
          <ModelDownloadFolderSection
            handle={prefs.modelDownloadDirHandle}
            name={prefs.modelDownloadDirName}
            chosen={prefs.modelStorageChosen || Boolean(prefs.modelDownloadDirName)}
            onPick={(handle) => {
              void writeStoredHandle(MODEL_DIR_KEY, handle);
              setPrefs({ modelDownloadDirHandle: handle, modelDownloadDirName: handle.name, modelStorageChosen: true });
            }}
            onForget={() => {
              void deleteStoredHandle(MODEL_DIR_KEY);
              setPrefs({ modelDownloadDirHandle: null, modelDownloadDirName: null, modelStorageChosen: true });
            }}
            onKeepBrowser={() => setPrefs({ modelStorageChosen: true })}
          />
        </Row>
        <Row id="files">
          <FilesBrowserSection />
        </Row>
        <Row id="kept-work">
          <KeptWorkSection />
        </Row>
        <Row id="offline">
          <OfflineAvailabilitySection />
        </Row>
        <Row id="huggingface-token">
          <HuggingFaceTokenSection token={hfToken} onChange={setHfToken} />
        </Row>
      </Section>
      <Section id="viewer">
        <Row id="ohif-ai-tools">
          <OhifAiModelSection />
        </Row>
      </Section>
    </>
  );
}

function PrivacyScreen() {
  return (
    <>
      <Section id="network" quiet>
        <Row id="network">
          <div className="space-y-1">
            <p className="text-body text-fg">
              Nothing you open, draw or compute is uploaded. The only requests are downloads you start: models,
              examples and public archive (IDC) series.
            </p>
            <NetworkSummary />
          </div>
        </Row>
      </Section>
      <Section id="activity" quiet>
        <Row id="audit-log">
          <div className="space-y-2">
            <AuditLogSection />
            <p className="text-body-sm text-muted">
              Stop-rule decisions and imports of exam records have their own audit log, in{' '}
              <a
                href="#/monitor/alerts"
                onClick={() => requestAlertsFocus({ kind: 'audit' })}
                className="rounded-sm text-accent underline-offset-2 hover:underline"
              >
                Monitor › Alerts
              </a>
              .
            </p>
          </div>
        </Row>
      </Section>
      <Section id="crash-reports" quiet>
        <Row id="crash-reports">
          <CrashReportsSection />
        </Row>
      </Section>
    </>
  );
}

function AboutScreen() {
  return (
    <div className="rounded-sm border border-line bg-panel">
      <div
        id={settingAnchorId('about')}
        tabIndex={-1}
        role="group"
        aria-label="About and updates"
        className="px-4 py-3 transition-colors data-[highlight=true]:bg-accent-soft"
      >
        <AboutPanel />
      </div>
    </div>
  );
}

const SCREENS: Record<SettingsGroupId, ComponentType<{ onShowShortcuts(): void }>> = {
  general: GeneralScreen,
  computer: ComputerScreen,
  privacy: PrivacyScreen,
  about: AboutScreen,
};

/**
 * Settings, full page over the app (UX spec §3.6): the nav lists the groups
 * under small headings with a search field on top; each group is one screen
 * and its pages are sections of it. `place` is the group or page the address
 * names (`#/settings/storage`); opening a page shows its group's screen with
 * that page at the top.
 */
export function SettingsPage({
  place,
  onPlace,
  onOpenSetting,
  onShowShortcuts,
  onExit,
}: {
  place: SettingsPlace;
  onPlace(place: SettingsPlace): void;
  onOpenSetting(id: SettingId): void;
  onShowShortcuts(): void;
  onExit(): void;
}) {
  const group = settingsGroupOf(place);
  const Screen = SCREENS[group.id];
  const scroller = useRef<HTMLDivElement>(null);
  /** A nav link was used: focus follows it to the section, as an in-page link's target would get it. */
  const focusNext = useRef(false);

  // A page opens at its section; a group at the top. Only the settings content scrolls, never the document.
  const reveal = useCallback((at: SettingsPlace) => {
    const box = scroller.current;
    const target = document.getElementById(settingsSectionId(at));
    if (box) {
      const top = !target || settingsGroupOf(at).id === at;
      box.scrollTop = top ? 0 : box.scrollTop + target.getBoundingClientRect().top - box.getBoundingClientRect().top - 16;
    }
    if (focusNext.current) target?.focus({ preventScroll: true });
    focusNext.current = false;
  }, []);
  useLayoutEffect(() => reveal(place), [place, reveal]);

  const openFromNav = (next: SettingsPlace) => {
    focusNext.current = true;
    // Already there, the effect does not run again.
    if (next === place) reveal(next);
    else onPlace(next);
  };

  return (
    <main aria-label="Settings" data-view="settings" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 bg-canvas outline-none">
      <SettingsNav place={place} onPlace={openFromNav} onOpenSetting={onOpenSetting} onExit={onExit} />
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto" data-settings-scroller="">
        <div
          id={settingsSectionId(group.id)}
          role="region"
          tabIndex={-1}
          aria-labelledby={`${settingsSectionId(group.id)}-h`}
          className="mx-auto max-w-[880px] space-y-4 px-6 py-4 outline-none [@media(min-height:820px)]:space-y-5 [@media(min-height:820px)]:py-5"
        >
          <h2 id={`${settingsSectionId(group.id)}-h`} className="text-heading font-semibold text-fg">
            {group.label}
          </h2>
          <Screen onShowShortcuts={onShowShortcuts} />
        </div>
      </div>
    </main>
  );
}
