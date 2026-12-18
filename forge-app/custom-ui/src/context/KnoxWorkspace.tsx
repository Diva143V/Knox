import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { KnoxCapabilities } from '../../../src/domain/authPolicy';
import { hasDemoData } from '../../../src/domain/demoSeedData';
import type {
  DecisionRelation,
  KnoxDecision,
  RosterMember,
  StatusReport,
} from '../../../src/domain/types';
import {
  DEFAULT_PERMISSIVE_CAPABILITIES,
  READ_ONLY_CAPABILITIES,
} from '../lib/capabilities';
import type { ToastState, ToastVariant } from '../components/layout/shellState';
import type {
  KnoxUiPort,
  ProjectGraphPayload,
  WebhookInfoPayload,
} from '../services/port';

export interface CapabilitiesSnapshot {
  capabilities: KnoxCapabilities | null;
  error: string | null;
}

export interface WorkspaceSnapshot {
  projectKey: string;
  graph: ProjectGraphPayload;
  status: StatusReport | null;
  webhookInfo: WebhookInfoPayload | null;
  capabilities: KnoxCapabilities | null;
  capabilitiesError: string | null;
}

export async function loadCapabilitiesSnapshot(
  port: KnoxUiPort,
  projectKey: string,
): Promise<CapabilitiesSnapshot> {
  try {
    const capabilities = await port.getCurrentCapabilities(projectKey);
    return { capabilities, error: null };
  } catch (err) {
    const error =
      err instanceof Error ? err.message : 'Failed to load your Knox permissions';
    return { capabilities: null, error };
  }
}

export async function loadWorkspaceSnapshot(
  port: KnoxUiPort,
  existingProjectKey: string,
): Promise<WorkspaceSnapshot> {
  const projectKey = existingProjectKey || (await port.getProjectKey());
  const [graph, status, webhookInfo, caps] = await Promise.all([
    port.loadProjectGraph(projectKey),
    port.getStatusReport(projectKey).catch(() => null),
    port.getWebhookInfo().catch(() => null),
    loadCapabilitiesSnapshot(port, projectKey),
  ]);
  return {
    projectKey,
    graph,
    status,
    webhookInfo,
    capabilities: caps.capabilities,
    capabilitiesError: caps.error,
  };
}

export interface KnoxWorkspaceValue {
  port: KnoxUiPort;
  projectKey: string;
  graph: ProjectGraphPayload | null;
  decisions: KnoxDecision[];
  relations: DecisionRelation[];
  roster: RosterMember[];
  status: StatusReport | null;
  webhookInfo: WebhookInfoPayload | null;
  capabilities: KnoxCapabilities | null;
  effectiveCapabilities: KnoxCapabilities;
  isLoading: boolean;
  isSeedingDemo: boolean;
  isClearingDemo: boolean;
  hasSampleData: boolean;
  capabilitiesLoading: boolean;
  capabilitiesError: string | null;
  toast: ToastState | null;
  showToast: (message: string, variant?: ToastVariant) => void;
  dismissToast: () => void;
  refresh: (options?: { notifyOnSuccess?: boolean }) => Promise<boolean>;
  seedDemoProject: () => Promise<void>;
  clearDemoProject: () => Promise<void>;
  retryCapabilities: () => void;
}

const KnoxWorkspaceContext = createContext<KnoxWorkspaceValue | null>(null);

export interface KnoxWorkspaceProviderProps {
  port: KnoxUiPort;
  children?: React.ReactNode;
}

export const KnoxWorkspaceProvider: React.FC<KnoxWorkspaceProviderProps> = ({
  port,
  children,
}) => {
  const [projectKey, setProjectKey] = useState<string>('');
  const projectKeyRef = useRef<string>('');
  const [graph, setGraph] = useState<ProjectGraphPayload | null>(null);
  const [status, setStatus] = useState<StatusReport | null>(null);
  const [capabilities, setCapabilities] = useState<KnoxCapabilities | null>(null);
  const [webhookInfo, setWebhookInfo] = useState<WebhookInfoPayload | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSeedingDemo, setIsSeedingDemo] = useState<boolean>(false);
  const [isClearingDemo, setIsClearingDemo] = useState<boolean>(false);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
  const [capabilitiesLoading, setCapabilitiesLoading] = useState<boolean>(true);
  const [toast, setToast] = useState<ToastState | null>(null);

  const showToast = useCallback((message: string, variant: ToastVariant = 'success') => {
    setToast({ message, variant });
  }, []);

  const dismissToast = useCallback(() => {
    setToast(null);
  }, []);

  const loadCapabilities = useCallback(
    async (key: string) => {
      setCapabilitiesLoading(true);
      setCapabilitiesError(null);
      const snapshot = await loadCapabilitiesSnapshot(port, key);
      setCapabilities(snapshot.capabilities);
      setCapabilitiesError(snapshot.error);
      setCapabilitiesLoading(false);
    },
    [port],
  );

  const refresh = useCallback(
    async (options?: { notifyOnSuccess?: boolean }): Promise<boolean> => {
      setIsLoading(true);
      setCapabilitiesLoading(true);
      setCapabilitiesError(null);
      try {
        const snapshot = await loadWorkspaceSnapshot(port, projectKeyRef.current);
        projectKeyRef.current = snapshot.projectKey;
        setProjectKey(snapshot.projectKey);
        setGraph(snapshot.graph);
        if (snapshot.status) {
          setStatus(snapshot.status);
        }
        if (snapshot.webhookInfo) {
          setWebhookInfo(snapshot.webhookInfo);
        }
        setCapabilities(snapshot.capabilities);
        setCapabilitiesError(snapshot.capabilitiesError);
        if (options?.notifyOnSuccess) {
          showToast('Knowledge graph refreshed', 'success');
        }
        return true;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to load project graph';
        showToast(message, 'error');
        return false;
      } finally {
        setIsLoading(false);
        setCapabilitiesLoading(false);
      }
    },
    [port, showToast],
  );

  useEffect(() => {
    projectKeyRef.current = projectKey;
  }, [projectKey]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  const retryCapabilities = useCallback(() => {
    if (!projectKey) return;
    void loadCapabilities(projectKey);
  }, [loadCapabilities, projectKey]);

  const seedDemoProject = useCallback(async (): Promise<void> => {
    if (!projectKeyRef.current) return;
    setIsSeedingDemo(true);
    try {
      const result = await port.seedDemoData(projectKeyRef.current);
      await refresh();
      if (result.alreadySeeded) {
        showToast('Sample data is already loaded', 'success');
      } else {
        showToast(`Loaded ${result.seededCount} sample entries`, 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load sample data', 'error');
    } finally {
      setIsSeedingDemo(false);
    }
  }, [port, refresh, showToast]);

  const clearDemoProject = useCallback(async (): Promise<void> => {
    if (!projectKeyRef.current) return;
    setIsClearingDemo(true);
    try {
      const result = await port.clearDemoData(projectKeyRef.current);
      await refresh();
      if (result.deletedCount === 0 && result.removedRosterCount === 0) {
        showToast('No sample data found to delete', 'success');
      } else {
        showToast(`Deleted ${result.deletedCount} sample entries`, 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete sample data', 'error');
    } finally {
      setIsClearingDemo(false);
    }
  }, [port, refresh, showToast]);

  const effectiveCapabilities = capabilities ?? READ_ONLY_CAPABILITIES;
  const decisions = graph?.decisions ?? [];
  const relations = graph?.relations ?? [];
  const roster = graph?.roster ?? [];
  const hasSampleData = useMemo(() => hasDemoData(decisions), [decisions]);

  const value = useMemo<KnoxWorkspaceValue>(
    () => ({
      port,
      projectKey,
      graph,
      decisions,
      relations,
      roster,
      status,
      webhookInfo,
      capabilities,
      effectiveCapabilities,
      isLoading,
      isSeedingDemo,
      isClearingDemo,
      hasSampleData,
      capabilitiesLoading,
      capabilitiesError,
      toast,
      showToast,
      dismissToast,
      refresh,
      seedDemoProject,
      clearDemoProject,
      retryCapabilities,
    }),
    [
      port,
      projectKey,
      graph,
      decisions,
      relations,
      roster,
      status,
      webhookInfo,
      capabilities,
      effectiveCapabilities,
      isLoading,
      isSeedingDemo,
      isClearingDemo,
      hasSampleData,
      capabilitiesLoading,
      capabilitiesError,
      toast,
      showToast,
      dismissToast,
      refresh,
      seedDemoProject,
      clearDemoProject,
      retryCapabilities,
    ],
  );

  return (
    <KnoxWorkspaceContext.Provider value={value}>
      {children}
    </KnoxWorkspaceContext.Provider>
  );
};

export function useKnoxWorkspace(): KnoxWorkspaceValue {
  const ctx = useContext(KnoxWorkspaceContext);
  if (!ctx) {
    throw new Error('useKnoxWorkspace must be used within a KnoxWorkspaceProvider');
  }
  return ctx;
}

export function useOptionalKnoxWorkspace(): KnoxWorkspaceValue | null {
  return useContext(KnoxWorkspaceContext);
}

export interface WorkspaceOverrides {
  port?: KnoxUiPort;
  projectKey?: string;
  decisions?: KnoxDecision[];
  relations?: DecisionRelation[];
  roster?: RosterMember[];
  capabilities?: KnoxCapabilities;
  status?: StatusReport | null;
  isLoading?: boolean;
  onRefresh?: () => void;
  onToast?: (message: string, variant?: ToastVariant) => void;
}

export interface ResolvedWorkspace {
  port: KnoxUiPort;
  projectKey: string;
  decisions: KnoxDecision[];
  relations: DecisionRelation[];
  roster: RosterMember[];
  capabilities: KnoxCapabilities;
  /** Workspace capabilities without the permissive fallback (null outside a provider). */
  workspaceCapabilities: KnoxCapabilities | null;
  status: StatusReport | null | undefined;
  isLoading: boolean | undefined;
  webhookInfo: WebhookInfoPayload | null;
  hasWorkspace: boolean;
  onRefresh: (() => void) | undefined;
  /** Direct context refresh callback, ignoring any prop override. */
  refreshWorkspace: (() => void) | undefined;
  onToast: ((message: string, variant?: ToastVariant) => void) | undefined;
}

/** Resolves explicit component props over optional workspace context, throwing if no port is available. */
export function useResolvedWorkspace(
  componentName: string,
  overrides: WorkspaceOverrides,
): ResolvedWorkspace {
  const workspace = useOptionalKnoxWorkspace();
  const port = overrides.port ?? workspace?.port;
  if (!port) {
    throw new Error(`${componentName} requires a KnoxWorkspaceProvider or port prop`);
  }
  const refreshWorkspace = workspace ? () => void workspace.refresh() : undefined;
  return {
    port,
    projectKey: overrides.projectKey ?? workspace?.projectKey ?? '',
    decisions: overrides.decisions ?? workspace?.decisions ?? [],
    relations: overrides.relations ?? workspace?.relations ?? [],
    roster: overrides.roster ?? workspace?.roster ?? [],
    capabilities:
      overrides.capabilities ??
      workspace?.effectiveCapabilities ??
      DEFAULT_PERMISSIVE_CAPABILITIES,
    workspaceCapabilities: workspace?.effectiveCapabilities ?? null,
    status: overrides.status !== undefined ? overrides.status : workspace?.status,
    isLoading: overrides.isLoading !== undefined ? overrides.isLoading : workspace?.isLoading,
    webhookInfo: workspace?.webhookInfo ?? null,
    hasWorkspace: workspace !== null,
    onRefresh: overrides.onRefresh ?? refreshWorkspace,
    refreshWorkspace,
    onToast: overrides.onToast ?? workspace?.showToast,
  };
}
