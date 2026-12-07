import { useEffect, useState, type ReactNode } from 'react';
import { useAppStore } from '../../lib/state/store';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { getProfile } from '../../lib/workspace/profiles';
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
 * 24px status bar (spec 3.2): compute backend, WASM threading, the running
 * job, active profile, network state, research-use notice and version. It
 * replaces the GPU card, the No-upload badge and the header badges.
 */
export function StatusBar() {
  const backend = useAppStore((s) => s.backend);
  const progress = useAppStore((s) => s.progress);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const online = useOnline();
  const profile = profileId ? getProfile(profileId) : null;

  const threads = backend?.wasmThreads ?? (backend?.crossOriginIsolated ? Math.min(navigator.hardwareConcurrency || 1, 8) : 1);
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
      <div className="flex min-w-0 items-stretch">
        <Item title="Results and models are saved under this local profile.">Profile {profile?.name ?? 'none'}</Item>
        <Item title="Images, masks and results stay on this device. The only network requests are downloads you start (models, examples, IDC).">
          {online ? 'No network uploads' : <StatusDot status="neutral">Offline · no network uploads</StatusDot>}
        </Item>
        <Item>Research use only</Item>
        <Item>{__APP_VERSION__}</Item>
      </div>
    </footer>
  );
}
