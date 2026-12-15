import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  Filter,
  HelpCircle,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type { KnoxCapabilities } from '../../../../src/domain/authPolicy';
import type {
  AskResult,
  DecisionFilter,
  DecisionKind,
  KnoxDecision,
  StatusReport,
} from '../../../../src/domain/types';
import type { KnoxUiPort } from '../../services/port';
import { KIND_BADGE_STYLES } from '../../lib/kindStyles';
import { useOptionalKnoxWorkspace } from '../../context/KnoxWorkspace';
import type { ViewId } from '../layout/shellState';

export type QueryMode = 'explorer' | 'ask';
export type QueryFacet = 'all' | 'doubts' | 'major' | 'guardrails' | 'notes';
export type ResolvedFilter = 'all' | 'open' | 'resolved';

export interface QueryControlsState {
  searchText: string;
  filePath: string;
  actor: string;
  kind: DecisionKind | '';
  since: string;
  currentOnly: boolean;
  resolvedFilter: ResolvedFilter;
  limit: number;
}

export type GroundedSegment =
  | { type: 'text'; value: string }
  | { type: 'citation'; raw: string; decisionId: string };

export interface QueryViewProps {
  port?: KnoxUiPort;
  projectKey?: string;
  decisions?: KnoxDecision[];
  status?: StatusReport | null;
  selectedDecisionId?: string | null;
  initialMode?: QueryMode;
  initialAnswer?: AskResult | null;
  capabilities?: KnoxCapabilities;
  onSelectDecision: (decisionId: string) => void;
  onNavigate?: (view: ViewId) => void;
  onDecisionRecorded?: (decision: KnoxDecision) => void;
}

const SUGGESTION_CHIPS = [
  'Why did we choose Forge SQL for storage?',
  'What are the open doubts in this project?',
  'Which guardrails protect Jira ticket mutations?',
  'Summarize recent architectural decisions and modified files',
] as const;

const SELECT_CLASS =
  'h-8 rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none';

export function buildQueryFilter(
  projectKey: string,
  controls: QueryControlsState,
): DecisionFilter {
  const filter: DecisionFilter = {
    projectKey,
    currentOnly: controls.currentOnly,
    limit: controls.limit,
  };
  const text = controls.searchText.trim();
  const file = controls.filePath.trim();
  if (text) filter.text = text;
  if (file) filter.file = file;
  if (controls.actor) filter.actor = controls.actor;
  if (controls.kind) filter.kind = controls.kind;
  if (controls.since) filter.since = controls.since;
  if (controls.resolvedFilter === 'open') filter.isResolved = false;
  if (controls.resolvedFilter === 'resolved') filter.isResolved = true;
  return filter;
}

export function filterByQueryFacet(
  decisions: KnoxDecision[],
  facet: QueryFacet,
): KnoxDecision[] {
  if (facet === 'all') return decisions;
  return decisions.filter((d) => {
    if (facet === 'doubts') return d.kind === 'doubt' && !d.isResolved;
    if (facet === 'major') return d.kind === 'decide' && (d.significance ?? 'major') === 'major';
    if (facet === 'guardrails') return d.kind === 'guardrail';
    if (facet === 'notes') return d.kind === 'note';
    return true;
  });
}

export function parseGroundedAnswer(text: string): GroundedSegment[] {
  const parts = text.split(/(\[(?:ref|act):[a-zA-Z0-9_-]+\])/g);
  const segments: GroundedSegment[] = [];
  for (const part of parts) {
    if (!part) continue;
    const match = part.match(/^\[(?:ref|act):([a-zA-Z0-9_-]+)\]$/);
    if (match) {
      segments.push({ type: 'citation', raw: part, decisionId: match[1]! });
    } else {
      segments.push({ type: 'text', value: part });
    }
  }
  return segments;
}

export const QueryView: React.FC<QueryViewProps> = ({
  port: portProp,
  projectKey: projectKeyProp,
  decisions: controlledDecisionsProp,
  status: statusProp,
  selectedDecisionId,
  initialMode = 'explorer',
  initialAnswer = null,
  capabilities: capabilitiesProp,
  onSelectDecision,
  onNavigate,
  onDecisionRecorded: onDecisionRecordedProp,
}) => {
  const workspace = useOptionalKnoxWorkspace();
  const port = portProp ?? workspace?.port;
  if (!port) {
    throw new Error('QueryView requires a KnoxWorkspaceProvider or port prop');
  }
  const projectKey = projectKeyProp ?? workspace?.projectKey ?? '';
  const controlledDecisions = controlledDecisionsProp ?? (workspace ? workspace.decisions : undefined);
  const status = statusProp !== undefined ? statusProp : workspace?.status;
  const capabilities = capabilitiesProp ?? workspace?.effectiveCapabilities;
  const onDecisionRecorded =
    onDecisionRecordedProp ?? (workspace ? () => void workspace.refresh() : undefined);
  const canMutate = capabilities?.canMutateDecisions ?? true;
  const [mode, setMode] = useState<QueryMode>(initialMode);
  const [baseDecisions, setBaseDecisions] = useState<KnoxDecision[]>(
    controlledDecisions ?? [],
  );

  // Explorer state
  const [searchText, setSearchText] = useState('');
  const [filePath, setFilePath] = useState('');
  const [actorFilter, setActorFilter] = useState('');
  const [kindFilter, setKindFilter] = useState<DecisionKind | ''>('');
  const [sinceFilter, setSinceFilter] = useState('');
  const [currentOnly, setCurrentOnly] = useState(true);
  const [resolvedFilter, setResolvedFilter] = useState<ResolvedFilter>('all');
  const [limit, setLimit] = useState(50);
  const [results, setResults] = useState<KnoxDecision[]>(controlledDecisions ?? []);
  const [totalCount, setTotalCount] = useState<number>(controlledDecisions?.length ?? 0);
  const [isSearching, setIsSearching] = useState(false);
  const [hasQueried, setHasQueried] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [activeFacet, setActiveFacet] = useState<QueryFacet>('all');
  const [selectedIndex, setSelectedIndex] = useState(-1);

  // Ask Knox state
  const [askQuestion, setAskQuestion] = useState('');
  const [isAsking, setIsAsking] = useState(false);
  const [currentAnswer, setCurrentAnswer] = useState<AskResult | null>(initialAnswer);
  const [askHistory, setAskHistory] = useState<Array<{ question: string; result: AskResult }>>([]);
  const [askError, setAskError] = useState<string | null>(null);
  const [isSavingNote, setIsSavingNote] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const askInputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (controlledDecisions !== undefined) {
      setBaseDecisions(controlledDecisions);
      if (!hasQueried) {
        setResults(controlledDecisions);
        setTotalCount(controlledDecisions.length);
      }
    }
  }, [controlledDecisions, hasQueried]);

  useEffect(() => {
    if (controlledDecisions !== undefined || !projectKey) return;
    let active = true;
    void port.loadProjectGraph(projectKey).then((payload) => {
      if (!active) return;
      setBaseDecisions(payload.decisions);
      if (!hasQueried) {
        setResults(payload.decisions);
        setTotalCount(payload.decisions.length);
      }
    }).catch(() => {});
    return () => {
      active = false;
    };
  }, [port, projectKey, controlledDecisions, hasQueried]);

  const knownActors = useMemo(() => {
    const set = new Set<string>(Object.keys(status?.byActor ?? {}));
    for (const d of baseDecisions) set.add(d.actor);
    return Array.from(set).sort();
  }, [status?.byActor, baseDecisions]);

  const displayedResults = useMemo(
    () => filterByQueryFacet(results, activeFacet),
    [results, activeFacet],
  );

  const facetCounts = useMemo(
    () => ({
      doubts: results.filter((d) => d.kind === 'doubt' && !d.isResolved).length,
      major: results.filter((d) => d.kind === 'decide' && (d.significance ?? 'major') === 'major')
        .length,
      guardrails: results.filter((d) => d.kind === 'guardrail').length,
      notes: results.filter((d) => d.kind === 'note').length,
    }),
    [results],
  );

  const activeFilterCount = [
    searchText,
    filePath,
    actorFilter,
    kindFilter,
    sinceFilter,
    resolvedFilter !== 'all' ? resolvedFilter : '',
    !currentOnly ? 'all' : '',
  ].filter(Boolean).length;

  const runSearch = useCallback(
    async (e?: React.FormEvent) => {
      if (e) e.preventDefault();
      if (!projectKey) return;
      setIsSearching(true);
      setSearchError(null);
      try {
        const filter = buildQueryFilter(projectKey, {
          searchText,
          filePath,
          actor: actorFilter,
          kind: kindFilter,
          since: sinceFilter,
          currentOnly,
          resolvedFilter,
          limit,
        });
        const res = await port.queryActions(filter);
        setResults(res.items);
        setTotalCount(res.totalCount);
        setSelectedIndex(-1);
        setHasQueried(true);
      } catch (err) {
        setSearchError(err instanceof Error ? err.message : 'Query failed');
      } finally {
        setIsSearching(false);
      }
    },
    [
      port,
      projectKey,
      searchText,
      filePath,
      actorFilter,
      kindFilter,
      sinceFilter,
      currentOnly,
      resolvedFilter,
      limit,
    ],
  );

  const handleResetFilters = useCallback(() => {
    setSearchText('');
    setFilePath('');
    setActorFilter('');
    setKindFilter('');
    setSinceFilter('');
    setCurrentOnly(true);
    setResolvedFilter('all');
    setLimit(50);
    setActiveFacet('all');
    setResults(baseDecisions);
    setTotalCount(baseDecisions.length);
    setSelectedIndex(-1);
    setHasQueried(false);
    setSearchError(null);
    searchInputRef.current?.focus();
  }, [baseDecisions]);

  const handleContainerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (mode !== 'explorer' || displayedResults.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => Math.min(prev + 1, displayedResults.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter' && selectedIndex >= 0) {
      const target = displayedResults[selectedIndex];
      if (target) {
        e.preventDefault();
        onSelectDecision(target.id);
      }
    } else if (e.key === 'Escape') {
      handleResetFilters();
    }
  };

  const submitAsk = useCallback(
    async (question: string) => {
      const q = question.trim();
      if (!q || !projectKey) return;
      setIsAsking(true);
      setAskError(null);
      setSavedNotice(null);
      try {
        const res = await port.askProjectMemory(projectKey, q);
        setCurrentAnswer(res);
        setAskHistory((prev) => [{ question: q, result: res }, ...prev]);
      } catch (err) {
        setAskError(err instanceof Error ? err.message : 'Ask Knox failed');
      } finally {
        setIsAsking(false);
      }
    },
    [port, projectKey],
  );

  const handleAskSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    void submitAsk(askQuestion);
  };

  const handleSaveAsNote = async () => {
    if (!currentAnswer || !projectKey || !canMutate) return;
    setIsSavingNote(true);
    setSavedNotice(null);
    try {
      const created = await port.recordDecision({
        projectKey,
        actor: 'knox-ask',
        kind: 'note',
        summary: askQuestion.trim()
          ? `Q&A: ${askQuestion.trim().slice(0, 100)}`
          : 'Ask Knox Synthesis',
        rationale: currentAnswer.answer,
        tags: ['ask-knox'],
        significance: 'minor',
      });
      setSavedNotice('Saved synthesis as a note in project memory.');
      onDecisionRecorded?.(created);
    } catch (err) {
      setAskError(err instanceof Error ? err.message : 'Failed to save synthesis');
    } finally {
      setIsSavingNote(false);
    }
  };

  const emptyIsNoData = !hasQueried && baseDecisions.length === 0;

  return (
    <div
      onKeyDown={handleContainerKeyDown}
      className="flex h-full w-full flex-col overflow-hidden"
      role="search"
      aria-label="Knowledge graph search"
    >
      {/* Top Header + Mode Switcher */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-b border-[var(--border)] bg-[var(--card)]/50 px-4 py-3">
        <div className="flex items-start gap-2.5">
          {mode === 'ask' ? (
            <Sparkles className="mt-0.5 size-4 text-[var(--primary)]" aria-hidden />
          ) : (
            <Search className="mt-0.5 size-4 text-[var(--primary)]" aria-hidden />
          )}
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold text-[var(--foreground)]">
                {mode === 'ask' ? 'Ask Knox · Project Memory' : 'Actions Explorer'}
              </h1>
              {mode === 'ask' ? (
                <span className="rounded-full border border-[#4a8ad6]/30 bg-[rgba(74,138,214,0.12)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--primary)]">
                  Grounded Reasoning
                </span>
              ) : (
                <span className="rounded-full border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 font-mono text-[10px] tabular-nums text-[var(--muted-foreground)]">
                  {totalCount} result{totalCount === 1 ? '' : 's'}
                </span>
              )}
            </div>
            <p className="text-[11px] text-[var(--muted-foreground)]">
              {mode === 'ask'
                ? 'Ask natural-language questions grounded in decisions, doubts, and guardrails with clickable citations.'
                : 'Filter recorded decisions, doubts, guardrails, and notes by text, file, actor, kind, or resolution state.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] p-1">
          <button
            type="button"
            onClick={() => setMode('explorer')}
            className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              mode === 'explorer'
                ? 'bg-[var(--card)] font-semibold text-[var(--foreground)]'
                : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
            }`}
          >
            <FileText className="size-3.5" aria-hidden />
            Actions Explorer
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('ask');
              setTimeout(() => askInputRef.current?.focus(), 40);
            }}
            className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              mode === 'ask'
                ? 'bg-[var(--primary)] font-semibold text-[var(--primary-foreground)]'
                : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
            }`}
          >
            <Sparkles className="size-3.5" aria-hidden />
            Ask Knox
          </button>
        </div>
      </div>

      {mode === 'ask' ? (
        <div className="flex-1 space-y-6 overflow-y-auto p-4 sm:p-6">
          <div className="mx-auto max-w-3xl space-y-3">
            <form
              onSubmit={handleAskSubmit}
              className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card)] transition-colors focus-within:border-[var(--primary)]"
            >
              <div className="flex items-start gap-3 p-3 sm:p-4">
                <Sparkles className="mt-1 size-5 shrink-0 text-[var(--primary)]" aria-hidden />
                <textarea
                  ref={askInputRef}
                  rows={2}
                  value={askQuestion}
                  onChange={(e) => setAskQuestion(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleAskSubmit();
                    }
                  }}
                  placeholder="Ask why an architectural decision was made, which guardrails apply, or what doubts remain..."
                  aria-label="Ask Knox a question"
                  className="w-full resize-none bg-transparent text-xs leading-relaxed text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none sm:text-sm"
                />
              </div>
              <div className="flex items-center justify-between border-t border-[var(--rule)] bg-[var(--background)]/40 px-3 py-2 text-[11px] sm:px-4">
                <span className="hidden text-[var(--muted-foreground)] sm:inline">
                  Press <kbd className="rounded border border-[var(--border)] bg-[var(--card)] px-1 font-mono">Enter</kbd> to ask
                </span>
                <div className="ml-auto flex items-center gap-2">
                  {askQuestion && (
                    <button
                      type="button"
                      onClick={() => setAskQuestion('')}
                      className="cursor-pointer rounded px-2 py-1 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                    >
                      Clear
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={isAsking || !askQuestion.trim()}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-1 text-xs font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:opacity-50"
                  >
                    <Sparkles className="size-3" aria-hidden />
                    {isAsking ? 'Grounding…' : 'Ask Knox'}
                  </button>
                </div>
              </div>
            </form>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 font-mono text-[11px] uppercase text-[var(--muted-foreground)]">
                Suggestions:
              </span>
              {SUGGESTION_CHIPS.map((sug) => (
                <button
                  key={sug}
                  type="button"
                  onClick={() => {
                    setAskQuestion(sug);
                    void submitAsk(sug);
                  }}
                  className="cursor-pointer rounded-full border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-left text-[11px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--raised)] hover:text-[var(--foreground)]"
                >
                  {sug}
                </button>
              ))}
            </div>
          </div>

          {askError && (
            <div
              role="alert"
              className="mx-auto max-w-3xl rounded-lg border border-[#e5566f]/40 bg-[rgba(229,86,111,0.12)] p-3 font-mono text-xs text-[var(--danger)]"
            >
              {askError}
            </div>
          )}

          {savedNotice && (
            <div
              role="status"
              className="mx-auto max-w-3xl rounded-lg border border-[#44a282]/40 bg-[rgba(68,162,130,0.12)] p-3 text-xs text-[var(--success)]"
            >
              {savedNotice}
            </div>
          )}

          {currentAnswer && (
            <div aria-live="polite" className="mx-auto max-w-3xl space-y-4">
              <div className="space-y-4 rounded-xl border border-[var(--border)] bg-[var(--card)] p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--rule)] pb-3">
                  <div className="flex items-center gap-2">
                    <Sparkles className="size-4 text-[var(--primary)]" aria-hidden />
                    <span className="font-mono text-xs font-semibold text-[var(--foreground)]">
                      Grounded Synthesis
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSaveAsNote()}
                    disabled={isSavingNote || !canMutate}
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#4a8ad6]/30 px-2.5 py-1 text-[11px] font-medium text-[var(--primary)] hover:bg-[rgba(74,138,214,0.12)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <CheckCircle2 className="size-3" aria-hidden />
                    {isSavingNote ? 'Saving…' : 'Record as Note'}
                  </button>
                </div>

                <div className="whitespace-pre-wrap text-xs leading-relaxed text-[var(--foreground)]">
                  {parseGroundedAnswer(currentAnswer.answer).map((seg, i) =>
                    seg.type === 'citation' ? (
                      <button
                        key={i}
                        type="button"
                        onClick={() => onSelectDecision(seg.decisionId)}
                        className="mx-0.5 inline-flex cursor-pointer items-center rounded border border-[#4a8ad6]/40 bg-[rgba(74,138,214,0.14)] px-1 py-0.5 font-mono text-[11px] font-semibold text-[var(--primary)] hover:bg-[rgba(74,138,214,0.24)]"
                      >
                        {seg.raw}
                      </button>
                    ) : (
                      <React.Fragment key={i}>{seg.value}</React.Fragment>
                    ),
                  )}
                </div>

                {currentAnswer.citations.length > 0 && (
                  <div className="space-y-2 border-t border-[var(--rule)] pt-3">
                    <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase text-[var(--muted-foreground)]">
                      <FileText className="size-3 text-[var(--primary)]" aria-hidden />
                      <span>Cited Project Memory ({currentAnswer.citations.length})</span>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {currentAnswer.citations.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => onSelectDecision(c.id)}
                          className="cursor-pointer space-y-1 rounded-lg border border-[var(--border)] bg-[var(--background)]/60 p-2.5 text-left transition-colors hover:border-[var(--primary)]/50 hover:bg-[var(--raised)]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${KIND_BADGE_STYLES[c.kind]}`}
                            >
                              {c.kind}
                            </span>
                            <span className="truncate font-mono text-[10px] text-[var(--muted-foreground)]">
                              {c.files[0] ?? c.actor}
                            </span>
                          </div>
                          <p className="line-clamp-2 text-xs text-[var(--foreground)]">
                            {c.summary}
                          </p>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {askHistory.length > 1 && (
                <div className="space-y-2 pt-2">
                  <span className="font-mono text-[11px] font-semibold uppercase text-[var(--muted-foreground)]">
                    Previous Inquiries ({askHistory.length - 1})
                  </span>
                  <div className="space-y-2">
                    {askHistory.slice(1).map((h, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => setCurrentAnswer(h.result)}
                        className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--card)]/60 p-3 text-left text-xs transition-colors hover:bg-[var(--raised)]"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-[var(--foreground)]">
                            {h.question}
                          </p>
                          <p className="mt-0.5 truncate text-[11px] text-[var(--muted-foreground)]">
                            {h.result.answer.slice(0, 100)}
                          </p>
                        </div>
                        <span className="shrink-0 rounded border border-[var(--border)] px-2 py-0.5 font-mono text-[10px] text-[var(--muted-foreground)]">
                          {h.result.citations.length} citations
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Filter Controls */}
          <form
            onSubmit={(e) => void runSearch(e)}
            className="shrink-0 space-y-2.5 border-b border-[var(--border)] bg-[var(--card)]/30 px-4 py-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[12rem] flex-1">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--muted-foreground)]"
                  aria-hidden
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Search decisions, rationale, tags…"
                  aria-label="Full-text search"
                  className="h-8 w-full rounded-md border border-[var(--border)] bg-[var(--background)] pr-7 pl-8 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none"
                />
                {searchText && (
                  <button
                    type="button"
                    onClick={() => setSearchText('')}
                    aria-label="Clear search text"
                    className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>

              <button
                type="submit"
                disabled={isSearching}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:opacity-50"
              >
                <Filter className="size-3.5" aria-hidden />
                {isSearching ? 'Searching…' : 'Search'}
              </button>

              <button
                type="button"
                onClick={handleResetFilters}
                title="Reset all filters"
                aria-label="Reset all filters"
                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs text-[var(--muted-foreground)] hover:bg-[var(--raised)] hover:text-[var(--foreground)]"
              >
                <RotateCcw className="size-3.5" aria-hidden />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={filePath}
                onChange={(e) => setFilePath(e.target.value)}
                placeholder="File path…"
                aria-label="Filter by file path"
                className="h-8 w-40 rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none"
              />

              <select
                value={actorFilter}
                onChange={(e) => setActorFilter(e.target.value)}
                className={SELECT_CLASS}
                aria-label="Filter by agent"
              >
                <option value="">All Agents</option>
                {knownActors.map((act) => (
                  <option key={act} value={act}>
                    {act}
                  </option>
                ))}
              </select>

              <select
                value={kindFilter}
                onChange={(e) => setKindFilter(e.target.value as DecisionKind | '')}
                className={SELECT_CLASS}
                aria-label="Filter by kind"
              >
                <option value="">All Kinds</option>
                <option value="decide">decide</option>
                <option value="guardrail">guardrail</option>
                <option value="doubt">doubt</option>
                <option value="note">note</option>
              </select>

              <select
                value={resolvedFilter}
                onChange={(e) => setResolvedFilter(e.target.value as ResolvedFilter)}
                className={SELECT_CLASS}
                aria-label="Filter by resolution state"
              >
                <option value="all">All States</option>
                <option value="open">Unresolved</option>
                <option value="resolved">Resolved</option>
              </select>

              <select
                value={sinceFilter}
                onChange={(e) => setSinceFilter(e.target.value)}
                className={SELECT_CLASS}
                aria-label="Filter by time range"
              >
                <option value="">All Time</option>
                <option value={new Date(Date.now() - 3600 * 1000).toISOString()}>
                  Past 1 Hour
                </option>
                <option value={new Date(Date.now() - 24 * 3600 * 1000).toISOString()}>
                  Past 24 Hours
                </option>
                <option value={new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString()}>
                  Past 7 Days
                </option>
                <option value={new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString()}>
                  Past 30 Days
                </option>
              </select>

              <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
                <input
                  type="checkbox"
                  checked={currentOnly}
                  onChange={(e) => setCurrentOnly(e.target.checked)}
                  className="cursor-pointer rounded border-[var(--border)] accent-[var(--primary)]"
                />
                <span>Current only</span>
              </label>

              <select
                value={limit}
                onChange={(e) => setLimit(Number(e.target.value))}
                className={SELECT_CLASS}
                aria-label="Result limit"
              >
                <option value={20}>20 rows</option>
                <option value={50}>50 rows</option>
                <option value={100}>100 rows</option>
                <option value={200}>200 rows</option>
              </select>
            </div>

            <div className="flex items-center justify-between text-[11px] text-[var(--muted-foreground)]">
              <div className="flex items-center gap-2">
                <span>
                  Showing{' '}
                  <span className="font-semibold text-[var(--foreground)]">
                    {displayedResults.length}
                  </span>{' '}
                  {displayedResults.length === 1 ? 'decision' : 'decisions'}
                </span>
                {activeFilterCount > 0 && (
                  <span className="rounded border border-[#4a8ad6]/30 bg-[rgba(74,138,214,0.12)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--primary)]">
                    {activeFilterCount} filter{activeFilterCount === 1 ? '' : 's'}
                  </span>
                )}
              </div>
              <span className="hidden sm:inline">↑↓ navigate · Enter inspect · Esc reset</span>
            </div>
          </form>

          {searchError && (
            <div
              role="alert"
              className="mx-4 mt-3 flex items-center gap-2 rounded-md border border-[#e5566f]/40 bg-[rgba(229,86,111,0.12)] px-3 py-2 text-xs text-[var(--danger)]"
            >
              <AlertCircle className="size-3.5 shrink-0" aria-hidden />
              <span className="flex-1">{searchError}</span>
            </div>
          )}

          {/* Cognitive Memory Facet Chips */}
          <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-[var(--border)] bg-[var(--card)]/40 px-4 py-2 text-xs">
            <span className="mr-1 font-medium text-[var(--muted-foreground)]">Focus:</span>
            {(
              [
                { id: 'all', label: `All (${results.length})` },
                {
                  id: 'doubts',
                  label: `Open Doubts (${facetCounts.doubts})`,
                  icon: <HelpCircle className="size-3" aria-hidden />,
                },
                { id: 'major', label: `Major Decisions (${facetCounts.major})` },
                {
                  id: 'guardrails',
                  label: `Guardrails (${facetCounts.guardrails})`,
                  icon: <ShieldCheck className="size-3" aria-hidden />,
                },
                { id: 'notes', label: `Notes (${facetCounts.notes})` },
              ] as Array<{ id: QueryFacet; label: string; icon?: React.ReactNode }>
            ).map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => {
                  setActiveFacet(chip.id);
                  setSelectedIndex(-1);
                }}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                  activeFacet === chip.id
                    ? 'border-[var(--primary)] bg-[rgba(74,138,214,0.16)] text-[var(--primary)]'
                    : 'border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                }`}
              >
                {chip.icon}
                {chip.label}
              </button>
            ))}
          </div>

          {/* Results List */}
          <div className="flex-1 overflow-y-auto">
            {displayedResults.length === 0 ? (
              <div className="flex flex-col items-center justify-center p-8 text-center">
                <Search className="size-6 text-[var(--muted-foreground)]" aria-hidden />
                <p className="mt-2 text-sm font-medium text-[var(--foreground)]">
                  {emptyIsNoData
                    ? 'No decisions in the knowledge graph'
                    : 'No matching decisions'}
                </p>
                <p className="mt-1 text-xs text-[var(--muted-foreground)]">
                  {emptyIsNoData
                    ? 'Ingest a transcript or connect an agent via Rovo MCP, then search here.'
                    : 'Try clearing filters or switching the Focus facet.'}
                </p>
                <div className="mt-3 flex gap-2">
                  {emptyIsNoData && onNavigate ? (
                    <button
                      type="button"
                      onClick={() => onNavigate('ingest')}
                      className="cursor-pointer rounded-md bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]"
                    >
                      Ingest Transcript
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleResetFilters}
                      className="cursor-pointer rounded-md border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--raised)]"
                    >
                      Clear all filters
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="divide-y divide-[var(--rule)]" role="listbox" aria-label="Query results">
                {displayedResults.map((decision, idx) => {
                  const isSelected =
                    selectedDecisionId === decision.id || selectedIndex === idx;
                  return (
                    <button
                      key={decision.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        setSelectedIndex(idx);
                        onSelectDecision(decision.id);
                      }}
                      className={`flex w-full cursor-pointer items-start gap-3 border-l-2 p-3.5 text-left transition-colors focus-visible:outline-none ${
                        isSelected
                          ? 'border-[var(--primary)] bg-[rgba(74,138,214,0.12)]'
                          : 'border-transparent hover:bg-[var(--raised)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${KIND_BADGE_STYLES[decision.kind]}`}
                          >
                            {decision.kind}
                          </span>
                          <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                            {decision.actor}
                          </span>
                          {decision.issueKey && (
                            <span className="rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--primary)]">
                              {decision.issueKey}
                            </span>
                          )}
                          <span
                            className={`flex items-center gap-1 font-mono text-[10px] ${
                              decision.isCurrent
                                ? 'text-[var(--success)]'
                                : 'text-[var(--warning)]'
                            }`}
                          >
                            {decision.isCurrent ? (
                              <>
                                <CheckCircle2 className="size-3" aria-hidden />
                                CURRENT
                              </>
                            ) : (
                              <>
                                <AlertCircle className="size-3" aria-hidden />
                                SUPERSEDED
                              </>
                            )}
                          </span>
                          <span className="ml-auto font-mono text-[11px] text-[var(--muted-foreground)]">
                            {new Date(decision.createdAt).toLocaleDateString()}
                          </span>
                        </div>

                        <p className="text-xs font-medium leading-normal text-[var(--foreground)]">
                          {decision.summary}
                        </p>

                        {decision.files.length > 0 && (
                          <div className="flex items-center gap-1.5 font-mono text-[11px] text-[var(--muted-foreground)]">
                            <FileText className="size-3 shrink-0" aria-hidden />
                            <span className="truncate text-[var(--foreground)]/80">
                              {decision.files[0]}
                            </span>
                            {decision.files.length > 1 && (
                              <span className="shrink-0 rounded-sm bg-[var(--card)] px-1 py-0.5 text-[10px]">
                                +{decision.files.length - 1} more
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
