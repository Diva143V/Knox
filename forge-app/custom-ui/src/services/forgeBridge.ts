import { invoke, view } from '@forge/bridge';
import type { KnoxCapabilities } from '../../../src/domain/authPolicy';
import type {
  AskResult,
  CreatedJiraIssue,
  DecisionFilter,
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
import type {
  CheckDiffInput,
  CheckDiffResult,
  IngestPreviewPayload,
  KnoxUiPort,
  MultiSourceIndexPayload,
  ProjectGraphPayload,
  WebhookInfoPayload,
} from './port';

async function callResolver<T>(
  name: string,
  payload: Record<string, unknown>,
): Promise<T> {
  return (await invoke(name, payload)) as T;
}

export class ForgeBridgeAdapter implements KnoxUiPort {
  async getProjectKey(): Promise<string> {
    const ctx = (await view.getContext()) as {
      extension?: { project?: { key?: string } };
      platformContext?: { projectKey?: string };
    };
    return ctx.extension?.project?.key ?? ctx.platformContext?.projectKey ?? 'KNOX';
  }

  loadProjectGraph(projectKey: string) {
    return callResolver<ProjectGraphPayload>('loadProjectGraph', { projectKey });
  }
  queryActions(filter: DecisionFilter) {
    return callResolver<QueryActionsResult>('queryActions', { ...filter });
  }
  getStatusReport(projectKey: string) {
    return callResolver<StatusReport>('getStatusReport', { projectKey });
  }
  seedDemoData(projectKey: string) {
    return callResolver<{ seededCount: number; alreadySeeded: boolean }>('seedDemoData', { projectKey });
  }
  clearDemoData(projectKey: string) {
    return callResolver<{ deletedCount: number; removedRosterCount: number }>('clearDemoData', { projectKey });
  }
  recordDecision(input: RecordDecisionInput) {
    return callResolver<KnoxDecision>('recordDecision', { ...input });
  }
  updateDecision(input: UpdateDecisionInput) {
    return callResolver<KnoxDecision>('updateDecision', { ...input });
  }
  resolveDoubt(projectKey: string, decisionId: string, resolutionNote: string) {
    return callResolver<KnoxDecision>('resolveDoubt', { projectKey, decisionId, resolutionNote });
  }
  deleteDecision(projectKey: string, id: string) {
    return callResolver<{ ok: true }>('deleteDecision', { projectKey, id });
  }
  traceLineage(projectKey: string, decisionId: string) {
    return callResolver<TraceResult>('traceLineage', { projectKey, decisionId });
  }
  waiveGuardrail(input: {
    projectKey: string;
    decisionId: string;
    waivedBy?: string;
    waiveReason: string;
    issueKey?: string;
  }) {
    return callResolver<KnoxDecision>('waiveGuardrail', input);
  }
  applyFrameworkPack(projectKey: string, pack: string) {
    return callResolver<KnoxDecision[]>('applyFrameworkPack', { projectKey, pack });
  }
  askProjectMemory(projectKey: string, question: string) {
    return callResolver<AskResult>('askProjectMemory', { projectKey, question });
  }
  checkGuardrails(projectKey: string, files: string[], intent = '') {
    return callResolver<GuardrailCheckResult>('checkGuardrails', { projectKey, files, intent });
  }
  searchAssignableUsers(projectKey: string, query: string) {
    return callResolver<JiraUserSummary[]>('searchAssignableUsers', { projectKey, query });
  }
  addRosterMember(input: {
    projectKey: string;
    accountId: string;
    displayName: string;
    role: RosterRole;
    ownedPaths: string[];
  }) {
    return callResolver<RosterMember>('addRosterMember', input);
  }
  removeRosterMember(projectKey: string, accountId: string) {
    return callResolver<{ ok: true }>('removeRosterMember', { projectKey, accountId });
  }
  getProjectIssueTypes(projectKey: string) {
    return callResolver<{ issueTypes: string[] }>('getProjectIssueTypes', { projectKey });
  }
  async suggestAssignee(projectKey: string, decisionId: string): Promise<RosterMember | null> {
    const res = await callResolver<RosterMember | Record<string, never> | null>('suggestAssignee', {
      projectKey,
      decisionId,
    });
    return res && 'accountId' in res && res.accountId ? (res as RosterMember) : null;
  }
  createTicketFromDecision(input: {
    projectKey: string;
    decisionId: string;
    issueType?: string;
    assigneeAccountId?: string | null;
    summaryOverride?: string;
  }) {
    return callResolver<CreatedJiraIssue>('createTicketFromDecision', input);
  }
  importConfluenceAdr(projectKey: string, pageId: string) {
    return callResolver<KnoxDecision>('importConfluenceAdr', { projectKey, pageId });
  }
  previewIngest(projectKey: string, raw: string, toolHint = 'auto') {
    return callResolver<IngestPreviewPayload>('previewIngest', { projectKey, raw, toolHint });
  }
  commitIngest(projectKey: string, raw: string, toolHint = 'auto') {
    return callResolver<IngestPreviewPayload & { storedCount: number }>('commitIngest', {
      projectKey,
      raw,
      toolHint,
    });
  }
  exportBundle(projectKey: string) {
    return callResolver<Record<string, unknown>>('exportBundle', { projectKey });
  }
  importBundle(projectKey: string, bundle: Record<string, unknown>) {
    return callResolver<{ importedDecisions: number }>('importBundle', { projectKey, bundle });
  }
  getCurrentCapabilities(projectKey: string) {
    return callResolver<KnoxCapabilities>('getCurrentCapabilities', { projectKey });
  }
  reassignIssue(projectKey: string, issueKey: string, assigneeAccountId: string) {
    return callResolver<{ ok: true }>('reassignIssue', {
      projectKey,
      issueKey,
      assigneeAccountId,
    });
  }
  checkDiff(input: CheckDiffInput) {
    return callResolver<CheckDiffResult>('checkDiff', { ...input });
  }
  getWebhookInfo() {
    return callResolver<WebhookInfoPayload>('getWebhookInfo', {});
  }
  indexJiraIssues(input: {
    projectKey: string;
    issueKey?: string;
    jql?: string;
    limit?: number;
    dryRun?: boolean;
  }) {
    return callResolver<MultiSourceIndexPayload>('indexJiraIssues', { ...input });
  }
  indexConfluenceSource(input: {
    projectKey: string;
    pageIdOrUrl?: string;
    spaceKey?: string;
    limit?: number;
    dryRun?: boolean;
  }) {
    return callResolver<MultiSourceIndexPayload>('indexConfluenceSource', { ...input });
  }
}
