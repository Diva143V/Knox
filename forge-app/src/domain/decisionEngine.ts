import { createHash, randomUUID } from 'node:crypto';
import {
  hasDemoData,
  isDemoDecision,
  KNOX_DEMO_NODES,
  KNOX_DEMO_RELATIONS,
} from './demoSeedData';
import {
  fetchStatusReport,
  filterAndPaginateDecisions,
  updateDecisionInStorage,
} from './decisionStore';
import { normalizeList, normalizePaths, tokenize } from './text';
import type {
  AskResult,
  ConfluencePort,
  DecisionFilter,
  DecisionRelation,
  KnoxDecision,
  QueryActionsResult,
  RecordDecisionInput,
  StatusReport,
  StoragePort,
  TraceResult,
  UpdateDecisionInput,
} from './types';

export interface SeedDemoResult {
  seededCount: number;
  alreadySeeded: boolean;
}

export interface ClearDemoResult {
  deletedCount: number;
}

export function buildSearchHaystack(decision: KnoxDecision): string {
  return [
    decision.summary,
    decision.rationale ?? '',
    decision.contextSummary ?? '',
    decision.rejectedAlternatives.join(' '),
    decision.files.join(' '),
    decision.tags.join(' '),
    (decision.symbols ?? []).join(' '),
  ]
    .join(' ')
    .toLowerCase();
}

/** Multi-factor relevance scoring shared by ContextEngine and DecisionEngine. */
export function scoreDecisionRelevance(
  decision: KnoxDecision,
  options: {
    files?: string[];
    symbols?: string[];
    query?: string;
    anchorIds?: Set<string>;
    nowMs?: number;
  },
): number {
  let score = 0;
  const targetFiles = normalizePaths(options.files);
  for (const tf of targetFiles) {
    if (decision.files.includes(tf)) score += 1.0;
    else if (decision.files.some((df) => tf.startsWith(df) || df.startsWith(tf))) {
      score += 0.4;
    }
  }

  const decSymbols = new Set((decision.symbols ?? []).map((s) => s.toLowerCase()));
  for (const sym of options.symbols ?? []) {
    if (decSymbols.has(sym.toLowerCase())) score += 0.8;
  }

  const terms = tokenize(options.query ?? '');
  if (terms.length > 0) {
    const haystack = buildSearchHaystack(decision);

    for (const term of terms) {
      if (haystack.includes(term)) {
        score += decision.summary.toLowerCase().includes(term) ? 0.45 : 0.15;
      }
    }
  }

  if (decision.kind === 'decide' || decision.kind === 'guardrail') score += 0.2;
  if (decision.kind === 'doubt' && !decision.isResolved) score += 0.3;
  if (decision.confidence !== null && decision.confidence !== undefined) {
    score += Math.max(0, Math.min(1, decision.confidence)) * 0.1;
  }
  if (options.anchorIds?.has(decision.id)) score += 0.25;

  const createdMs = Date.parse(decision.createdAt);
  if (Number.isFinite(createdMs)) {
    const ageDays = Math.max(0, ((options.nowMs ?? Date.now()) - createdMs) / 86_400_000);
    score += Math.exp(-ageDays / 180) * 0.1;
  }

  return score;
}

/**
 * Deep module managing Knox decisions, doubts, dedupe, supersession,
 * contradiction detection, causal lineage, and grounded architectural Q&A.
 */
export class DecisionEngine {
  constructor(private readonly storage: StoragePort) {}

  /** Records a new decision or doubt, applying write-time dedupe, supersession, and causal edges. */
  async recordDecision(input: RecordDecisionInput): Promise<KnoxDecision> {
    await this.storage.ensureReady();

    const normalizedFiles = normalizePaths(input.files);
    const normalizedSummary = input.summary.trim();
    const dedupeKey =
      input.dedupeKey?.trim() ||
      computeDedupeKey(input.projectKey, input.kind, normalizedSummary, normalizedFiles);

    if (!input.supersedesId && !input.relatedToId) {
      const sinceIso = new Date(Date.now() - 86_400_000).toISOString();
      const duplicate = await this.storage.findDedupeCandidate(
        input.projectKey,
        dedupeKey,
        sinceIso,
      );
      if (duplicate) {
        await this.storage.bumpSeenCount(input.projectKey, duplicate.id);
        return {
          ...duplicate,
          seenCount: (duplicate.seenCount ?? 1) + 1,
        };
      }
    }

    const now = new Date().toISOString();
    const decision: KnoxDecision = {
      id: randomUUID(),
      projectKey: input.projectKey,
      issueKey: input.issueKey ?? null,
      actor: input.actor.trim() || 'unknown',
      kind: input.kind,
      summary: normalizedSummary,
      rationale: input.rationale?.trim() || null,
      rejectedAlternatives: normalizeList(input.rejectedAlternatives),
      files: normalizedFiles,
      tags: normalizeList(input.tags),
      symbols: normalizeList(input.symbols),
      contextSummary: input.contextSummary?.trim() || null,
      significance: input.significance ?? 'major',
      confidence: input.confidence ?? null,
      commitSha: input.commitSha?.trim() || null,
      repositorySlug: input.repositorySlug?.trim() || null,
      prNumber:
        typeof input.prNumber === 'number' && Number.isFinite(input.prNumber)
          ? input.prNumber
          : null,
      sessionId: input.sessionId?.trim() || null,
      seenCount: 1,
      dedupeKey,
      waivedBy: null,
      waiveReason: null,
      waivedIssueKey: null,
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

    if (decision.kind === 'decide' && decision.files.length > 0) {
      await this.detectAndPersistContradictions(decision);
    }

    return decision;
  }

  /** Updates mutable fields on an existing decision. */
  async updateDecision(input: UpdateDecisionInput): Promise<KnoxDecision> {
    await this.storage.ensureReady();
    const updated = await updateDecisionInStorage(this.storage, {
      ...input,
      files: input.files ? normalizePaths(input.files) : undefined,
      tags: input.tags ? normalizeList(input.tags) : undefined,
      symbols: input.symbols ? normalizeList(input.symbols) : undefined,
      rejectedAlternatives: input.rejectedAlternatives
        ? normalizeList(input.rejectedAlternatives)
        : undefined,
    });
    if (!updated) {
      throw new Error(`Decision ${input.id} not found in project ${input.projectKey}`);
    }
    return updated;
  }

  /** Deletes a decision and its incident relations. */
  async deleteDecision(projectKey: string, id: string): Promise<void> {
    await this.storage.ensureReady();
    await this.storage.deleteDecision(projectKey, id);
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
    const result = await this.queryActions(filter);
    return result.items;
  }

  /** Queries decisions with full filtering and cursor-based pagination. */
  async queryActions(filter: DecisionFilter): Promise<QueryActionsResult> {
    await this.storage.ensureReady();
    const rows = await this.storage.listDecisions(filter);
    return filterAndPaginateDecisions(rows, filter);
  }

  /** Computes aggregate KPIs, distributions, and observability panels for a project. */
  async getStatusReport(projectKey: string): Promise<StatusReport> {
    return fetchStatusReport(this.storage, projectKey);
  }

  async listRelations(projectKey: string) {
    await this.storage.ensureReady();
    return this.storage.listRelations(projectKey);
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

  /** Answers a question grounded in multi-factor ranked project decisions. */
  async askProjectMemory(projectKey: string, question: string): Promise<AskResult> {
    await this.storage.ensureReady();
    const [decisions, relations] = await Promise.all([
      this.storage.listDecisions({ projectKey, currentOnly: true }),
      this.storage.listRelations(projectKey),
    ]);

    const terms = tokenize(question);
    const seedIds = new Set<string>();
    for (const d of decisions) {
      const haystack = buildSearchHaystack(d);
      if (terms.some((t) => haystack.includes(t))) {
        seedIds.add(d.id);
      }
    }

    // Expand 1-hop causal neighbors as graph-proximity anchors
    const anchorIds = new Set<string>(seedIds);
    for (const rel of relations) {
      if (seedIds.has(rel.sourceId)) anchorIds.add(rel.targetId);
      if (seedIds.has(rel.targetId)) anchorIds.add(rel.sourceId);
    }

    const ranked = decisions
      .map((decision) => ({
        decision,
        score: anchorIds.has(decision.id)
          ? scoreDecisionRelevance(decision, { query: question, anchorIds })
          : 0,
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((entry) => entry.decision);

    await this.storage.recordQueryLog({
      id: randomUUID(),
      projectKey,
      query: question,
      resultCount: ranked.length,
      emptyReason: ranked.length === 0 ? 'no_keyword_or_graph_match' : null,
      createdAt: new Date().toISOString(),
    });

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

  /**
   * Idempotently populates a product-legit Knox showcase graph for demos:
   * Decisions, Architecture Rules, Open Questions, Context Notes, tickets,
   * PR/commit metadata, and a resolved open question (Team & Permissions
   * roster is added by the project-page seeder).
   */
  async seedDemoProject(projectKey: string): Promise<SeedDemoResult> {
    await this.storage.ensureReady();
    const existing = await this.storage.listDecisions({ projectKey, limit: 500 });
    if (hasDemoData(existing)) {
      return { seededCount: 0, alreadySeeded: true };
    }

    const keyToId = new Map<string, string>();
    for (const spec of KNOX_DEMO_NODES) {
      const created = await this.recordDecision({
        projectKey,
        actor: spec.actor,
        kind: spec.kind,
        summary: spec.summary,
        rationale: spec.rationale,
        rejectedAlternatives: [...spec.rejectedAlternatives],
        files: [...spec.files],
        tags: [...spec.tags],
        symbols: spec.symbols ? [...spec.symbols] : undefined,
        significance: spec.significance,
        issueKey: spec.issueKey,
        commitSha: spec.commitSha,
        prNumber: spec.prNumber,
        repositorySlug: spec.repositorySlug,
        contextSummary: spec.contextSummary,
      });
      keyToId.set(spec.key, created.id);

      if (spec.kind === 'doubt' && spec.resolutionNote) {
        await this.resolveDoubt(projectKey, created.id, spec.resolutionNote);
      }
    }

    for (const rel of KNOX_DEMO_RELATIONS) {
      const sourceId = keyToId.get(rel.sourceKey);
      const targetId = keyToId.get(rel.targetKey);
      if (!sourceId || !targetId) continue;
      await this.storage.saveRelation({
        id: randomUUID(),
        projectKey,
        sourceId,
        targetId,
        relationType: rel.relationType,
      });
    }

    return { seededCount: KNOX_DEMO_NODES.length, alreadySeeded: false };
  }

  /**
   * Removes seeded sample decisions (and their incident relations) for a
   * project while preserving any user-created decisions.
   */
  async clearDemoProject(projectKey: string): Promise<ClearDemoResult> {
    await this.storage.ensureReady();
    const existing = await this.storage.listDecisions({ projectKey, limit: 500 });
    const demoEntries = existing.filter((decision) => isDemoDecision(decision));
    for (const entry of demoEntries) {
      await this.storage.deleteDecision(projectKey, entry.id);
    }
    return { deletedCount: demoEntries.length };
  }

  private async detectAndPersistContradictions(created: KnoxDecision): Promise<void> {
    const existing = await this.storage.listDecisions({
      projectKey: created.projectKey,
      kind: 'decide',
      currentOnly: true,
    });
    const newSummaryLower = created.summary.toLowerCase();

    for (const prior of existing) {
      if (prior.id === created.id) continue;
      const sharesFile = prior.files.some((f) => created.files.includes(f));
      if (!sharesFile) continue;

      const hitsRejected = prior.rejectedAlternatives.some((alt) => {
        const words = tokenize(alt, 3);
        return words.length > 0 && words.filter((w) => newSummaryLower.includes(w)).length >= Math.min(2, words.length);
      });

      if (hitsRejected) {
        await this.storage.saveRelation({
          id: randomUUID(),
          projectKey: created.projectKey,
          sourceId: created.id,
          targetId: prior.id,
          relationType: 'contradicts',
        });
      }
    }
  }
}

function computeDedupeKey(
  projectKey: string,
  kind: string,
  summary: string,
  files: string[],
): string {
  const payload = `${projectKey}|${kind}|${summary.toLowerCase()}|${files.slice().sort().join(',')}`;
  return createHash('sha256').update(payload).digest('hex').slice(0, 24);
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
