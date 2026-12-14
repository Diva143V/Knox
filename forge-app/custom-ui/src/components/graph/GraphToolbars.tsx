import React, { useState } from 'react';
import {
  Eye,
  FileCode2,
  Filter,
  LayoutDashboard,
  Map as MapIcon,
  Maximize2,
  Orbit,
  Plus,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import type { DecisionKind, KnoxDecision } from '../../../../src/domain/types';
import type { GraphDisplayMode } from '../../lib/graphLayout';
import { DECISION_KIND_OPTIONS, type SearchMatch } from './graphViewModel';

export interface GraphToolbarsProps {
  viewMode: GraphDisplayMode;
  onChangeViewMode: (mode: GraphDisplayMode) => void;
  kindFilter: DecisionKind | 'all';
  onKindFilterChange: (kind: DecisionKind | 'all') => void;
  actorFilter: string;
  onActorFilterChange: (actor: string) => void;
  availableActors: string[];
  currentOnly: boolean;
  onToggleCurrentOnly?: () => void;
  showFileNodes: boolean;
  onToggleFileNodes: () => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  searchMatches: SearchMatch[];
  onSelectSearchMatch: (decision: KnoxDecision) => void;
  onFitView: () => void;
  showLegend: boolean;
  onToggleLegend: () => void;
  showMinimap: boolean;
  onToggleMinimap: () => void;
  onOpenQuickThought?: () => void;
  canMutate?: boolean;
  onResetFilters: () => void;
}

export const GraphToolbars: React.FC<GraphToolbarsProps> = ({
  viewMode,
  onChangeViewMode,
  kindFilter,
  onKindFilterChange,
  actorFilter,
  onActorFilterChange,
  availableActors,
  currentOnly,
  onToggleCurrentOnly,
  showFileNodes,
  onToggleFileNodes,
  searchQuery,
  onSearchChange,
  searchMatches,
  onSelectSearchMatch,
  onFitView,
  showLegend,
  onToggleLegend,
  showMinimap,
  onToggleMinimap,
  onOpenQuickThought,
  canMutate = true,
  onResetFilters,
}) => {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const activeFilterCount =
    (kindFilter !== 'all' ? 1 : 0) +
    (actorFilter !== 'all' ? 1 : 0) +
    (!showFileNodes ? 1 : 0);

  return (
    <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-wrap items-center justify-between gap-2">
      {/* Left: Mode switch, Kind pills, Filters & Search */}
      <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--card)]/95 p-1 shadow-sm backdrop-blur-xs">
        <div
          role="group"
          aria-label="Graph display mode"
          className="flex items-center rounded border border-[var(--border)] bg-[var(--background)] p-0.5"
        >
          <button
            type="button"
            onClick={() => onChangeViewMode('cards')}
            aria-pressed={viewMode === 'cards'}
            className={[
              'flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors',
              viewMode === 'cards'
                ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]',
            ].join(' ')}
          >
            <LayoutDashboard className="size-3.5" aria-hidden />
            Cards
          </button>
          <button
            type="button"
            onClick={() => onChangeViewMode('cosmos')}
            aria-pressed={viewMode === 'cosmos'}
            className={[
              'flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors',
              viewMode === 'cosmos'
                ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]',
            ].join(' ')}
          >
            <Orbit className="size-3.5" aria-hidden />
            Cosmos
          </button>
        </div>

        {/* Kind Filter Pills */}
        <div role="group" aria-label="Filter by kind" className="hidden items-center gap-0.5 md:flex">
          {DECISION_KIND_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => onKindFilterChange(opt.value)}
              aria-pressed={kindFilter === opt.value}
              className={[
                'cursor-pointer rounded px-2 py-1 font-mono text-[11px] transition-colors',
                kindFilter === opt.value
                  ? 'bg-[var(--primary-muted)] text-[var(--foreground)] ring-1 ring-[var(--primary)]/50'
                  : 'text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]',
              ].join(' ')}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* More Filters Popover Toggle */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setFiltersOpen((v) => !v)}
            aria-expanded={filtersOpen}
            className="flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-xs text-[var(--foreground)] hover:bg-[var(--muted)]"
          >
            <Filter className="size-3.5 text-[var(--muted-foreground)]" aria-hidden />
            <span>Filters</span>
            {activeFilterCount > 0 && (
              <span className="rounded-full bg-[var(--primary)] px-1.5 font-mono text-[10px] text-white">
                {activeFilterCount}
              </span>
            )}
          </button>

          {filtersOpen && (
            <div className="absolute left-0 top-9 z-30 w-64 space-y-2.5 rounded-md border border-[var(--border)] bg-[var(--popover)] p-3 text-xs shadow-md">
              <div className="flex items-center justify-between">
                <span className="text-overline">Graph Filters</span>
                <button
                  type="button"
                  onClick={onResetFilters}
                  className="flex cursor-pointer items-center gap-1 text-[11px] text-[var(--primary)] hover:underline"
                >
                  <RotateCcw className="size-3" />
                  Reset
                </button>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-[var(--muted-foreground)]">Kind</span>
                <select
                  aria-label="Filter kind"
                  value={kindFilter}
                  onChange={(e) => onKindFilterChange(e.target.value as DecisionKind | 'all')}
                  className="h-7 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono text-xs text-[var(--foreground)]"
                >
                  {DECISION_KIND_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-[var(--muted-foreground)]">Actor</span>
                <select
                  aria-label="Filter actor"
                  value={actorFilter}
                  onChange={(e) => onActorFilterChange(e.target.value)}
                  className="h-7 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono text-xs text-[var(--foreground)]"
                >
                  <option value="all">All Actors</option>
                  {availableActors.map((actor) => (
                    <option key={actor} value={actor}>
                      {actor}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex cursor-pointer items-center justify-between pt-1">
                <span className="flex items-center gap-1.5 text-[var(--foreground)]">
                  <FileCode2 className="size-3.5 text-[var(--plan)]" />
                  Show File Nodes
                </span>
                <input
                  type="checkbox"
                  checked={showFileNodes}
                  onChange={onToggleFileNodes}
                  className="accent-[var(--primary)]"
                />
              </label>

              {onToggleCurrentOnly && (
                <label className="flex cursor-pointer items-center justify-between">
                  <span className="text-[var(--foreground)]">Current Decisions Only</span>
                  <input
                    type="checkbox"
                    checked={currentOnly}
                    onChange={onToggleCurrentOnly}
                    className="accent-[var(--primary)]"
                  />
                </label>
              )}
            </div>
          )}
        </div>

        {/* Search Highlight Input */}
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--muted-foreground)]"
            aria-hidden
          />
          <input
            type="text"
            value={searchQuery}
            onFocus={() => setDropdownOpen(true)}
            onBlur={() => setTimeout(() => setDropdownOpen(false), 150)}
            onChange={(e) => {
              onSearchChange(e.target.value);
              setDropdownOpen(true);
            }}
            placeholder="Highlight node, file, symbol…"
            aria-label="Search graph nodes"
            className="h-7 w-44 rounded border border-[var(--border)] bg-[var(--background)] pl-7 pr-6 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] sm:w-56"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            >
              <X className="size-3" />
            </button>
          )}

          {dropdownOpen && searchQuery.trim() && (
            <div className="absolute left-0 top-8 z-30 max-h-60 w-72 overflow-y-auto rounded-md border border-[var(--border)] bg-[var(--popover)] p-1 shadow-md">
              {searchMatches.length === 0 ? (
                <div className="px-2.5 py-2 text-xs text-[var(--muted-foreground)]">
                  No matching decisions
                </div>
              ) : (
                searchMatches.slice(0, 8).map((m) => (
                  <button
                    key={m.decision.id}
                    type="button"
                    onMouseDown={() => {
                      onSelectSearchMatch(m.decision);
                      setDropdownOpen(false);
                    }}
                    className="flex w-full cursor-pointer flex-col gap-0.5 rounded px-2.5 py-1.5 text-left hover:bg-[var(--muted)]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-medium text-[var(--foreground)]">
                        {m.decision.summary}
                      </span>
                      <span className="shrink-0 rounded border border-[var(--border)] px-1 font-mono text-[10px] text-[var(--muted-foreground)]">
                        {m.matchField}
                      </span>
                    </div>
                    <span className="truncate font-mono text-[10px] text-[var(--muted-foreground)]">
                      {m.decision.actor} · {m.decision.kind}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right: Fit, Legend, Minimap, + Quick Thought */}
      <div className="pointer-events-auto flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--card)]/95 p-1 shadow-sm backdrop-blur-xs">
        <button
          type="button"
          onClick={onFitView}
          title="Fit graph to view"
          aria-label="Fit graph to view"
          className="cursor-pointer rounded p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
        >
          <Maximize2 className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={onToggleLegend}
          aria-pressed={showLegend}
          title="Toggle legend"
          aria-label="Toggle legend"
          className={[
            'cursor-pointer rounded p-1.5 transition-colors',
            showLegend
              ? 'bg-[var(--primary-muted)] text-[var(--foreground)]'
              : 'text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]',
          ].join(' ')}
        >
          <Eye className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={onToggleMinimap}
          aria-pressed={showMinimap}
          title="Toggle minimap"
          aria-label="Toggle minimap"
          className={[
            'cursor-pointer rounded p-1.5 transition-colors',
            showMinimap
              ? 'bg-[var(--primary-muted)] text-[var(--foreground)]'
              : 'text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]',
          ].join(' ')}
        >
          <MapIcon className="size-3.5" />
        </button>

        {onOpenQuickThought && (
          <button
            type="button"
            disabled={!canMutate}
            onClick={onOpenQuickThought}
            className="ml-0.5 flex cursor-pointer items-center gap-1 rounded bg-[var(--primary)] px-2.5 py-1 text-xs font-medium text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="size-3.5" aria-hidden />
            Thought
          </button>
        )}
      </div>
    </div>
  );
};
