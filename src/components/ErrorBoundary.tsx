import { Component, type ErrorInfo, type ReactNode } from 'react';
import { appendAudit } from '../lib/fs/audit';
import { recordCrash } from '../lib/diagnostics/crash-log';
import { saveCrashReport } from '../lib/diagnostics/save-report';
import { reloadApp } from '../lib/offline/app-updates';
import { plainError } from '../lib/ui/notices';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Top-level error boundary. Catches synchronous render errors anywhere in the
 * tree, logs them to the crash log (scrubbed) and the OPFS audit log, and
 * shows a recoverable fallback. Async
 * errors (worker failures, fetch errors) are still surfaced via the store's
 * pushError() flow.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    recordCrash({ source: 'render', error, componentStack: info.componentStack ?? null });
    void appendAudit({
      kind: 'app-error',
      message: error.message,
      details: { stack: error.stack ?? null, componentStack: info.componentStack ?? null },
    });
  }

  /** A waiting version takes over first, so a release that crashes here is not reloaded for ever (H1). */
  private handleReload = (): void => {
    reloadApp();
  };

  private handleDismiss = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div
        role="alert"
        className="flex h-full w-full items-center justify-center bg-raised p-4"
      >
        <div className="max-w-md space-y-3 rounded-sm border border-line bg-raised p-4">
          <div className="text-body font-semibold text-danger">Something went wrong</div>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded p-2 text-body-sm text-danger">
            {/* A part of the app that could not be loaded: this tab is on an old version (M2). */}
            {plainError(this.state.error.message)}
          </pre>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={this.handleDismiss}
              className="rounded border border-line bg-raised px-3 py-1.5 text-body-sm font-medium text-fg hover:bg-hover"
            >
              Dismiss
            </button>
            <button
              type="button"
              onClick={() => void saveCrashReport().catch(() => undefined)}
              className="rounded border border-line bg-raised px-3 py-1.5 text-body-sm font-medium text-fg hover:bg-hover"
            >
              Save crash report
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="rounded bg-accent-fill px-3 py-1.5 text-body-sm font-medium text-accent-contrast hover:bg-hover"
            >
              Reload app
            </button>
          </div>
          <p className="text-caption text-muted">
            The error was saved to the crash log in Settings, with file names, IDs and dates removed. Nothing
            was sent off your device; save the report to attach it to a bug report.
          </p>
        </div>
      </div>
    );
  }
}
