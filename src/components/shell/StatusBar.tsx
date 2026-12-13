import { useEffect, useState, type ReactNode } from 'react';
import { useAppStore } from '../../lib/state/store';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { getProfile } from '../../lib/workspace/profiles';
import { PRIVACY_NOTE } from '../../lib/ui/privacy';
import { segmentationRuntime } from '../../lib/inference/where-models-run';
import { TimeLeftTracker } from '../../lib/ui/time-left';
import { StatusDot } from '../ui/Tag';
import { cn } from '../../lib/ui/cn';

function Item({ children, title, className }: { children: ReactNode; title?: string; className?: string }) {
  return (
    <span title={title} className={cn('flex h-full shrink-0 items-center border-r border-line px-2.5 last:border-r-0', className)}>
      {children}
    </span>
  );
}

function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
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
    const off = useAppStore.subscribe((s, prev) => {
      if (s.progress !== prev.progress) feed(s.progress);
    });
    return () => {
      off();
      window.clearInterval(tick);
    };
  }, []);
  return text;
}

/**
 * 24px status bar (spec 3.2): compute backend, WASM threading, where segmentation
 * models run in the desktop app (native ONNX Runtime or the web view), the running
 * job, active profile, network state, research-use notice and version. It
 * replaces the GPU card, the No-upload badge and the header badges.
 */
export function StatusBar() {
  const backend = useAppStore((s) => s.backend);
  const nativeOrt = useAppStore((s) => s.nativeOrt);
  const runMeta = useAppStore((s) => s.runMeta);
  const progress = useAppStore((s) => s.progress);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const online = useOnline();
  const left = useTimeLeft();
  const profile = profileId ? getProfile(profileId) : null;

  const threads = backend?.wasmThreads ?? (backend?.crossOriginIsolated ? Math.min(navigator.hardwareConcurrency || 1, 8) : 1);
  // Desktop app: where segmentation models run (native ONNX Runtime, or the web view and why).
  const segmentation = segmentationRuntime(nativeOrt, runMeta);
  const pct = progress.fraction >= 0 ? ` ${Math.round(progress.fraction * 100)}%` : '';

  return (
    <footer
      aria-label="Status"
      className="flex h-6 shrink-0 items-stretch justify-between overflow-hidden border-t border-line bg-canvas text-caption text-muted tabular-nums"
    >
      <div className="flex min-w-0 items-stretch">
        <Item title={backend?.adapter?.description || undefined}>
          {backend ? (
            <StatusDot status={backend.provider === 'webgpu' ? 'success' : 'neutral'}>
              {backend.provider === 'webgpu' ? 'WebGPU' : 'WASM'}
              {backend.adapter?.vendor && backend.adapter.vendor !== 'unknown' ? ` · ${backend.adapter.vendor}` : ''}
            </StatusDot>
          ) : (
            'Checking compute backend'
          )}
        </Item>
        {backend && (
          <Item
            title={
              backend.crossOriginIsolated
                ? 'CPU inference can use several threads.'
                : 'This page is not cross-origin isolated, so CPU inference runs on one thread.'
            }
          >
            {backend.crossOriginIsolated ? (
              `CPU ${threads} threads`
            ) : (
              <StatusDot status="warning">CPU 1 thread</StatusDot>
            )}
          </Item>
        )}
        {segmentation && (
          <Item title={segmentation.title}>
            <StatusDot status={segmentation.status}>{segmentation.label}</StatusDot>
          </Item>
        )}
        {/* With #168's flat row (#136 reconcile): percentage first and never cut ("27% inference"), the stage
            truncates, then " · {left}" in a shrink-0 span; raise the Item's min-width while `left` shows, and put
            `left` in its title. useTimeLeft needs useState in the React import. */}
        {progress.active && (
          <Item>
            <StatusDot status="running">
              <span className="truncate">
                {progress.stage}
                {pct}
                {left && <span data-testid="time-left"> · {left}</span>}
              </span>
            </StatusDot>
          </Item>
        )}
      </div>
      <div className="flex min-w-0 items-stretch">
        <Item title="Results and models are saved under this local profile.">Profile {profile?.name ?? 'none'}</Item>
        <Item title={PRIVACY_NOTE}>
          {online ? 'No network uploads' : <StatusDot status="neutral">Offline · no network uploads</StatusDot>}
        </Item>
        <Item>Research use only</Item>
        <Item>{__APP_VERSION__}</Item>
      </div>
    </footer>
  );
}
