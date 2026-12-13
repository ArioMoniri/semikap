import { useEffect, useState, type ReactNode } from 'react';
import { useAppStore } from '../../lib/state/store';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { getProfile } from '../../lib/workspace/profiles';
import { backendItem } from '../../lib/ui/notices';
import { RailHint, StatusNotices } from './StatusNotice';
import { useNotices } from '../../lib/ui/notice-store';
import type { BackendInfo } from '../../types';
import { PRIVACY_NOTE } from '../../lib/ui/privacy';
import { StatusDot } from '../ui/Tag';
import { cn } from '../../lib/ui/cn';

function Item({ children, title, className }: { children: ReactNode; title?: string; className?: string }) {
  return (
    <span title={title} className={cn('flex h-full shrink-0 items-center border-r border-line px-2.5 last:border-r-0', className)}>
      {children}
    </span>
  );
}

/** Where models run, in plain words; WebGPU, WASM and the thread count are in the tooltip. */
function Where({ backend, threads }: { backend: BackendInfo; threads: number }) {
  const where = backendItem(backend, threads);
  return (
    <Item title={where.help}>
      <StatusDot status={where.status}>{where.label}</StatusDot>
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
 * 24px status bar (spec 3.2): where models run, the running job, then every
 * notice the app has (messages, problems, a waiting update, offline use; see
 * StatusNotices), the research-use notice, network state, active profile and
 * version. It replaces the GPU card, the No-upload badge, the header badges
 * and every floating card.
 */
export function StatusBar() {
  const backend = useAppStore((s) => s.backend);
  const progress = useAppStore((s) => s.progress);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const online = useOnline();
  const hint = useNotices((s) => s.hint);
  const profile = profileId ? getProfile(profileId) : null;

  const threads = backend?.wasmThreads ?? (backend?.crossOriginIsolated ? Math.min(navigator.hardwareConcurrency || 1, 8) : 1);
  const pct = progress.fraction >= 0 ? ` ${Math.round(progress.fraction * 100)}%` : '';

  return (
    <footer
      aria-label="Status"
      className="flex h-6 shrink-0 items-stretch justify-between overflow-hidden border-t border-line bg-canvas text-caption text-muted tabular-nums"
    >
      <div className="flex min-w-0 items-stretch">
        {hint ? (
          <RailHint hint={hint} />
        ) : backend ? (
          <Where backend={backend} threads={threads} />
        ) : (
          <Item>Checking compute backend</Item>
        )}
        {progress.active && (
          <Item>
            <StatusDot status="running">
              <span className="truncate">
                {progress.stage}
                {pct}
              </span>
            </StatusDot>
          </Item>
        )}
      </div>
      <div className="flex min-w-0 shrink-[999] items-stretch justify-end">
        <StatusNotices />
        <div className="flex h-6 min-w-0 shrink-[999] flex-wrap content-start items-stretch justify-end overflow-hidden">
          <Fact>Research use only</Fact>
          <Fact title={PRIVACY_NOTE}>
            {online ? 'No network uploads' : <StatusDot status="neutral">Offline · no network uploads</StatusDot>}
          </Fact>
          <Fact title="Results and models are saved under this local profile.">Profile {profile?.name ?? 'none'}</Fact>
          <Fact>{__APP_VERSION__}</Fact>
        </div>
      </div>
    </footer>
  );
}
