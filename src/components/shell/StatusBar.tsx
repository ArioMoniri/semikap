import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { useAppStore } from '../../lib/state/store';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { getProfile } from '../../lib/workspace/profiles';
import { backendItem } from '../../lib/ui/notices';
import { RailHint, StatusNotices } from './StatusNotice';
import { useOnline } from '../../lib/ui/useOnline';
import { useNotices } from '../../lib/ui/notice-store';
import type { BackendInfo } from '../../types';
import { PRIVACY_NOTE } from '../../lib/ui/privacy';
import { modelRuntimeItems, nativeGpuLabel } from '../../lib/inference/where-models-run';
import { TimeLeftTracker } from '../../lib/ui/time-left';
import { StatusDot } from '../ui/Tag';
import { cn } from '../../lib/ui/cn';

/** A plain item at the left end. It gives way (cut with "…") before the notices do (H2). */
function Item({ children, title, className }: { children: ReactNode; title?: string; className?: string }) {
  return (
    <span
      title={title}
      data-status-text=""
      className={cn('flex h-full min-w-0 shrink items-center overflow-hidden whitespace-nowrap border-r border-line px-2.5', className)}
    >
      {children}
    </span>
  );
}

/** Where models run, in plain words; WebGPU, WASM and the thread count are in the tooltip. */
function Where({ backend, threads, nativeGpu }: { backend: BackendInfo; threads: number; nativeGpu: string | null }) {
  const where = backendItem(backend, threads, nativeGpu);
  return (
    <Item title={`${where.label}. ${where.help}`}>
      <StatusDot status={where.status} className="min-w-0">
        <span className="truncate">{where.label}</span>
      </StatusDot>
    </Item>
  );
}

/** A plain fact at the right end. When the bar is short of room the last ones wrap out of sight, whole. */
function Fact({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span title={title} className="flex h-6 shrink-0 items-center whitespace-nowrap border-l border-line px-2.5">
      {children}
    </span>
  );
}

/**
 * The facts at the right end give way whole: one that would show only in part
 * (its left end cut by the bar) is hidden instead, so no fact is half there.
 */
function useWholeFacts() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const look = () => {
      const left = box.getBoundingClientRect().left;
      for (const el of Array.from(box.children) as HTMLElement[]) {
        el.style.visibility = '';
        const r = el.getBoundingClientRect();
        if (r.top >= box.getBoundingClientRect().bottom) continue; // wrapped out of sight already
        if (r.left < left - 0.5) el.style.visibility = 'hidden';
      }
    };
    const watch = new ResizeObserver(look);
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  return ref;
}

/**
 * Time left on the running job ("about 4 min left"), or null when there is
 * not enough progress to estimate from (lib/ui/time-left.ts). Every progress
 * change is fed to the tracker as it arrives; while a job runs, a 1 s tick
 * counts the text down and drops it if the job stalls.
 */
function useTimeLeft(): string | null {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    const tracker = new TimeLeftTracker();
    let tick: number | undefined;
    const show = () => setText(tracker.text(Date.now()));
    const feed = (progress: { active: boolean; stage: string; fraction: number }) => {
      tracker.update(progress, Date.now());
      show();
      if (progress.active && tick === undefined) tick = window.setInterval(show, 1_000);
      else if (!progress.active && tick !== undefined) {
        window.clearInterval(tick);
        tick = undefined;
      }
    };
    feed(useAppStore.getState().progress);
    // A store listener runs inside whoever changed the store: it must not throw there. A missing job
    // is left for the render to report (the error screen), not thrown into the caller's setState.
    const off = useAppStore.subscribe((s, prev) => {
      if (s.progress !== prev.progress && s.progress) feed(s.progress);
    });
    return () => {
      off();
      window.clearInterval(tick);
    };
  }, []);
  return text;
}


/**
 * 24px status bar (spec 3.2): where models run (and where each kind of model last ran:
 * GPU, WebGPU or the CPU and why), the running job, then every
 * notice the app has (messages, problems, a waiting update, offline use; see
 * StatusNotices), the research-use notice, network state, active profile and
 * version. It replaces the GPU card, the No-upload badge, the header badges
 * and every floating card.
 */
// Memoised: it reads the store itself; the shell's own renders need not render it (#240).
export const StatusBar = memo(function StatusBar() {
  const backend = useAppStore((s) => s.backend);
  const nativeOrt = useAppStore((s) => s.nativeOrt);
  const reports = useAppStore((s) => s.backendReports);
  // Where each model kind ran (GPU, WebGPU or the CPU, and why); in the desktop app before any
  // run, where models will run (issue #40).
  const runtimes = modelRuntimeItems(nativeOrt, reports);
  const nativeGpu = nativeGpuLabel(nativeOrt);
  const progress = useAppStore((s) => s.progress);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const online = useOnline();
  // While an error line is shown it needs the room: the rail hint waits (H2).
  const hint = useNotices((s) => (s.fresh ? '' : s.hint));
  const facts = useWholeFacts();
  const left = useTimeLeft();
  const profile = profileId ? getProfile(profileId) : null;

  const threads = backend?.wasmThreads ?? (backend?.crossOriginIsolated ? Math.min(navigator.hardwareConcurrency || 1, 8) : 1);
  const pct = progress.fraction >= 0 ? `${Math.round(progress.fraction * 100)}%` : '';

  return (
    // One row of items, so the bar decides what gives way first: the plain facts at the right, then the
    // left items and the message text (cut with "…"); the notices' own buttons and labels never (H2).
    // 24 px items: the top line is drawn over them, not above them (L2).
    <footer
      aria-label="Status"
      className="relative flex h-6 shrink-0 items-stretch overflow-hidden glass text-caption text-muted tabular-nums before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:z-10 before:border-t before:border-line"
    >
      {hint ? (
        <RailHint hint={hint} />
      ) : backend ? (
        <Where backend={backend} threads={threads} nativeGpu={nativeGpu} />
      ) : (
        <Item>Checking compute backend</Item>
      )}
      {runtimes.map((r) => (
        <Item key={r.label} title={r.title}>
          <StatusDot status={r.status} className="min-w-0">
            <span className="truncate" data-testid="model-runtime">
              {r.label}
            </span>
          </StatusDot>
        </Item>
      ))}
      {progress.active && (
        // The percentage first, and never cut: only the stage gives way (N4).
        // With the time left ("27% inference · about 4 min left"): it never shrinks, and the Item is wider
        // while it shows (#136).
        <Item
          title={[pct, progress.stage].filter(Boolean).join(' ') + (left ? ` · ${left}` : '')}
          className={left ? 'min-w-[8.5rem]' : 'min-w-[3.75rem]'}
        >
          <StatusDot status="running" className="min-w-0">
            {/* A space after it, or it reads "0%Downloading" to a screen reader and when copied. A plain
                space, kept at the end of the span (whitespace-pre): a flex row drops one between items. */}
            {pct && <span className="shrink-0 whitespace-pre">{progress.stage ? `${pct} ` : pct}</span>}
            <span className="min-w-0 truncate">{progress.stage}</span>
            {left && <span data-testid="time-left" className="shrink-0 whitespace-pre">{` · ${left}`}</span>}
          </StatusDot>
        </Item>
      )}
      <span aria-hidden="true" className="min-w-0 flex-1" />
      <StatusNotices />
      <div ref={facts} className="flex h-6 min-w-0 shrink-[999] flex-wrap content-start items-stretch justify-end overflow-hidden">
        <Fact>Research use only</Fact>
        <Fact title={PRIVACY_NOTE}>
          {online ? 'No network uploads' : <StatusDot status="neutral">Offline · no network uploads</StatusDot>}
        </Fact>
        <Fact title="Results and models are saved under this local profile.">Profile {profile?.name ?? 'none'}</Fact>
        <Fact>{__APP_VERSION__}</Fact>
      </div>
    </footer>
  );
});
