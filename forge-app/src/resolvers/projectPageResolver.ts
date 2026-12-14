import Resolver from '@forge/resolver';
import {
  optionalString,
  parseCsvOrJsonArray,
  parseDecisionKind,
  parseRelationType,
  requireString,
} from '../actions/schemas';
import { ForgeConfluenceAdapter } from '../adapters/forgeConfluenceAdapter';
import { ForgeJiraAdapter } from '../adapters/forgeJiraAdapter';
import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage';
import { DecisionEngine, type SeedDemoResult } from '../domain/decisionEngine';
import {
  type FrameworkPackName,
  GuardrailMatcher,
} from '../domain/guardrailMatcher';
import { IngestEngine, type IngestToolName } from '../domain/ingestEngine';
import { RosterEngine } from '../domain/rosterEngine';
import { createAndLinkTicket } from '../domain/ticketLink';
import { exportProjectBundle, importProjectBundle } from '../domain/transfer';
import type {
  ConfluencePort,
  CreatedJiraIssue,
  JiraPort,
  JiraUserSummary,
  KnoxDecision,
  RosterMember,
  RosterRole,
  StoragePort,
  TraceResult,
} from '../domain/types';

export interface ProjectPageDeps {
  storage: StoragePort;
  jira: JiraPort;
  confluence: ConfluencePort;
  decisions: DecisionEngine;
  roster: RosterEngine;
  guardrails?: GuardrailMatcher;
  ingest?: IngestEngine;
}

type ResolverPayload = Record<string, unknown>;

export function createProjectPageHandlers(deps: ProjectPageDeps) {
  const guardrails = deps.guardrails ?? new GuardrailMatcher(deps.storage);
  const ingest = deps.ingest ?? new IngestEngine(deps.storage, deps.decisions);

  return {
    listDecisions: async (payload: ResolverPayload): Promise<KnoxDecision[]> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      return deps.decisions.listDecisions({ projectKey });
    },

    traceLineage: async (payload: ResolverPayload): Promise<TraceResult> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const decisionId = requireString(payload.decisionId, 'decisionId');
      return deps.decisions.traceLineage(projectKey, decisionId);
    },

    seedDemoData: async (payload: ResolverPayload): Promise<SeedDemoResult> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      return deps.decisions.seedDemoProject(projectKey);
    },

    importConfluenceAdr: async (payload: ResolverPayload): Promise<KnoxDecision> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const pageId = requireString(payload.pageId, 'pageId');
      const actor = optionalString(payload.actor) ?? 'project-page-user';
      return deps.decisions.importConfluenceAdr(
        projectKey,
        pageId,
        actor,
        deps.confluence,
      );
    },

    listRosterMembers: async (payload: ResolverPayload): Promise<RosterMember[]> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      return deps.roster.listMembers(projectKey);
    },

    searchAssignableUsers: async (
      payload: ResolverPayload,
    ): Promise<JiraUserSummary[]> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const query = String(payload.query ?? '').trim();
      return deps.jira.searchAssignableUsers(projectKey, query);
    },

    addRosterMember: async (payload: ResolverPayload): Promise<RosterMember> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const accountId = String(payload.accountId ?? '').trim();
      const displayName = String(payload.displayName ?? '').trim();
      const role = String(payload.role ?? '').trim() as RosterRole;
      const ownedPathsRaw = payload.ownedPaths;
      const ownedPaths =
        typeof ownedPathsRaw === 'string'
          ? ownedPathsRaw.split(',').map((p) => p.trim())
          : Array.isArray(ownedPathsRaw)
            ? ownedPathsRaw.map((p) => String(p).trim())
            : [];

      if (!accountId || !displayName || !role) {
        throw new Error('accountId, displayName, and role are required');
      }

      return deps.roster.addMember({
        projectKey,
        accountId,
        displayName,
        avatarUrl:
          typeof payload.avatarUrl === 'string' ? payload.avatarUrl : null,
        role,
        ownedPaths,
      });
    },

    removeRosterMember: async (payload: ResolverPayload): Promise<{ ok: true }> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const accountId = requireString(payload.accountId, 'accountId');
      await deps.roster.removeMember(projectKey, accountId);
      return { ok: true };
    },

    suggestAssignee: async (
      payload: ResolverPayload,
    ): Promise<RosterMember | null> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const decisionId = requireString(payload.decisionId, 'decisionId');
      return deps.roster.suggestAssigneeForDecision(projectKey, decisionId);
    },

    createTicketFromDecision: async (
      payload: ResolverPayload,
    ): Promise<CreatedJiraIssue> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const decisionId = requireString(payload.decisionId, 'decisionId');
      const { created } = await createAndLinkTicket(
        { decisions: deps.decisions, roster: deps.roster },
        {
          projectKey,
          decisionId,
          actor: optionalString(payload.actor) ?? 'forge-ui',
          issueType: optionalString(payload.issueType),
          assigneeAccountId: optionalString(payload.assigneeAccountId) ?? null,
          summaryOverride: optionalString(payload.summaryOverride),
        },
      );
      return created;
    },

    getProjectIssueTypes: async (
      payload: ResolverPayload,
    ): Promise<{ issueTypes: string[] }> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const details = await deps.jira.getProjectDetails(projectKey);
      return { issueTypes: details.issueTypes };
    },

    loadProjectGraph: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const [decisions, relations, roster] = await Promise.all([
        deps.decisions.listDecisions({ projectKey }),
        deps.storage.listRelations(projectKey),
        deps.roster.listMembers(projectKey),
      ]);
      return { decisions, relations, roster };
    },

    queryActions: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      return deps.storage.queryActions({
        projectKey,
        text: optionalString(payload.text),
        file: optionalString(payload.file),
        actor: optionalString(payload.actor),
        since: optionalString(payload.since),
        kind: payload.kind ? parseDecisionKind(payload.kind) : undefined,
        currentOnly: typeof payload.currentOnly === 'boolean' ? payload.currentOnly : undefined,
        isResolved: typeof payload.isResolved === 'boolean' ? payload.isResolved : undefined,
        significance:
          payload.significance === 'major' || payload.significance === 'minor'
            ? payload.significance
            : undefined,
        symbols: parseCsvOrJsonArray(payload.symbols),
        tags: parseCsvOrJsonArray(payload.tags),
        cursor: optionalString(payload.cursor),
        limit: typeof payload.limit === 'number' ? payload.limit : undefined,
      });
    },

    getStatusReport: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      return deps.storage.getStatusReport(projectKey);
    },

    recordDecision: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      return deps.decisions.recordDecision({
        projectKey,
        actor: optionalString(payload.actor) ?? 'forge-ui',
        kind: parseDecisionKind(payload.kind ?? 'decide'),
        summary: requireString(payload.summary, 'summary'),
        rationale: optionalString(payload.rationale) ?? null,
        issueKey: optionalString(payload.issueKey) ?? null,
        rejectedAlternatives: parseCsvOrJsonArray(payload.rejectedAlternatives),
        files: parseCsvOrJsonArray(payload.files),
        tags: parseCsvOrJsonArray(payload.tags),
        symbols: parseCsvOrJsonArray(payload.symbols),
        contextSummary: optionalString(payload.contextSummary) ?? null,
        significance: payload.significance === 'minor' ? 'minor' : 'major',
        supersedesId: optionalString(payload.supersedesId) ?? null,
        relatedToId: optionalString(payload.relatedToId) ?? null,
        relationType: parseRelationType(payload.relationType),
      });
    },

    updateDecision: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const id = requireString(payload.id, 'id');
      return deps.decisions.updateDecision({
        projectKey,
        id,
        summary: optionalString(payload.summary),
        kind: payload.kind ? parseDecisionKind(payload.kind) : undefined,
        rationale:
          payload.rationale === null ? null : optionalString(payload.rationale),
        rejectedAlternatives:
          payload.rejectedAlternatives !== undefined
            ? parseCsvOrJsonArray(payload.rejectedAlternatives)
            : undefined,
        files:
          payload.files !== undefined
            ? parseCsvOrJsonArray(payload.files)
            : undefined,
        tags:
          payload.tags !== undefined
            ? parseCsvOrJsonArray(payload.tags)
            : undefined,
        symbols:
          payload.symbols !== undefined
            ? parseCsvOrJsonArray(payload.symbols)
            : undefined,
        contextSummary:
          payload.contextSummary === null
            ? null
            : optionalString(payload.contextSummary),
        significance:
          payload.significance === 'major' || payload.significance === 'minor'
            ? payload.significance
            : undefined,
        isResolved:
          typeof payload.isResolved === 'boolean' ? payload.isResolved : undefined,
        resolutionNote:
          payload.resolutionNote === null
            ? null
            : optionalString(payload.resolutionNote),
      });
    },

    resolveDoubt: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const decisionId = requireString(payload.decisionId, 'decisionId');
      const resolutionNote = requireString(payload.resolutionNote, 'resolutionNote');
      return deps.decisions.resolveDoubt(projectKey, decisionId, resolutionNote);
    },

    deleteDecision: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const id = requireString(payload.id, 'id');
      await deps.decisions.deleteDecision(projectKey, id);
      return { ok: true as const };
    },

    waiveGuardrail: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const decisionId = requireString(payload.decisionId, 'decisionId');
      const waivedBy = optionalString(payload.waivedBy) ?? 'forge-ui';
      const waiveReason = requireString(payload.waiveReason, 'waiveReason');
      return guardrails.waiveGuardrail(
        projectKey,
        decisionId,
        waivedBy,
        waiveReason,
        optionalString(payload.issueKey) ?? null,
      );
    },

    applyFrameworkPack: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const pack = requireString(payload.pack, 'pack') as FrameworkPackName;
      const actor = optionalString(payload.actor) ?? 'forge-ui';
      return guardrails.applyFrameworkPack(projectKey, pack, actor, deps.decisions);
    },

    askProjectMemory: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const question = requireString(payload.question, 'question');
      return deps.decisions.askProjectMemory(projectKey, question);
    },

    checkGuardrails: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const files = parseCsvOrJsonArray(payload.files) ?? [];
      return guardrails.checkFiles(
        projectKey,
        files,
        optionalString(payload.intent) ?? '',
        optionalString(payload.issueKey),
      );
    },

    previewIngest: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const raw = requireString(payload.raw, 'raw');
      const toolHint = (optionalString(payload.toolHint) ?? 'auto') as IngestToolName;
      return ingest.previewIngest(
        projectKey,
        raw,
        toolHint,
        optionalString(payload.actorOverride),
      );
    },

    commitIngest: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const raw = requireString(payload.raw, 'raw');
      const toolHint = (optionalString(payload.toolHint) ?? 'auto') as IngestToolName;
      return ingest.commitIngest(
        projectKey,
        raw,
        toolHint,
        optionalString(payload.actorOverride),
      );
    },

    exportBundle: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      return exportProjectBundle(projectKey, deps.storage);
    },

    importBundle: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const bundle = payload.bundle as Record<string, unknown>;
      return importProjectBundle(projectKey, bundle, deps.storage, deps.decisions);
    },
  };
}

export type ProjectPageHandlers = ReturnType<typeof createProjectPageHandlers>;

export function createProjectPageResolver(deps: ProjectPageDeps) {
  const handlers = createProjectPageHandlers(deps);
  const resolver = new Resolver();

  for (const [name, fn] of Object.entries(handlers) as Array<
    [keyof ProjectPageHandlers, ProjectPageHandlers[keyof ProjectPageHandlers]]
  >) {
    resolver.define(name, async (req: { payload: ResolverPayload }) => fn(req.payload));
  }

  return resolver.getDefinitions();
}

function defaultDeps(): ProjectPageDeps {
  const storage = new ForgeSqlStorageAdapter();
  const jira = new ForgeJiraAdapter();
  const confluence = new ForgeConfluenceAdapter();
  return {
    storage,
    jira,
    confluence,
    decisions: new DecisionEngine(storage),
    roster: new RosterEngine(storage, jira),
  };
}

export const handler = createProjectPageResolver(defaultDeps());