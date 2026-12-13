import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  KnoxAction,
  StatusReport,
  QueryResult,
  ScanReport,
  IngestReport,
  IngestPreview,
  DetectedTranscript,
  KnoxConfig,
  DbStats,
  Session,
  Project,
  DetectedMcpApp,
  McpScanLog,
  UpdateActionPayload,
  ActionDelta,
  StrayDatabaseDto,
  ConsolidationReport,
  ModelSettingsDto,
  ModelTestResultDto,
  LocalDaemonStatus,
  AskResultDto,
  DoctorReport,
} from "@/types/knox";
import type { KnoxTransport } from "./types";
import { ensureRuntime, formatTransportError, isTauri } from "./runtime";

export const tauriAdapter: KnoxTransport = {
  async getStatus(): Promise<StatusReport> {
    ensureRuntime("getStatus");
    return invoke<StatusReport>("get_status");
  },

  async queryActions(params) {
    ensureRuntime("queryActions");
    const filePath = params.filePath || params.file_path || null;
    const actionType = params.actionType || params.action_type || null;
    const currentOnly = params.currentOnly ?? params.current_only ?? true;

    return invoke<QueryResult>("query_actions", {
      search: params.search || null,
      project: params.project || null,
      filePath: filePath,
      file_path: filePath,
      actor: params.actor || null,
      actionType: actionType,
      action_type: actionType,
      since: params.since || null,
      currentOnly: currentOnly,
      current_only: currentOnly,
      limit: params.limit ?? 50,
      significance: params.significance || null,
      isResolved: typeof params.is_resolved === "boolean" ? params.is_resolved : null,
      is_resolved: typeof params.is_resolved === "boolean" ? params.is_resolved : null,
    });
  },

  async getAction(id: string): Promise<KnoxAction | null> {
    ensureRuntime("getAction");
    return invoke<KnoxAction | null>("get_action", { id });
  },

  async getActionDeltas(actionId: string): Promise<ActionDelta[]> {
    ensureRuntime("getActionDeltas");
    return invoke<ActionDelta[]>("get_action_deltas", { actionId, action_id: actionId });
  },

  async getGraphData(currentOnly?: boolean, limit?: number): Promise<KnoxAction[]> {
    ensureRuntime("getGraphData");
    const current = currentOnly ?? false;
    return invoke<KnoxAction[]>("get_graph_data", {
      currentOnly: current,
      current_only: current,
      limit: limit ?? 200,
    });
  },

  async updateAction(params: UpdateActionPayload): Promise<KnoxAction> {
    ensureRuntime("updateAction");
    return invoke<KnoxAction>("update_action", { params });
  },

  async listenDbChanged(callback: () => void): Promise<() => void> {
    ensureRuntime("listenDbChanged");
    if (!isTauri) {
      return () => {};
    }
    return listen("knox://db-changed", () => {
      callback();
    });
  },

  async ingestTranscript(path: string): Promise<IngestReport> {
    ensureRuntime("ingestTranscript");
    return invoke<IngestReport>("ingest_transcript", { path });
  },

  async ingestRawTranscript(
    content: string,
    actorOverride?: string
  ): Promise<IngestReport> {
    ensureRuntime("ingestRawTranscript");
    return invoke<IngestReport>("ingest_raw_transcript", {
      content,
      actorOverride: actorOverride || null,
      actor_override: actorOverride || null,
    });
  },

  async previewTranscript(params: {
    path?: string;
    content?: string;
  }): Promise<IngestPreview> {
    ensureRuntime("previewTranscript");
    return invoke<IngestPreview>("preview_transcript", {
      path: params.path || null,
      content: params.content || null,
    });
  },

  async ingestGitHistory(
    projectPath: string,
    maxCommits?: number
  ): Promise<IngestReport> {
    ensureRuntime("ingestGitHistory");
    return invoke<IngestReport>("ingest_git_history", {
      projectPath,
      project_path: projectPath,
      maxCommits: maxCommits ?? 50,
      max_commits: maxCommits ?? 50,
    });
  },

  async detectLocalTranscripts(
    projectPath?: string
  ): Promise<DetectedTranscript[]> {
    ensureRuntime("detectLocalTranscripts");
    return invoke<DetectedTranscript[]>("detect_local_transcripts", {
      projectPath: projectPath || null,
      project_path: projectPath || null,
    });
  },

  async initProject(path: string): Promise<string> {
    ensureRuntime("initProject");
    return invoke<string>("init_project", { path });
  },

  async getProjects(): Promise<Project[]> {
    ensureRuntime("getProjects");
    return invoke<Project[]>("get_projects");
  },

  async setProjectEgress(projectId: string, allowed: boolean): Promise<void> {
    ensureRuntime("setProjectEgress");
    return invoke<void>("set_project_egress", { projectId, allowed });
  },

  async scanStaged(project?: string): Promise<ScanReport> {
    ensureRuntime("scanStaged");
    return invoke<ScanReport>("scan_staged", { project: project || null });
  },

  async installHook(path: string): Promise<string> {
    ensureRuntime("installHook");
    return invoke<string>("install_hook", { path });
  },

  async uninstallHook(path: string): Promise<string> {
    ensureRuntime("uninstallHook");
    return invoke<string>("uninstall_hook", { path });
  },

  async getKnoxMd(path: string): Promise<string | null> {
    ensureRuntime("getKnoxMd");
    return invoke<string | null>("get_knox_md", { path });
  },

  async getHookStatus(path: string): Promise<boolean> {
    ensureRuntime("getHookStatus");
    return invoke<boolean>("get_hook_status", { path });
  },

  async runDoctor(project?: string): Promise<DoctorReport> {
    ensureRuntime("runDoctor");
    return invoke<DoctorReport>("run_doctor", { project: project || null });
  },

  async startSession(actor: string, project?: string): Promise<Session> {
    ensureRuntime("startSession");
    return invoke<Session>("start_session", { actor, project: project || null });
  },

  async endSession(sessionId: string): Promise<Session> {
    ensureRuntime("endSession");
    return invoke<Session>("end_session", {
      sessionId,
      session_id: sessionId,
    });
  },

  async getSessions(limit?: number): Promise<Session[]> {
    ensureRuntime("getSessions");
    return invoke<Session[]>("get_sessions", { limit: limit ?? 20 });
  },

  async getConfig(): Promise<KnoxConfig> {
    ensureRuntime("getConfig");
    return invoke<KnoxConfig>("get_config");
  },

  async updateConfig(params) {
    ensureRuntime("updateConfig");
    return invoke<KnoxConfig>("update_config", {
      sessionTimeoutSeconds: params.sessionTimeoutSeconds,
      session_timeout_seconds: params.sessionTimeoutSeconds,
      globalMode: params.globalMode,
      global_mode: params.globalMode,
      kgPath: params.kgPath,
      kg_path: params.kgPath,
      modelProfile: params.modelProfile,
      model_profile: params.modelProfile,
      modelEndpoint: params.modelEndpoint,
      model_endpoint: params.modelEndpoint,
      modelApiKey: params.modelApiKey,
      model_api_key: params.modelApiKey,
      embeddingModel: params.embeddingModel,
      embedding_model: params.embeddingModel,
      chatModel: params.chatModel,
      chat_model: params.chatModel,
      allowCloudEgress: params.allowCloudEgress,
      allow_cloud_egress: params.allowCloudEgress,
      strayDbPrompted: params.strayDbPrompted,
      stray_db_prompted: params.strayDbPrompted,
    });
  },

  async scanStrayDatabases(): Promise<StrayDatabaseDto[]> {
    ensureRuntime("scanStrayDatabases");
    return invoke<StrayDatabaseDto[]>("scan_stray_databases");
  },

  async consolidateStrayDatabase(path: string): Promise<ConsolidationReport> {
    ensureRuntime("consolidateStrayDatabase");
    return invoke<ConsolidationReport>("consolidate_stray_database", { path });
  },

  async relocateDatabase(newDir: string): Promise<KnoxConfig> {
    ensureRuntime("relocateDatabase");
    return invoke<KnoxConfig>("relocate_database", { newDir, new_dir: newDir });
  },

  async testModelConnection(draft: ModelSettingsDto): Promise<ModelTestResultDto> {
    ensureRuntime("testModelConnection");
    return invoke<ModelTestResultDto>("test_model_connection", { draft });
  },

  async checkLocalDaemons(): Promise<LocalDaemonStatus[]> {
    ensureRuntime("checkLocalDaemons");
    return invoke<LocalDaemonStatus[]>("check_local_daemons");
  },

  async askKnox(
    question: string,
    project?: string | null,
    filePath?: string | null
  ): Promise<AskResultDto> {
    ensureRuntime("askKnox");
    return invoke<AskResultDto>("ask_knox", {
      question,
      project: project || null,
      filePath: filePath || null,
      file_path: filePath || null,
    });
  },

  async saveConfig(config: KnoxConfig): Promise<KnoxConfig> {
    ensureRuntime("saveConfig");
    return invoke<KnoxConfig>("save_config", { config });
  },

  async getDbStats(): Promise<DbStats> {
    ensureRuntime("getDbStats");
    return invoke<DbStats>("get_db_stats");
  },

  async runDbIntegrity(): Promise<string> {
    ensureRuntime("runDbIntegrity");
    return invoke<string>("run_db_integrity");
  },

  async runDbVacuum(): Promise<string> {
    ensureRuntime("runDbVacuum");
    return invoke<string>("run_db_vacuum");
  },

  async revealDbFolder(): Promise<void> {
    ensureRuntime("revealDbFolder");
    return invoke<void>("reveal_db_folder");
  },

  async openFileDialog(options?: {
    name?: string;
    extensions?: string[];
  }): Promise<string | null> {
    ensureRuntime("openFileDialog");
    try {
      return await invoke<string | null>("open_file_dialog", {
        name: options?.name || null,
        extensions: options?.extensions || null,
      });
    } catch (err) {
      throw new Error(`Could not open file dialog: ${formatTransportError(err)}`);
    }
  },

  async openFolderDialog(): Promise<string | null> {
    ensureRuntime("openFolderDialog");
    try {
      return await invoke<string | null>("open_folder_dialog");
    } catch (err) {
      throw new Error(`Could not open folder dialog: ${formatTransportError(err)}`);
    }
  },

  async revealInExplorer(path: string): Promise<void> {
    ensureRuntime("revealInExplorer");
    try {
      await invoke("reveal_in_explorer", { path });
    } catch (err) {
      throw new Error(
        `Could not open folder in file explorer: ${formatTransportError(err)}`
      );
    }
  },

  async detectMcpConfigs(): Promise<DetectedMcpApp[]> {
    ensureRuntime("detectMcpConfigs");
    return invoke<DetectedMcpApp[]>("detect_mcp_configs");
  },

  async deepScanMcpConfigs(): Promise<DetectedMcpApp[]> {
    ensureRuntime("deepScanMcpConfigs");
    return invoke<DetectedMcpApp[]>("deep_scan_mcp_configs");
  },

  async inspectCustomMcpConfig(filePath: string): Promise<DetectedMcpApp> {
    ensureRuntime("inspectCustomMcpConfig");
    return invoke<DetectedMcpApp>("inspect_custom_mcp_config", {
      filePath,
      file_path: filePath,
    });
  },

  async injectMcpConfig(filePath: string, useSystemCommand?: boolean): Promise<boolean> {
    ensureRuntime("injectMcpConfig");
    return invoke<boolean>("inject_mcp_config", {
      filePath,
      file_path: filePath,
      useSystemCommand: useSystemCommand ?? false,
      use_system_command: useSystemCommand ?? false,
    });
  },

  async removeMcpConfig(filePath: string): Promise<boolean> {
    ensureRuntime("removeMcpConfig");
    return invoke<boolean>("remove_mcp_config", {
      filePath,
      file_path: filePath,
    });
  },

  async listenMcpScanLogs(callback: (log: McpScanLog) => void): Promise<() => void> {
    ensureRuntime("listenMcpScanLogs");
    if (!isTauri) {
      return () => {};
    }
    return listen<McpScanLog>("mcp-scan-log", (event) => {
      callback(event.payload);
    });
  },

  async recordQuickThought(params) {
    ensureRuntime("recordQuickThought");
    return invoke<string>("record_quick_thought", {
      summary: params.summary,
      category: params.category,
      actor: params.actor || null,
      contextSummary: params.contextSummary || null,
      context_summary: params.contextSummary || null,
      files: params.files || null,
      project: params.project || null,
    });
  },

  async resolveDoubt(params) {
    ensureRuntime("resolveDoubt");
    return invoke<boolean>("resolve_doubt", {
      doubtId: params.doubtId,
      doubt_id: params.doubtId,
      resolutionNote: params.resolutionNote,
      resolution_note: params.resolutionNote,
      resolverActionId: params.resolverActionId || null,
      resolver_action_id: params.resolverActionId || null,
    });
  },
};