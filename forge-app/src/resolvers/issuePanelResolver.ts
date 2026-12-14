import Resolver from '@forge/resolver';
import { optionalString, requireString } from '../actions/schemas';
import { ForgeJiraAdapter } from '../adapters/forgeJiraAdapter';
import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage';
import { DecisionEngine } from '../domain/decisionEngine';
import { GuardrailMatcher } from '../domain/guardrailMatcher';
import { RosterEngine } from '../domain/rosterEngine';
import { createAndLinkTicket } from '../domain/ticketLink';
import type {
  CreatedJiraIssue,
  GuardrailCheckResult,
  JiraPort,
  KnoxDecision,
  StoragePort,
} from '../domain/types';

export interface IssuePanelDeps {
  storage: StoragePort;
  jira: JiraPort;
  decisions: DecisionEngine;
  guardrails: GuardrailMatcher;
  roster: RosterEngine;
}

export interface IssuePanelContext {
  decisions: KnoxDecision[];
  openDoubts: KnoxDecision[];
  guardrails: GuardrailCheckResult;
}

type ResolverPayload = Record<string, unknown>;

export function createIssuePanelHandlers(deps: IssuePanelDeps) {
  return {
    loadIssueContext: async (payload: ResolverPayload): Promise<IssuePanelContext> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const issueKey = requireString(payload.issueKey, 'issueKey');

      const decisions = await deps.decisions.listDecisions({ projectKey, issueKey });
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

      return { decisions, openDoubts, guardrails };
    },

    resolveDoubt: async (payload: ResolverPayload): Promise<KnoxDecision> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const decisionId = requireString(payload.decisionId, 'decisionId');
      const resolutionNote = requireString(payload.resolutionNote, 'resolutionNote');
      return deps.decisions.resolveDoubt(projectKey, decisionId, resolutionNote);
    },

    suggestAssignee: async (payload: ResolverPayload) => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const decisionId = requireString(payload.decisionId, 'decisionId');
      return deps.roster.suggestAssigneeForDecision(projectKey, decisionId);
    },

    getProjectIssueTypes: async (
      payload: ResolverPayload,
    ): Promise<{ issueTypes: string[] }> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const details = await deps.jira.getProjectDetails(projectKey);
      return { issueTypes: details.issueTypes };
    },

    createFollowUpTicket: async (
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

    waiveGuardrail: async (payload: ResolverPayload): Promise<KnoxDecision> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const decisionId = requireString(payload.decisionId, 'decisionId');
      const waiveReason = requireString(payload.waiveReason, 'waiveReason');
      const waivedBy = optionalString(payload.waivedBy) ?? 'forge-issue-panel';
      return deps.guardrails.waiveGuardrail(
        projectKey,
        decisionId,
        waivedBy,
        waiveReason,
        optionalString(payload.issueKey) ?? null,
      );
    },

    supersedeDecision: async (payload: ResolverPayload): Promise<KnoxDecision> => {
      const projectKey = requireString(payload.projectKey, 'projectKey');
      const supersedesId = requireString(payload.supersedesId, 'supersedesId');
      const summary = requireString(payload.summary, 'summary');
      return deps.decisions.recordDecision({
        projectKey,
        actor: optionalString(payload.actor) ?? 'forge-issue-panel',
        kind: 'decide',
        summary,
        rationale: optionalString(payload.rationale) ?? null,
        issueKey: optionalString(payload.issueKey) ?? null,
        supersedesId,
      });
    },

    reassignIssue: async (payload: ResolverPayload): Promise<{ ok: true }> => {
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
    resolver.define(name, async (req: { payload: ResolverPayload }) => fn(req.payload));
  }

  return resolver.getDefinitions();
}

function defaultDeps(): IssuePanelDeps {
  const storage = new ForgeSqlStorageAdapter();
  const jira = new ForgeJiraAdapter();
  return {
    storage,
    jira,
    decisions: new DecisionEngine(storage),
    guardrails: new GuardrailMatcher(storage),
    roster: new RosterEngine(storage, jira),
  };
}

export const handler = createIssuePanelResolver(defaultDeps());