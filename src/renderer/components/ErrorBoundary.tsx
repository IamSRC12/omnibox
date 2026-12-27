import React from 'react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** Changing this value (e.g. the active route) resets a caught error. */
  resetKey?: string;
  label?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Catches render-time exceptions in a view so one broken tool view cannot
 * white-screen the whole app. Changing `resetKey` (route change) remounts
 * the boundary and retries rendering the new view.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[ErrorBoundary] View crashed:', error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private handleRetry = (): void => {
    this.setState({ error: null });
  };

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="ob-card-elevated max-w-md px-6 py-6 text-center shadow-xl">
          <div className="text-sm font-semibold text-ink">
            {this.props.label ? `${this.props.label} hit an unexpected error` : 'Something went wrong'}
          </div>
          <div className="mt-2 break-words text-xs text-muted">{error.message}</div>
          <div className="mt-4 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={this.handleRetry}
              className="rounded-md bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-white"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-md border border-white/10 px-4 py-2 text-xs font-semibold text-ink"
            >
              Reload app
            </button>
          </div>
        </div>
      </div>
    );
  }
}
