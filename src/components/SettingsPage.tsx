import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useAppStore } from '../lib/state/store';
import { writeStoredHandle, deleteStoredHandle, MODEL_DIR_KEY } from '../lib/fs/idb-handle';
import { readStoredTheme, setTheme, THEME_EVENT, type Theme } from '../lib/ui/theme';
import { Button } from './ui/Button';
import { Segmented } from './ui/Tabs';
import { AboutPanel } from './AboutPanel';
import { OhifAiModelSection } from './OhifAiModelSection';
import { LabelSchemaSection } from './LabelSchemaSection';
import {
  AuditLogSection,
  CrashReportsSection,
  FilesBrowserSection,
  HuggingFaceTokenSection,
  ModelDownloadFolderSection,
  WasmIsolationStatus,
} from './SettingsSections';

const GROUPS = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'compute', label: 'Compute' },
  { id: 'storage', label: 'Storage' },
  { id: 'viewer', label: 'Viewer' },
  { id: 'labels', label: 'Labels' },
  { id: 'keyboard', label: 'Keyboard' },
  { id: 'privacy', label: 'Privacy and audit' },
  { id: 'about', label: 'About and updates' },
] as const;

/** Shell shortcuts (src/lib/ui/workspace.ts viewForShortcut). */
const SHORTCUTS: Array<[string[], string]> = [
  [['Alt', 'Shift', '1'], 'Radiology'],
  [['Alt', 'Shift', '2'], 'Pathology'],
  [['Alt', 'Shift', '3'], 'Benchmark'],
  [['Alt', 'Shift', '4'], 'Models'],
  [['Alt', 'Shift', '0'], 'Settings'],
  [['Up', 'Down'], 'Move between workspace buttons in the rail'],
  [['Left', 'Right'], 'Move between tabs; resize a panel when its divider has focus'],
];

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {keys.map((k, i) => (
        <kbd
          key={i}
          className="inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-line-control bg-raised px-1.5 font-sans text-caption text-fg"
        >
          {k}
        </kbd>
      ))}
    </span>
  );
}

/** A settings row: label and one-line description left, control right. */
function Row({ label, description, children }: { label: string; description?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-3 border-t border-line px-4 py-3 first:border-t-0 md:grid-cols-[minmax(0,240px)_1fr]">
      <div>
        <div className="text-body font-medium text-fg">{label}</div>
        {description && <p className="text-body-sm text-muted">{description}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Group({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={`settings-${id}`} aria-labelledby={`settings-${id}-h`} className="scroll-mt-4 space-y-2">
      <h2 id={`settings-${id}-h`} className="text-title font-semibold text-fg">
        {title}
      </h2>
      <div className="rounded-sm border border-line bg-panel">{children}</div>
    </section>
  );
}

/**
 * Settings, full page over the app (spec 5.10): grouped left nav with
 * "Exit settings", content up to 720px, rows with the control on the right.
 */
export function SettingsPage({ onExit }: { onExit(): void }) {
  const prefs = useAppStore((s) => s.prefs);
  const setPrefs = useAppStore((s) => s.setPrefs);
  const [theme, setThemeState] = useState<Theme>(readStoredTheme);
  // The top-bar toggle changes the theme too; follow it.
  useEffect(() => {
    const sync = () => setThemeState(readStoredTheme());
    window.addEventListener(THEME_EVENT, sync);
    return () => window.removeEventListener(THEME_EVENT, sync);
  }, []);

  return (
    <main aria-label="Settings" data-view="settings" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 bg-canvas outline-none">
      <nav aria-label="Settings sections" className="flex w-56 shrink-0 flex-col border-r border-line bg-panel p-2">
        <Button variant="ghost" className="mb-2 justify-start" onClick={onExit}>
          <ArrowLeft /> Exit settings
        </Button>
        <ul className="space-y-0.5">
          {GROUPS.map((g) => (
            <li key={g.id}>
              <a
                href={`#settings-${g.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  document.getElementById(`settings-${g.id}`)?.scrollIntoView({ block: 'start' });
                }}
                className="block rounded-sm px-2 py-1.5 text-body text-muted no-underline hover:bg-hover hover:text-fg"
              >
                {g.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[720px] space-y-8 px-6 py-6">
          <h1 className="text-heading font-semibold text-fg">Settings</h1>

          <Group id="appearance" title="Appearance">
            <Row label="Theme" description="Dark matches the viewer. The viewer itself stays dark in both.">
              <Segmented
                label="Theme"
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
          </Group>

          <Group id="compute" title="Compute">
            <Row label="CPU threads" description="Multi-threaded WASM needs a cross-origin isolated page.">
              <WasmIsolationStatus />
            </Row>
          </Group>

          <Group id="storage" title="Storage">
            <Row label="Model download folder" description="Where downloaded model weights are kept.">
              <ModelDownloadFolderSection
                handle={prefs.modelDownloadDirHandle}
                name={prefs.modelDownloadDirName}
                onPick={(handle) => {
                  void writeStoredHandle(MODEL_DIR_KEY, handle);
                  setPrefs({ modelDownloadDirHandle: handle, modelDownloadDirName: handle.name });
                }}
                onForget={() => {
                  void deleteStoredHandle(MODEL_DIR_KEY);
                  setPrefs({ modelDownloadDirHandle: null, modelDownloadDirName: null });
                }}
              />
            </Row>
            <Row label="Files" description="Open files and cached model weights.">
              <FilesBrowserSection />
            </Row>
            <Row label="Hugging Face token" description="Only for gated model repositories.">
              <HuggingFaceTokenSection
                token={prefs.huggingfaceToken}
                onChange={(huggingfaceToken) => setPrefs({ huggingfaceToken })}
              />
            </Row>
          </Group>

          <Group id="viewer" title="Viewer">
            <Row label="OHIF AI tools" description="Model files for the viewer's own AI-assisted labelmap tools.">
              <OhifAiModelSection />
            </Row>
          </Group>

          <Group id="labels" title="Labels">
            <Row
              label="Label schema"
              description="One list of labels, with values, colours, reader guidelines, synonyms and DICOM codes, used to match model outputs and references."
            >
              <LabelSchemaSection />
            </Row>
          </Group>

          <Group id="keyboard" title="Keyboard">
            <Row
              label="Shortcuts"
              description="Option+Shift on a Mac. Plain Alt+digit is left to the browser, which uses it to switch tabs. The workspace keys also work while the viewer has focus."
            >
              <table className="w-full text-body-sm" aria-label="Keyboard shortcuts">
                <tbody>
                  {SHORTCUTS.map(([keys, what]) => (
                    <tr key={what} className="border-b border-line last:border-b-0">
                      <td className="py-1.5 pr-3 align-top">
                        <Keys keys={keys} />
                      </td>
                      <td className="py-1.5 text-fg">{what}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Row>
          </Group>

          <Group id="privacy" title="Privacy and audit">
            <Row
              label="Network"
              description="What leaves this device."
            >
              <p className="text-body text-fg">
                Nothing you open, draw or compute is uploaded. The only network requests are downloads you start:
                models, examples and IDC series. A test in the repository (onprem-invariant) and the page's content
                security policy enforce this.
              </p>
            </Row>
            <Row label="Audit log" description="Kept in this browser. Model runs, exports and errors.">
              <AuditLogSection />
            </Row>
            <Row
              label="Crash reports"
              description="Errors the app did not handle, with file names, IDs and dates removed. Kept in this browser; save one to attach it to a bug report."
            >
              <CrashReportsSection />
            </Row>
          </Group>

          <Group id="about" title="About and updates">
            <div className="px-4 py-3">
              <AboutPanel />
            </div>
          </Group>
        </div>
      </div>
    </main>
  );
}
