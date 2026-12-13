import Resolver from '@forge/resolver';
import { ForgeJiraAdapter } from '../adapters/forgeJiraAdapter.js';
import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage.js';
import { DecisionEngine } from '../domain/decisionEngine.js';
import { GuardrailMatcher } from '../domain/guardrailMatcher.js';
import { RosterEngine } from '../domain/rosterEngine.js';
import { linkTicketToDecision } from '../domain/ticketLink.js';
import type {
  CreatedJiraIssue,
  GuardrailCheckResult,
  JiraPort,
  KnoxDecision,
  StoragePort,
} from '../domain/types.js';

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
  const requireProjectKey = (payload: ResolverPayload): string => {
    const projectKey = String(payload.projectKey ?? '').trim();
    if (!projectKey) {
      throw new Error('projectKey is required');
    }
    return projectKey;
  };

  const requireIssueKey = (payload: ResolverPayload): string => {
    const issueKey = String(payload.issueKey ?? '').trim();
    if (!issueKey) {
      throw new Error('issueKey is required');
    }
    return issueKey;
  };

  return {
    loadIssueContext: async (payload: ResolverPayload): Promise<IssuePanelContext> => {
      const projectKey = requireProjectKey(payload);
      const issueKey = requireIssueKey(payload);

      const decisions = await deps.decisions.listDecisions({ projectKey, issueKey });
      const openDoubts = decisions.filter((d) => d.kind === 'doubt' && !d.isResolved);

      const files = [
        ...new Set(
          decisions.filter((d) => d.isCurrent).flatMap((d) => d.files),
        ),
      ];

      const guardrails =
        files.length > 0
          ? await deps.guardrails.checkFiles(projectKey, files)
          : { passed: true, findings: [] };

      return { decisions, openDoubts, guardrails };
    },

    resolveDoubt: async (payload: ResolverPayload): Promise<KnoxDecision> => {
      const projectKey = requireProjectKey(payload);
      const decisionId = String(payload.decisionId ?? '').trim();
      const resolutionNote = String(payload.resolutionNote ?? '').trim();
      if (!decisionId) {
        throw new Error('decisionId is required');
      }
      if (!resolutionNote) {
        throw new Error('resolutionNote is required');
      }
      return deps.decisions.resolveDoubt(projectKey, decisionId, resolutionNote);
    },

    suggestAssignee: async (payload: ResolverPayload) => {
      const projectKey = requireProjectKey(payload);
      const decisionId = String(payload.decisionId ?? '').trim();
      if (!decisionId) {
        throw new Error('decisionId is required');
      }
      const decision = await deps.storage.getDecision(projectKey, decisionId);
      if (!decision) {
        throw new Error(`Decision ${decisionId} not found in ${projectKey}`);
      }
      return deps.roster.resolveBestAssignee(
        projectKey,
        decision.files,
        decision.kind,
      );
    },

    createFollowUpTicket: async (
      payload: ResolverPayload,
    ): Promise<CreatedJiraIssue> => {
      const projectKey = requireProjectKey(payload);
      const decisionId = String(payload.decisionId ?? '').trim();
      if (!decisionId) {
        throw new Error('decisionId is required');
      }
      const issueType =
        typeof payload.issueType === 'string' && payload.issueType.trim()
          ? payload.issueType.trim()
          : undefined;
      const assigneeAccountId =
        typeof payload.assigneeAccountId === 'string' &&
        payload.assigneeAccountId.trim()
          ? payload.assigneeAccountId.trim()
          : null;
      const summaryOverride =
        typeof payload.summaryOverride === 'string' &&
        payload.summaryOverride.trim()
          ? payload.summaryOverride.trim()
          : undefined;

      const source = await deps.storage.getDecision(projectKey, decisionId);
      if (!source) {
        throw new Error(`Decision ${decisionId} not found in ${projectKey}`);
      }

      const created = await deps.roster.draftAndCreateTicket({
        projectKey,
        decisionId,
        issueType,
        assigneeAccountId,
        summaryOverride,
      });

      const actor =
        typeof payload.actor === 'string' && payload.actor.trim()
          ? payload.actor.trim()
          : 'forge-ui';

      await linkTicketToDecision(deps.decisions, {
        projectKey,
        source,
        created,
        actor,
      });

      return created;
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