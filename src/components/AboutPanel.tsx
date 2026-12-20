import { useCallback, useState } from 'react';
import { ExternalLink as ExternalLinkIcon, RefreshCw } from 'lucide-react';
import { SHIPPED_EXAMPLE } from '../lib/fs/shipped-example';
import { checkDesktopUpdate, desktopInfo, isTauri, type DesktopUpdateInfo } from '../lib/desktop/updater';
import { Button } from './ui/Button';
import { InlineMessage, KeyValue } from './ui/Panel';
import { ExternalLink } from './ExternalLink';
import { WEB_UPDATE_ADVICE } from '../lib/ui/notices';
import { BrandMark } from './shell/BrandMark';

const REPO_URL = 'https://github.com/ArioMoniri/semikap';
const RELEASES_URL = `${REPO_URL}/releases`;

type CheckState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date' }
  | { kind: 'debug-build' }
  | { kind: 'available'; info: DesktopUpdateInfo }
  | { kind: 'browser' }
  | { kind: 'error'; message: string };

/**
 * Settings → About: what TAMIAS is, the installed version, the update check
 * (Tauri's signed updater on desktop; on the web a new version waits until
 * "Update ready" is chosen or every TAMIAS tab is closed) and the project
 * links. Version numbers live here, not in the working UI.
 */
export function AboutPanel() {
  const [state, setState] = useState<CheckState>({ kind: 'idle' });
  const [installing, setInstalling] = useState(false);

  const handleCheck = useCallback(async () => {
    if (!isTauri()) {
      setState({ kind: 'browser' });
      return;
    }
    setState({ kind: 'checking' });
    const info = await checkDesktopUpdate();
    if (info.available) setState({ kind: 'available', info });
    else if (info.skipped === 'debug-build') setState({ kind: 'debug-build' });
    else setState({ kind: 'up-to-date' });
  }, []);

  const handleInstall = useCallback(async () => {
    if (state.kind !== 'available' || !state.info.apply) return;
    setInstalling(true);
    try {
      await state.info.apply();
    } catch (e) {
      setState({ kind: 'error', message: (e as Error).message });
      setInstalling(false);
    }
  }, [state]);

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
      <KeyValue
        className="max-w-sm"
        rows={[
          ['Version', <span className="font-mono">{__APP_VERSION__}</span>],
          ['Build', isTauri() ? 'Desktop app' : 'Web app'],
          ['Licence', 'Apache-2.0'],
        ]}
      />
      <div className="max-w-prose space-y-1" data-testid="about-example-credit">
        <h3 className="text-body-sm font-medium text-fg">Example image</h3>
        <p className="break-words text-body-sm text-muted">{SHIPPED_EXAMPLE.credit}</p>
        <p className="text-body-sm text-muted">{SHIPPED_EXAMPLE.noEndorsement}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => void handleCheck()} disabled={state.kind === 'checking'}>
          <RefreshCw className={state.kind === 'checking' ? 'animate-spin' : undefined} />
          {state.kind === 'checking' ? 'Checking…' : 'Check for updates'}
        </Button>
        <Button variant="ghost" asChild>
          <ExternalLink href={RELEASES_URL}>
            Release notes <ExternalLinkIcon />
          </ExternalLink>
        </Button>
        <Button variant="ghost" asChild>
          <ExternalLink href={REPO_URL}>
            Source code <ExternalLinkIcon />
          </ExternalLink>
        </Button>
      </div>
      {state.kind === 'idle' && (
        <InlineMessage>
          {!isTauri()
            ? WEB_UPDATE_ADVICE
            : desktopInfo()?.debugBuild
              ? 'This is a debug build of the desktop app; it does not check for updates.'
              : 'The desktop app checks for updates every 6 hours.'}
        </InlineMessage>
      )}
      {state.kind === 'up-to-date' && <InlineMessage tone="success">This is the latest version.</InlineMessage>}
      {state.kind === 'debug-build' && (
        <InlineMessage>This is a debug build of the desktop app; it does not check for updates.</InlineMessage>
      )}
      {state.kind === 'browser' && (
        <InlineMessage>{WEB_UPDATE_ADVICE}</InlineMessage>
      )}
      {state.kind === 'available' && (
        <div className="space-y-2 rounded-sm border border-line p-3">
          <div className="text-body font-medium text-fg">TAMIAS {state.info.version} is available.</div>
          {state.info.notes && <p className="line-clamp-3 whitespace-pre-wrap text-body-sm text-muted">{state.info.notes}</p>}
          <Button variant="primary" onClick={() => void handleInstall()} disabled={installing}>
            {installing ? 'Installing…' : 'Restart to update'}
          </Button>
        </div>
      )}
      {state.kind === 'error' && <InlineMessage tone="danger">{state.message}</InlineMessage>}
    </div>
  );
}
