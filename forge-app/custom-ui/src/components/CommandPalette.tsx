import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart2,
  Compass,
  FileInput,
  Filter,
  LayoutDashboard,
  Network,
  PlugZap,
  RefreshCw,
  Search,
  Settings,
  Users,
  X,
} from 'lucide-react';
import type { KnoxDecision } from '../../../src/domain/types';
import { KIND_BADGE_STYLES } from '../lib/kindStyles';
import { VIEW_ITEMS, type ViewId, type ViewItemDef } from './layout/shellState';

export interface PaletteCommandDef {
  id: 'toggle-current-only' | 'refresh-graph' | 'open-settings' | 'open-tour';
  label: string;
  description: string;
  shortcut: string;
}

export const PALETTE_COMMANDS: readonly PaletteCommandDef[] = [
  {
    id: 'toggle-current-only',
    label: 'Toggle Current Only',
    description: 'Switch between active decisions and full historical lineage',
    shortcut: 'C',
  },
  {
    id: 'refresh-graph',
    label: 'Refresh Graph',
    description: 'Reload decisions, relations, and roster from Forge storage',
    shortcut: 'R',
  },
  {
    id: 'open-settings',
    label: 'Open Cloud Settings',
    description: 'Configure appearance, graph physics, RBAC privileges, and demo data',
    shortcut: ',',
  },
  {
    id: 'open-tour',
    label: 'Replay Onboarding Tour',
    description: 'Launch the 4-step Atlassian Cloud workspace walkthrough',
    shortcut: '?',
  },
];

export interface FilteredPaletteResult {
  views: ViewItemDef[];
  commands: PaletteCommandDef[];
  decisions: KnoxDecision[];
}

export function isPaletteShortcut(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey'>): boolean {
  return (e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey);
}

export function filterPaletteEntries(
  query: string,
  decisions: KnoxDecision[],
  currentOnly: boolean,
): FilteredPaletteResult {
  const q = query.trim().toLowerCase();
  const scopedDecisions = currentOnly ? decisions.filter((d) => d.isCurrent) : decisions;

  if (!q) {
    return {
      views: [...VIEW_ITEMS],
      commands: [...PALETTE_COMMANDS],
      decisions: scopedDecisions.slice(0, 20),
    };
  }

  return {
    views: VIEW_ITEMS.filter((v) =>
      `${v.fullLabel} ${v.label} ${v.description} ${v.id}`.toLowerCase().includes(q),
    ),
    commands: PALETTE_COMMANDS.filter((c) =>
      `${c.label} ${c.description}`.toLowerCase().includes(q),
    ),
    decisions: scopedDecisions
      .filter((d) =>
        `${d.summary} ${d.kind} ${d.actor} ${d.files.join(' ')} ${d.tags.join(' ')} ${d.issueKey ?? ''}`
          .toLowerCase()
          .includes(q),
      )
      .slice(0, 20),
  };
}

const VIEW_ICONS: Record<ViewId, React.ReactNode> = {
  graph: <Network className="size-4 text-[var(--primary)]" />,
  dashboard: <LayoutDashboard className="size-4 text-[var(--primary)]" />,
  query: <Search className="size-4 text-[var(--primary)]" />,
  stats: <BarChart2 className="size-4 text-[var(--primary)]" />,
  ingest: <FileInput className="size-4 text-[var(--primary)]" />,
  mcp: <PlugZap className="size-4 text-[var(--primary)]" />,
  roster: <Users className="size-4 text-[var(--primary)]" />,
};

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  decisions: KnoxDecision[];
  currentOnly: boolean;
  onSelectView: (view: ViewId) => void;
  onToggleCurrentOnly: () => void;
  onRefresh: () => void;
  onSelectDecision: (decisionId: string) => void;
  onOpenSettings?: () => void;
  onOpenTour?: () => void;
}

type FlatPaletteItem =
  | { kind: 'view'; view: ViewItemDef }
  | { kind: 'command'; command: PaletteCommandDef }
  | { kind: 'decision'; decision: KnoxDecision };

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onOpenChange,
  decisions,
  currentOnly,
  onSelectView,
  onToggleCurrentOnly,
  onRefresh,
  onSelectDecision,
  onOpenSettings,
  onOpenTour,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isPaletteShortcut(e)) {
        e.preventDefault();
        onOpenChange(!open);
      } else if (e.key === 'Escape' && open) {
        e.preventDefault();
        onOpenChange(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      inputRef.current?.focus();
    }
  }, [open]);

  const filtered = useMemo(
    () => filterPaletteEntries(query, decisions, currentOnly),
    [query, decisions, currentOnly],
  );

  const flatItems = useMemo<FlatPaletteItem[]>(() => {
    const items: FlatPaletteItem[] = [];
    for (const view of filtered.views) items.push({ kind: 'view', view });
    for (const command of filtered.commands) items.push({ kind: 'command', command });
    for (const decision of filtered.decisions) items.push({ kind: 'decision', decision });
    return items;
  }, [filtered]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const executeItem = (item: FlatPaletteItem) => {
    if (item.kind === 'view') {
      onSelectView(item.view.id);
    } else if (item.kind === 'command') {
      if (item.command.id === 'toggle-current-only') {
        onToggleCurrentOnly();
      } else if (item.command.id === 'open-settings') {
        onOpenSettings?.();
        onOpenChange(false);
      } else if (item.command.id === 'open-tour') {
        onOpenTour?.();
        onOpenChange(false);
      } else {
        onRefresh();
        onOpenChange(false);
      }
    } else {
      onSelectDecision(item.decision.id);
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (flatItems.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % flatItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = flatItems[activeIndex];
      if (target) executeItem(target);
    }
  };

  let runningIndex = 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false);
      }}
      className="fixed inset-0 z-50 flex items-start justify-center bg-[var(--overlay)] p-4 pt-16 sm:pt-20"
    >
      <div className="flex w-full max-w-xl flex-col overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--popover)] shadow-md">
        <div className="flex items-center border-b border-[var(--border)] bg-[var(--card)] px-3">
          <Search className="mr-2.5 size-4 shrink-0 text-[var(--primary)]" aria-hidden />
          <input
            ref={inputRef}
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="Search views, commands, or jump to a decision…"
            aria-label="Command palette search"
            className="w-full bg-transparent py-3 font-mono text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none"
          />
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="cursor-pointer rounded-sm p-1 text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            title="Close (Esc)"
            aria-label="Close command palette"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="max-h-96 space-y-2 overflow-y-auto p-2 text-xs">
          {flatItems.length === 0 && (
            <div className="px-4 py-10 text-center">
              <p className="text-xs font-medium text-[var(--foreground)]">No results</p>
              <p className="mt-1 text-xs text-[var(--muted-foreground)]">
                Nothing matched &ldquo;{query}&rdquo;. Try a view name, command, or decision summary.
              </p>
            </div>
          )}

          {filtered.views.length > 0 && (
            <div>
              <div className="text-overline px-2 py-1">Views</div>
              {filtered.views.map((view) => {
                const idx = runningIndex++;
                const isSelected = idx === activeIndex;
                return (
                  <button
                    key={view.id}
                    type="button"
                    onClick={() => executeItem({ kind: 'view', view })}
                    onMouseEnter={() => setActiveIndex(idx)}
                    data-selected={isSelected ? 'true' : 'false'}
                    className={`my-0.5 flex w-full cursor-pointer items-center justify-between rounded-md px-3 py-2 text-left transition-colors ${
                      isSelected
                        ? 'bg-[var(--primary-muted)] text-[var(--foreground)]'
                        : 'text-[var(--foreground)] hover:bg-[var(--muted)]/60'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5 truncate">
                      {VIEW_ICONS[view.id]}
                      <span className="font-medium">{view.fullLabel}</span>
                      <span className="hidden truncate text-[var(--muted-foreground)] sm:inline">
                        — {view.description}
                      </span>
                    </div>
                    <kbd className="ml-2 shrink-0 rounded-sm border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--muted-foreground)]">
                      {view.shortcut}
                    </kbd>
                  </button>
                );
              })}
            </div>
          )}

          {filtered.commands.length > 0 && (
            <div>
              <div className="text-overline px-2 py-1">Commands</div>
              {filtered.commands.map((command) => {
                const idx = runningIndex++;
                const isSelected = idx === activeIndex;
                return (
                  <button
                    key={command.id}
                    type="button"
                    onClick={() => executeItem({ kind: 'command', command })}
                    onMouseEnter={() => setActiveIndex(idx)}
                    data-selected={isSelected ? 'true' : 'false'}
                    className={`my-0.5 flex w-full cursor-pointer items-center justify-between rounded-md px-3 py-2 text-left transition-colors ${
                      isSelected
                        ? 'bg-[var(--primary-muted)] text-[var(--foreground)]'
                        : 'text-[var(--foreground)] hover:bg-[var(--muted)]/60'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5 truncate">
                      {command.id === 'toggle-current-only' && (
                        <Filter className="size-4 text-[var(--primary)]" />
                      )}
                      {command.id === 'refresh-graph' && (
                        <RefreshCw className="size-4 text-[var(--primary)]" />
                      )}
                      {command.id === 'open-settings' && (
                        <Settings className="size-4 text-[var(--primary)]" />
                      )}
                      {command.id === 'open-tour' && (
                        <Compass className="size-4 text-[var(--primary)]" />
                      )}
                      <span className="font-medium">{command.label}</span>
                      {command.id === 'toggle-current-only' && (
                        <span className="rounded-full border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 font-mono text-[10px] text-[var(--muted-foreground)]">
                          {currentOnly ? 'Current Only: ON' : 'Current Only: OFF'}
                        </span>
                      )}
                    </div>
                    <kbd className="ml-2 shrink-0 rounded-sm border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--muted-foreground)]">
                      {command.shortcut}
                    </kbd>
                  </button>
                );
              })}
            </div>
          )}

          {filtered.decisions.length > 0 && (
            <div>
              <div className="text-overline px-2 py-1">
                Jump to Decision ({filtered.decisions.length})
              </div>
              {filtered.decisions.map((decision) => {
                const idx = runningIndex++;
                const isSelected = idx === activeIndex;
                return (
                  <button
                    key={decision.id}
                    type="button"
                    onClick={() => executeItem({ kind: 'decision', decision })}
                    onMouseEnter={() => setActiveIndex(idx)}
                    data-selected={isSelected ? 'true' : 'false'}
                    className={`my-0.5 flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-3 py-2 text-left transition-colors ${
                      isSelected
                        ? 'bg-[var(--primary-muted)] text-[var(--foreground)]'
                        : 'text-[var(--foreground)] hover:bg-[var(--muted)]/60'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2 truncate">
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${KIND_BADGE_STYLES[decision.kind]}`}
                      >
                        {decision.kind}
                      </span>
                      <span className="truncate font-medium">{decision.summary}</span>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-[var(--muted-foreground)]">
                      {decision.actor}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
