import { Component, Suspense, useEffect, useState, type ErrorInfo, type ReactNode } from 'react';
import { recordCrash } from '../../lib/diagnostics/crash-log';
import { reloadApp, type ReloadState } from '../../lib/offline/app-updates';
import { plainError } from '../../lib/ui/notices';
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
 * or it fails to render, only its area says so, with Reload; the other
 * workspaces, and a study open in Review, stay as they are. There is no
 * "Dismiss": the workspace's code would fail the same way again.
 */
class Boundary extends Component<Props, State> {
  state: State = { error: null, reload: 'idle' };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    recordCrash({ source: 'render', error, componentStack: info.componentStack ?? null });
  }

  private reload = (): void => {
    reloadApp((reload) => this.setState({ reload }));
  };

  render(): ReactNode {
    const { error, reload } = this.state;
    const { view, label, shown, children } = this.props;
    if (!error) return children;
    if (!shown) return null;
    return (
      <Area view={view} label={label}>
        <div role="alert" className="max-w-md space-y-3 rounded-sm border border-line bg-raised p-4">
          <p className="text-body font-semibold text-fg">{label} could not be opened</p>
          <p className="text-body-sm text-fg">{plainError(error.message)}</p>
          <button
            type="button"
            onClick={this.reload}
            disabled={reload === 'reloading'}
            className="rounded bg-accent-fill px-3 py-1.5 text-body-sm font-medium text-accent-contrast hover:bg-hover disabled:opacity-60"
          >
            {reload === 'reloading' ? 'Reloading…' : 'Reload'}
          </button>
          <p role="status" className="text-body-sm text-muted">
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
