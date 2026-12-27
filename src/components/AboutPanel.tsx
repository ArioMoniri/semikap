import { useCallback, useState, type ReactNode } from 'react';
import { ExternalLink as ExternalLinkIcon, RefreshCw, ShieldCheck } from 'lucide-react';
import { SHIPPED_EXAMPLE } from '../lib/fs/shipped-example';
import { checkDesktopUpdate, desktopInfo, isTauri } from '../lib/desktop/updater';
import { installDesktopUpdate } from '../lib/offline/app-updates';
import { useAtRisk } from '../lib/ui/use-at-risk';
import { useNotices } from '../lib/ui/notice-store';
import { WEB_UPDATE_ADVICE, displayVersion, reloadLoss, type AtRisk } from '../lib/ui/notices';
import { progressPercent, progressText } from '../lib/ui/update-flow';
import { Button } from './ui/Button';
import { InlineMessage, KeyValue } from './ui/Panel';
import { Progress } from './ui/Progress';
import { ExternalLink } from './ExternalLink';
import { ReleaseNotes } from './ReleaseNotes';
import { BrandMark } from './shell/BrandMark';

const REPO_URL = 'https://github.com/ArioMoniri/semikap';
const RELEASES_URL = `${REPO_URL}/releases`;

type CheckState = 'idle' | 'checking' | 'up-to-date' | 'debug-build';

/** What restarting or reloading would close now (N1); empty when nothing is open. */
function useLoss(verb: AtRisk['verb']): string {
  return reloadLoss({ ...useAtRisk(), verb });
}

function releaseDate(iso: string | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** Desktop: the signed updater. The version found is shared with the banner and the status bar. */
function DesktopUpdates() {
  const update = useNotices((s) => s.desktopUpdate);
  const install = useNotices((s) => s.updateInstall);
  const loss = useLoss('Restarting');
  const [check, setCheck] = useState<CheckState>('idle');

  const handleCheck = useCallback(async () => {
    setCheck('checking');
    const info = await checkDesktopUpdate();
    if (info.available) {
      useNotices.setState({ desktopUpdate: info });
      setCheck('idle');
    } else setCheck(info.skipped === 'debug-build' ? 'debug-build' : 'up-to-date');
  }, []);

  const debugBuild = desktopInfo()?.debugBuild ?? false;
  const available = update?.available ? update : null;
  const version = available ? displayVersion(available.version ?? '') : '';
  const released = releaseDate(available?.pubDate);
  const busy = install.phase === 'downloading';
  const pct = busy ? progressPercent(install.progress) : null;
  const rows: Array<[ReactNode, ReactNode]> = [['This version', <span className="font-mono">{__APP_VERSION__}</span>]];
  if (available) rows.push(['New version', <span className="font-mono">{version}</span>]);
  if (released) rows.push(['Released', released]);

  return (
    <>
      <KeyValue className="max-w-sm" rows={rows} />
      {available ? (
        <>
          {available.notes && (
            <div className="max-w-prose">
              <h3 className="mb-1 text-body-sm font-medium text-fg">What&apos;s new in {version}</h3>
              <ReleaseNotes
                markdown={available.notes}
                className="max-h-64 select-text overflow-y-auto break-words rounded-sm border border-line bg-raised/40 px-3 py-2 text-body-sm text-muted"
              />
            </div>
          )}
          {busy ? (
            <div className="max-w-sm space-y-1.5">
              <div className="flex items-baseline justify-between gap-3 text-body-sm">
                <span className="text-fg">Downloading TAMIAS {version}</span>
                <span className="tabular-nums text-muted">{progressText(install.progress)}</span>
              </div>
              <Progress value={pct ?? undefined} aria-label="Download" />
              <p className="text-body-sm text-muted">TAMIAS restarts by itself once the update is installed.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {install.phase === 'failed' && <InlineMessage tone="danger">{install.message}</InlineMessage>}
              {loss && <p className="text-body-sm text-muted">{loss}</p>}
              <Button variant="primary" onClick={() => void installDesktopUpdate()}>
                {install.phase === 'failed' ? 'Try again' : 'Install and restart'}
              </Button>
            </div>
          )}
        </>
      ) : (
        <div className="space-y-2">
          <Button onClick={() => void handleCheck()} disabled={check === 'checking' || debugBuild}>
            <RefreshCw className={check === 'checking' ? 'animate-spin' : undefined} />
            {check === 'checking' ? 'Checking…' : 'Check for updates'}
          </Button>
          {check === 'up-to-date' && <InlineMessage tone="success">This is the latest version.</InlineMessage>}
          {(check === 'debug-build' || debugBuild) && (
            <InlineMessage>This is a debug build of the desktop app; it does not check for updates.</InlineMessage>
          )}
        </div>
      )}
      <p className="flex max-w-prose items-start gap-1.5 text-body-sm text-muted">
        <ShieldCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          Updates are signed and come only from the project&apos;s GitHub releases. The app checks for one every 6
          hours.
        </span>
      </p>
    </>
  );
}

/** Web: a new version installs in the background and waits for Reload. */
function WebUpdates() {
  const reload = useNotices((s) => s.reloadForUpdate);
  const loss = useLoss('Reloading');
  return (
    <>
      <KeyValue className="max-w-sm" rows={[['This version', <span className="font-mono">{__APP_VERSION__}</span>]]} />
      {reload ? (
        <div className="space-y-2">
          <p className="text-body text-fg">A new version of the web app is ready.</p>
          {loss && <p className="text-body-sm text-muted">{loss}</p>}
          <Button variant="primary" onClick={reload}>
            Reload
          </Button>
        </div>
      ) : (
        <InlineMessage>{WEB_UPDATE_ADVICE}</InlineMessage>
      )}
    </>
  );
}

/**
 * Settings → About: what TAMIAS is, the licence, the example's credit, and
 * Updates (the update page): this version and the new one, the release
 * notes, the download and its errors. Version numbers live here, not in the
 * working UI.
 */
export function AboutPanel() {
  const desktop = isTauri();
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <BrandMark className="mb-2 h-8 w-8 text-accent" />
        <p className="text-body text-fg">Evaluate imaging AI on your own cases, on your own machine.</p>
        <p className="text-body-sm text-muted">
          TAMIAS (Transparent locAl Medical Image AnalysiS) is a research tool, not a diagnostic device. Studies,
          models and results stay on this computer.
        </p>
      </div>
      <section aria-labelledby="about-updates" className="space-y-3 border-y border-line py-4">
        <h2 id="about-updates" className="text-body font-medium text-fg">
          Updates
        </h2>
        {desktop ? <DesktopUpdates /> : <WebUpdates />}
      </section>
      <KeyValue
        className="max-w-sm"
        rows={[
          ['Build', desktop ? 'Desktop app' : 'Web app'],
          ['Licence', 'Apache-2.0'],
        ]}
      />
      <div className="max-w-prose space-y-1" data-testid="about-example-credit">
        <h3 className="text-body-sm font-medium text-fg">Example image</h3>
        <p className="break-words text-body-sm text-muted">{SHIPPED_EXAMPLE.credit}</p>
        <p className="text-body-sm text-muted">{SHIPPED_EXAMPLE.noEndorsement}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <Button variant="ghost" asChild>
          <ExternalLink href={RELEASES_URL}>
            All releases <ExternalLinkIcon />
          </ExternalLink>
        </Button>
        <Button variant="ghost" asChild>
          <ExternalLink href={REPO_URL}>
            Source code <ExternalLinkIcon />
          </ExternalLink>
        </Button>
      </div>
    </div>
  );
}
