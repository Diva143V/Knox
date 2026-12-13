import { randomUUID } from 'node:crypto';
import { normalizeList, normalizePaths, tokenize } from './text.js';
import type {
  AskResult,
  DecisionFilter,
  DecisionRelation,
  KnoxDecision,
  RecordDecisionInput,
  StoragePort,
  TraceResult,
} from './types.js';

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
