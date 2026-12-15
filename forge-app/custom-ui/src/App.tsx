import { Suspense, lazy, useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import type { KnoxCapabilities } from '../../src/domain/authPolicy';
import type { KnoxDecision, StatusReport } from '../../src/domain/types';
import {
  createKnoxBridge,
  type KnoxUiPort,
  type ProjectGraphPayload,
  type WebhookInfoPayload,
} from './services/bridge';
import { AppShell } from './components/layout/AppShell';
import { CapabilitiesErrorBanner } from './components/layout/CapabilitiesErrorBanner';
import {
  createInitialShellState,
  shellReducer,
  type ToastVariant,
  type ViewId,
} from './components/layout/shellState';
import { ActionDetail, KnoxGraphCanvas } from './components/graph';
import {
  applyThemePreferences,
  hasCompletedOnboarding,
  loadPreferences,
  updatePreferences,
  type ClientPreferences,
} from './lib/preferences';
import { READ_ONLY_CAPABILITIES } from './lib/capabilities';

const DashboardView = lazy(() =>
  import('./components/views/DashboardView').then((m) => ({ default: m.DashboardView })),
);
const QueryView = lazy(() =>
  import('./components/views/QueryView').then((m) => ({ default: m.QueryView })),
);
const StatsView = lazy(() =>
  import('./components/views/StatsView').then((m) => ({ default: m.StatsView })),
);
const IngestView = lazy(() =>
  import('./components/views/IngestView').then((m) => ({ default: m.IngestView })),
);
const McpView = lazy(() =>
  import('./components/views/McpView').then((m) => ({ default: m.McpView })),
);
const RosterView = lazy(() =>
  import('./components/views/RosterView').then((m) => ({ default: m.RosterView })),
);
const EditNodeModal = lazy(() =>
  import('./components/modals/EditNodeModal').then((m) => ({ default: m.EditNodeModal })),
);
const QuickThoughtModal = lazy(() =>
  import('./components/modals/QuickThoughtModal').then((m) => ({ default: m.QuickThoughtModal })),
);
const SettingsModal = lazy(() =>
  import('./components/modals/SettingsModal').then((m) => ({ default: m.SettingsModal })),
);
const OnboardingTourModal = lazy(() =>
  import('./components/modals/OnboardingTourModal').then((m) => ({ default: m.OnboardingTourModal })),
);

const ViewLoadingFallback = () => (
  <div
    role="status"
    aria-live="polite"
    className="flex h-full min-h-[240px] items-center justify-center p-8 text-xs text-[var(--muted-foreground)]"
  >
    Loading view…
  </div>
);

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
  const [capabilities, setCapabilities] = useState<KnoxCapabilities | null>(null);
  const [webhookInfo, setWebhookInfo] = useState<WebhookInfoPayload | null>(null);
  const [preferences, setPreferences] = useState<ClientPreferences>(() => loadPreferences());
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
  const [capabilitiesLoading, setCapabilitiesLoading] = useState<boolean>(true);
  const [editModalDecision, setEditModalDecision] = useState<KnoxDecision | null>(null);
  const [quickThoughtOpen, setQuickThoughtOpen] = useState<boolean>(false);
  const [quickThoughtInitialSummary, setQuickThoughtInitialSummary] = useState<string>('');
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [tourOpen, setTourOpen] = useState<boolean>(() => !hasCompletedOnboarding());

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

  const loadGraph = useCallback(async (): Promise<boolean> => {
    setIsLoading(true);
    try {
      const key = projectKey || (await port.getProjectKey());
      setProjectKey(key);
      const [data, report, webhook] = await Promise.all([
        port.loadProjectGraph(key),
        port.getStatusReport(key).catch(() => null),
        port.getWebhookInfo().catch(() => null),
        loadCapabilities(key),
      ]);
      setGraph(data);
      if (report) {
        setStatus(report);
      }
      if (webhook) {
        setWebhookInfo(webhook);
      }
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load project graph';
      dispatch({ type: 'SHOW_TOAST', message, variant: 'error' });
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [port, projectKey, loadCapabilities]);

  useEffect(() => {
    applyThemePreferences(preferences);
  }, [preferences]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  useEffect(() => {
    if (!state.toast) return;
    const timer = setTimeout(() => dispatch({ type: 'CLEAR_TOAST' }), 3500);
    return () => clearTimeout(timer);
  }, [state.toast]);

  const effectiveCapabilities = capabilities ?? READ_ONLY_CAPABILITIES;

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

  const handleOpenQuickThought = useCallback(() => {
    if (!effectiveCapabilities.canMutateDecisions) return;
    setQuickThoughtOpen(true);
  }, [effectiveCapabilities.canMutateDecisions]);

  const handlePromoteGap = useCallback(
    (query: string) => {
      if (!effectiveCapabilities.canMutateDecisions) return;
      setQuickThoughtInitialSummary(query);
      setQuickThoughtOpen(true);
    },
    [effectiveCapabilities.canMutateDecisions],
  );

  const handleUpdatePreferences = useCallback((patch: Partial<ClientPreferences>) => {
    setPreferences(updatePreferences(patch));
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
            capabilities={effectiveCapabilities}
            onSelectDecision={handleSelectDecision}
            onToggleCurrentOnly={() => dispatch({ type: 'TOGGLE_CURRENT_ONLY' })}
            onOpenQuickThought={handleOpenQuickThought}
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
            capabilities={effectiveCapabilities}
            onSelectDecision={(id) => dispatch({ type: 'JUMP_TO_DECISION', decisionId: id })}
            onNavigate={handleNavigate}
            onPromoteGap={handlePromoteGap}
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
            capabilities={effectiveCapabilities}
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
            capabilities={effectiveCapabilities}
            onNavigate={handleNavigate}
            onPromoteGap={handlePromoteGap}
          />
        );
      case 'ingest':
        return (
          <IngestView
            port={port}
            projectKey={projectKey}
            capabilities={effectiveCapabilities}
            onIngested={() => void loadGraph()}
            onSelectDecision={(id) => dispatch({ type: 'JUMP_TO_DECISION', decisionId: id })}
            onToast={showToast}
          />
        );
      case 'mcp':
        return <McpView projectKey={projectKey} port={port} onToast={showToast} />;
      case 'roster':
        return (
          <RosterView
            port={port}
            projectKey={projectKey}
            decisions={decisions}
            roster={roster}
            capabilities={effectiveCapabilities}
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
        readOnly={!effectiveCapabilities.canMutateDecisions}
        decisions={decisions}
        selectedDecision={selectedDecision}
        paletteOpen={state.paletteOpen}
        toast={state.toast}
        onSelectView={handleNavigate}
        onToggleCurrentOnly={() => dispatch({ type: 'TOGGLE_CURRENT_ONLY' })}
        onRefresh={() => {
          void loadGraph().then((ok) => {
            if (ok) {
              showToast('Knowledge graph refreshed', 'success');
            }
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
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenTour={() => setTourOpen(true)}
        onDismissToast={() => dispatch({ type: 'CLEAR_TOAST' })}
        inspectorExtra={
          selectedDecision ? (
            <ActionDetail
              decision={selectedDecision}
              allDecisions={decisions}
              relations={relations}
              projectKey={projectKey}
              bridge={port}
              capabilities={effectiveCapabilities}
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
        <Suspense fallback={<ViewLoadingFallback />}>{renderActiveView()}</Suspense>
      </AppShell>

      <Suspense fallback={null}>
        <EditNodeModal
        isOpen={editModalDecision !== null}
        decision={editModalDecision}
        projectKey={projectKey}
        bridge={port}
        capabilities={effectiveCapabilities}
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
        initialSummary={quickThoughtInitialSummary}
        capabilities={effectiveCapabilities}
        onClose={() => {
          setQuickThoughtOpen(false);
          setQuickThoughtInitialSummary('');
        }}
        onSaved={(saved) => {
          dispatch({ type: 'SELECT_DECISION', decisionId: saved.id });
          void loadGraph();
        }}
        onToast={showToast}
      />

      <SettingsModal
        isOpen={settingsOpen}
        projectKey={projectKey}
        bridge={port}
        preferences={preferences}
        onUpdatePreferences={handleUpdatePreferences}
        capabilities={effectiveCapabilities}
        webhookInfo={webhookInfo}
        onClose={() => setSettingsOpen(false)}
        onReplayTour={() => {
          setSettingsOpen(false);
          setTourOpen(true);
        }}
        onSeeded={() => void loadGraph()}
        onToast={showToast}
      />

      <OnboardingTourModal
        isOpen={tourOpen}
        projectKey={projectKey}
        bridge={port}
        isEmptyProject={decisions.length === 0}
        capabilities={effectiveCapabilities}
        onClose={() => setTourOpen(false)}
        onSeeded={() => void loadGraph()}
        onNavigateView={handleNavigate}
        onToast={showToast}
      />
      </Suspense>
    </>
  );
}
