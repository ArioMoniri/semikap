import { Component, Suspense, useEffect, useState, type ErrorInfo, type ReactNode } from 'react';
import { recordCrash } from '../../lib/diagnostics/crash-log';
import { reloadApp, type ReloadState } from '../../lib/offline/app-updates';
import { OUT_OF_DATE, isOutOfDateError } from '../../lib/ui/notices';
import type { View } from '../../lib/ui/workspace';

interface Props {
  view: View;
  /** The workspace's name, as its own `main` is labelled. */
  label: string;
  /** The workspace is the one on screen (a hidden one shows nothing while it loads or fails). */
  shown: boolean;
  children: ReactNode;
}

/** The area a workspace would fill, holding what is said instead of it. */
function Area({ view, label, children }: { view: View; label: string; children: ReactNode }) {
  return (
    <main
      tabIndex={-1}
      data-view={view}
      aria-label={label}
      className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-canvas p-6 outline-none"
    >
      {children}
    </main>
  );
}

/** "Loading Library…", only once loading has taken 300 ms (a quick load shows nothing). */
function Loading({ view, label, shown }: Omit<Props, 'children'>) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setLate(true), 300);
    return () => window.clearTimeout(t);
  }, []);
  if (!shown) return null;
  // Not the workspace's `main`: focus waits for the workspace itself (AppShell).
  return (
    <div data-loading={view} className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-canvas p-6">
      <p role="status" className="text-body text-muted">
        {late ? `Loading ${label}…` : ''}
      </p>
    </div>
  );
}

interface State {
  error: Error | null;
  reload: ReloadState;
}

/**
 * One workspace's own boundary (#160): it loads on first use, and if its code
 * cannot be loaded (this tab is on an old version, or the connection dropped)
 * only its area says so, with Reload; the other workspaces, and a study open
 * in Review, stay as they are. There is no "Dismiss": the workspace's code
 * would fail the same way again. Any other error is not this boundary's: it
 * is thrown on to the app's own ErrorBoundary (crash log, audit log, Save
 * crash report, Dismiss).
 */
class Boundary extends Component<Props, State> {
  state: State = { error: null, reload: 'idle' };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    if (isOutOfDateError(error.message)) recordCrash({ source: 'render', error, componentStack: info.componentStack ?? null });
  }

  private reload = (): void => {
    reloadApp((reload) => this.setState({ reload }));
  };

  render(): ReactNode {
    const { error, reload } = this.state;
    const { view, label, shown, children } = this.props;
    if (!error) return children;
    // Not a part of the app that could not be loaded: the app's own boundary handles it.
    if (!isOutOfDateError(error.message)) throw error;
    if (!shown) return null;
    return (
      <Area view={view} label={label}>
        <div role="alert" className="max-w-md space-y-3 rounded-sm border border-line bg-raised p-4">
          <p className="text-body font-semibold text-fg">{label} could not be opened</p>
          <p className="text-body-sm text-fg">{OUT_OF_DATE}</p>
          <button
            type="button"
            onClick={this.reload}
            disabled={reload === 'reloading'}
            className="rounded bg-accent-fill px-3 py-1.5 text-body-sm font-medium text-accent-contrast hover:bg-hover disabled:opacity-60"
          >
            {reload === 'reloading' ? 'Reloading…' : 'Reload'}
          </button>
          <p role="status" className={reload === 'failed' ? 'text-body-sm text-muted' : 'sr-only'}>
            {reload === 'failed' ? 'The app did not reload. Close this tab and open TAMIAS again.' : ''}
          </p>
        </div>
      </Area>
    );
  }
}

/** A lazily loaded workspace: its own error boundary and a light loading line. */
export function WorkspaceBoundary(props: Props) {
  const { children, ...where } = props;
  return (
    <Boundary {...where}>
      <Suspense fallback={<Loading {...where} />}>{children}</Suspense>
    </Boundary>
  );
}
