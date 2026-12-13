import Resolver from '@forge/resolver';
import { optionalString, requireString } from '../actions/schemas';
import { ForgeConfluenceAdapter } from '../adapters/forgeConfluenceAdapter';
import { ForgeJiraAdapter } from '../adapters/forgeJiraAdapter';
import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage';
import { DecisionEngine, type SeedDemoResult } from '../domain/decisionEngine';
import { RosterEngine } from '../domain/rosterEngine';
import { createAndLinkTicket } from '../domain/ticketLink';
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
}

type ResolverPayload = Record<string, unknown>;

export function createProjectPageHandlers(deps: ProjectPageDeps) {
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