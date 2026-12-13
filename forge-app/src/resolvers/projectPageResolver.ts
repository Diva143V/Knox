import Resolver from '@forge/resolver';
import { ForgeConfluenceAdapter } from '../adapters/forgeConfluenceAdapter.js';
import { ForgeJiraAdapter } from '../adapters/forgeJiraAdapter.js';
import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage.js';
import { DecisionEngine } from '../domain/decisionEngine.js';
import {
  importConfluenceAdr,
  seedDemoProject,
  type SeedDemoResult,
} from '../domain/demoSeeder.js';
import { RosterEngine } from '../domain/rosterEngine.js';
import { linkTicketToDecision } from '../domain/ticketLink.js';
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
} from '../domain/types.js';

export interface ProjectPageDeps {
  storage: StoragePort;
  jira: JiraPort;
  confluence: ConfluencePort;
  decisions: DecisionEngine;
  roster: RosterEngine;
}

type ResolverPayload = Record<string, unknown>;

export function createProjectPageHandlers(deps: ProjectPageDeps) {
  const requireProjectKey = (payload: ResolverPayload): string => {
    const projectKey = String(payload.projectKey ?? '').trim();
    if (!projectKey) {
      throw new Error('projectKey is required');
    }
    return projectKey;
  };

  return {
    listDecisions: async (payload: ResolverPayload): Promise<KnoxDecision[]> => {
      const projectKey = requireProjectKey(payload);
      return deps.decisions.listDecisions({ projectKey });
    },

    traceLineage: async (payload: ResolverPayload): Promise<TraceResult> => {
      const projectKey = requireProjectKey(payload);
      const decisionId = String(payload.decisionId ?? '').trim();
      if (!decisionId) {
        throw new Error('decisionId is required');
      }
      return deps.decisions.traceLineage(projectKey, decisionId);
    },

    seedDemoData: async (payload: ResolverPayload): Promise<SeedDemoResult> => {
      const projectKey = requireProjectKey(payload);
      return seedDemoProject(projectKey, deps.storage, deps.decisions);
    },

    importConfluenceAdr: async (payload: ResolverPayload): Promise<KnoxDecision> => {
      const projectKey = requireProjectKey(payload);
      const pageId = String(payload.pageId ?? '').trim();
      if (!pageId) {
        throw new Error('pageId is required');
      }
      const actor = String(payload.actor ?? 'project-page-user').trim() || 'project-page-user';
      return importConfluenceAdr(
        projectKey,
        pageId,
        actor,
        deps.confluence,
        deps.decisions,
      );
    },

    listRosterMembers: async (payload: ResolverPayload): Promise<RosterMember[]> => {
      const projectKey = requireProjectKey(payload);
      return deps.roster.listMembers(projectKey);
    },

    searchAssignableUsers: async (
      payload: ResolverPayload,
    ): Promise<JiraUserSummary[]> => {
      const projectKey = requireProjectKey(payload);
      const query = String(payload.query ?? '').trim();
      return deps.roster.searchJiraUsers(projectKey, query);
    },

    addRosterMember: async (payload: ResolverPayload): Promise<RosterMember> => {
      const projectKey = requireProjectKey(payload);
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
      const projectKey = requireProjectKey(payload);
      const accountId = String(payload.accountId ?? '').trim();
      if (!accountId) {
        throw new Error('accountId is required');
      }
      await deps.roster.removeMember(projectKey, accountId);
      return { ok: true };
    },

    suggestAssignee: async (
      payload: ResolverPayload,
    ): Promise<RosterMember | null> => {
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

    createTicketFromDecision: async (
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

    getProjectIssueTypes: async (
      payload: ResolverPayload,
    ): Promise<{ issueTypes: string[] }> => {
      const projectKey = requireProjectKey(payload);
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