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
  AuthPolicy,
  AuthorizationError,
  type KnoxCapabilities,
  type KnoxCapability,
  validateRosterRole,
} from '../domain/authPolicy';
import { parseConfluencePageId } from '../domain/confluenceUrl';
import { DecisionEngine, type SeedDemoResult } from '../domain/decisionEngine';
import {
  type FrameworkPackName,
  GuardrailMatcher,
} from '../domain/guardrailMatcher';
import { IngestEngine, type IngestToolName } from '../domain/ingestEngine';
import { createJiraProjectAccess } from '../domain/jiraProjectAccess';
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
  StoragePort,
  TraceResult,
} from '../domain/types';

export interface ProjectPageDeps {
  storage: StoragePort;
  jira: JiraPort;
  confluence: ConfluencePort;
  decisions: DecisionEngine;
  roster: RosterEngine;
  auth: AuthPolicy;
  guardrails?: GuardrailMatcher;
  ingest?: IngestEngine;
}

type ResolverPayload = Record<string, unknown>;
export type HandlerContext = { accountId?: string };

export function createProjectPageHandlers(deps: ProjectPageDeps) {
  const guardrails = deps.guardrails ?? new GuardrailMatcher(deps.storage);
  const ingest = deps.ingest ?? new IngestEngine(deps.storage, deps.decisions);
  const { auth } = deps;

  function requireMutatingAccountId(ctx?: HandlerContext): string {
    const accountId = ctx?.accountId?.trim();
    if (!accountId) {
      throw new AuthorizationError('Authenticated accountId is required');
    }
    return accountId;
  }

  async function authorizeRead(
    payload: ResolverPayload,
    ctx: HandlerContext | undefined,
  ): Promise<{ accountId: string; projectKey: string }> {
    const projectKey = requireString(payload.projectKey, 'projectKey');
    const accountId = auth.requireAccountId(ctx?.accountId);
    await auth.requireCapability(projectKey, accountId, 'read');
    return { projectKey, accountId };
  }

  async function authorize(
    payload: ResolverPayload,
    ctx: HandlerContext | undefined,
    capability: KnoxCapability,
    mutating: boolean,
  ): Promise<{ accountId: string; projectKey: string }> {
    const projectKey = requireString(payload.projectKey, 'projectKey');
    const accountId = mutating
      ? requireMutatingAccountId(ctx)
      : auth.requireAccountId(ctx?.accountId);
    await auth.requireCapability(projectKey, accountId, capability);
    return { projectKey, accountId };
  }

  return {
    listDecisions: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<KnoxDecision[]> => {
      const { projectKey } = await authorizeRead(payload, ctx);
      return deps.decisions.listDecisions({ projectKey });
    },

    traceLineage: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<TraceResult> => {
      const { projectKey } = await authorizeRead(payload, ctx);
      const decisionId = requireString(payload.decisionId, 'decisionId');
      return deps.decisions.traceLineage(projectKey, decisionId);
    },

    seedDemoData: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<SeedDemoResult> => {
      const { projectKey } = await authorize(payload, ctx, 'mutateDecisions', true);
      const result = await deps.decisions.seedDemoProject(projectKey);
      if (!result.alreadySeeded) {
        // Team & Permissions showcase members (Policy Owner / Question Resolver / contributor)
        const demoRoster = [
          {
            accountId: 'demo-alex',
            displayName: 'Alex Chen',
            role: 'guardrail_owner' as const,
            ownedPaths: ['forge-app/src/adapters/*'],
          },
          {
            accountId: 'demo-priya',
            displayName: 'Priya Shah',
            role: 'doubt_resolver' as const,
            ownedPaths: ['forge-app/src/domain/*'],
          },
          {
            accountId: 'demo-sam',
            displayName: 'Sam Ortiz',
            role: 'contributor' as const,
            ownedPaths: ['forge-app/custom-ui/*'],
          },
        ];
        for (const member of demoRoster) {
          await deps.roster.addMember({
            projectKey,
            accountId: member.accountId,
            displayName: member.displayName,
            role: member.role,
            ownedPaths: member.ownedPaths,
          });
        }
      }
      return result;
    },

    importConfluenceAdr: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<KnoxDecision> => {
      const { projectKey, accountId } = await authorize(
        payload,
        ctx,
        'mutateDecisions',
        true,
      );
      const pageId = parseConfluencePageId(requireString(payload.pageId, 'pageId'));
      return deps.decisions.importConfluenceAdr(
        projectKey,
        pageId,
        accountId,
        deps.confluence,
      );
    },

    listRosterMembers: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<RosterMember[]> => {
      const { projectKey } = await authorizeRead(payload, ctx);
      return deps.roster.listMembers(projectKey);
    },

    searchAssignableUsers: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<JiraUserSummary[]> => {
      const { projectKey } = await authorizeRead(payload, ctx);
      const query = String(payload.query ?? '').trim();
      return deps.jira.searchAssignableUsers(projectKey, query);
    },

    addRosterMember: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<RosterMember> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const accountId = requireMutatingAccountId(ctx);
      await auth.requireAddRosterMember(projectKey, accountId);

      const memberAccountId = String(payload.accountId ?? '').trim();
      const displayName = String(payload.displayName ?? '').trim();
      const role = validateRosterRole(payload.role);
      const ownedPaths = parseCsvOrJsonArray(payload.ownedPaths);

      if (!memberAccountId || !displayName) {
        throw new Error('accountId and displayName are required');
      }

      return deps.roster.addMember({
        projectKey,
        accountId: memberAccountId,
        displayName,
        avatarUrl:
          typeof payload.avatarUrl === 'string' ? payload.avatarUrl : null,
        role,
        ownedPaths,
      });
    },

    removeRosterMember: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<{ ok: true }> => {
      const { projectKey } = await authorize(payload, ctx, 'manageRoster', true);
      const accountId = requireString(payload.accountId, 'accountId');
      await deps.roster.removeMember(projectKey, accountId);
      return { ok: true };
    },

    suggestAssignee: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<RosterMember | null> => {
      const { projectKey } = await authorizeRead(payload, ctx);
      const decisionId = requireString(payload.decisionId, 'decisionId');
      return deps.roster.suggestAssigneeForDecision(projectKey, decisionId);
    },

    createTicketFromDecision: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<CreatedJiraIssue> => {
      const { projectKey, accountId } = await authorize(
        payload,
        ctx,
        'mutateDecisions',
        true,
      );
      const decisionId = requireString(payload.decisionId, 'decisionId');
      const { created } = await createAndLinkTicket(
        { decisions: deps.decisions, roster: deps.roster },
        {
          projectKey,
          decisionId,
          actor: accountId,
          issueType: optionalString(payload.issueType),
          assigneeAccountId: optionalString(payload.assigneeAccountId) ?? null,
          summaryOverride: optionalString(payload.summaryOverride),
        },
      );
      return created;
    },

    getProjectIssueTypes: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<{ issueTypes: string[] }> => {
      const { projectKey } = await authorizeRead(payload, ctx);
      const details = await deps.jira.getProjectDetails(projectKey);
      return { issueTypes: details.issueTypes };
    },

    loadProjectGraph: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey } = await authorizeRead(payload, ctx);
      const [decisions, relations, roster] = await Promise.all([
        deps.decisions.listDecisions({ projectKey }),
        deps.storage.listRelations(projectKey),
        deps.roster.listMembers(projectKey),
      ]);
      return { decisions, relations, roster };
    },

    queryActions: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey } = await authorizeRead(payload, ctx);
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

    getStatusReport: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey } = await authorizeRead(payload, ctx);
      return deps.storage.getStatusReport(projectKey);
    },

    recordDecision: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey, accountId } = await authorize(
        payload,
        ctx,
        'mutateDecisions',
        true,
      );
      return deps.decisions.recordDecision({
        projectKey,
        actor: accountId,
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

    updateDecision: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey } = await authorize(payload, ctx, 'mutateDecisions', true);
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

    resolveDoubt: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey } = await authorize(payload, ctx, 'resolveDoubts', true);
      const decisionId = requireString(payload.decisionId, 'decisionId');
      const resolutionNote = requireString(payload.resolutionNote, 'resolutionNote');
      return deps.decisions.resolveDoubt(projectKey, decisionId, resolutionNote);
    },

    deleteDecision: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey } = await authorize(payload, ctx, 'deleteDecisions', true);
      const id = requireString(payload.id, 'id');
      await deps.decisions.deleteDecision(projectKey, id);
      return { ok: true as const };
    },

    waiveGuardrail: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey, accountId } = await authorize(
        payload,
        ctx,
        'waiveGuardrails',
        true,
      );
      const decisionId = requireString(payload.decisionId, 'decisionId');
      const waiveReason = requireString(payload.waiveReason, 'waiveReason');
      return guardrails.waiveGuardrail(
        projectKey,
        decisionId,
        accountId,
        waiveReason,
        optionalString(payload.issueKey) ?? null,
      );
    },

    applyFrameworkPack: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey, accountId } = await authorize(
        payload,
        ctx,
        'mutateDecisions',
        true,
      );
      const pack = requireString(payload.pack, 'pack') as FrameworkPackName;
      return guardrails.applyFrameworkPack(projectKey, pack, accountId, deps.decisions);
    },

    askProjectMemory: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey } = await authorizeRead(payload, ctx);
      const question = requireString(payload.question, 'question');
      return deps.decisions.askProjectMemory(projectKey, question);
    },

    checkGuardrails: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey } = await authorizeRead(payload, ctx);
      const files = parseCsvOrJsonArray(payload.files) ?? [];
      return guardrails.checkFiles(
        projectKey,
        files,
        optionalString(payload.intent) ?? '',
        optionalString(payload.issueKey),
      );
    },

    previewIngest: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey } = await authorizeRead(payload, ctx);
      const raw = requireString(payload.raw, 'raw');
      const toolHint = (optionalString(payload.toolHint) ?? 'auto') as IngestToolName;
      return ingest.previewIngest(
        projectKey,
        raw,
        toolHint,
        optionalString(payload.actorOverride),
      );
    },

    commitIngest: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey, accountId } = await authorize(
        payload,
        ctx,
        'mutateDecisions',
        true,
      );
      const raw = requireString(payload.raw, 'raw');
      const toolHint = (optionalString(payload.toolHint) ?? 'auto') as IngestToolName;
      return ingest.commitIngest(
        projectKey,
        raw,
        toolHint,
        optionalString(payload.actorOverride) ?? accountId,
      );
    },

    exportBundle: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey } = await authorize(payload, ctx, 'importExport', true);
      return exportProjectBundle(projectKey, deps.storage);
    },

    importBundle: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey, accountId } = await authorize(
        payload,
        ctx,
        'importExport',
        true,
      );
      const caps = await auth.resolveCapabilities(projectKey, accountId);
      const bundle = payload.bundle as Record<string, unknown>;
      return importProjectBundle(projectKey, bundle, deps.storage, deps.decisions, {
        importRoster: caps.canManageRoster,
      });
    },

    getCurrentCapabilities: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const accountId = auth.requireAccountId(ctx?.accountId);
      const caps = await auth.resolveCapabilities(projectKey, accountId);
      return {
        ...caps,
        canWaiveGuardrail: caps.canWaiveGuardrails,
        canDeleteDecision: caps.canDeleteDecisions,
        canCreateTicket: caps.canMutateDecisions || caps.canManageRoster,
      };
    },

    reassignIssue: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      await authorize(payload, ctx, 'mutateDecisions', true);
      const issueKey = requireString(payload.issueKey, 'issueKey');
      const assigneeAccountId = requireString(payload.assigneeAccountId, 'assigneeAccountId');
      await deps.jira.reassignIssue(issueKey, assigneeAccountId);
      return { ok: true as const };
    },

    checkDiff: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey } = await authorizeRead(payload, ctx);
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
        return { ...result, repositorySlug, prNumber };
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

    getWebhookInfo: async (_payload: ResolverPayload) => ({
      url: null,
      configured: false,
    }),

    indexJiraIssues: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const dryRun = Boolean(payload.dryRun);
      const { projectKey } = dryRun
        ? await authorizeRead(payload, ctx)
        : await authorize(payload, ctx, 'mutateDecisions', true);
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

    indexConfluenceSource: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const dryRun = Boolean(payload.dryRun);
      const { projectKey } = dryRun
        ? await authorizeRead(payload, ctx)
        : await authorize(payload, ctx, 'mutateDecisions', true);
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
      async (req: { payload: ResolverPayload; context?: HandlerContext }) =>
        fn(req.payload, req.context),
    );
  }

  return resolver.getDefinitions();
}

function defaultDeps(): ProjectPageDeps {
  const storage = new ForgeSqlStorageAdapter();
  const jira = new ForgeJiraAdapter();
  const confluence = new ForgeConfluenceAdapter();
  const access = createJiraProjectAccess(jira);
  return {
    storage,
    jira,
    confluence,
    decisions: new DecisionEngine(storage),
    roster: new RosterEngine(storage, jira),
    auth: new AuthPolicy(storage, access),
  };
}

export const handler = createProjectPageResolver(defaultDeps());