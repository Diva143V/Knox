import { requireString } from '../actions/schemas';
import { ForgeConfluenceAdapter } from '../adapters/forgeConfluenceAdapter';
import { ForgeJiraAdapter } from '../adapters/forgeJiraAdapter';
import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage';
import { AuthPolicy, type KnoxCapability } from '../domain/authPolicy';
import { ContextEngine } from '../domain/contextEngine';
import { DecisionEngine } from '../domain/decisionEngine';
import { GuardrailMatcher } from '../domain/guardrailMatcher';
import { IngestEngine } from '../domain/ingestEngine';
import { RosterEngine } from '../domain/rosterEngine';
import type { ConfluencePort, JiraPort, StoragePort } from '../domain/types';

export interface HandlerContext {
  accountId?: string;
}

export interface EntrypointDeps {
  storage: StoragePort;
  jira: JiraPort;
  confluence: ConfluencePort;
  decisions: DecisionEngine;
  guardrails: GuardrailMatcher;
  roster: RosterEngine;
  context: ContextEngine;
  ingest: IngestEngine;
  auth: AuthPolicy;
}

/**
 * Build the default Forge production dependency graph shared across
 * Rovo actions, the Project Page resolver, and the Issue Panel resolver.
 */
export function defaultDeps(): EntrypointDeps {
  const storage = new ForgeSqlStorageAdapter();
  const jira = new ForgeJiraAdapter();
  const confluence = new ForgeConfluenceAdapter();
  const decisions = new DecisionEngine(storage);
  return {
    storage,
    jira,
    confluence,
    decisions,
    guardrails: new GuardrailMatcher(storage),
    roster: new RosterEngine(storage, jira),
    context: new ContextEngine(storage),
    ingest: new IngestEngine(storage, decisions),
    auth: new AuthPolicy(storage, jira),
  };
}

/**
 * Require an explicit authenticated accountId from the Forge invocation context.
 * Never falls back to `/myself` so UI/resolver mutations fail closed when context is absent.
 */
export function requireMutatingAccountId(
  auth: AuthPolicy,
  ctx?: HandlerContext,
): string {
  return auth.requireAccountId(ctx?.accountId);
}

/**
 * Resolve the acting Atlassian accountId from context, optionally falling back
 * to `jira.getMyself()` for Rovo/MCP action calls where Forge omits context.
 */
export async function resolveActorAccountId(
  auth: AuthPolicy,
  ctx?: HandlerContext,
  jira?: Pick<JiraPort, 'getMyself'>,
): Promise<string> {
  if (ctx?.accountId?.trim()) {
    return ctx.accountId.trim();
  }
  if (jira) {
    try {
      const me = await jira.getMyself();
      if (me.accountId?.trim()) {
        return me.accountId.trim();
      }
    } catch {
      // Fall through to requireAccountId error.
    }
  }
  return auth.requireAccountId(ctx?.accountId);
}

function extractProjectKey(
  projectKeyOrPayload: string | Record<string, unknown>,
): string {
  return typeof projectKeyOrPayload === 'string'
    ? requireString(projectKeyOrPayload, 'projectKey')
    : requireString(projectKeyOrPayload.projectKey, 'projectKey');
}

export async function authorizeRead(
  auth: AuthPolicy,
  projectKeyOrPayload: string | Record<string, unknown>,
  ctx?: HandlerContext,
  jiraFallback?: Pick<JiraPort, 'getMyself'>,
): Promise<{ projectKey: string; accountId: string }> {
  const projectKey = extractProjectKey(projectKeyOrPayload);
  const accountId = await resolveActorAccountId(auth, ctx, jiraFallback);
  await auth.requireCapability(projectKey, accountId, 'read');
  return { projectKey, accountId };
}

export async function authorizeMutate(
  auth: AuthPolicy,
  projectKeyOrPayload: string | Record<string, unknown>,
  ctx: HandlerContext | undefined,
  capability: KnoxCapability,
  jiraFallback?: Pick<JiraPort, 'getMyself'>,
): Promise<{ projectKey: string; accountId: string }> {
  const projectKey = extractProjectKey(projectKeyOrPayload);
  const accountId = jiraFallback
    ? await resolveActorAccountId(auth, ctx, jiraFallback)
    : requireMutatingAccountId(auth, ctx);
  await auth.requireCapability(projectKey, accountId, capability);
  return { projectKey, accountId };
}
