import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Copy, FileDown, Trash2, FolderOpen } from 'lucide-react';
import { clearAuditLog, exportAuditLog, readAuditLog, type AuditEntry } from '../lib/fs/audit';
import { saveBytes, pickDirectory } from '../lib/fs/filesystem';
import { describeWritePath, listSamBlobs, deleteSamBlob } from '../lib/sam/cache';
import { revealPath } from '../lib/fs/reveal';
import { useAppStore } from '../lib/state/store';
import { graphicsCard, modelLines, modelSummary } from '../lib/inference/where-models-run';
import { readGpuPref, writeGpuPref, type GpuPref } from '../lib/inference/compute-pref';
import { Segmented } from './ui/Tabs';
import { ActionButton, Button } from './ui/Button';
import { Input } from './ui/Input';
import { InlineMessage } from './ui/Panel';
import { cn } from '../lib/ui/cn';
import { StatusDot } from './ui/Tag';
import { count, fieldLabel, formatBytes, formatDateTime } from '../lib/ui/format';
import { useKeptWork } from './useKeptWork';
import { CRASH_LOG_EVENT, clearCrashLog, readCrashLog, type CrashEntry, type CrashSource } from '../lib/diagnostics/crash-log';
import { crashReportText, saveCrashReport } from '../lib/diagnostics/save-report';
import { auditNetwork } from '../lib/benchmark/network-log';

/**
 * The controls inside Settings rows. Each row in SettingsPage already names
 * the setting, so these render only the control, its state and one line of
 * help.
 */

const ACTIVITY_LIMIT = 50;

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const AUDIT_KIND: Record<AuditEntry['kind'], string> = {
  inference: 'Model run',
  export: 'Export',
  'model-cache': 'Model saved',
  'model-cache-delete': 'Model removed',
  'app-start': 'App started',
  'app-error': 'Error',
};

/**
 * Activity log: the local audit log (src/lib/fs/audit.ts), newest first.
 * Read-only here; export saves the whole log as NDJSON, and clear empties it.
 * Nothing in it leaves this browser.
 */
export function AuditLogSection() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);

  const refresh = useCallback(async () => {
    setEntries(await readAuditLog());
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleExport = useCallback(async () => {
    const bytes = await exportAuditLog();
    if (bytes.byteLength === 0) return;
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    await saveBytes(bytes, `tamias-audit-${ts}.log`, 'TAMIAS audit log (NDJSON)', '.log');
  }, []);

  const handleClear = useCallback(async () => {
    await clearAuditLog();
    await refresh();
  }, [refresh]);

  const empty = !entries || entries.length === 0;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button disabled={empty} onClick={() => void handleExport()}>
          <FileDown /> Export log
        </Button>
        <Button variant="danger" disabled={empty} onClick={() => void handleClear()}>
          <Trash2 /> Clear log
        </Button>
      </div>
      {entries === null ? (
        <p className="text-body-sm text-muted">Reading the log</p>
      ) : entries.length === 0 ? (
        <p className="text-body-sm text-muted">
          No activity yet. Model runs, exports, saved models and errors will be listed here.
        </p>
      ) : (
        <>
          <ul
            aria-label="Recent activity"
            tabIndex={0}
            className="max-h-32 divide-y divide-line overflow-y-auto rounded-sm border border-line [@media(min-height:820px)]:max-h-48"
          >
            {entries
              .slice(-ACTIVITY_LIMIT)
              .reverse()
              .map((e, i) => (
                <li
                  key={i}
                  // Narrower windows: date and kind on one line, the message under them.
                  className="grid grid-cols-[auto_1fr] items-baseline gap-x-2 px-2 py-1 text-body-sm min-[1200px]:grid-cols-[auto_7rem_1fr]"
                >
                  <span className="font-mono text-caption text-subtle tabular-nums">{formatDateTime(e.ts)}</span>
                  <span className="text-caption text-muted">{AUDIT_KIND[e.kind] ?? e.kind}</span>
                  <span className="col-span-2 min-w-0 break-words text-fg min-[1200px]:col-span-1">
                    {e.message}
                  </span>
                </li>
              ))}
          </ul>
          <p className="text-caption text-subtle">
            {entries.length > ACTIVITY_LIMIT
              ? `The latest ${ACTIVITY_LIMIT} of ${count(entries.length, 'entry', 'entries')}, newest first. Export for all of them.`
              : `${count(entries.length, 'entry', 'entries')}, newest first.`}
          </p>
        </>
      )}
    </div>
  );
}

/**
 * The requests this page made since it loaded, from the browser's own
 * resource timing (no extra logging): how many, and which other sites. The
 * viewer's frame keeps its own list and is not counted.
 */
export function NetworkSummary() {
  const [audit] = useState(() => {
    if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') return null;
    const entries = performance.getEntriesByType('resource').map((e) => ({ url: e.name, method: 'GET' }));
    // The browser stops recording at its buffer size (250 by default), so a full buffer is a floor.
    return { ...auditNetwork(entries, window.location.origin), floor: entries.length >= RESOURCE_BUFFER };
  });
  if (!audit) return null;
  // Only what this window's resource timing recorded: the viewer frame, workers and the
  // service worker keep their own, so their requests are not in it.
  return (
    <p className="text-body-sm text-muted" data-testid="network-summary">
      This window made {audit.floor ? 'at least ' : ''}
      {count(audit.total, 'request')},{' '}
      {audit.external.length === 0
        ? "all to this app's own site."
        : `${audit.external.length} to other sites (${audit.externalHosts.join(', ')}).`}{' '}
      The viewer and background downloads are not counted.
    </p>
  );
}

const RESOURCE_BUFFER = 250;

/** The model runtime found at start: WebGPU and its adapter, or the CPU. */
export function GpuStatus() {
  const backend = useAppStore((s) => s.backend);
  const native = useAppStore((s) => s.nativeOrt);
  const reports = useAppStore((s) => s.backendReports);
  const [pref, setPref] = useState<GpuPref>(readGpuPref);
  const [shown, setShown] = useState(false);
  const listId = useId();
  // The desktop app follows its own runtime (CoreML, DirectML, WebGPU); a browser, its WebGPU (issue #40).
  const g = backend || native ? graphicsCard(backend, native) : null;
  // Two short lines, so This computer fits on one screen: the card, then the models and Show,
  // which opens where each kind of model ran and the choice to keep models off the card.
  return (
    <div className="space-y-0.5">
      {g ? (
        <div className="flex min-w-0 items-center gap-2 text-body text-fg" data-testid="graphics-card" title={g.detail}>
          <StatusDot status={g.status} />
          {g.text}
        </div>
      ) : (
        <p className="text-body-sm text-muted">Checking</p>
      )}
      <div className="flex min-h-7 flex-wrap items-center gap-x-2">
        <span className="text-body-sm text-muted" data-testid="models-summary">
          {pref === 'off' ? 'Turned off: models run on the CPU. ' : ''}
          {modelSummary(reports)}
        </span>
        <Button size="xs" variant="outline" aria-expanded={shown} aria-controls={listId} onClick={() => setShown((v) => !v)}>
          {shown ? 'Hide' : 'Show'}
        </Button>
      </div>
      {shown && (
        <div id={listId} className="space-y-2 pt-1">
          <ul className="space-y-0.5" aria-label="Where each kind of model ran">
            {modelLines(reports).map((l) => (
              <li key={l.kind} className="flex items-center gap-2 text-body-sm text-fg" title={l.detail} data-testid={`model-backend-${l.kind}`}>
                <StatusDot status={l.status} />
                {l.text}
              </li>
            ))}
          </ul>
          <Segmented
            label="Use the graphics card"
            items={[
              { id: 'auto', label: 'When available' },
              { id: 'off', label: 'Off (CPU only)' },
            ]}
            value={pref}
            onChange={(p) => {
              setPref(p);
              writeGpuPref(p);
            }}
          />
          {g?.detail && <p className="text-body-sm text-muted">{g.detail}</p>}
        </div>
      )}
    </div>
  );
}

const CRASH_SOURCE: Record<CrashSource, string> = {
  error: 'Uncaught error',
  'unhandled-rejection': 'Unhandled rejection',
  render: 'Interface error',
  viewer: 'Viewer error',
  worker: 'Worker error',
  csp: 'Blocked by security policy',
  'unclean-exit': 'Closed unexpectedly',
  native: 'Desktop app panic',
};

/** One crash detail as words, e.g. `heapMb: 512` → `JS heap 512 MB`. */
function crashDetail(key: string, value: string | number | boolean): string {
  switch (key) {
    case 'heapMb':
      return `JS heap ${value} MB`;
    case 'lastRoute':
      return `last screen ${value}`;
    case 'lastSeen':
      return `last seen ${formatDateTime(String(value))}`;
    case 'ranForMin':
      return `ran ${value} min`;
    case 'sessionVersion':
      return `version ${value}`;
    case 'worker':
      return `${value} worker`;
    case 'in':
      return `in the ${value}`;
    default:
      return `${fieldLabel(key)} ${String(value)}`;
  }
}

function CrashEntryRow({ entry }: { entry: CrashEntry }) {
  const where = [
    entry.route,
    ...Object.entries(entry.detail ?? {}).map(([k, v]) => crashDetail(k, v)),
  ].filter(Boolean);
  const trace = [entry.stack, entry.componentStack && `Component stack:${entry.componentStack}`]
    .filter(Boolean)
    .join('\n\n');
  return (
    <li className="space-y-0.5 px-2 py-1.5 text-body-sm" data-testid="crash-entry">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-mono text-caption text-subtle tabular-nums">{formatDateTime(entry.lastSeen)}</span>
        <span className="font-medium text-fg">{CRASH_SOURCE[entry.source] ?? entry.source}</span>
        {entry.count > 1 && <span className="text-caption text-muted">{count(entry.count, 'time')}</span>}
      </div>
      <div className="break-words text-fg">
        {entry.name && entry.name !== 'Error' ? `${entry.name}: ` : ''}
        {entry.message || 'No message'}
      </div>
      {where.length > 0 && <div className="break-words text-caption text-muted">{where.join(' · ')}</div>}
      {trace && (
        <details>
          <summary className="cursor-pointer text-caption text-muted hover:text-fg">Stack trace</summary>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-raised p-2 font-mono text-caption text-fg">
            {trace}
          </pre>
        </details>
      )}
    </li>
  );
}

/**
 * Crash reports: errors the app did not handle, scrubbed and kept in this
 * browser (src/lib/diagnostics/crash-log.ts). Save or copy a report to attach
 * it to a bug report; nothing is sent.
 */
export function CrashReportsSection() {
  const [log, setLog] = useState(readCrashLog);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const sync = () => setLog(readCrashLog());
    window.addEventListener(CRASH_LOG_EVENT, sync);
    // Another tab may have recorded one.
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CRASH_LOG_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const empty = log.entries.length === 0;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button disabled={empty} onClick={() => saveCrashReport()}>
          <FileDown /> Save report
        </Button>
        <Button
          disabled={empty}
          onClick={async () => {
            await navigator.clipboard.writeText(crashReportText());
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
          }}
        >
          <Copy /> {copied ? 'Copied' : 'Copy report'}
        </Button>
        <Button
          variant="danger"
          disabled={empty}
          onClick={() => clearCrashLog()}
        >
          <Trash2 /> Clear
        </Button>
      </div>
      {empty ? (
        <p className="text-body-sm text-muted">No crashes recorded.</p>
      ) : (
        <>
          <ul
            aria-label="Crash reports"
            tabIndex={0}
            className="max-h-32 divide-y divide-line overflow-y-auto rounded-sm border border-line [@media(min-height:820px)]:max-h-48"
          >
            {[...log.entries].reverse().map((e) => (
              <CrashEntryRow key={e.id} entry={e} />
            ))}
          </ul>
          <p className="text-caption text-subtle">
            {count(log.entries.length, 'report')}, newest first.
            {log.suppressed > 0 && ` ${count(log.suppressed, 'more error')} not kept because they came too fast.`}
          </p>
        </>
      )}
    </div>
  );
}

/**
 * Model download folder. With no folder picked, downloads go to browser
 * private storage (OPFS). A picked folder's handle is kept in IndexedDB;
 * `describeWritePath()` says where the next download lands even when the
 * handle has lost its permission after a reload.
 */
export function ModelDownloadFolderSection({
  handle,
  name,
  chosen,
  onPick,
  onForget,
  onKeepBrowser,
}: {
  handle: FileSystemDirectoryHandle | null;
  name: string | null;
  /** A choice was saved (a folder, or browser storage kept on purpose). */
  chosen: boolean;
  onPick: (handle: FileSystemDirectoryHandle) => void;
  onForget: () => void;
  /** Keep the default, browser storage, as a choice of its own. */
  onKeepBrowser: () => void;
}) {
  const writeTarget = describeWritePath(handle);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const [kept, setKept] = useState(false);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button
          ref={chooseRef}
          onClick={async () => {
            const picked = await pickDirectory();
            if (picked) onPick(picked);
          }}
        >
          <FolderOpen /> Choose folder
        </Button>
        {handle ? (
          <Button variant="ghost" onClick={onForget}>
            Use browser storage
          </Button>
        ) : (
          !chosen && (
            <Button
              variant="ghost"
              onClick={() => {
                onKeepBrowser();
                setKept(true);
                // The button goes away once the choice is saved; focus stays in the row.
                chooseRef.current?.focus();
              }}
            >
              Keep browser storage
            </Button>
          )
        )}
      </div>
      <p role="status" className={cn('text-body-sm text-success', !kept && 'sr-only')}>
        {kept ? 'Saved. Models stay in browser storage.' : ''}
      </p>
      <p className="text-body-sm text-muted">
        Next download goes to <span className="break-words text-fg">{writeTarget}</span>
      </p>
      {!handle && name && (
        <p className="text-body-sm text-muted">
          Last used <span className="font-mono">{name}</span>. Choose it again to allow access in this session.
        </p>
      )}
      <p className="text-caption text-subtle">
        Browser storage needs no setup but is hidden from your file manager. A folder lets you copy or delete
        weights yourself.
      </p>
    </div>
  );
}

/**
 * Hugging Face token, collapsed to one line: "Not set · Add token" or
 * "Set · Change · Remove". The field appears on demand and starts empty: the
 * saved token is never put back on screen, not even in a password field.
 * It is kept per profile (src/lib/state/hf-token.ts). "Test" calls
 * huggingface.co/api/whoami-v2 with it and shows the account name or the
 * error; the token is never logged and is only sent to huggingface.co.
 */
export function HuggingFaceTokenSection({
  token,
  onChange,
}: {
  token: string;
  onChange: (next: string) => void;
}) {
  const saved = token.trim();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [testState, setTestState] = useState<
    { kind: 'idle' } | { kind: 'testing' } | { kind: 'ok'; user: string } | { kind: 'err'; message: string }
  >({ kind: 'idle' });
  // Focus follows the controls that replace each other: the field when it opens, the row's button when it closes.
  const fieldRef = useRef<HTMLInputElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const [refocus, setRefocus] = useState<'field' | 'open' | null>(null);
  useEffect(() => {
    if (refocus === 'field') fieldRef.current?.focus();
    if (refocus === 'open') openRef.current?.focus();
    setRefocus(null);
  }, [refocus]);

  const close = (message: string | null) => {
    setEditing(false);
    setDraft('');
    setNote(message);
    setRefocus('open');
  };

  const test = useCallback(async (value: string) => {
    setNote(null);
    setTestState({ kind: 'testing' });
    try {
      const res = await fetch('https://huggingface.co/api/whoami-v2', {
        headers: { Authorization: `Bearer ${value}` },
      });
      if (!res.ok) {
        setTestState({ kind: 'err', message: `Hugging Face rejected the token (HTTP ${res.status}).` });
        return;
      }
      const json = (await res.json()) as { name?: string; fullname?: string };
      setTestState({ kind: 'ok', user: json.name ?? json.fullname ?? 'authenticated' });
    } catch (e) {
      setTestState({ kind: 'err', message: (e as Error).message });
    }
  }, []);

  const value = draft.trim();
  return (
    <div className="space-y-2">
      {editing ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!value) return;
            onChange(value);
            setTestState({ kind: 'idle' });
            close('Token saved.');
          }}
        >
          <Input
            ref={fieldRef}
            type="password"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                close(null);
              }
            }}
            placeholder="hf_"
            spellCheck={false}
            autoComplete="off"
            className="max-w-sm font-mono"
            aria-label="Hugging Face access token"
          />
          <div className="flex flex-wrap items-center gap-2">
            <ActionButton type="submit" variant="primary" disabled={!value} reason="Paste a token to save it.">
              Save
            </ActionButton>
            <Button
              onClick={() => void test(value)}
              disabled={!value || testState.kind === 'testing'}
              title={value ? undefined : 'Paste a token to test it.'}
            >
              {testState.kind === 'testing' ? 'Testing' : 'Test'}
            </Button>
            <Button variant="ghost" onClick={() => close(null)}>
              Cancel
            </Button>
          </div>
          <p className="text-caption text-subtle">
            Create a read token at{' '}
            <a href="https://huggingface.co/settings/tokens" target="_blank" rel="noopener noreferrer">
              huggingface.co/settings/tokens
            </a>
            . Sent only to huggingface.co.
          </p>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2" data-testid="hf-token-state">
          {saved ? (
            <>
              <span className="text-body text-fg">Set</span>
              <span aria-hidden="true" className="font-mono text-caption tracking-widest text-subtle">
                ••••••••
              </span>
              <Button
                ref={openRef}
               
                onClick={() => {
                  setNote(null);
                  setTestState({ kind: 'idle' });
                  setEditing(true);
                  setRefocus('field');
                }}
              >
                Change
              </Button>
              <Button
               
                variant="ghost"
                onClick={() => void test(saved)}
                disabled={testState.kind === 'testing'}
              >
                {testState.kind === 'testing' ? 'Testing' : 'Test'}
              </Button>
              <Button
               
                variant="ghost"
                onClick={() => {
                  onChange('');
                  setTestState({ kind: 'idle' });
                  close('Token removed.');
                }}
              >
                Remove
              </Button>
            </>
          ) : (
            <>
              <span className="text-body text-muted">Not set</span>
              <Button
                ref={openRef}
               
                onClick={() => {
                  setNote(null);
                  setTestState({ kind: 'idle' });
                  setEditing(true);
                  setRefocus('field');
                }}
              >
                Add token
              </Button>
            </>
          )}
        </div>
      )}
      <p role="status" className={cn('text-body-sm text-success', !note && 'sr-only')}>
        {note ?? ''}
      </p>
      {testState.kind === 'ok' && (
        <InlineMessage tone="success" role="status">
          Signed in as {testState.user}
        </InlineMessage>
      )}
      {testState.kind === 'err' && <InlineMessage tone="danger">{testState.message}</InlineMessage>}
    </div>
  );
}

/**
 * Multi-threaded WASM needs `crossOriginIsolated` (SharedArrayBuffer): the
 * page must be served with COOP/COEP. The desktop app serves itself that way
 * from http://127.0.0.1 (src-tauri/src/localhost.rs) unless another program
 * holds its port; web hosts send the headers or rely on coi-serviceworker.
 */
export function WasmIsolationStatus() {
  const isolated =
    typeof window !== 'undefined' && (window as Window & { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2 text-body text-fg">
        <StatusDot status={isolated ? 'success' : 'warning'} />
        {isolated ? 'Multi-threaded' : 'Single-threaded'}
      </div>
      {!isolated && (
        <p className="text-body-sm text-muted">
          This page is not cross-origin isolated, so WASM runs on one thread. On the web, the host must send the
          COOP and COEP headers (see the deployment guide). In the desktop app, this happens only when another
          program holds the app&apos;s local port; quit it and restart TAMIAS for 4 to 8 times faster SAM encoding.
        </p>
      )}
    </div>
  );
}

type RevealNote = 'copied' | 'failed' | null;

function RevealNoteText({ note }: { note: RevealNote }) {
  if (note === 'copied') return <span className="text-caption text-muted">Path copied</span>;
  if (note === 'failed') return <span className="text-caption text-danger">Could not show or copy the path</span>;
  return null;
}

/** One file: kind, path, size, and Show (reveal, or copy the path in a browser). */
function FileRow({
  kind,
  path,
  bytes,
  canReveal = true,
  onReveal,
  note,
  onDelete,
}: {
  kind: ReactNode;
  path: string;
  bytes: number;
  canReveal?: boolean;
  onReveal(): void;
  note: RevealNote;
  onDelete?(): void;
}) {
  return (
    <li className="flex items-center gap-2 px-2 py-1.5 text-body-sm">
      <span className="w-24 shrink-0 text-caption text-muted">{kind}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-mono text-caption text-fg" title={path}>
          {path}
        </span>
        <RevealNoteText note={note} />
      </span>
      <span className="shrink-0 text-caption text-muted tabular-nums">{formatMb(bytes)}</span>
      <Button size="xs" variant="ghost" onClick={onReveal} disabled={!canReveal} title="Show in your file manager">
        Show
      </Button>
      {onDelete && (
        <Button size="icon-sm" variant="ghost" aria-label={`Delete ${path}`} onClick={onDelete}>
          <Trash2 />
        </Button>
      )}
    </li>
  );
}

function FileGroup({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="flex min-h-6 items-center justify-between">
        <span className="text-caption font-medium text-muted">{title}</span>
        {action}
      </div>
      <ul className="max-h-40 divide-y divide-line overflow-y-auto rounded-sm border border-line">{children}</ul>
    </div>
  );
}

/**
 * Files: what is open now, cached SAM weights (picked folder or OPFS) and
 * recently imported files. In the desktop app Show opens the folder; in a
 * browser, where absolute paths are not exposed, it copies the path. OPFS
 * files cannot be shown in a file manager.
 */
export function FilesBrowserSection() {
  const userDir = useAppStore((s) => s.prefs.modelDownloadDirHandle);
  const recentFiles = useAppStore((s) => s.recentFiles);
  const clearRecentFiles = useAppStore((s) => s.clearRecentFiles);
  const activeVolume = useAppStore((s) => s.volume);
  const activeModel = useAppStore((s) => s.model);
  const [files, setFiles] = useState<{ sha256: string; bytes: number; backend: 'user-folder' | 'opfs' }[]>([]);
  const [loading, setLoading] = useState(false);
  const [notes, setNotes] = useState<Record<string, RevealNote>>({});
  const { kept, remove: removeKept } = useKeptWork();

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setFiles(await listSamBlobs(userDir));
    } finally {
      setLoading(false);
    }
  }, [userDir]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const reveal = useCallback(async (key: string, path: string) => {
    const result = await revealPath(path);
    setNotes((prev) => ({ ...prev, [key]: result === 'revealed' ? null : result }));
  }, []);

  const onDelete = useCallback(
    async (sha: string) => {
      await deleteSamBlob(sha, userDir);
      await refresh();
    },
    [userDir, refresh]
  );

  const volumePath = activeVolume?.source ? (activeVolume.source.hint ?? activeVolume.source.name) : null;
  const modelPath = activeModel?.source ? (activeModel.source.hint ?? activeModel.source.name) : null;
  const openCount = (volumePath ? 1 : 0) + (modelPath ? 1 : 0);
  const listId = useId();
  // Collapsed to one line so the page fits on a screen however much is stored.
  const [shown, setShown] = useState(false);
  const summary = [
    openCount > 0 ? `${openCount} open now` : null,
    loading ? 'Loading cached weights' : count(files.length, 'cached weight'),
    count(recentFiles.length, 'recent file'),
    kept ? `${count(kept.work.segmentations.length, 'unsaved mask')} kept` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const empty = !loading && openCount === 0 && files.length === 0 && recentFiles.length === 0 && !kept;

  if (empty) {
    return (
      <p className="text-body-sm text-muted">
        No cached weights or recent files. SAM weights you download in Segment are listed here.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex min-h-7 items-center gap-2">
        <span className="text-body text-fg" data-testid="files-summary">
          {summary}
        </span>
        <Button size="xs" variant="outline" aria-expanded={shown} aria-controls={listId} onClick={() => setShown((v) => !v)}>
          {shown ? 'Hide' : 'Show'}
        </Button>
      </div>
      {shown && (
        <div id={listId} className="space-y-3">
          {(volumePath || modelPath) && (
            <FileGroup title="Open now">
              {volumePath && (
                <FileRow
                  kind="Image"
                  path={volumePath}
                  bytes={activeVolume?.source?.bytes?.byteLength ?? 0}
                  onReveal={() => void reveal('active-image', volumePath)}
                  note={notes['active-image'] ?? null}
                />
              )}
              {modelPath && (
                <FileRow
                  kind="Model"
                  path={modelPath}
                  bytes={activeModel?.bytes?.byteLength ?? 0}
                  onReveal={() => void reveal('active-model', modelPath)}
                  note={notes['active-model'] ?? null}
                />
              )}
            </FileGroup>
          )}

          {loading ? null : files.length === 0 ? (
            <p className="text-body-sm text-muted">
              No cached weights. SAM weights you download in Segment are listed here.
            </p>
          ) : (
            <FileGroup
              title="Cached weights"
              action={
                <Button size="xs" variant="ghost" onClick={() => void refresh()}>
                  Refresh
                </Button>
              }
            >
              {files.map((f) => {
                const path =
                  f.backend === 'user-folder'
                    ? `${userDir?.name ?? 'folder'}/sam-cache/${f.sha256}.bin`
                    : `sam/${f.sha256}.bin`;
                return (
                  <FileRow
                    key={`${f.backend}-${f.sha256}`}
                    kind={f.backend === 'user-folder' ? 'Your folder' : 'Browser storage'}
                    path={path}
                    bytes={f.bytes}
                    canReveal={f.backend === 'user-folder'}
                    onReveal={() => void reveal(f.sha256, path)}
                    note={notes[f.sha256] ?? null}
                    onDelete={() => void onDelete(f.sha256)}
                  />
                );
              })}
            </FileGroup>
          )}

          {kept && (
            <FileGroup
              title="Unsaved masks, kept for Restore your work"
              action={
                <Button size="xs" variant="ghost" onClick={() => void removeKept()}>
                  Remove
                </Button>
              }
            >
              <li className="px-2 py-1.5 text-body-sm text-fg" data-testid="kept-work">
                {count(kept.work.segmentations.length, 'mask')} on {kept.work.name}, not exported ·{' '}
                <span className="text-muted">{formatBytes(kept.bytes)}</span>
              </li>
            </FileGroup>
          )}

          {recentFiles.length > 0 && (
            <FileGroup
              title={recentFiles.length > 20 ? `Recent files (20 of ${recentFiles.length})` : 'Recent files'}
              action={
                <Button size="xs" variant="ghost" onClick={() => clearRecentFiles()}>
                  Clear
                </Button>
              }
            >
              {recentFiles.slice(0, 20).map((f) => (
                <FileRow
                  key={f.id}
                  kind={f.kind.charAt(0).toUpperCase() + f.kind.slice(1)}
                  path={f.path || f.name}
                  bytes={f.bytes}
                  onReveal={() => void reveal(`recent-${f.id}`, f.path || f.name)}
                  note={notes[`recent-${f.id}`] ?? null}
                />
              ))}
            </FileGroup>
          )}
        </div>
      )}
    </div>
  );
}
