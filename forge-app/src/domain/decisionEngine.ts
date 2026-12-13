import { randomUUID } from 'node:crypto';
import { normalizeList, normalizePaths, tokenize } from './text';
import type {
  AskResult,
  ConfluencePort,
  DecisionFilter,
  DecisionRelation,
  KnoxDecision,
  RecordDecisionInput,
  StoragePort,
  TraceResult,
} from './types';

export interface SeedDemoResult {
  seededCount: number;
  alreadySeeded: boolean;
}

/**
 * Deep module managing Knox decisions, doubts, supersession, causal lineage,
 * and grounded architectural Q&A behind a small StoragePort seam.
 */
export class DecisionEngine {
  constructor(private readonly storage: StoragePort) {}

  /** Records a new decision or doubt, handling supersession and causal edge creation. */
  async recordDecision(input: RecordDecisionInput): Promise<KnoxDecision> {
    await this.storage.ensureReady();

    const now = new Date().toISOString();
    const decision: KnoxDecision = {
      id: randomUUID(),
      projectKey: input.projectKey,
      issueKey: input.issueKey ?? null,
      actor: input.actor.trim() || 'unknown',
      kind: input.kind,
      summary: input.summary.trim(),
      rationale: input.rationale?.trim() || null,
      rejectedAlternatives: normalizeList(input.rejectedAlternatives),
      files: normalizePaths(input.files),
      tags: normalizeList(input.tags),
      isCurrent: true,
      isResolved: input.kind !== 'doubt',
      resolutionNote: null,
      confluencePageId: input.confluencePageId ?? null,
      createdAt: now,
    };

    if (input.supersedesId) {
      await this.storage.markSuperseded(input.projectKey, input.supersedesId);
    }

    await this.storage.saveDecision(decision);

    if (input.supersedesId) {
      await this.storage.saveRelation({
        id: randomUUID(),
        projectKey: input.projectKey,
        sourceId: decision.id,
        targetId: input.supersedesId,
        relationType: 'supersedes',
      });
    }

    if (input.relatedToId && input.relatedToId !== input.supersedesId) {
      await this.storage.saveRelation({
        id: randomUUID(),
        projectKey: input.projectKey,
        sourceId: decision.id,
        targetId: input.relatedToId,
        relationType: input.relationType ?? 'relates_to',
      });
    }

    return decision;
  }

  /** Marks an open doubt as resolved with an explanation note. */
  async resolveDoubt(
    projectKey: string,
    decisionId: string,
    resolutionNote: string,
  ): Promise<KnoxDecision> {
    await this.storage.ensureReady();
    const updated = await this.storage.resolveDecisionDoubt(
      projectKey,
      decisionId,
      resolutionNote.trim(),
    );
    if (!updated) {
      throw new Error(`Decision ${decisionId} not found in project ${projectKey}`);
    }
    return updated;
  }

  /** Retrieves a single decision by ID within a project. */
  async getDecision(projectKey: string, id: string): Promise<KnoxDecision | null> {
    await this.storage.ensureReady();
    return this.storage.getDecision(projectKey, id);
  }

  /** Lists decisions for a project or issue using typed filter parameters. */
  async listDecisions(filter: DecisionFilter): Promise<KnoxDecision[]> {
    await this.storage.ensureReady();
    return this.storage.listDecisions(filter);
  }

  /** Traces causal ancestors and descendants around a root decision via BFS. */
  async traceLineage(
    projectKey: string,
    rootId: string,
    maxDepth = 4,
  ): Promise<TraceResult> {
    await this.storage.ensureReady();
    const root = await this.storage.getDecision(projectKey, rootId);
    if (!root) {
      throw new Error(`Decision ${rootId} not found in project ${projectKey}`);
    }

    const allDecisions = await this.storage.listDecisions({ projectKey });
    const byId = new Map(allDecisions.map((d) => [d.id, d]));
    const allRelations = await this.storage.listRelations(projectKey);

    const descendants = walkGraph(rootId, allRelations, byId, 'outgoing', maxDepth);
    const ancestors = walkGraph(rootId, allRelations, byId, 'incoming', maxDepth);

    const touchedIds = new Set([
      rootId,
      ...ancestors.map((d) => d.id),
      ...descendants.map((d) => d.id),
    ]);
    const relevantRelations = allRelations.filter(
      (r) => touchedIds.has(r.sourceId) && touchedIds.has(r.targetId),
    );

    return { root, ancestors, descendants, relations: relevantRelations };
  }

  /** Answers a question grounded strictly in stored project decisions and rationale. */
  async askProjectMemory(projectKey: string, question: string): Promise<AskResult> {
    await this.storage.ensureReady();
    const decisions = await this.storage.listDecisions({
      projectKey,
      currentOnly: true,
    });

    const terms = tokenize(question);
    const ranked = decisions
      .map((decision) => ({
        decision,
        score: scoreRelevance(decision, terms),
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((entry) => entry.decision);

    if (ranked.length === 0) {
      return {
        answer: `No grounded decisions in ${projectKey} matched "${question}".`,
        citations: [],
      };
    }

    const lines = ranked.map((d, idx) => {
      const rationale = d.rationale ? ` — Rationale: ${d.rationale}` : '';
      const rejected =
        d.rejectedAlternatives.length > 0
          ? ` (Rejected: ${d.rejectedAlternatives.join('; ')})`
          : '';
      return `${idx + 1}. [${d.kind}] ${d.summary}${rationale}${rejected}`;
    });

    return {
      answer: `Grounded answer from ${projectKey} memory:\n${lines.join('\n')}`,
      citations: ranked,
    };
  }

  /** Imports a Confluence ADR page, extracting Decision/Rationale/Rejected sections. */
  async importConfluenceAdr(
    projectKey: string,
    pageId: string,
    actor: string,
    confluence: ConfluencePort,
  ): Promise<KnoxDecision> {
    const page = await confluence.getPage(pageId);
    const parsed = parseAdrSections(page.bodyText);

    return this.recordDecision({
      projectKey,
      actor,
      kind: 'decide',
      summary: `ADR: ${page.title}`,
      rationale: parsed.rationale || `Imported from Confluence page ${page.id}`,
      rejectedAlternatives: parsed.rejectedAlternatives,
      tags: ['adr', 'confluence'],
      confluencePageId: page.id,
    });
  }

  /** Idempotently populates a 6-node Decision Intelligence graph for live demos. */
  async seedDemoProject(projectKey: string): Promise<SeedDemoResult> {
    await this.storage.ensureReady();
    const existing = await this.storage.listDecisions({ projectKey, limit: 1 });
    if (existing.length > 0) {
      return { seededCount: 0, alreadySeeded: true };
    }

    const d1 = await this.recordDecision({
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

    const d2 = await this.recordDecision({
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

    const d3 = await this.recordDecision({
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

    await this.recordDecision({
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

    await this.recordDecision({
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

    await this.recordDecision({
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
}

function parseAdrSections(bodyText: string): {
  rationale: string;
  rejectedAlternatives: string[];
} {
  const rationaleMatch = bodyText.match(
    /(?:^|\n)(?:Decision|Rationale|Context)\s*:?\s*\n?([\s\S]*?)(?=\n(?:Rejected Alternatives|Consequences|Alternatives)\b|$)/i,
  );
  const rejectedMatch = bodyText.match(
    /(?:^|\n)(?:Rejected Alternatives|Alternatives)\s*:?\s*\n?([\s\S]*?)(?=\n(?:Consequences|Decision|Rationale)\b|$)/i,
  );

  const rationale = (rationaleMatch?.[1] ?? bodyText).trim().slice(0, 1500);
  const rejectedAlternatives = (rejectedMatch?.[1] ?? '')
    .split('\n')
    .map((line) => line.replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean);

  return { rationale, rejectedAlternatives };
}

function scoreRelevance(decision: KnoxDecision, terms: string[]): number {
  const haystack = [
    decision.summary,
    decision.rationale ?? '',
    decision.rejectedAlternatives.join(' '),
    decision.files.join(' '),
    decision.tags.join(' '),
  ]
    .join(' ')
    .toLowerCase();

  let score = 0;
  for (const term of terms) {
    if (haystack.includes(term)) {
      score += decision.summary.toLowerCase().includes(term) ? 3 : 1;
    }
  }
  return score;
}

function walkGraph(
  startId: string,
  relations: DecisionRelation[],
  byId: Map<string, KnoxDecision>,
  direction: 'outgoing' | 'incoming',
  maxDepth: number,
): KnoxDecision[] {
  const visited = new Set<string>([startId]);
  const result: KnoxDecision[] = [];
  let frontier = [startId];

  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth += 1) {
    const next: string[] = [];
    for (const currentId of frontier) {
      for (const rel of relations) {
        const neighborId =
          direction === 'outgoing' && rel.sourceId === currentId
            ? rel.targetId
            : direction === 'incoming' && rel.targetId === currentId
              ? rel.sourceId
              : null;

        if (!neighborId || visited.has(neighborId)) continue;
        visited.add(neighborId);
        next.push(neighborId);
        const decision = byId.get(neighborId);
        if (decision) result.push(decision);
      }
    }
    frontier = next;
  }

  return result;
}
