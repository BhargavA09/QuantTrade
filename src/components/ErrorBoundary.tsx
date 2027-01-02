import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCcw, Home } from 'lucide-react';

interface Props {
  children: ReactNode;
  scopeLabel?: string;
  onRetry?: () => void;
  onGoHome?: () => void;
  compact?: boolean;
}

interface State {
  hasError: boolean;
  isChunkError: boolean;
}

function detectChunkError(error: Error | null): boolean {
  if (!error) return false;
  const msg = String(error.message || '').toLowerCase();
  return (
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('importing a module script failed') ||
    msg.includes('loading chunk') ||
    msg.includes('chunkloaderror') ||
    msg.includes('error loading dynamically imported module')
  );
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    isChunkError: false,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, isChunkError: detectChunkError(error) };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    // Log sanitized summary only; never expose internal paths/URLs in the UI.
    if (import.meta.env.DEV) {
      console.error('ErrorBoundary caught UI error:', error.name, errorInfo.componentStack ? '(stack captured)' : '');
    }
  }

  private handleRetry = () => {
    this.setState({ hasError: false, isChunkError: false });
    if (this.props.onRetry) {
      this.props.onRetry();
    }
  };

  private handleGoHome = () => {
    this.setState({ hasError: false, isChunkError: false });
    if (this.props.onGoHome) {
      this.props.onGoHome();
    } else if (typeof window !== 'undefined') {
      window.location.assign('/');
    }
  };

  public render() {
    if (this.state.hasError) {
      const containerClass = this.props.compact
        ? 'min-h-[40vh] w-full flex items-center justify-center p-4 font-sans'
        : 'min-h-screen bg-zinc-950 flex items-center justify-center p-6 font-sans';

      const heading = this.state.isChunkError
        ? 'Workspace Module Unavailable'
        : 'Unable to Display View';

      const description = this.state.isChunkError
        ? `The ${this.props.scopeLabel || 'requested'} module could not be loaded right now due to a temporary network or rate-limit issue.`
        : `An unexpected issue interrupted the ${this.props.scopeLabel || 'application'} view.`;

      return (
        <div className={containerClass} role="alert" aria-live="assertive">
          <div className="max-w-md w-full bg-zinc-900/90 border border-rose-500/25 rounded-2xl p-6 sm:p-8 text-center space-y-5 shadow-xl">
            <div className="w-16 h-16 bg-rose-500/10 rounded-full flex items-center justify-center mx-auto border border-rose-500/20">
              <AlertTriangle className="text-rose-400" size={32} />
            </div>

            <div className="space-y-2">
              <h2 className="text-xl font-bold text-zinc-100 tracking-tight">{heading}</h2>
              <p className="text-zinc-400 text-sm leading-relaxed">{description}</p>
            </div>

            <div className="p-3 bg-zinc-950/80 rounded-xl border border-zinc-800 text-xs text-zinc-400">
              No sensitive details or internal paths are shown. You can retry loading this section without losing your session.
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                onClick={this.handleRetry}
                className="flex items-center justify-center gap-2 px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-xl text-sm font-semibold text-zinc-100 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
              >
                <RefreshCcw size={15} />
                Retry
              </button>
              <button
                type="button"
                onClick={this.handleGoHome}
                className="flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 rounded-xl text-sm font-semibold text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                <Home size={15} />
                Terminal
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

