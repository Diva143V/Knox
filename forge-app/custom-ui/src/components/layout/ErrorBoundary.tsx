import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Check, Copy, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
  copied: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    error: null,
    errorInfo: null,
    copied: false,
  };

  public static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error('Unhandled error caught by Knox ErrorBoundary:', error, errorInfo);
    this.setState({ errorInfo });
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  private handleCopy = (): void => {
    const diagnostic = `Knox Error Diagnostic:
Timestamp: ${new Date().toISOString()}
Error: ${this.state.error?.message || 'Unknown error'}
Stack:
${this.state.error?.stack || 'No stack trace'}
Component Stack:
${this.state.errorInfo?.componentStack || 'No component stack'}`;

    void navigator.clipboard?.writeText(diagnostic).then(() => {
      this.setState({ copied: true });
      setTimeout(() => this.setState({ copied: false }), 2000);
    });
  };

  public render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex h-full w-full items-center justify-center bg-[var(--background)] p-6 text-[var(--foreground)]">
          <div className="w-full max-w-xl space-y-4 rounded-lg border border-[var(--border)] bg-[var(--card)] p-6">
            <div className="flex items-center gap-3">
              <div className="rounded-full border border-[#e5566f]/30 bg-[#e5566f]/15 p-2 text-[#f47067]">
                <AlertTriangle className="size-5" />
              </div>
              <div>
                <h1 className="text-sm font-semibold">
                  {this.props.fallbackTitle || 'Knox Encountered a Render Error'}
                </h1>
                <p className="text-xs text-[var(--muted-foreground)]">
                  A component error occurred during rendering.
                </p>
              </div>
            </div>

            <div className="max-h-48 overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-[var(--border)] bg-[var(--background)] p-3 font-mono text-xs text-[#f47067]">
              {this.state.error?.message || 'Unknown error'}
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={this.handleReload}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[var(--primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)]"
              >
                <RefreshCw className="size-3.5" />
                Reload App
              </button>
              <button
                type="button"
                onClick={this.handleCopy}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]"
              >
                {this.state.copied ? (
                  <>
                    <Check className="size-3.5 text-[var(--success)]" />
                    <span className="text-[var(--success)]">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="size-3.5" />
                    <span>Copy Error</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
