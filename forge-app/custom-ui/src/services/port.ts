import type { KnoxCapabilities } from '../../../src/domain/authPolicy';
import type {
  AskResult,
  CreatedJiraIssue,
  DecisionFilter,
  DecisionKind,
  DecisionRelation,
  GuardrailCheckResult,
  JiraUserSummary,
  KnoxDecision,
  QueryActionsResult,
  RecordDecisionInput,
  RosterMember,
  RosterRole,
  StatusReport,
  TraceResult,
  UpdateDecisionInput,
} from '../../../src/domain/types';

export type DecisionRecordInput = RecordDecisionInput;
export type DecisionUpdateInput = UpdateDecisionInput;

export interface CheckDiffInput {
  projectKey: string;
  diff?: string;
  files?: string[];
  commitSha?: string;
  repositorySlug?: string;
  prNumber?: number;
  issueKey?: string;
}

export interface CheckDiffResult extends GuardrailCheckResult {
  parsedFiles: string[];
  commitSha: string | null;
  repositorySlug: string | null;
  prNumber: number | null;
}

export interface WebhookInfoPayload {
  url: string | null;
  configured: boolean;
}

export interface ProjectGraphPayload {
  decisions: KnoxDecision[];
  relations: DecisionRelation[];
  roster: RosterMember[];
}

export interface IngestPreviewPayload {
  detectedFormat: string;
  totalParsed: number;
  countsByKind: Record<DecisionKind, number>;
  duplicateCount: number;
  filesTouched: string[];
  entries: Array<{
    kind: DecisionKind;
    actor: string;
    summary: string;
    files: string[];
    confidence: number;
    ruleId: string;
  }>;
}

/**
 * Frontend-to-backend seam implemented by ForgeBridgeAdapter (in Jira) and
 * DemoBridgeAdapter (for local `vite dev` preview and unit tests).
 */
export interface MultiSourceIndexPayload {
  source: 'jira' | 'confluence';
  scannedCount: number;
  storedCount: number;
  dryRun: boolean;
  createdIds: string[];
  summaries: string[];
}

export interface KnoxUiPort {
  getProjectKey(): Promise<string>;
  loadProjectGraph(projectKey: string): Promise<ProjectGraphPayload>;
  queryActions(filter: DecisionFilter): Promise<QueryActionsResult>;
  getStatusReport(projectKey: string): Promise<StatusReport>;
  seedDemoData(projectKey: string): Promise<{ seededCount: number; alreadySeeded: boolean }>;
  clearDemoData(projectKey: string): Promise<{ deletedCount: number; removedRosterCount: number }>;
  recordDecision(input: RecordDecisionInput): Promise<KnoxDecision>;
  updateDecision(input: UpdateDecisionInput): Promise<KnoxDecision>;
  resolveDoubt(projectKey: string, decisionId: string, resolutionNote: string): Promise<KnoxDecision>;
  deleteDecision(projectKey: string, id: string): Promise<{ ok: true }>;
  traceLineage(projectKey: string, decisionId: string): Promise<TraceResult>;
  waiveGuardrail(input: {
    projectKey: string;
    decisionId: string;
    waivedBy?: string;
    waiveReason: string;
    issueKey?: string;
  }): Promise<KnoxDecision>;
  applyFrameworkPack(projectKey: string, pack: string): Promise<KnoxDecision[]>;
  askProjectMemory(projectKey: string, question: string): Promise<AskResult>;
  checkGuardrails(projectKey: string, files: string[], intent?: string): Promise<GuardrailCheckResult>;
  searchAssignableUsers(projectKey: string, query: string): Promise<JiraUserSummary[]>;
  addRosterMember(input: {
    projectKey: string;
    accountId: string;
    displayName: string;
    role: RosterRole;
    ownedPaths: string[];
  }): Promise<RosterMember>;
  removeRosterMember(projectKey: string, accountId: string): Promise<{ ok: true }>;
  getProjectIssueTypes(projectKey: string): Promise<{ issueTypes: string[] }>;
  suggestAssignee(projectKey: string, decisionId: string): Promise<RosterMember | null>;
  createTicketFromDecision(input: {
    projectKey: string;
    decisionId: string;
    issueType?: string;
    assigneeAccountId?: string | null;
    summaryOverride?: string;
  }): Promise<CreatedJiraIssue>;
  importConfluenceAdr(projectKey: string, pageId: string): Promise<KnoxDecision>;
  previewIngest(projectKey: string, raw: string, toolHint?: string): Promise<IngestPreviewPayload>;
  commitIngest(projectKey: string, raw: string, toolHint?: string): Promise<IngestPreviewPayload & { storedCount: number }>;
  exportBundle(projectKey: string): Promise<Record<string, unknown>>;
  importBundle(projectKey: string, bundle: Record<string, unknown>): Promise<{ importedDecisions: number }>;
  getCurrentCapabilities(projectKey: string): Promise<KnoxCapabilities>;
  reassignIssue(projectKey: string, issueKey: string, assigneeAccountId: string): Promise<{ ok: true }>;
  checkDiff(input: CheckDiffInput): Promise<CheckDiffResult>;
  getWebhookInfo(): Promise<WebhookInfoPayload>;
  indexJiraIssues(input: {
    projectKey: string;
    issueKey?: string;
    jql?: string;
    limit?: number;
    dryRun?: boolean;
  }): Promise<MultiSourceIndexPayload>;
  indexConfluenceSource(input: {
    projectKey: string;
    pageIdOrUrl?: string;
    spaceKey?: string;
    limit?: number;
    dryRun?: boolean;
  }): Promise<MultiSourceIndexPayload>;
}
