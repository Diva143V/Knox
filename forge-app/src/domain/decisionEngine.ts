import { createHash, randomUUID } from 'node:crypto';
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
    const existing = await this.storage.listDecisions({ projectKey, limit: 1 });
    if (existing.length > 0) {
      return { seededCount: 0, alreadySeeded: true };
    }

    // D1 Decision — root architecture choice
    const d1 = await this.recordDecision({
      projectKey,
      actor: 'alex.chen',
      kind: 'decide',
      summary: 'Store the Knox decision graph in Forge SQL (100% Forge-hosted)',
      rationale:
        'Keeps Decision Intelligence in-tenant under Runs on Atlassian so Connect AI Editors (rovo:mcp) and Rovo share one StoragePort without operating an external app server.',
      rejectedAlternatives: [
        'Forge Remote external Postgres',
        'Store the entire graph in a single 240 KiB KVS blob',
      ],
      files: ['forge-app/src/adapters/forgeSqlStorage.ts'],
      tags: ['architecture', 'forge-sql', 'decision'],
      symbols: ['ForgeSqlStorageAdapter', 'StoragePort'],
    });

    // D2 Architecture Rule — checked by knox-check-guardrails / knox-check-diff
    const d2 = await this.recordDecision({
      projectKey,
      actor: 'alex.chen',
      kind: 'guardrail',
      summary: 'Contain all @forge/sql queries inside ForgeSqlStorageAdapter',
      rationale:
        'Architecture Rule for knox-check-guardrails and knox-check-diff: preserves a swappable StoragePort seam for Vitest without the Forge runtime.',
      rejectedAlternatives: [
        'Raw SQL outside storage',
        'Inline sql.prepare calls in UI resolvers',
      ],
      files: [
        'forge-app/src/adapters/forgeSqlStorage.ts',
        'forge-app/src/domain/types.ts',
      ],
      tags: ['architecture-rule', 'seams', 'knox-check-guardrails'],
      symbols: ['StoragePort'],
      relatedToId: d1.id,
      relationType: 'implements',
    });

    // D3 Architecture Rule — knox-create-ticket / asUser security
    const d3 = await this.recordDecision({
      projectKey,
      actor: 'alex.chen',
      kind: 'guardrail',
      summary: 'Create Jira issues and search users with api.asUser()',
      rationale:
        'Architecture Rule for knox-create-ticket: respects the invoking user and attributes follow-up tickets to the real developer, not the app principal.',
      rejectedAlternatives: ['Use api.asApp() for user-triggered ticket creation'],
      files: ['forge-app/src/adapters/forgeJiraAdapter.ts'],
      tags: ['architecture-rule', 'jira', 'knox-create-ticket'],
      symbols: ['ForgeJiraAdapter'],
      relatedToId: d1.id,
      relationType: 'depends_on',
    });

    // D4 Decision — Connect AI Editors; PR + commit for check-diff demos
    await this.recordDecision({
      projectKey,
      actor: 'cursor-agent',
      kind: 'decide',
      summary: 'Expose one action catalog to both rovo:agent and rovo:mcp',
      rationale:
        'Connect AI Editors (Cursor, Claude, Antigravity) and in-Jira Rovo must share knox-begin, knox-ask, knox-record-decision, and knox-check-diff so tool catalogs cannot drift.',
      rejectedAlternatives: [
        'Maintain separate MCP and Rovo handler implementations',
      ],
      files: ['forge-app/src/actions/index.ts', 'forge-app/manifest.yml'],
      tags: ['connect-ai-editors', 'rovo', 'mcp', 'knox-check-diff'],
      symbols: ['knox-rovo-mcp', 'knox-rovo-agent'],
      relatedToId: d1.id,
      relationType: 'implements',
      commitSha: 'a1b2c3d4e5f6789012345678abcdef0123456789',
      prNumber: 42,
      repositorySlug: 'Diva143V/Knox',
    });

    // D5 Context Note — user ticket linked into the graph
    const d5 = await this.recordDecision({
      projectKey,
      actor: 'sam.ortiz',
      kind: 'note',
      summary: 'User ticket DEMO-101: document Streamable HTTP MCP URL for Connect AI Editors',
      rationale:
        'Context Note from a user/Jira request: judges must configure serverUrl/url (not mcp-remote) after OAuth. Linked for knox-create-ticket / Import Knowledge demos.',
      rejectedAlternatives: ['Keep mcp-remote SSE snippets that fail with -32020'],
      files: [
        'forge-app/custom-ui/src/components/views/McpView.tsx',
        'docs/MCP_SERVER_URL_CONFIG.md',
      ],
      tags: ['context-note', 'user-ticket', 'mcp', 'connect-ai-editors'],
      issueKey: 'DEMO-101',
    });

    // D6 Decision — ticket solved (same issueKey)
    await this.recordDecision({
      projectKey,
      actor: 'claude-code',
      kind: 'decide',
      summary: 'Ship MCP_SERVER_URL_CONFIG docs and native Streamable HTTP McpView snippets',
      rationale:
        'Closes DEMO-101: Search & Ask and Connect AI Editors demos now show the Forge MCP URL judges paste into Cursor/Claude/Antigravity.',
      rejectedAlternatives: ['Document only in a private Confluence page'],
      files: [
        'docs/MCP_SERVER_URL_CONFIG.md',
        'forge-app/custom-ui/src/components/views/McpView.tsx',
        'forge-app/custom-ui/src/lib/mcpCatalog.ts',
      ],
      tags: ['decision', 'mcp', 'ticket-solved', 'knox-ask'],
      issueKey: 'DEMO-101',
      relatedToId: d5.id,
      relationType: 'implements',
      commitSha: 'f0e1d2c3b4a5968778695a4b3c2d1e0f9a8b7c6d',
      prNumber: 15,
      repositorySlug: 'Diva143V/Knox',
    });

    // D7 Open Question — still open (Question Resolver / knox-resolve-doubt)
    await this.recordDecision({
      projectKey,
      actor: 'antigravity',
      kind: 'doubt',
      summary: 'Open Question: confirm 429 retry backoff when knox-create-ticket storms fire',
      rationale:
        'Concurrent Architecture Rule findings could burst Jira REST. Leave open so Question Resolvers can demo knox-resolve-doubt.',
      rejectedAlternatives: ['Silently drop failed issue creation requests'],
      files: [
        'forge-app/src/adapters/forgeJiraAdapter.ts',
        'forge-app/src/adapters/httpRetry.ts',
      ],
      tags: ['open-question', 'jira', 'knox-create-ticket', 'resilience'],
      relatedToId: d3.id,
      relationType: 'relates_to',
    });

    // D8 Open Question — resolved via knox-resolve-doubt path
    const d8 = await this.recordDecision({
      projectKey,
      actor: 'priya.shah',
      kind: 'doubt',
      summary: 'Open Question: must storage delete knox_relations when a decision is removed?',
      rationale:
        'Forge SQL omits ON DELETE CASCADE; Question Resolver investigated whether deleteDecision must clean child edges.',
      rejectedAlternatives: ['Leave orphan relation rows'],
      files: ['forge-app/src/adapters/forgeSqlStorage.ts'],
      tags: ['open-question', 'forge-sql', 'knox-resolve-doubt'],
      relatedToId: d2.id,
      relationType: 'relates_to',
    });

    await this.resolveDoubt(
      projectKey,
      d8.id,
      'Resolved with knox-resolve-doubt: ForgeSqlStorageAdapter.deleteDecision removes incident knox_relations rows before deleting the decision.',
    );
    await this.storage.saveRelation({
      id: randomUUID(),
      projectKey,
      sourceId: d2.id,
      targetId: d8.id,
      relationType: 'resolves',
    });

    // D9 Context Note — recommendation (Import Knowledge / Confluence)
    await this.recordDecision({
      projectKey,
      actor: 'alex.chen',
      kind: 'note',
      summary: 'Recommendation: run weekly knox-index-confluence / ADR import for Import Knowledge',
      rationale:
        'Context Note recommendation: keep Search & Ask grounded by importing Confluence ADRs via knox-import-confluence-adr and knox-index-confluence on a cadence.',
      rejectedAlternatives: ['Rely only on live IDE transcripts'],
      files: [
        'forge-app/src/adapters/forgeConfluenceAdapter.ts',
        'forge-app/src/domain/decisionEngine.ts',
      ],
      tags: ['recommendation', 'import-knowledge', 'knox-index-confluence', 'knox-ask'],
    });

    return { seededCount: 9, alreadySeeded: false };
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
