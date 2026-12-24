//! IPC / domain DTOs mirroring Knox Rust types (UI presets live in `./ui.ts`).

import type {
  KnoxSignificance,
  KnoxActionType,
  KnownKnoxActor,
} from "./domain";

export type { KnoxSignificance, KnoxActionType, KnownKnoxActor } from "./domain";
export {
  normalizeActionType,
  parseActionType,
  normalizeActor,
  normalizeSignificance,
  isKnoxSignificance,
  isKnoxActionType,
  isKnownKnoxActor,
  actionTypeSemantic,
  isOpenQuestionActionType,
} from "./domain";

export interface ActionRelation {
  target_id: string;
  relation_type: string;
}

export interface KnoxAction {
  id: string;
  /** Wire value may be any agent string; narrow with `isKnownKnoxActor` / `normalizeActor`. */
  actor: string | KnownKnoxActor;
  /** Prefer known types; unknown values remain as normalized strings from the API. */
  action_type: KnoxActionType | string;
  summary: string;
  files: string[];
  tags: string[];
  confidence: number | null;
  timestamp: string;
  session_id: string | null;
  parent_action_id: string | null;
  supersedes: string | null;
  is_current: boolean;
  // V2 Knowledge Graph Fields
  relations?: ActionRelation[];
  symbols?: string[];
  rationale?: string | null;
  rejected_alternatives?: string[];
  context_summary?: string | null;
  // V3 Cognitive Memory & Doubts Fields
  significance?: KnoxSignificance | string;
  is_resolved?: boolean;
  resolution_note?: string | null;
  // V4 Causal Code Delta Fields
  commit_sha?: string | null;
  delta_summary?: DeltaSummary | null;
  project_id?: string | null;
}

export interface DeltaSummary {
  total_files: number;
  lines_added: number;
  lines_deleted: number;
}

export type DeltaChangeType = "added" | "modified" | "deleted" | "renamed";

export interface ActionDelta {
  id: string;
  action_id: string;
  file_path: string;
  change_type: DeltaChangeType | string;
  old_path?: string | null;
  lines_added: number;
  lines_deleted: number;
  diff_hunk?: string | null;
  deleted_code?: string | null;
  deletion_reason?: string | null;
  created_at: string;
}

export interface Session {
  id: string;
  actor: string;
  project: string | null;
  started_at: string;
  ended_at: string | null;
  is_open: boolean;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  remote?: string | null;
  created_at: string;
  egress?: boolean;
}

export interface RecentProject {
  name: string;
  path: string;
}

export interface StatusReport {
  total_actions: number;
  total_sessions: number;
  projects_tracked: number;
  last_action_timestamp: string | null;
  actions_by_actor: Record<string, number>;
  actions_by_type: Record<string, number>;
}

export interface QueryResult {
  results: KnoxAction[];
  total_count: number;
  has_more: boolean;
}

export interface ScanReport {
  human_edits_detected: number;
  actions_recorded: number;
  files_scanned: string[];
  diff_stat: string | null;
}

export interface IngestReport {
  actions_imported: number;
  files_touched: number;
  sessions_created: number;
  duplicates_skipped?: number;
  tool_detected?: string;
}

export interface IngestPreview {
  tool_detected: string;
  total_actions: number;
  plans_count: number;
  writes_count: number;
  debugs_count: number;
  decisions_count: number;
  files_touched: string[];
  duplicates_count: number;
  sample_actions: KnoxAction[];
}

export interface DetectedTranscript {
  path: string;
  source: string;
  size_bytes: number;
  last_modified: string;
  estimated_actions: number;
}

export interface KnoxConfig {
  kg_path: string;
  session_timeout_seconds: number;
  global_mode: boolean;
  model_profile: string;
  model_endpoint?: string | null;
  model_api_key_masked?: string | null;
  embedding_model?: string | null;
  chat_model?: string | null;
  allow_cloud_egress: boolean;
  stray_db_prompted: boolean;
}

export interface DbStats {
  db_size_bytes: number;
  wal_size_bytes: number;
  page_count: number;
  page_size: number;
  total_actions: number;
  total_sessions: number;
  total_relations: number;
  total_edges: number;
  schema_version: number;
}

export interface StrayDatabaseDto {
  project_path: string;
  db_path: string;
  action_count: number;
}

export interface ConsolidationReport {
  source_path: string;
  target_path: string;
  projects_moved: number;
  sessions_moved: number;
  actions_moved: number;
  actions_skipped: number;
  edges_moved: number;
}

export interface ModelSettingsDto {
  profile: string;
  endpoint?: string | null;
  api_key?: string | null;
  embedding_model?: string | null;
  chat_model?: string | null;
  allow_cloud_egress: boolean;
}

export interface ModelTestResultDto {
  success: boolean;
  latency_ms: number;
  embedding_ok: boolean;
  embedding_dim: number;
  answer_preview?: string | null;
  error?: string | null;
}

export type McpSchemaFormat = "standard" | "nested_mcp" | "zed" | "custom";

export interface DetectedMcpApp {
  id: string;
  name: string;
  category: "ide" | "cli" | "extension" | "custom";
  file_path: string;
  exists: boolean;
  is_configured: boolean;
  format: McpSchemaFormat;
  last_modified: string | null;
  is_custom: boolean;
}

export type McpCommandMode = "absolute" | "system";

export type McpScanLogLevel = "info" | "scan" | "found" | "config" | "skip" | "error";

export interface McpScanLog {
  level: McpScanLogLevel;
  message: string;
  timestamp: string;
}

export interface McpResource {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpPromptArgument {
  name: string;
  description: string;
  required: boolean;
}

export interface McpPrompt {
  name: string;
  description: string;
  arguments?: McpPromptArgument[];
}

export interface UpdateActionPayload {
  id: string;
  summary?: string;
  action_type?: string;
  actor?: string;
  files?: string[];
  tags?: string[];
  symbols?: string[];
  rationale?: string | null;
  context_summary?: string | null;
  rejected_alternatives?: string[];
  significance?: KnoxSignificance | string;
  is_resolved?: boolean;
  resolution_note?: string | null;
  parent_action_id?: string | null;
  relations?: ActionRelation[];
  add_relations?: ActionRelation[];
  remove_relations?: string[];
}

export interface LocalDaemonStatus {
  port: number;
  is_online: boolean;
  name: string;
}

export interface AskTurn {
  role: string;
  content: string;
}

export interface AskCitationDto {
  action_id: string;
  summary: string;
  file?: string | null;
}

export interface HopEdge {
  from_id: string;
  to_id: string;
  edge_type: string;
  category: string;
  provenance?: string | null;
}

export interface ReasoningStepDto {
  hop: number;
  thought: string;
  tool: string;
  summary: string;
  nodes_added: string[];
  edges_added: HopEdge[];
  latency_ms: number;
}

export interface ChatAttachment {
  name: string;
  mime_type: string;
  kind: "image" | "text";
  content: string;
}

export interface AskResultDto {
  question: string;
  answer: string;
  citations: AskCitationDto[];
  citations_count: number;
  model: string;
  latency_ms: number;
  candidates_evaluated: number;
  grounded: boolean;
  confidence: number;
  reasoning_trace?: ReasoningStepDto[];
  hops_executed?: number;
  graph_edges?: HopEdge[];
  strategy?: string;
  stopped_reason?: string;
  thinking?: string | null;
}

export interface DoctorReport {
  empty_rate: number;
  empty_breakdown: {
    no_records: number;
    no_match: number;
    out_of_scope: number;
  };
  zombie_sessions: number;
  top_rejected_edge_types: [string, number][];
  promotion_candidates: {
    attempted_type: string;
    rejection_count: number;
    threshold: number;
    promotion_path: string;
  }[];
  db_size_bytes: number;
  wal_size_bytes: number;
  page_count: number;
  page_size: number;
  integrity_check: string;
  schema_version: number;
  relation_coverage: number;
  bound_models: string[];
}

export interface LedgerSummary {
  total_calls: number;
  total_schema_tax: number;
  total_write_tokens: number;
  total_read_tokens: number;
  total_avoided_file_tokens_est: number;
  net_tokens_saved_est: number;
  net_positive_sessions: number;
  net_negative_sessions: number;
  is_estimated_savings: boolean;
}

export interface OtelSpan {
  trace_id: string;
  span_id: string;
  timestamp: string;
  tool: string;
  profile_id: string;
  latency_ms: number;
  query_plan_ms: number;
  rows_returned: number;
  schema_tax: number;
  write_tokens: number;
  read_tokens: number;
  cache_hit: boolean;
  error: string | null;
}

export interface ImportReceipt {
  nodes_upserted: number;
  edges_upserted: number;
  bridge_edges_extracted: number;
  bridge_edges_inferred: number;
  soft_invalidated: number;
}

export interface CodeLayerFile {
  path: string;
  subsystem: string | null;
  closed_at: string | null;
}

export interface CodeLayerSymbol {
  key: string;
  file_path: string;
  name: string;
  kind: string;
  subsystem: string | null;
  closed_at: string | null;
}

export interface CodeLayerEdge {
  from_key: string;
  to_key: string;
  edge_type: string;
  provenance: "EXTRACTED" | "INFERRED";
}

export interface BridgeLayerEdge {
  action_id: string;
  target_key: string;
  edge_type: string;
  provenance: "EXTRACTED" | "INFERRED";
}

export interface CodeLayerSnapshot {
  files: CodeLayerFile[];
  symbols: CodeLayerSymbol[];
  code_edges: CodeLayerEdge[];
  bridge_edges: BridgeLayerEdge[];
}

export interface ExplainConnection {
  direction: "in" | "out" | string;
  target_id: string;
  summary: string;
  action_type: string;
  edge_type: string;
  provenance: string;
}

export interface ExplainResult {
  id: string;
  action_type: string;
  actor: string;
  summary: string;
  source?: string | null;
  degree: number;
  incoming_count: number;
  outgoing_count: number;
  connections: ExplainConnection[];
  truncated: boolean;
  reason?: string | null;
}

export interface TracePathStep {
  id: string;
  action_type: string;
  summary: string;
  actor: string;
  files: string[];
  timestamp: string;
  edge_type?: string | null;
  provenance?: string | null;
}

export interface TracePathResult {
  target_id?: string | null;
  to_id?: string | null;
  direction: string;
  depth?: number | null;
  chain?: TracePathStep[] | null;
  markdown: string;
  truncated: boolean;
  reason?: string | null;
}
