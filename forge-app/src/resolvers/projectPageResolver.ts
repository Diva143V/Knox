import { webTrigger } from '@forge/api';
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
import {
  assertCapability,
  type CapabilityKey,
  resolveCapabilities,
} from '../domain/authPolicy';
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
export type ResolverContext = { accountId?: string };

export function createProjectPageHandlers(deps: ProjectPageDeps) {
  const guardrails = deps.guardrails ?? new GuardrailMatcher(deps.storage);
  const ingest = deps.ingest ?? new IngestEngine(deps.storage, deps.decisions);

  async function resolveProjectCapabilities(
    projectKey: string,
    accountId: string | null,
  ) {
    const [permissions, roster] = await Promise.all([
      deps.jira.getMyPermissions(projectKey),
      deps.storage.listRosterMembers(projectKey),
    ]);
    return resolveCapabilities({ accountId, permissions }, roster);
  }

  async function requireCapability(
    projectKey: string,
    required: CapabilityKey,
    actionLabel: string,
    context?: ResolverContext,
  ): Promise<void> {
    const caps = await resolveProjectCapabilities(
      projectKey,
      context?.accountId?.trim() || null,
    );
    assertCapability(caps, required, actionLabel);
  }

  return {
    getCurrentCapabilities: async (
      payload: ResolverPayload,
      context?: ResolverContext,
    ) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      return resolveProjectCapabilities(projectKey, context?.accountId ?? null);
    },
    listDecisions: async (payload: ResolverPayload): Promise<KnoxDecision[]> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      return deps.decisions.listDecisions({ projectKey });
    },

    traceLineage: async (payload: ResolverPayload): Promise<TraceResult> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const decisionId = requireString(payload.decisionId, 'decisionId');
      return deps.decisions.traceLineage(projectKey, decisionId);
    },

    seedDemoData: async (
      payload: ResolverPayload,
      context?: ResolverContext,
    ): Promise<SeedDemoResult> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      await requireCapability(projectKey, 'canMutateDecisions', 'seed demo data', context);
      return deps.decisions.seedDemoProject(projectKey);
    },

    importConfluenceAdr: async (
      payload: ResolverPayload,
      context?: ResolverContext,
    ): Promise<KnoxDecision> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      await requireCapability(projectKey, 'canMutateDecisions', 'import Confluence ADR', context);
      const pageId = requireString(payload.pageId, 'pageId');
      const actor =
        context?.accountId?.trim() || optionalString(payload.actor) || 'project-page-user';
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

    addRosterMember: async (
      payload: ResolverPayload,
      context?: ResolverContext,
    ): Promise<RosterMember> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      await requireCapability(projectKey, 'canManageRoster', 'add roster member', context);
      const accountId = String(payload.accountId ?? '').trim();
      const displayName = String(payload.displayName ?? '').trim();
      const role = String(payload.role ?? '').trim() as RosterRole;
      const ownedPaths = parseCsvOrJsonArray(payload.ownedPaths);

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

    removeRosterMember: async (
      payload: ResolverPayload,
      context?: ResolverContext,
    ): Promise<{ ok: true }> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      await requireCapability(projectKey, 'canManageRoster', 'remove roster member', context);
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
      context?: ResolverContext,
    ): Promise<CreatedJiraIssue> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      await requireCapability(projectKey, 'canCreateTicket', 'create Jira ticket', context);
      const decisionId = requireString(payload.decisionId, 'decisionId');
      const { created } = await createAndLinkTicket(
        { decisions: deps.decisions, roster: deps.roster },
        {
          projectKey,
          decisionId,
          actor: context?.accountId?.trim() || optionalString(payload.actor) || 'forge-ui',
          issueType: optionalString(payload.issueType),
          assigneeAccountId: optionalString(payload.assigneeAccountId) ?? null,
          summaryOverride: optionalString(payload.summaryOverride),
        },
      );
      return created;
    },

    reassignIssue: async (
      payload: ResolverPayload,
      context?: ResolverContext,
    ): Promise<{ ok: true }> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      await requireCapability(projectKey, 'canCreateTicket', 'reassign Jira issue', context);
      const issueKey = requireString(payload.issueKey, 'issueKey');
      const assigneeAccountId = requireString(payload.assigneeAccountId, 'assigneeAccountId');
      await deps.jira.reassignIssue(issueKey, assigneeAccountId);
      return { ok: true };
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

    recordDecision: async (payload: ResolverPayload, context?: ResolverContext) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      await requireCapability(projectKey, 'canMutateDecisions', 'record decision', context);
      return deps.decisions.recordDecision({
        projectKey,
        actor: context?.accountId?.trim() || optionalString(payload.actor) || 'forge-ui',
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
        commitSha: optionalString(payload.commitSha) ?? null,
        repositorySlug: optionalString(payload.repositorySlug) ?? null,
        prNumber:
          typeof payload.prNumber === 'number' && Number.isFinite(payload.prNumber)
            ? payload.prNumber
            : null,
        supersedesId: optionalString(payload.supersedesId) ?? null,
        relatedToId: optionalString(payload.relatedToId) ?? null,
        relationType: parseRelationType(payload.relationType),
      });
    },

    updateDecision: async (payload: ResolverPayload, context?: ResolverContext) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      await requireCapability(projectKey, 'canMutateDecisions', 'update decision', context);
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
        repositorySlug:
          payload.repositorySlug === null
            ? null
            : optionalString(payload.repositorySlug),
        prNumber:
          payload.prNumber === null
            ? null
            : typeof payload.prNumber === 'number' && Number.isFinite(payload.prNumber)
              ? payload.prNumber
              : undefined,
      });
    },

    resolveDoubt: async (payload: ResolverPayload, context?: ResolverContext) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      await requireCapability(projectKey, 'canMutateDecisions', 'resolve doubt', context);
      const decisionId = requireString(payload.decisionId, 'decisionId');
      const resolutionNote = requireString(payload.resolutionNote, 'resolutionNote');
      return deps.decisions.resolveDoubt(projectKey, decisionId, resolutionNote);
    },

    deleteDecision: async (payload: ResolverPayload, context?: ResolverContext) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      await requireCapability(projectKey, 'canDeleteDecision', 'delete decision', context);
      const id = requireString(payload.id, 'id');
      await deps.decisions.deleteDecision(projectKey, id);
      return { ok: true as const };
    },

    waiveGuardrail: async (payload: ResolverPayload, context?: ResolverContext) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      await requireCapability(projectKey, 'canWaiveGuardrail', 'waive guardrail', context);
      const decisionId = requireString(payload.decisionId, 'decisionId');
      const waivedBy =
        context?.accountId?.trim() || optionalString(payload.waivedBy) || 'forge-ui';
      const waiveReason = requireString(payload.waiveReason, 'waiveReason');
      return guardrails.waiveGuardrail(
        projectKey,
        decisionId,
        waivedBy,
        waiveReason,
        optionalString(payload.issueKey) ?? null,
      );
    },

    applyFrameworkPack: async (payload: ResolverPayload, context?: ResolverContext) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      await requireCapability(projectKey, 'canMutateDecisions', 'apply framework pack', context);
      const pack = requireString(payload.pack, 'pack') as FrameworkPackName;
      const actor = context?.accountId?.trim() || optionalString(payload.actor) || 'forge-ui';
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

    checkDiff: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const diff = typeof payload.diff === 'string' ? payload.diff : '';
      const explicitFiles = parseCsvOrJsonArray(payload.files) ?? [];
      const commitSha = optionalString(payload.commitSha);
      const issueKey = optionalString(payload.issueKey);
      const repositorySlug = optionalString(payload.repositorySlug) ?? null;
      const prNumber =
        typeof payload.prNumber === 'number' && Number.isFinite(payload.prNumber)
          ? payload.prNumber
          : null;

      if (diff.trim()) {
        const result = await guardrails.checkDiff(projectKey, diff, commitSha, issueKey);
        return {
          ...result,
          repositorySlug,
          prNumber,
        };
      }

      const result = await guardrails.checkFiles(
        projectKey,
        explicitFiles,
        undefined,
        issueKey,
      );
      return {
        ...result,
        parsedFiles: explicitFiles,
        commitSha: commitSha ?? null,
        repositorySlug,
        prNumber,
      };
    },

    getWebhookInfo: async (
      _payload: ResolverPayload,
    ): Promise<{ url: string | null; configured: boolean }> => {
      try {
        const url = await webTrigger.getUrl('knox-git-webhook');
        return { url: url || null, configured: Boolean(url) };
      } catch {
        return { url: null, configured: false };
      }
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

    commitIngest: async (payload: ResolverPayload, context?: ResolverContext) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      await requireCapability(projectKey, 'canMutateDecisions', 'commit ingest', context);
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

    importBundle: async (payload: ResolverPayload, context?: ResolverContext) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      await requireCapability(projectKey, 'canMutateDecisions', 'import bundle', context);
      const bundle = payload.bundle as Record<string, unknown>;
      return importProjectBundle(projectKey, bundle, deps.storage, deps.decisions);
    },

    indexJiraIssues: async (payload: ResolverPayload, context?: ResolverContext) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const dryRun = Boolean(payload.dryRun);
      if (!dryRun) {
        await requireCapability(projectKey, 'canMutateDecisions', 'index Jira issues', context);
      }
      const limit =
        typeof payload.limit === 'number' && Number.isFinite(payload.limit)
          ? payload.limit
          : 20;
      return ingest.indexJiraIssues(
        projectKey,
        {
          issueKey: optionalString(payload.issueKey),
          jql: optionalString(payload.jql),
          limit,
        },
        deps.jira,
        dryRun,
      );
    },

    indexConfluenceSource: async (payload: ResolverPayload, context?: ResolverContext) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const dryRun = Boolean(payload.dryRun);
      if (!dryRun) {
        await requireCapability(
          projectKey,
          'canMutateDecisions',
          'index Confluence source',
          context,
        );
      }
      const limit =
        typeof payload.limit === 'number' && Number.isFinite(payload.limit)
          ? payload.limit
          : 20;
      return ingest.indexConfluenceSource(
        projectKey,
        {
          pageIdOrUrl: optionalString(payload.pageIdOrUrl),
          spaceKey: optionalString(payload.spaceKey),
          limit,
        },
        deps.confluence,
        dryRun,
      );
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
    resolver.define(
      name,
      async (req: { payload: ResolverPayload; context?: ResolverContext }) =>
        fn(req.payload, req.context),
    );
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