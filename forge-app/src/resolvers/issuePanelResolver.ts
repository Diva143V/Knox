import Resolver from '@forge/resolver';
import { optionalString, requireString } from '../actions/schemas';
import { ForgeJiraAdapter } from '../adapters/forgeJiraAdapter';
import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage';
import {
  AuthPolicy,
  AuthorizationError,
  resolveCapabilities,
} from '../domain/authPolicy';
import { DecisionEngine } from '../domain/decisionEngine';
import { GuardrailMatcher } from '../domain/guardrailMatcher';
import { createJiraProjectAccess } from '../domain/jiraProjectAccess';
import { RosterEngine } from '../domain/rosterEngine';
import { createAndLinkTicket } from '../domain/ticketLink';
import type {
  CapabilitySet,
  CreatedJiraIssue,
  GuardrailCheckResult,
  JiraPort,
  KnoxDecision,
  StoragePort,
} from '../domain/types';
import type { HandlerContext } from './projectPageResolver';

export interface IssuePanelDeps {
  storage: StoragePort;
  jira: JiraPort;
  decisions: DecisionEngine;
  guardrails: GuardrailMatcher;
  roster: RosterEngine;
  auth: AuthPolicy;
}

export interface IssuePanelContext {
  decisions: KnoxDecision[];
  openDoubts: KnoxDecision[];
  guardrails: GuardrailCheckResult;
  capabilities?: CapabilitySet;
}

type ResolverPayload = Record<string, unknown>;

export function createIssuePanelHandlers(deps: IssuePanelDeps) {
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

  async function authorizeMutate(
    payload: ResolverPayload,
    ctx: HandlerContext | undefined,
    capability: 'mutateDecisions' | 'resolveDoubts' | 'waiveGuardrails',
  ): Promise<{ accountId: string; projectKey: string }> {
    const projectKey = requireString(payload.projectKey, 'projectKey');
    const accountId = requireMutatingAccountId(ctx);
    await auth.requireCapability(projectKey, accountId, capability);
    return { projectKey, accountId };
  }

  return {
    loadIssueContext: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<IssuePanelContext> => {
      const { projectKey, accountId } = await authorizeRead(payload, ctx);
      const issueKey = requireString(payload.issueKey, 'issueKey');

      const [decisions, perms, roster] = await Promise.all([
        deps.decisions.listDecisions({ projectKey, issueKey }),
        deps.jira.getMyPermissions(projectKey).catch(() => ({
          administerProjects: false,
          createIssues: false,
          assignIssues: false,
        })),
        deps.storage.listRosterMembers(projectKey),
      ]);
      const capabilities = resolveCapabilities(
        { accountId, jiraPermissions: perms },
        roster,
      );
      const openDoubts = decisions.filter((d) => d.kind === 'doubt' && !d.isResolved);

      const files = [
        ...new Set(
          decisions.filter((d) => d.isCurrent).flatMap((d) => d.files),
        ),
      ];

      const guardrails =
        files.length > 0
          ? await deps.guardrails.checkFiles(projectKey, files, undefined, issueKey)
          : { passed: true, findings: [] };

      return { decisions, openDoubts, guardrails, capabilities };
    },

    resolveDoubt: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<KnoxDecision> => {
      const { projectKey } = await authorizeMutate(payload, ctx, 'resolveDoubts');

      const decisionId = requireString(payload.decisionId, 'decisionId');
      const resolutionNote = requireString(payload.resolutionNote, 'resolutionNote');
      return deps.decisions.resolveDoubt(projectKey, decisionId, resolutionNote);
    },

    suggestAssignee: async (payload: ResolverPayload, ctx?: HandlerContext) => {
      const { projectKey } = await authorizeRead(payload, ctx);
      const decisionId = requireString(payload.decisionId, 'decisionId');
      return deps.roster.suggestAssigneeForDecision(projectKey, decisionId);
    },

    getProjectIssueTypes: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<{ issueTypes: string[] }> => {
      const { projectKey } = await authorizeRead(payload, ctx);
      const details = await deps.jira.getProjectDetails(projectKey);
      return { issueTypes: details.issueTypes };
    },

    createFollowUpTicket: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<CreatedJiraIssue> => {
      const { projectKey, accountId } = await authorizeMutate(
        payload,
        ctx,
        'mutateDecisions',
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

    waiveGuardrail: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<KnoxDecision> => {
      const { projectKey, accountId } = await authorizeMutate(
        payload,
        ctx,
        'waiveGuardrails',
      );

      const decisionId = requireString(payload.decisionId, 'decisionId');
      const waiveReason = requireString(payload.waiveReason, 'waiveReason');
      return deps.guardrails.waiveGuardrail(
        projectKey,
        decisionId,
        accountId,
        waiveReason,
        optionalString(payload.issueKey) ?? null,
      );
    },

    supersedeDecision: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<KnoxDecision> => {
      const { projectKey, accountId } = await authorizeMutate(
        payload,
        ctx,
        'mutateDecisions',
      );

      const supersedesId = requireString(payload.supersedesId, 'supersedesId');
      const summary = requireString(payload.summary, 'summary');
      return deps.decisions.recordDecision({
        projectKey,
        actor: accountId,
        kind: 'decide',
        summary,
        rationale: optionalString(payload.rationale) ?? null,
        issueKey: optionalString(payload.issueKey) ?? null,
        supersedesId,
      });
    },

    reassignIssue: async (
      payload: ResolverPayload,
      ctx?: HandlerContext,
    ): Promise<{ ok: true }> => {
      await authorizeMutate(payload, ctx, 'mutateDecisions');
      const issueKey = requireString(payload.issueKey, 'issueKey');
      const assigneeAccountId = requireString(payload.assigneeAccountId, 'assigneeAccountId');
      await deps.jira.reassignIssue(issueKey, assigneeAccountId);
      return { ok: true };
    },
  };
}

export type IssuePanelHandlers = ReturnType<typeof createIssuePanelHandlers>;

export function createIssuePanelResolver(deps: IssuePanelDeps) {
  const handlers = createIssuePanelHandlers(deps);
  const resolver = new Resolver();

  for (const [name, fn] of Object.entries(handlers) as Array<
    [keyof IssuePanelHandlers, IssuePanelHandlers[keyof IssuePanelHandlers]]
  >) {
    resolver.define(
      name,
      async (req: { payload: ResolverPayload; context?: HandlerContext }) =>
        fn(req.payload, req.context),
    );
  }

  return resolver.getDefinitions();
}

function defaultDeps(): IssuePanelDeps {
  const storage = new ForgeSqlStorageAdapter();
  const jira = new ForgeJiraAdapter();
  const access = createJiraProjectAccess(jira);
  return {
    storage,
    jira,
    decisions: new DecisionEngine(storage),
    guardrails: new GuardrailMatcher(storage),
    roster: new RosterEngine(storage, jira),
    auth: new AuthPolicy(storage, access),
  };
}

export const handler = createIssuePanelResolver(defaultDeps());