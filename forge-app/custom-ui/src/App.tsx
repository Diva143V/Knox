import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import type { KnoxCapabilities } from '../../src/domain/authPolicy';
import type { KnoxDecision, StatusReport } from '../../src/domain/types';
import { createKnoxBridge, type KnoxUiPort, type ProjectGraphPayload } from './services/bridge';
import { AppShell } from './components/layout/AppShell';
import { CapabilitiesErrorBanner } from './components/layout/CapabilitiesErrorBanner';
import {
  createInitialShellState,
  shellReducer,
  type ToastVariant,
  type ViewId,
} from './components/layout/shellState';
import { ActionDetail, KnoxGraphCanvas } from './components/graph';
import { EditNodeModal, QuickThoughtModal } from './components/modals';
import { DashboardView } from './components/views/DashboardView';
import { QueryView } from './components/views/QueryView';
import { StatsView } from './components/views/StatsView';
import { IngestView } from './components/views/IngestView';
import { McpView } from './components/views/McpView';
import { RosterView } from './components/views/RosterView';

const defaultBridge = createKnoxBridge();

export interface AppProps {
  port?: KnoxUiPort;
  initialView?: ViewId;
}

export function App({ port = defaultBridge, initialView = 'graph' }: AppProps) {
  const [state, dispatch] = useReducer(
    shellReducer,
    initialView,
    createInitialShellState,
  );
  const [projectKey, setProjectKey] = useState<string>('');
  const [graph, setGraph] = useState<ProjectGraphPayload | null>(null);
  const [status, setStatus] = useState<StatusReport | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [capabilities, setCapabilities] = useState<KnoxCapabilities | null>(null);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
  const [capabilitiesLoading, setCapabilitiesLoading] = useState<boolean>(true);
  const [editModalDecision, setEditModalDecision] = useState<KnoxDecision | null>(null);
  const [quickThoughtOpen, setQuickThoughtOpen] = useState<boolean>(false);

  const showToast = useCallback((message: string, variant?: ToastVariant) => {
    dispatch({ type: 'SHOW_TOAST', message, variant });
  }, []);

  const loadCapabilities = useCallback(
    async (key: string) => {
      setCapabilitiesLoading(true);
      setCapabilitiesError(null);
      try {
        const caps = await port.getCurrentCapabilities(key);
        setCapabilities(caps);
      } catch (err) {
        setCapabilities(null);
        const message =
          err instanceof Error ? err.message : 'Failed to load your Knox permissions';
        setCapabilitiesError(message);
      } finally {
        setCapabilitiesLoading(false);
      }
    },
    [port],
  );

  const loadGraph = useCallback(async () => {
    setIsLoading(true);
    try {
      const key = projectKey || (await port.getProjectKey());
      setProjectKey(key);
      const [data, report] = await Promise.all([
        port.loadProjectGraph(key),
        port.getStatusReport(key).catch(() => null),
        loadCapabilities(key),
      ]);
      setGraph(data);
      if (report) {
        setStatus(report);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load project graph';
      dispatch({ type: 'SHOW_TOAST', message, variant: 'error' });
    } finally {
      setIsLoading(false);
    }
  }, [port, projectKey, loadCapabilities]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  useEffect(() => {
    if (!state.toast) return;
    const timer = setTimeout(() => dispatch({ type: 'CLEAR_TOAST' }), 3500);
    return () => clearTimeout(timer);
  }, [state.toast]);

  const decisions = graph?.decisions ?? [];
  const relations = graph?.relations ?? [];
  const roster = graph?.roster ?? [];

  const selectedDecision = useMemo(
    () => decisions.find((d) => d.id === state.selectedDecisionId) ?? null,
    [decisions, state.selectedDecisionId],
  );

  const handleSelectDecision = useCallback((decisionId: string | null) => {
    dispatch({ type: 'SELECT_DECISION', decisionId });
  }, []);

  const handleNavigate = useCallback((view: ViewId) => {
    dispatch({ type: 'SWITCH_VIEW', view });
  }, []);

  const renderActiveView = () => {
    switch (state.activeView) {
      case 'graph':
        return (
          <KnoxGraphCanvas
            projectKey={projectKey}
            decisions={decisions}
            relations={relations}
            selectedDecisionId={state.selectedDecisionId}
            currentOnly={state.currentOnly}
            onSelectDecision={handleSelectDecision}
            onToggleCurrentOnly={() => dispatch({ type: 'TOGGLE_CURRENT_ONLY' })}
            onOpenQuickThought={() => setQuickThoughtOpen(true)}
          />
        );
      case 'dashboard':
        return (
          <DashboardView
            port={port}
            projectKey={projectKey}
            decisions={decisions}
            status={status}
            isLoading={isLoading}
            onSelectDecision={(id) => dispatch({ type: 'JUMP_TO_DECISION', decisionId: id })}
            onNavigate={handleNavigate}
          />
        );
      case 'query':
        return (
          <QueryView
            port={port}
            projectKey={projectKey}
            decisions={decisions}
            status={status}
            selectedDecisionId={state.selectedDecisionId}
            onSelectDecision={(id) => dispatch({ type: 'SELECT_DECISION', decisionId: id })}
            onNavigate={handleNavigate}
            onDecisionRecorded={() => void loadGraph()}
          />
        );
      case 'stats':
        return (
          <StatsView
            port={port}
            projectKey={projectKey}
            decisions={decisions}
            status={status}
            isLoading={isLoading}
            onNavigate={handleNavigate}
          />
        );
      case 'ingest':
        return (
          <IngestView
            port={port}
            projectKey={projectKey}
            onIngested={() => void loadGraph()}
            onSelectDecision={(id) => dispatch({ type: 'JUMP_TO_DECISION', decisionId: id })}
            onToast={showToast}
          />
        );
      case 'mcp':
        return <McpView projectKey={projectKey} onToast={showToast} />;
      case 'roster':
        return (
          <RosterView
            port={port}
            projectKey={projectKey}
            decisions={decisions}
            roster={roster}
            onRefresh={() => void loadGraph()}
            onSelectDecision={(id) => dispatch({ type: 'JUMP_TO_DECISION', decisionId: id })}
            onToast={showToast}
          />
        );
    }
  };

  const retryCapabilities = useCallback(() => {
    if (!projectKey) return;
    void loadCapabilities(projectKey);
  }, [loadCapabilities, projectKey]);

  return (
    <>
      {capabilitiesError ? (
        <CapabilitiesErrorBanner
          message={capabilitiesError}
          onRetry={retryCapabilities}
          retrying={capabilitiesLoading}
        />
      ) : null}
      {capabilities && !capabilitiesError ? (
        <span className="sr-only">{`Knox permissions loaded (${capabilities.role})`}</span>
      ) : null}

      <AppShell
        projectKey={projectKey}
        activeView={state.activeView}
        currentOnly={state.currentOnly}
        isLoading={isLoading || capabilitiesLoading}
        decisions={decisions}
        selectedDecision={selectedDecision}
        paletteOpen={state.paletteOpen}
        toast={state.toast}
        onSelectView={handleNavigate}
        onToggleCurrentOnly={() => dispatch({ type: 'TOGGLE_CURRENT_ONLY' })}
        onRefresh={() => {
          void loadGraph().then(() => {
            showToast('Knowledge graph refreshed', 'success');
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
        inspectorExtra={
          selectedDecision ? (
            <ActionDetail
              decision={selectedDecision}
              allDecisions={decisions}
              relations={relations}
              projectKey={projectKey}
              bridge={port}
              onSelectDecision={(id) => dispatch({ type: 'SELECT_DECISION', decisionId: id })}
              onOpenEdit={(d) => setEditModalDecision(d)}
              onUpdated={() => void loadGraph()}
              onDeleted={() => {
                dispatch({ type: 'SELECT_DECISION', decisionId: null });
                void loadGraph();
              }}
              onTicketCreated={() => void loadGraph()}
              onToast={showToast}
            />
          ) : undefined
        }
      >
        {renderActiveView()}
      </AppShell>

      <EditNodeModal
        isOpen={editModalDecision !== null}
        decision={editModalDecision}
        projectKey={projectKey}
        bridge={port}
        onClose={() => setEditModalDecision(null)}
        onSaved={(saved) => {
          dispatch({ type: 'SELECT_DECISION', decisionId: saved.id });
          void loadGraph();
        }}
        onToast={showToast}
      />

      <QuickThoughtModal
        isOpen={quickThoughtOpen}
        projectKey={projectKey}
        bridge={port}
        onClose={() => setQuickThoughtOpen(false)}
        onSaved={(saved) => {
          dispatch({ type: 'SELECT_DECISION', decisionId: saved.id });
          void loadGraph();
        }}
        onToast={showToast}
      />
    </>
  );
}
