import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { createKnoxBridge, type ProjectGraphPayload } from './services/bridge';
import { AppShell } from './components/layout/AppShell';
import {
  VIEW_ITEMS,
  createInitialShellState,
  shellReducer,
  type ViewId,
} from './components/layout/shellState';

const bridge = createKnoxBridge();

const VIEW_PLACEHOLDER_TICKETS: Record<ViewId, string> = {
  graph: 'T-B8',
  dashboard: 'T-B9',
  query: 'T-B9',
  stats: 'T-B9',
  ingest: 'T-B10',
  mcp: 'T-B10',
  roster: 'T-B10',
};

export function App() {
  const [state, dispatch] = useReducer(shellReducer, undefined, createInitialShellState);
  const [projectKey, setProjectKey] = useState<string>('');
  const [graph, setGraph] = useState<ProjectGraphPayload | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const loadGraph = useCallback(async () => {
    setIsLoading(true);
    try {
      const key = projectKey || (await bridge.getProjectKey());
      setProjectKey(key);
      const data = await bridge.loadProjectGraph(key);
      setGraph(data);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load project graph';
      dispatch({ type: 'SHOW_TOAST', message, variant: 'error' });
    } finally {
      setIsLoading(false);
    }
  }, [projectKey]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  useEffect(() => {
    if (!state.toast) return;
    const timer = setTimeout(() => dispatch({ type: 'CLEAR_TOAST' }), 3500);
    return () => clearTimeout(timer);
  }, [state.toast]);

  const decisions = graph?.decisions ?? [];
  const visibleDecisions = useMemo(
    () => (state.currentOnly ? decisions.filter((d) => d.isCurrent) : decisions),
    [decisions, state.currentOnly],
  );

  const selectedDecision = useMemo(
    () => decisions.find((d) => d.id === state.selectedDecisionId) ?? null,
    [decisions, state.selectedDecisionId],
  );

  const activeDef = VIEW_ITEMS.find((v) => v.id === state.activeView) ?? VIEW_ITEMS[0];

  return (
    <AppShell
      projectKey={projectKey}
      activeView={state.activeView}
      currentOnly={state.currentOnly}
      isLoading={isLoading}
      decisions={decisions}
      selectedDecision={selectedDecision}
      paletteOpen={state.paletteOpen}
      toast={state.toast}
      onSelectView={(view) => dispatch({ type: 'SWITCH_VIEW', view })}
      onToggleCurrentOnly={() => dispatch({ type: 'TOGGLE_CURRENT_ONLY' })}
      onRefresh={() => {
        void loadGraph().then(() => {
          dispatch({ type: 'SHOW_TOAST', message: 'Knowledge graph refreshed', variant: 'success' });
        });
      }}
      onSelectDecision={(decisionId) => {
        if (decisionId) {
          dispatch({ type: 'JUMP_TO_DECISION', decisionId });
        } else {
          dispatch({ type: 'SELECT_DECISION', decisionId: null });
        }
      }}
      onSetPaletteOpen={(open) => dispatch({ type: 'SET_PALETTE_OPEN', open })}
      onDismissToast={() => dispatch({ type: 'CLEAR_TOAST' })}
    >
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--card)] p-5">
          <div>
            <div className="text-overline">{VIEW_PLACEHOLDER_TICKETS[state.activeView]} View Slot</div>
            <h1 className="mt-1 text-lg font-semibold text-[var(--foreground)]">
              {activeDef.fullLabel}
            </h1>
            <p className="mt-1 text-xs text-[var(--muted-foreground)]">{activeDef.description}</p>
          </div>
          <div className="flex items-center gap-3 font-mono text-xs text-[var(--muted-foreground)]">
            <span>{visibleDecisions.length} decisions</span>
            <span>·</span>
            <span>{graph?.relations.length ?? 0} relations</span>
            <span>·</span>
            <span>{graph?.roster.length ?? 0} roster</span>
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-overline">
            {state.currentOnly ? 'Current Decisions' : 'All Decisions'} ({visibleDecisions.length})
          </div>
          {isLoading && !graph ? (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-6 text-xs text-[var(--muted-foreground)]">
              Loading project graph…
            </div>
          ) : visibleDecisions.length === 0 ? (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-6 text-xs text-[var(--muted-foreground)]">
              No decisions match the current filter. Press <kbd className="font-mono">⌘K</kbd> to toggle Current Only or switch views.
            </div>
          ) : (
            <ul className="space-y-2">
              {visibleDecisions.map((decision) => (
                <li key={decision.id}>
                  <button
                    type="button"
                    onClick={() => dispatch({ type: 'SELECT_DECISION', decisionId: decision.id })}
                    className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border p-3.5 text-left transition-colors ${
                      state.selectedDecisionId === decision.id
                        ? 'border-[var(--primary)] bg-[var(--primary-muted)]'
                        : 'border-[var(--border)] bg-[var(--card)] hover:border-[var(--muted-foreground)]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] uppercase text-[var(--primary)]">
                          {decision.kind}
                        </span>
                        <span className="truncate text-xs font-medium text-[var(--foreground)]">
                          {decision.summary}
                        </span>
                      </div>
                      {decision.files.length > 0 && (
                        <div className="mt-1 truncate font-mono text-[11px] text-[var(--muted-foreground)]">
                          {decision.files.join(', ')}
                        </div>
                      )}
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-[var(--muted-foreground)]">
                      {decision.actor}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </AppShell>
  );
}
