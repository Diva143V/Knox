import React from 'react';
import { Database, Filter, Search, Trash2 } from 'lucide-react';
import type { KnoxDecision } from '../../../../src/domain/types';
import { CommandPalette } from '../CommandPalette';
import { DetailInspector } from './DetailInspector';
import { ErrorBoundary } from './ErrorBoundary';
import { Sidebar } from './Sidebar';
import { Toast } from './Toast';
import { VIEW_ITEMS, type ToastState, type ViewId } from './shellState';

export interface AppShellProps {
  projectKey: string;
  activeView: ViewId;
  currentOnly: boolean;
  isLoading: boolean;
  readOnly?: boolean;
  decisions: KnoxDecision[];
  selectedDecision: KnoxDecision | null;
  paletteOpen: boolean;
  toast: ToastState | null;
  onSelectView: (view: ViewId) => void;
  onToggleCurrentOnly: () => void;
  onRefresh: () => void;
  onSelectDecision: (decisionId: string | null) => void;
  onSetPaletteOpen: (open: boolean) => void;
  onOpenSettings?: () => void;
  onOpenTour?: () => void;
  onLoadSampleData?: () => void;
  isLoadingSampleData?: boolean;
  canLoadSampleData?: boolean;
  onDeleteSampleData?: () => void;
  isDeletingSampleData?: boolean;
  canDeleteSampleData?: boolean;
  hasSampleData?: boolean;
  onDismissToast: () => void;
  inspectorExtra?: React.ReactNode;
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  projectKey,
  activeView,
  currentOnly,
  isLoading,
  readOnly = false,
  decisions,
  selectedDecision,
  paletteOpen,
  toast,
  onSelectView,
  onToggleCurrentOnly,
  onRefresh,
  onSelectDecision,
  onSetPaletteOpen,
  onOpenSettings,
  onOpenTour,
  onLoadSampleData,
  isLoadingSampleData = false,
  canLoadSampleData = true,
  onDeleteSampleData,
  isDeletingSampleData = false,
  canDeleteSampleData = false,
  hasSampleData = false,
  onDismissToast,
  inspectorExtra,
  children,
}) => {
  const activeDef = VIEW_ITEMS.find((v) => v.id === activeView) ?? VIEW_ITEMS[0];

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--background)] text-[var(--foreground)]">
      <a
        href="#knox-main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-[100] focus:rounded-md focus:border focus:border-[var(--border)] focus:bg-[var(--card)] focus:px-3 focus:py-2 focus:text-xs focus:text-[var(--foreground)]"
      >
        Skip to main content
      </a>

      <div className="flex min-h-0 flex-1 flex-col-reverse overflow-hidden md:flex-row">
        <Sidebar
          activeView={activeView}
          onSelectView={onSelectView}
          onRefresh={onRefresh}
          onOpenPalette={() => onSetPaletteOpen(true)}
          onOpenSettings={onOpenSettings}
          onOpenTour={onOpenTour}
          isLoading={isLoading}
        />

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--sidebar)] px-4">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="truncate text-xs font-semibold tracking-tight text-[var(--foreground)]">
                {activeDef.fullLabel}
              </span>
              {projectKey && (
                <span className="rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 font-mono text-[11px] text-[var(--primary)]">
                  {projectKey}
                </span>
              )}
              {readOnly && (
                <span className="rounded-full border border-[#d9a441]/40 bg-[rgba(217,164,65,0.12)] px-2 py-0.5 font-mono text-[10px] text-[#e3b341]">
                  Read-only
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {onLoadSampleData && (
                <button
                  type="button"
                  onClick={onLoadSampleData}
                  disabled={!canLoadSampleData || isLoadingSampleData}
                  title="Load sample decisions, architecture rules, open questions, and team members"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Database className="size-3" aria-hidden />
                  <span>{isLoadingSampleData ? 'Loading…' : 'Load Sample Data'}</span>
                </button>
              )}

              {hasSampleData && onDeleteSampleData && (
                <button
                  type="button"
                  onClick={onDeleteSampleData}
                  disabled={!canDeleteSampleData || isDeletingSampleData}
                  title="Delete seeded sample decisions, relations, and demo team members"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--danger)]/40 bg-[var(--card)] px-2.5 py-1 text-[11px] font-medium text-[var(--danger)] transition-colors hover:bg-[var(--danger)]/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Trash2 className="size-3" aria-hidden />
                  <span>{isDeletingSampleData ? 'Deleting…' : 'Delete Sample Data'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={onToggleCurrentOnly}
                aria-pressed={currentOnly}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                  currentOnly
                    ? 'border-[#4a8ad6]/40 bg-[var(--primary-muted)] text-[#79b8ff]'
                    : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                }`}
              >
                <Filter className="size-3" aria-hidden />
                <span>Current Only</span>
              </button>

              <button
                type="button"
                onClick={() => onSetPaletteOpen(true)}
                className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[11px] text-[var(--muted-foreground)] transition-colors hover:border-[var(--muted-foreground)] hover:text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <Search className="size-3" aria-hidden />
                <span className="hidden sm:inline">Search</span>
                <kbd className="rounded border border-[var(--border)] bg-[var(--background)] px-1 font-mono text-[10px]">
                  ⌘K
                </kbd>
              </button>
            </div>
          </header>

          <div className="flex min-h-0 flex-1 overflow-hidden">
            <main
              id="knox-main"
              tabIndex={-1}
              className="relative flex min-w-0 flex-1 flex-col overflow-auto bg-[var(--background)] focus:outline-none"
            >
              <ErrorBoundary fallbackTitle="View Rendering Error">{children}</ErrorBoundary>
            </main>

            <DetailInspector
              decision={selectedDecision}
              onClose={() => onSelectDecision(null)}
            >
              {inspectorExtra}
            </DetailInspector>
          </div>
        </div>
      </div>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={onSetPaletteOpen}
        decisions={decisions}
        currentOnly={currentOnly}
        onSelectView={onSelectView}
        onToggleCurrentOnly={onToggleCurrentOnly}
        onRefresh={onRefresh}
        onOpenSettings={onOpenSettings}
        onOpenTour={onOpenTour}
        onSelectDecision={(id) => onSelectDecision(id)}
      />

      {toast && (
        <Toast
          message={toast.message}
          variant={toast.variant}
          onDismiss={onDismissToast}
        />
      )}
    </div>
  );
};
