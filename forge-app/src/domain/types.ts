/**
 * Core domain types and seam interfaces for Knox for Atlassian Forge.
 *
 * This module owns zero Forge SDK dependencies so every domain module can be
 * exercised deterministically through in-memory adapters or Forge runtime adapters.
 */

export type DecisionKind = 'decide' | 'doubt' | 'guardrail' | 'note';

export type DecisionSignificance = 'major' | 'minor';

export type RelationType =
  | 'depends_on'
  | 'implements'
  | 'verifies'
  | 'resolves'
  | 'contradicts'
  | 'supersedes'
  | 'relates_to';

export type RosterRole =
  | 'guardrail_owner'
  | 'doubt_resolver'
  | 'reviewer'
  | 'contributor';

export type CapabilityRole =
  | 'admin'
  | 'guardrail_owner'
  | 'doubt_resolver'
  | 'contributor'
  | 'code_reviewer'
  | 'viewer';

export interface CapabilitySet {
  role: CapabilityRole;
  canManageRoster: boolean;
  canWaiveGuardrail: boolean;
  canDeleteDecision: boolean;
  canMutateDecisions: boolean;
  canCreateTicket: boolean;
}

export interface JiraPermissions {
  administerProjects: boolean;
  createIssues: boolean;
  assignIssues: boolean;
}

export interface KnoxDecision {
  id: string;
  projectKey: string;
  issueKey: string | null;
  actor: string;
  kind: DecisionKind;
  summary: string;
  rationale: string | null;
  rejectedAlternatives: string[];
  files: string[];
  tags: string[];
  symbols?: string[];
  contextSummary?: string | null;
  significance?: DecisionSignificance;
  confidence?: number | null;
  commitSha?: string | null;
  repositorySlug?: string | null;
  prNumber?: number | null;
  sessionId?: string | null;
  seenCount?: number;
  dedupeKey?: string | null;
  waivedBy?: string | null;
  waiveReason?: string | null;
  waivedIssueKey?: string | null;
  isCurrent: boolean;
  isResolved: boolean;
  resolutionNote: string | null;
  confluencePageId: string | null;
  createdAt: string;
}

export interface DecisionRelation {
  id: string;
  projectKey: string;
  sourceId: string;
  targetId: string;
  relationType: RelationType;
}

export interface KnoxSession {
  id: string;
  projectKey: string;
  actor: string;
  task: string | null;
  startedAt: string;
  endedAt: string | null;
  isOpen: boolean;
}

export interface RosterMember {
  projectKey: string;
  accountId: string;
  displayName: string;
  avatarUrl: string | null;
  role: RosterRole;
  ownedPaths: string[];
  addedAt: string;
}

export interface RecordDecisionInput {
  projectKey: string;
  issueKey?: string | null;
  actor: string;
  kind: DecisionKind;
  summary: string;
  rationale?: string | null;
  rejectedAlternatives?: string[];
  files?: string[];
  tags?: string[];
  symbols?: string[];
  contextSummary?: string | null;
  significance?: DecisionSignificance;
  confidence?: number | null;
  commitSha?: string | null;
  repositorySlug?: string | null;
  prNumber?: number | null;
  sessionId?: string | null;
  dedupeKey?: string | null;
  supersedesId?: string | null;
  relatedToId?: string | null;
  relationType?: RelationType;
  confluencePageId?: string | null;
}

export interface UpdateDecisionInput {
  projectKey: string;
  id: string;
  summary?: string;
  kind?: DecisionKind;
  rationale?: string | null;
  rejectedAlternatives?: string[];
  files?: string[];
  tags?: string[];
  symbols?: string[];
  contextSummary?: string | null;
  significance?: DecisionSignificance;
  isCurrent?: boolean;
  isResolved?: boolean;
  resolutionNote?: string | null;
  waivedBy?: string | null;
  waiveReason?: string | null;
  waivedIssueKey?: string | null;
  repositorySlug?: string | null;
  prNumber?: number | null;
}

export interface DecisionFilter {
  projectKey: string;
  issueKey?: string;
  kind?: DecisionKind;
  currentOnly?: boolean;
  unresolvedOnly?: boolean;
  isResolved?: boolean;
  text?: string;
  file?: string;
  actor?: string;
  since?: string;
  symbols?: string[];
  tags?: string[];
  significance?: DecisionSignificance;
  cursor?: string;
  limit?: number;
}

export interface QueryActionsResult {
  items: KnoxDecision[];
  totalCount: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export interface KnowledgeGap {
  query: string;
  count: number;
  lastAskedAt: string;
  emptyReason: string | null;
}

export interface GuardrailHealth {
  active: number;
  waived: number;
  total: number;
}

export interface OwnershipCoverage {
  unownedFiles: string[];
  ownerCount: number;
}

export interface StatusReport {
  projectKey: string;
  totalDecisions: number;
  currentDecisions: number;
  openDoubts: number;
  resolvedDoubts: number;
  activeGuardrails: number;
  supersededCount: number;
  openSessions: number;
  totalSessions: number;
  rosterCount: number;
  byActor: Record<string, number>;
  byKind: Record<string, number>;
  recentActivityByDay: Array<{ date: string; count: number }>;
  topFiles: Array<{ file: string; count: number }>;
  knowledgeGaps: KnowledgeGap[];
  guardrailHealth: GuardrailHealth;
  ownershipCoverage: OwnershipCoverage;
}

export interface TraceResult {
  root: KnoxDecision;
  ancestors: KnoxDecision[];
  descendants: KnoxDecision[];
  relations: DecisionRelation[];
}

export interface AskResult {
  answer: string;
  citations: KnoxDecision[];
}

export interface GuardrailFinding {
  decision: KnoxDecision;
  reason: string;
  matchedFiles: string[];
  matchedRejectedAlternatives: string[];
  severity: 'blocker' | 'warning';
  waived?: boolean;
}

export interface GuardrailCheckResult {
  passed: boolean;
  findings: GuardrailFinding[];
  unmatchedFiles?: string[];
  coverage?: 'full' | 'partial' | 'none';
  truncated?: boolean;
}

export interface JiraUserSummary {
  accountId: string;
  displayName: string;
  avatarUrl: string | null;
  active: boolean;
}

export interface JiraProjectSummary {
  key: string;
  name: string;
  issueTypes: string[];
}

export interface CreateJiraIssueInput {
  projectKey: string;
  summary: string;
  issueType: string;
  assigneeAccountId?: string | null;
  rationale?: string | null;
  rejectedAlternatives?: string[];
  files?: string[];
  sourceDecisionId?: string | null;
  parentIssueKey?: string | null;
}

export interface CreatedJiraIssue {
  id: string;
  key: string;
  url: string;
  assigneeAccountId: string | null;
}

export interface ConfluencePageSummary {
  id: string;
  title: string;
  spaceId: string | null;
  bodyText: string;
}

export interface JiraIndexedIssue {
  key: string;
  summary: string;
  descriptionText: string;
  commentsText: string;
  reporterName: string | null;
  updatedAt: string | null;
}

export interface QueryLogEntry {
  id: string;
  projectKey: string;
  query: string;
  resultCount: number;
  emptyReason: string | null;
  createdAt: string;
}

/**
 * Persistence seam implemented by both ForgeSqlStorageAdapter and InMemoryStorageAdapter.
 */
export interface StoragePort {
  ensureReady(): Promise<void>;
  saveDecision(decision: KnoxDecision): Promise<void>;
  getDecision(projectKey: string, id: string): Promise<KnoxDecision | null>;
  updateDecision(input: UpdateDecisionInput): Promise<KnoxDecision | null>;
  listDecisions(filter: DecisionFilter): Promise<KnoxDecision[]>;
  queryActions(filter: DecisionFilter): Promise<QueryActionsResult>;
  getStatusReport(projectKey: string): Promise<StatusReport>;
  findDedupeCandidate(
    projectKey: string,
    dedupeKey: string,
    sinceIso?: string,
  ): Promise<KnoxDecision | null>;
  bumpSeenCount(projectKey: string, id: string): Promise<void>;
  recordQueryLog(entry: QueryLogEntry): Promise<void>;
  listQueryLogs(projectKey: string, limit?: number): Promise<QueryLogEntry[]>;
  /** Current Knox decisions that carry a Jira issue key (cross-project). */
  listIssueLinkedDecisions(): Promise<KnoxDecision[]>;
  markSuperseded(projectKey: string, id: string): Promise<void>;
  deleteDecision(projectKey: string, id: string): Promise<void>;
  resolveDecisionDoubt(
    projectKey: string,
    id: string,
    resolutionNote: string,
  ): Promise<KnoxDecision | null>;
  linkIssueToDecision(projectKey: string, id: string, issueKey: string): Promise<void>;

  saveRelation(relation: DecisionRelation): Promise<void>;
  listRelations(projectKey: string): Promise<DecisionRelation[]>;

  startSession(session: KnoxSession): Promise<void>;
  findOpenSession(projectKey: string, actor: string): Promise<KnoxSession | null>;
  endSession(projectKey: string, sessionId: string, endedAt: string): Promise<KnoxSession | null>;
  listRecentSessions(projectKey: string, limit?: number): Promise<KnoxSession[]>;

  upsertRosterMember(member: RosterMember): Promise<void>;
  removeRosterMember(projectKey: string, accountId: string): Promise<void>;
  listRosterMembers(projectKey: string): Promise<RosterMember[]>;
}

/**
 * Jira REST integration seam implemented by ForgeJiraAdapter and FakeJiraAdapter.
 */
export interface JiraPort {
  searchAssignableUsers(projectKey: string, query: string): Promise<JiraUserSummary[]>;
  getProjectDetails(projectKey: string): Promise<JiraProjectSummary>;
  /** Current Atlassian account for the invoking user (api.asUser). */
  getMyself(): Promise<JiraUserSummary>;
  getMyPermissions(projectKey: string): Promise<JiraPermissions>;
  countUserOpenIssues(projectKey: string, accountId: string): Promise<number>;
  createAndAssignIssue(input: CreateJiraIssueInput): Promise<CreatedJiraIssue>;
  reassignIssue(issueKey: string, assigneeAccountId: string): Promise<void>;
  addIssueComment(
    issueKey: string,
    bodyText: string,
    options?: { asApp?: boolean },
  ): Promise<void>;
  issueCommentExists(
    issueKey: string,
    needle: string,
    options?: { asApp?: boolean },
  ): Promise<boolean>;
  searchIssues(jql: string, limit?: number): Promise<JiraIndexedIssue[]>;
  getProjectPermissions(
    projectKey: string,
  ): Promise<{ browse: boolean; administer: boolean }>;
}

/**
 * Confluence REST integration seam implemented by ForgeConfluenceAdapter and FakeConfluenceAdapter.
 */
export interface ConfluencePort {
  getPage(pageId: string): Promise<ConfluencePageSummary>;
  listSpacePages(spaceKeyOrId: string, limit?: number): Promise<ConfluencePageSummary[]>;
}
