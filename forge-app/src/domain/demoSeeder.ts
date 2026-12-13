import type { DecisionEngine } from './decisionEngine';
import type { ConfluencePort, KnoxDecision, StoragePort } from './types';

export interface SeedDemoResult {
  seededCount: number;
  alreadySeeded: boolean;
}

/**
 * Imports a Confluence ADR page into Knox project memory as a tracked decision.
 */
export async function importConfluenceAdr(
  projectKey: string,
  pageId: string,
  actor: string,
  confluence: ConfluencePort,
  decisions: DecisionEngine,
): Promise<KnoxDecision> {
  const page = await confluence.getPage(pageId);
  return decisions.recordDecision({
    projectKey,
    actor,
    kind: 'decide',
    summary: `ADR: ${page.title}`,
    rationale: page.bodyText.slice(0, 1500) || `Imported from Confluence page ${page.id}`,
    tags: ['adr', 'confluence'],
    confluencePageId: page.id,
  });
}

/**
 * Idempotently populates a realistic 6-node Decision Intelligence graph for
 * Codegeist 2026 live demos and judge walkthroughs.
 */
export async function seedDemoProject(
  projectKey: string,
  storage: StoragePort,
  decisions: DecisionEngine,
): Promise<SeedDemoResult> {
  await storage.ensureReady();
  const existing = await storage.listDecisions({ projectKey, limit: 1 });
  if (existing.length > 0) {
    return { seededCount: 0, alreadySeeded: true };
  }

  const d1 = await decisions.recordDecision({
    projectKey,
    actor: 'architect',
    kind: 'decide',
    summary: 'Run 100% Forge-Hosted with Forge SQL for Decision Graph',
    rationale:
      'Keeps all customer data inside Atlassian ("Runs on Atlassian") and avoids external server ops during judging.',
    rejectedAlternatives: ['Forge Remote external server', 'Store entire graph in single 240 KiB KVS blob'],
    files: ['forge-app/src/adapters/forgeSqlStorage.ts', 'forge-app/manifest.yml'],
    tags: ['architecture', 'forge-sql'],
  });

  const d2 = await decisions.recordDecision({
    projectKey,
    actor: 'architect',
    kind: 'guardrail',
    summary: 'Contain all @forge/sql queries inside ForgeSqlStorageAdapter',
    rationale: 'Preserves a swappable StoragePort seam for fast Vitest unit tests without Forge runtime.',
    rejectedAlternatives: ['Raw SQL outside storage', 'Inline sql.prepare calls in UI resolvers'],
    files: ['forge-app/src/adapters/forgeSqlStorage.ts', 'forge-app/src/domain/types.ts'],
    tags: ['guardrail', 'seams'],
    relatedToId: d1.id,
    relationType: 'implements',
  });

  const d3 = await decisions.recordDecision({
    projectKey,
    actor: 'security-lead',
    kind: 'guardrail',
    summary: 'Use api.asUser() for Jira issue creation and user search',
    rationale: 'Respects invoking user permissions and attributes created tickets to the real developer.',
    rejectedAlternatives: ['Use api.asApp() for user-triggered ticket creation'],
    files: ['forge-app/src/adapters/forgeJiraAdapter.ts'],
    tags: ['jira', 'security'],
    relatedToId: d1.id,
    relationType: 'depends_on',
  });

  await decisions.recordDecision({
    projectKey,
    actor: 'rovo-mcp',
    kind: 'doubt',
    summary: 'Verify Jira Cloud 429 retry backoff on bulk follow-up ticket creation',
    rationale: 'Multiple guardrail findings created concurrently could trigger Jira REST rate limits.',
    rejectedAlternatives: ['Silently drop failed issue creation requests'],
    files: ['forge-app/src/adapters/forgeJiraAdapter.ts'],
    tags: ['jira', 'resilience'],
    relatedToId: d3.id,
    relationType: 'relates_to',
  });

  await decisions.recordDecision({
    projectKey,
    actor: 'knox-bot',
    kind: 'doubt',
    summary: 'Confirm manual edge cleanup when deleting decisions in Forge SQL',
    rationale: 'Forge SQL omits ON DELETE CASCADE so storage must clean up child knox_relations rows.',
    files: ['forge-app/src/adapters/forgeSqlStorage.ts'],
    tags: ['forge-sql', 'integrity'],
    relatedToId: d2.id,
    relationType: 'relates_to',
  });

  await decisions.recordDecision({
    projectKey,
    actor: 'dev-lead',
    kind: 'decide',
    summary: 'Expose unified action handlers to both rovo:agent and rovo:mcp',
    rationale: 'Avoids drift between in-Jira Rovo chat and external IDE MCP clients.',
    rejectedAlternatives: ['Maintain separate MCP and Rovo handler implementations'],
    files: ['forge-app/src/actions/index.ts', 'forge-app/manifest.yml'],
    tags: ['rovo', 'mcp'],
    relatedToId: d1.id,
    relationType: 'implements',
  });

  return { seededCount: 6, alreadySeeded: false };
}
