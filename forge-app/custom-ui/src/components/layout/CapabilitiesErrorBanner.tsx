import React from 'react';

export interface CapabilitiesErrorBannerProps {
  message: string;
  onRetry: () => void;
  retrying?: boolean;
}

export function CapabilitiesErrorBanner({
  message,
  onRetry,
  retrying = false,
}: CapabilitiesErrorBannerProps) {
  return (
    <div
      className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--destructive)]/40 bg-[var(--destructive)]/10 px-4 py-2 text-sm text-[var(--foreground)]"
      role="alert"
    >
      <p className="min-w-0">
        {`Permissions could not be loaded: ${message}. Some actions may be unavailable until this is resolved.`}
      </p>
      <button
        type="button"
        className="shrink-0 rounded border border-[var(--border)] bg-[var(--card)] px-3 py-1 text-xs font-medium hover:bg-[var(--muted)]"
        onClick={onRetry}
        disabled={retrying}
      >
        {retrying ? 'Retrying…' : 'Retry'}
      </button>
    </div>
  );
}