import { Suspense, lazy, useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import type { KnoxDecision } from '../../src/domain/types';
import { createKnoxBridge, type KnoxUiPort } from './services/bridge';
import { KnoxWorkspaceProvider, useKnoxWorkspace } from './context/KnoxWorkspace';
import { AppShell } from './components/layout/AppShell';
import { CapabilitiesErrorBanner } from './components/layout/CapabilitiesErrorBanner';
import {
  createInitialShellState,
  shellReducer,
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

function AppWorkspaceContent({ initialView }: { initialView: ViewId }) {
  const {
    projectKey,
    decisions,
    capabilities,
    effectiveCapabilities,
    isLoading,
    isSeedingDemo,
    isClearingDemo,
    hasSampleData,
    capabilitiesLoading,
    capabilitiesError,
    toast,
    dismissToast,
    refresh,
    seedDemoProject,
    clearDemoProject,
    retryCapabilities,
  } = useKnoxWorkspace();

  const [state, dispatch] = useReducer(
    shellReducer,
    initialView,
    createInitialShellState,
  );
  const [preferences, setPreferences] = useState<ClientPreferences>(() => loadPreferences());
  const [editModalDecision, setEditModalDecision] = useState<KnoxDecision | null>(null);
  const [quickThoughtOpen, setQuickThoughtOpen] = useState<boolean>(false);
  const [quickThoughtInitialSummary, setQuickThoughtInitialSummary] = useState<string>('');
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [tourOpen, setTourOpen] = useState<boolean>(() => !hasCompletedOnboarding());

  useEffect(() => {
    applyThemePreferences(preferences);
  }, [preferences]);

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
            selectedDecisionId={state.selectedDecisionId}
            currentOnly={state.currentOnly}
            onSelectDecision={handleSelectDecision}
            onToggleCurrentOnly={() => dispatch({ type: 'TOGGLE_CURRENT_ONLY' })}
            onOpenQuickThought={handleOpenQuickThought}
            onLoadSampleData={() => {
              void seedDemoProject();
            }}
            isLoadingSampleData={isSeedingDemo}
          />
        );
      case 'dashboard':
        return (
          <DashboardView
            onSelectDecision={(id) => dispatch({ type: 'JUMP_TO_DECISION', decisionId: id })}
            onNavigate={handleNavigate}
            onPromoteGap={handlePromoteGap}
          />
        );
      case 'query':
        return (
          <QueryView
            selectedDecisionId={state.selectedDecisionId}
            onSelectDecision={(id) => dispatch({ type: 'SELECT_DECISION', decisionId: id })}
            onNavigate={handleNavigate}
          />
        );
      case 'stats':
        return (
          <StatsView
            onNavigate={handleNavigate}
            onPromoteGap={handlePromoteGap}
          />
        );
      case 'ingest':
        return (
          <IngestView
            onSelectDecision={(id) => dispatch({ type: 'JUMP_TO_DECISION', decisionId: id })}
          />
        );
      case 'mcp':
        return <McpView />;
      case 'roster':
        return (
          <RosterView
            onSelectDecision={(id) => dispatch({ type: 'JUMP_TO_DECISION', decisionId: id })}
          />
        );
    }
  };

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
        toast={toast}
        onSelectView={handleNavigate}
        onToggleCurrentOnly={() => dispatch({ type: 'TOGGLE_CURRENT_ONLY' })}
        onRefresh={() => {
          void refresh({ notifyOnSuccess: true });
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
        onLoadSampleData={() => {
          void seedDemoProject();
        }}
        isLoadingSampleData={isSeedingDemo}
        canLoadSampleData={effectiveCapabilities.canMutateDecisions}
        onDeleteSampleData={() => {
          void clearDemoProject();
        }}
        isDeletingSampleData={isClearingDemo}
        canDeleteSampleData={effectiveCapabilities.canDeleteDecisions}
        hasSampleData={hasSampleData}
        onDismissToast={dismissToast}
        inspectorExtra={
          selectedDecision ? (
            <ActionDetail
              decision={selectedDecision}
              onSelectDecision={(id) => dispatch({ type: 'SELECT_DECISION', decisionId: id })}
              onOpenEdit={(d) => setEditModalDecision(d)}
              onDeleted={() => dispatch({ type: 'SELECT_DECISION', decisionId: null })}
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
          onClose={() => setEditModalDecision(null)}
          onSaved={(saved) => {
            dispatch({ type: 'SELECT_DECISION', decisionId: saved.id });
          }}
        />

        <QuickThoughtModal
          isOpen={quickThoughtOpen}
          initialSummary={quickThoughtInitialSummary}
          onClose={() => {
            setQuickThoughtOpen(false);
            setQuickThoughtInitialSummary('');
          }}
          onSaved={(saved) => {
            dispatch({ type: 'SELECT_DECISION', decisionId: saved.id });
          }}
        />

        <SettingsModal
          isOpen={settingsOpen}
          preferences={preferences}
          onUpdatePreferences={handleUpdatePreferences}
          onClose={() => setSettingsOpen(false)}
          onReplayTour={() => {
            setSettingsOpen(false);
            setTourOpen(true);
          }}
        />

        <OnboardingTourModal
          isOpen={tourOpen}
          onClose={() => setTourOpen(false)}
          onNavigateView={handleNavigate}
        />
      </Suspense>
    </>
  );
}

export function App({ port = defaultBridge, initialView = 'graph' }: AppProps) {
  return (
    <KnoxWorkspaceProvider port={port}>
      <AppWorkspaceContent initialView={initialView} />
    </KnoxWorkspaceProvider>
  );
}
