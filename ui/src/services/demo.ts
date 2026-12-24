//! Standalone demo fixtures and mock API implementation.
//! Only bundled when built with VITE_DEMO=1.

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
  AskTurn,
  DoctorReport,
  LedgerSummary,
  OtelSpan,
  ImportReceipt,
  CodeLayerSnapshot,
  ExplainResult,
  TracePathResult,
} from "@/types/knox";

export const mockActions: KnoxAction[] = [
  {
    id: "a-001",
    actor: "gemini",
    action_type: "write",
    summary: "Implemented Tauri v2 IPC command architecture",
    files: ["src-tauri/src/lib.rs", "src-tauri/src/commands/mod.rs"],
    tags: ["tauri", "ipc", "architecture"],
    confidence: 0.95,
    timestamp: "2026-10-30T09:00:00Z",
    session_id: "s-001",
    parent_action_id: null,
    supersedes: null,
    is_current: true,
  },
  {
    id: "a-002",
    actor: "antigravity",
    action_type: "decide",
    summary: "Adopted Linear/Raycast dark OKLCH aesthetic and React Flow",
    files: ["ui/src/globals.css", "ui/src/components/graph/KnoxGraphCanvas.tsx"],
    tags: ["ui", "design-system", "oklch"],
    confidence: 0.9,
    timestamp: "2026-10-30T09:10:00Z",
    session_id: "s-001",
    parent_action_id: "a-001",
    supersedes: null,
    is_current: true,
  },
  {
    id: "a-003",
    actor: "human",
    action_type: "plan",
    summary: "Create consumer-grade desktop application for Knox v1.2.0",
    files: ["v1.2.0.md"],
    tags: ["planning", "roadmap"],
    confidence: 1.0,
    timestamp: "2026-10-30T08:30:00Z",
    session_id: "s-001",
    parent_action_id: null,
    supersedes: null,
    is_current: true,
  },
  {
    id: "a-004",
    actor: "cursor",
    action_type: "debug",
    summary: "cargo check on knox-desktop passes with 0 warnings",
    files: ["src-tauri/Cargo.toml"],
    tags: ["build", "cargo"],
    confidence: 0.85,
    timestamp: "2026-10-30T09:20:00Z",
    session_id: "s-001",
    parent_action_id: "a-002",
    supersedes: null,
    is_current: true,
  },
];

let demoConfigState: KnoxConfig = {
  kg_path: "~/.knox/knox.db",
  session_timeout_seconds: 1800,
  global_mode: true,
  model_profile: "off",
  model_endpoint: null,
  model_api_key_masked: null,
  embedding_model: null,
  chat_model: null,
  allow_cloud_egress: false,
  stray_db_prompted: false,
};

export const DemoAPI = {
  async getStatus(): Promise<StatusReport> {
    return {
      total_actions: 42,
      total_sessions: 5,
      projects_tracked: 2,
      last_action_timestamp: new Date().toISOString(),
      actions_by_actor: { gemini: 24, cursor: 12, human: 6 },
      actions_by_type: { write: 20, decide: 10, plan: 8, debug: 4 },
    };
  },

  async queryActions(params: {
    search?: string | null;
    project?: string | null;
    filePath?: string | null;
    file_path?: string | null;
    actor?: string | null;
    actionType?: string | null;
    action_type?: string | null;
    since?: string | null;
    currentOnly?: boolean | null;
    current_only?: boolean | null;
    limit?: number | null;
    significance?: string | null;
    isResolved?: boolean | null;
    is_resolved?: boolean | null;
  }): Promise<QueryResult> {
    let filtered = [...mockActions];
    const actionType = params.actionType ?? params.action_type;
    if (actionType) {
      const targetType = actionType.toLowerCase();
      filtered = filtered.filter((a) => a.action_type.toLowerCase() === targetType);
    }
    const currentOnly = params.currentOnly ?? params.current_only;
    if (currentOnly === true) {
      filtered = filtered.filter((a) => a.is_current);
    }
    if (params.significance) {
      filtered = filtered.filter((a) => (a.significance || "major") === params.significance);
    }
    const isResolved = params.isResolved ?? params.is_resolved;
    if (typeof isResolved === "boolean") {
      filtered = filtered.filter((a) => (a.is_resolved ?? true) === isResolved);
    }
    return {
      results: filtered,
      total_count: filtered.length,
      has_more: false,
    };
  },

  async getAction(id: string): Promise<KnoxAction | null> {
    return mockActions.find((a) => a.id === id) || null;
  },

  async getActionDeltas(_actionId: string): Promise<ActionDelta[]> {
    return [];
  },

  async getGraphData(_currentOnly?: boolean, _limit?: number): Promise<KnoxAction[]> {
    return mockActions;
  },

  async updateAction(params: UpdateActionPayload): Promise<KnoxAction> {
    const idx = mockActions.findIndex((a) => a.id === params.id);
    if (idx !== -1) {
      mockActions[idx] = {
        ...mockActions[idx],
        ...params,
        relations: params.relations ?? mockActions[idx].relations,
      };
      return mockActions[idx];
    }
    throw new Error("Action not found in mock");
  },

  async listenDbChanged(_callback: () => void): Promise<() => void> {
    return () => {};
  },

  async ingestTranscript(_path: string): Promise<IngestReport> {
    return {
      actions_imported: 7,
      files_touched: 3,
      sessions_created: 1,
      duplicates_skipped: 0,
      tool_detected: "antigravity",
    };
  },

  async ingestRawTranscript(
    _content: string,
    actorOverride?: string
  ): Promise<IngestReport> {
    return {
      actions_imported: 4,
      files_touched: 2,
      sessions_created: 1,
      duplicates_skipped: 0,
      tool_detected: actorOverride || "generic",
    };
  },

  async previewTranscript(params: {
    path?: string;
    content?: string;
  }): Promise<IngestPreview> {
    return {
      tool_detected: params.path?.includes("claude") ? "claude" : "antigravity",
      total_actions: 5,
      plans_count: 2,
      writes_count: 2,
      debugs_count: 1,
      decisions_count: 0,
      files_touched: ["src/lib.rs", "src/main.rs"],
      duplicates_count: 0,
      sample_actions: [],
    };
  },

  async ingestGitHistory(
    _projectPath: string,
    _maxCommits?: number
  ): Promise<IngestReport> {
    return {
      actions_imported: 15,
      files_touched: 8,
      sessions_created: 1,
      duplicates_skipped: 0,
      tool_detected: "git",
    };
  },

  async detectLocalTranscripts(
    _projectPath?: string
  ): Promise<DetectedTranscript[]> {
    return [
      {
        path: "fixtures/transcript_antigravity.jsonl",
        source: "Antigravity",
        size_bytes: 4200,
        last_modified: new Date().toISOString(),
        estimated_actions: 6,
      },
    ];
  },

  async initProject(path: string): Promise<string> {
    return `Initialized Knox in ${path}`;
  },

  async getProjects(): Promise<Project[]> {
    return [
      {
        id: "p-001",
        name: "Knox",
        path: "/demo/knox-workspace",
        created_at: new Date().toISOString(),
        egress: false,
      },
    ];
  },

  async setProjectEgress(_projectId: string, _allowed: boolean): Promise<void> {
    return;
  },

  async scanStaged(_project?: string): Promise<ScanReport> {
    return {
      human_edits_detected: 0,
      actions_recorded: 0,
      files_scanned: ["src/lib.rs", "src/main.rs"],
      diff_stat: " 2 files changed, 10 insertions(+), 2 deletions(-)",
    };
  },

  async installHook(_path: string): Promise<string> {
    return "Installed hook";
  },

  async uninstallHook(_path: string): Promise<string> {
    return "Uninstalled hook";
  },

  async getKnoxMd(_path: string): Promise<string | null> {
    return null;
  },

  async getHookStatus(_path: string): Promise<boolean> {
    return false;
  },

  async runDoctor(_project?: string): Promise<DoctorReport> {
    return {
      empty_rate: 0.0,
      empty_breakdown: { no_records: 0, no_match: 0, out_of_scope: 0 },
      zombie_sessions: 0,
      top_rejected_edge_types: [],
      promotion_candidates: [],
      db_size_bytes: 102400,
      wal_size_bytes: 0,
      page_count: 25,
      page_size: 4096,
      integrity_check: "ok",
      schema_version: 10,
      relation_coverage: 1.0,
      bound_models: ["mock"],
    };
  },

  async startSession(actor: string, project?: string): Promise<Session> {
    return {
      id: "mock-sess-001",
      actor,
      project: project || null,
      started_at: new Date().toISOString(),
      ended_at: null,
      is_open: true,
    };
  },

  async endSession(sessionId: string): Promise<Session> {
    return {
      id: sessionId,
      actor: "gemini",
      project: null,
      started_at: new Date().toISOString(),
      ended_at: new Date().toISOString(),
      is_open: false,
    };
  },

  async getSessions(_limit?: number): Promise<Session[]> {
    return [
      {
        id: "s-001",
        actor: "gemini",
        project: "knox",
        started_at: new Date().toISOString(),
        ended_at: null,
        is_open: true,
      },
    ];
  },

  async getConfig(): Promise<KnoxConfig> {
    return { ...demoConfigState };
  },

  async updateConfig(params: {
    sessionTimeoutSeconds?: number;
    globalMode?: boolean;
    kgPath?: string;
    modelProfile?: string;
    modelEndpoint?: string | null;
    modelApiKey?: string | null;
    embeddingModel?: string | null;
    chatModel?: string | null;
    allowCloudEgress?: boolean;
    strayDbPrompted?: boolean;
  }): Promise<KnoxConfig> {
    demoConfigState = {
      ...demoConfigState,
      ...(params.kgPath !== undefined && { kg_path: params.kgPath }),
      ...(params.sessionTimeoutSeconds !== undefined && {
        session_timeout_seconds: params.sessionTimeoutSeconds,
      }),
      ...(params.globalMode !== undefined && { global_mode: params.globalMode }),
      ...(params.modelProfile !== undefined && { model_profile: params.modelProfile }),
      ...(params.modelEndpoint !== undefined && { model_endpoint: params.modelEndpoint }),
      ...(params.modelApiKey !== undefined && {
        model_api_key_masked: params.modelApiKey ? "••••••••" : null,
      }),
      ...(params.embeddingModel !== undefined && { embedding_model: params.embeddingModel }),
      ...(params.chatModel !== undefined && { chat_model: params.chatModel }),
      ...(params.allowCloudEgress !== undefined && {
        allow_cloud_egress: params.allowCloudEgress,
      }),
      ...(params.strayDbPrompted !== undefined && {
        stray_db_prompted: params.strayDbPrompted,
      }),
    };
    return { ...demoConfigState };
  },

  async saveConfig(config: KnoxConfig): Promise<KnoxConfig> {
    return config;
  },

  async scanStrayDatabases(): Promise<StrayDatabaseDto[]> {
    return [];
  },

  async consolidateStrayDatabase(path: string): Promise<ConsolidationReport> {
    return {
      source_path: path,
      target_path: "~/.knox/knox.db",
      projects_moved: 1,
      sessions_moved: 1,
      actions_moved: 5,
      actions_skipped: 0,
      edges_moved: 3,
    };
  },

  async relocateDatabase(newDir: string): Promise<KnoxConfig> {
    return {
      kg_path: `${newDir}/knox.db`,
      session_timeout_seconds: 1800,
      global_mode: true,
      model_profile: "off",
      model_endpoint: null,
      model_api_key_masked: null,
      embedding_model: null,
      chat_model: null,
      allow_cloud_egress: false,
      stray_db_prompted: true,
    };
  },

  async testModelConnection(draft: ModelSettingsDto): Promise<ModelTestResultDto> {
    return {
      success: true,
      latency_ms: 45,
      embedding_ok: true,
      embedding_dim: 384,
      answer_preview: `[Demo] Connection operational with profile ${draft.profile}`,
      error: null,
    };
  },

  async checkLocalDaemons(): Promise<LocalDaemonStatus[]> {
    return [
      { port: 11434, is_online: true, name: "Ollama" },
      { port: 1234, is_online: false, name: "LM Studio" },
      { port: 8080, is_online: false, name: "LocalAI" },
    ];
  },

  async askKnox(
    question: string,
    _project?: string | null,
    _filePath?: string | null,
    _history?: AskTurn[] | null,
    _maxHops?: number | null,
    _reasoningMode?: string | null,
    _enableThinking?: boolean | null,
    _attachments?: import("@/types/knox").ChatAttachment[] | null
  ): Promise<AskResultDto> {
    const qLower = question.toLowerCase();
    let answer =
      "Based on project memory and recorded decisions, SQLite was chosen as Knox's primary storage engine because it provides zero-daemon embedded persistence with ACID guarantees and FTS5 full-text search without requiring external infrastructure.";
    let citations = [
      {
        action_id: "a-001",
        summary: "Initialize Knox knowledge graph with SQLite schema",
        file: "src/storage/db.rs",
      },
      {
        action_id: "a-002",
        summary: "Decide on WAL mode and busy timeout for concurrent access",
        file: "src/storage/mod.rs",
      },
    ];

    if (qLower.includes("doubt") || qLower.includes("question") || qLower.includes("unresolved")) {
      answer =
        "The project tracks open doubts regarding multi-process lock contention under high write volume. While WAL mode enables concurrent readers, write operations remain serialized through SQLite's single writer lock.";
      citations = [
        {
          action_id: "a-003",
          summary: "Question write contention under multi-agent swarm activity",
          file: "src/storage/sessions.rs",
        },
      ];
    } else if (qLower.includes("model") || qLower.includes("profile") || qLower.includes("ai")) {
      answer =
        "Knox implements a 4-tier model engine (Off, Mock, Local, Cloud). Out-of-the-box it operates with zero inference (Clean-Machine promise). When configured for Local inference, it connects to Ollama on localhost:11434 with zero egress.";
      citations = [
        {
          action_id: "a-004",
          summary: "Implement ModelRouter with strict cloud zero-egress enforcement",
          file: "src/models/router.rs",
        },
      ];
    }

    return {
      question,
      answer,
      citations,
      citations_count: citations.length,
      model: demoConfigState.model_profile === "off" ? "heuristic-v2.1" : demoConfigState.model_profile,
      latency_ms: 68,
      candidates_evaluated: mockActions.length,
      grounded: true,
      confidence: 0.94,
      hops_executed: 1,
      strategy: "deterministic",
      stopped_reason: "agent_finished",
      graph_edges: citations.length >= 2
        ? [
            {
              from_id: citations[0].action_id,
              to_id: citations[1].action_id,
              edge_type: "implements",
              category: "causal",
              provenance: "EXTRACTED",
            },
          ]
        : [],
      reasoning_trace: [
        {
          hop: 0,
          thought: "Retrieved initial seed decisions matching the question.",
          tool: "seed_retrieval",
          summary: `Seeded ${citations.length} node(s).`,
          nodes_added: citations.slice(0, 1).map((c) => c.action_id),
          edges_added: [],
          latency_ms: 12,
        },
        {
          hop: 1,
          thought: "Expanding connected causal and code graph neighbors.",
          tool: "expand_neighbors",
          summary: `Expanded 1 seed(s): +${Math.max(0, citations.length - 1)} node(s).`,
          nodes_added: citations.slice(1).map((c) => c.action_id),
          edges_added:
            citations.length >= 2
              ? [
                  {
                    from_id: citations[0].action_id,
                    to_id: citations[1].action_id,
                    edge_type: "implements",
                    category: "causal",
                    provenance: "EXTRACTED",
                  },
                ]
              : [],
          latency_ms: 24,
        },
      ],
    };
  },

  async cancelAskKnox(): Promise<void> {},

  async subscribeAskHops(
    _onHop: (step: import("@/types/knox").ReasoningStepDto) => void
  ): Promise<() => void> {
    return () => {};
  },

  async getDbStats(): Promise<DbStats> {
    return {
      db_size_bytes: 4200000,
      wal_size_bytes: 131072,
      page_count: 1024,
      page_size: 4096,
      total_actions: 42,
      total_sessions: 5,
      total_relations: 18,
      total_edges: 24,
      schema_version: 11,
    };
  },

  async runDbIntegrity(): Promise<string> {
    return "ok";
  },

  async runDbVacuum(): Promise<string> {
    return "Database vacuum completed successfully.";
  },

  async revealDbFolder(): Promise<void> {},

  async openFileDialog(_options?: {
    name?: string;
    extensions?: string[];
  }): Promise<string | null> {
    return null;
  },

  async openFolderDialog(): Promise<string | null> {
    return null;
  },

  async revealInExplorer(path: string): Promise<void> {
    console.info("[DemoAPI] revealInExplorer:", path);
  },

  async detectMcpConfigs(): Promise<DetectedMcpApp[]> {
    return [
      {
        id: "cursor",
        name: "Cursor",
        category: "ide",
        file_path: "~/.cursor/mcp.json",
        exists: true,
        is_configured: false,
        format: "standard",
        last_modified: "2026-10-30 14:20:00 UTC",
        is_custom: false,
      },
      {
        id: "claude-desktop",
        name: "Claude Desktop",
        category: "ide",
        file_path: "%APPDATA%\\Claude\\claude_desktop_config.json",
        exists: true,
        is_configured: false,
        format: "standard",
        last_modified: "2026-10-29 11:15:00 UTC",
        is_custom: false,
      },
      {
        id: "antigravity",
        name: "Antigravity / Gemini CLI",
        category: "ide",
        file_path: "~/.gemini/config/mcp_config.json",
        exists: true,
        is_configured: true,
        format: "standard",
        last_modified: "2026-10-31 09:12:00 UTC",
        is_custom: false,
      },
    ];
  },

  async deepScanMcpConfigs(): Promise<DetectedMcpApp[]> {
    return this.detectMcpConfigs();
  },

  async inspectCustomMcpConfig(filePath: string): Promise<DetectedMcpApp> {
    return {
      id: "custom-mock",
      name: "Custom App",
      category: "custom",
      file_path: filePath,
      exists: true,
      is_configured: false,
      format: "standard",
      last_modified: new Date().toISOString(),
      is_custom: true,
    };
  },

  async injectMcpConfig(_filePath: string, _useSystemCommand?: boolean): Promise<boolean> {
    return true;
  },

  async removeMcpConfig(_filePath: string): Promise<boolean> {
    return true;
  },

  async listenMcpScanLogs(_callback: (log: McpScanLog) => void): Promise<() => void> {
    return () => {};
  },

  async recordQuickThought(params: {
    summary: string;
    category?: "doubt" | "minor_decision" | "major_decision" | "thought";
    actor?: string;
    contextSummary?: string;
    files?: string[];
    project?: string;
  }): Promise<string> {
    const mockId = `mock-action-${Date.now()}`;
    const category = params.category || "thought";
    mockActions.unshift({
      id: mockId,
      actor: params.actor || "human",
      action_type:
        category === "doubt"
          ? "doubt"
          : category.includes("decision")
          ? "decide"
          : "dialogue",
      summary: params.summary,
      files: params.files || [],
      tags: [category],
      confidence: 1.0,
      timestamp: new Date().toISOString(),
      session_id: null,
      parent_action_id: null,
      supersedes: null,
      is_current: true,
      significance: params.category === "major_decision" ? "major" : "minor",
      is_resolved: params.category !== "doubt",
      context_summary: params.contextSummary || null,
      project_id: params.project || null,
    });
    return mockId;
  },

  async resolveDoubt(params: {
    doubtId: string;
    resolutionNote: string;
    resolverActionId?: string;
  }): Promise<boolean> {
    const target = mockActions.find((a) => a.id === params.doubtId);
    if (target) {
      target.is_resolved = true;
      target.resolution_note = params.resolutionNote;
    }
    return true;
  },

  async getTokenLedgerSummary(
    _profile?: string | null,
    _repoPath?: string | null
  ): Promise<LedgerSummary> {
    return {
      total_calls: 0,
      total_schema_tax: 0,
      total_write_tokens: 0,
      total_read_tokens: 0,
      total_avoided_file_tokens_est: 0,
      net_tokens_saved_est: 0,
      net_positive_sessions: 0,
      net_negative_sessions: 0,
      is_estimated_savings: true,
    };
  },

  async getRecentSpans(
    _profile?: string | null,
    _limit?: number,
    _repoPath?: string | null
  ): Promise<OtelSpan[]> {
    return [];
  },

  async scanCodeLayer(
    _repoPath: string,
    _profile?: string | null,
    _cluster?: boolean
  ): Promise<ImportReceipt> {
    return {
      nodes_upserted: 0,
      edges_upserted: 0,
      bridge_edges_extracted: 0,
      bridge_edges_inferred: 0,
      soft_invalidated: 0,
    };
  },

  async getCodeLayerGraph(
    _profile?: string | null,
    _repoPath?: string | null,
    _maxNodes?: number
  ): Promise<CodeLayerSnapshot> {
    return {
      files: [],
      symbols: [],
      code_edges: [],
      bridge_edges: [],
    };
  },

  async explainNode(target: string, _maxNodes?: number): Promise<ExplainResult> {
    const act = mockActions.find((a) => a.id === target);
    if (!act) {
      return {
        id: target,
        action_type: "",
        actor: "",
        summary: "",
        degree: 0,
        incoming_count: 0,
        outgoing_count: 0,
        connections: [],
        truncated: false,
        reason: "not_found",
      };
    }
    const outgoing = mockActions
      .filter((a) => a.parent_action_id === act.id)
      .map((a) => ({
        direction: "out" as const,
        target_id: a.id,
        summary: a.summary,
        action_type: a.action_type,
        edge_type: "caused_by",
        provenance: "EXTRACTED",
      }));
    const incoming = act.parent_action_id
      ? mockActions
          .filter((a) => a.id === act.parent_action_id)
          .map((a) => ({
            direction: "in" as const,
            target_id: a.id,
            summary: a.summary,
            action_type: a.action_type,
            edge_type: "implements",
            provenance: "INFERRED",
          }))
      : [];
    const connections = [...outgoing, ...incoming];
    return {
      id: act.id,
      action_type: act.action_type,
      actor: act.actor,
      summary: act.summary,
      source: act.files[0] ?? null,
      degree: connections.length,
      incoming_count: incoming.length,
      outgoing_count: outgoing.length,
      connections,
      truncated: false,
    };
  },

  async tracePath(
    from: string,
    to: string,
    _depth?: number,
    _maxNodes?: number
  ): Promise<TracePathResult> {
    const fromAct = mockActions.find((a) => a.id === from);
    const toAct = mockActions.find((a) => a.id === to);
    if (!fromAct || !toAct) {
      return {
        target_id: from,
        to_id: to,
        direction: "path",
        depth: 0,
        chain: [],
        markdown: `No causal path found between \`${from}\` and \`${to}\`.`,
        truncated: false,
        reason: !fromAct ? "from_not_found" : "to_not_found",
      };
    }
    const chain = [
      {
        id: fromAct.id,
        action_type: fromAct.action_type,
        summary: fromAct.summary,
        actor: fromAct.actor,
        files: fromAct.files,
        timestamp: fromAct.timestamp,
        edge_type: "implements",
        provenance: "EXTRACTED",
      },
      ...(toAct.id !== fromAct.id
        ? [
            {
              id: toAct.id,
              action_type: toAct.action_type,
              summary: toAct.summary,
              actor: toAct.actor,
              files: toAct.files,
              timestamp: toAct.timestamp,
            },
          ]
        : []),
    ];
    return {
      target_id: from,
      to_id: to,
      direction: "path",
      depth: Math.max(0, chain.length - 1),
      chain,
      markdown:
        chain.length > 1
          ? `Shortest path from \`${from}\` to \`${to}\` (${chain.length - 1} hop):\n  ${from} --implements [EXTRACTED]--> ${to}`
          : `Same node: \`${from}\``,
      truncated: false,
    };
  },
};

