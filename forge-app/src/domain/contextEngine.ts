import { randomUUID } from 'node:crypto';
import { scoreDecisionRelevance } from './decisionEngine';
import type { KnoxDecision, KnoxSession, StoragePort } from './types';

export interface BeginSessionInput {
  projectKey: string;
  actor: string;
  task?: string | null;
  budget?: number;
}

export interface BeginSessionResult {
  session: KnoxSession;
  resumed: boolean;
  contextDigest: string;
  items: KnoxDecision[];
  truncated: boolean;
}

export interface HandoffSessionResult {
  session: KnoxSession;
  digest: string;
  decisionsCount: number;
  openDoubtsCount: number;
}

export interface ContextQueryInput {
  projectKey: string;
  view: 'context' | 'file' | 'symbol' | 'query';
  filePath?: string;
  files?: string[];
  symbols?: string[];
  query?: string;
  budget?: number;
}

export interface BudgetedContextResult {
  digest: string;
  items: KnoxDecision[];
  truncated: boolean;
  estimatedTokens: number;
}

/**
 * Manages session lifecycle (begin/handoff), multi-factor ranking, and
 * two-pass token-budgeted context packing.
 */
export class ContextEngine {
  constructor(private readonly storage: StoragePort) {}

  async beginSession(input: BeginSessionInput): Promise<BeginSessionResult> {
    await this.storage.ensureReady();
    const actor = input.actor.trim() || 'agent';
    const existing = await this.storage.findOpenSession(input.projectKey, actor);

    let session: KnoxSession;
    let resumed = false;
    if (existing) {
      session = existing;
      resumed = true;
    } else {
      session = {
        id: randomUUID(),
        projectKey: input.projectKey,
        actor,
        task: input.task?.trim() || null,
        startedAt: new Date().toISOString(),
        endedAt: null,
        isOpen: true,
      };
      await this.storage.startSession(session);
    }

    const packed = await this.buildBudgetedContext({
      projectKey: input.projectKey,
      view: input.task ? 'query' : 'context',
      query: input.task ?? undefined,
      budget: input.budget ?? 1200,
    });

    return {
      session,
      resumed,
      contextDigest: packed.digest,
      items: packed.items,
      truncated: packed.truncated,
    };
  }

  async handoffSession(
    projectKey: string,
    sessionId: string,
    budget = 800,
  ): Promise<HandoffSessionResult> {
    await this.storage.ensureReady();
    const closed = await this.storage.endSession(
      projectKey,
      sessionId,
      new Date().toISOString(),
    );
    if (!closed) {
      throw new Error(`Session ${sessionId} not found in ${projectKey}`);
    }

    const all = await this.storage.listDecisions({ projectKey, currentOnly: true });
    const sessionDecisions = all.filter((d) => d.sessionId === sessionId);
    const source = sessionDecisions.length > 0 ? sessionDecisions : all.slice(0, 15);
    const packed = packDecisions(source, budget);

    const openDoubtsCount = source.filter(
      (d) => d.kind === 'doubt' && !d.isResolved,
    ).length;

    return {
      session: closed,
      digest: packed.digest,
      decisionsCount: source.length,
      openDoubtsCount,
    };
  }

  async buildBudgetedContext(
    input: ContextQueryInput,
  ): Promise<BudgetedContextResult> {
    await this.storage.ensureReady();
    const [all, relations] = await Promise.all([
      this.storage.listDecisions({
        projectKey: input.projectKey,
        currentOnly: true,
      }),
      this.storage.listRelations(input.projectKey),
    ]);

    const targetFiles = [
      ...(input.filePath ? [input.filePath] : []),
      ...(input.files ?? []),
    ];

    const seedIds = new Set<string>();
    const lowerQuery = (input.query ?? '').trim().toLowerCase();
    for (const d of all) {
      const fileHit = targetFiles.some((tf) => d.files.some((f) => f === tf || f.startsWith(tf)));
      const symHit = (input.symbols ?? []).some((s) =>
        (d.symbols ?? []).some((ds) => ds.toLowerCase() === s.toLowerCase()),
      );
      const queryHit =
        lowerQuery.length > 0 && d.summary.toLowerCase().includes(lowerQuery);
      if (fileHit || symHit || queryHit) seedIds.add(d.id);
    }

    const anchorIds = new Set<string>(seedIds);
    for (const rel of relations) {
      if (seedIds.has(rel.sourceId)) anchorIds.add(rel.targetId);
      if (seedIds.has(rel.targetId)) anchorIds.add(rel.sourceId);
    }

    const ranked = rankDecisions(all, {
      files: targetFiles,
      symbols: input.symbols,
      query: input.query,
      anchorIds,
    });

    const packed = packDecisions(ranked, input.budget ?? 1200);
    if (lowerQuery.length > 0) {
      await this.storage.recordQueryLog({
        id: randomUUID(),
        projectKey: input.projectKey,
        query: input.query ?? '',
        resultCount: packed.items.length,
        emptyReason: packed.items.length === 0 ? 'no_matching_context' : null,
        createdAt: new Date().toISOString(),
      });
    }
    return packed;
  }
}

export function rankDecisions(
  decisions: KnoxDecision[],
  options: {
    files?: string[];
    symbols?: string[];
    query?: string;
    anchorIds?: Set<string>;
  },
): KnoxDecision[] {
  return decisions
    .map((d) => ({
      decision: d,
      score: scoreDecisionRelevance(d, options),
    }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.decision);
}

/**
 * Two-pass token-budgeted packer: reserves active constraints (`decide`,
 * `guardrail`, unresolved `doubt`) before ordinary notes, then restores rank order.
 */
export function packDecisions(
  ranked: KnoxDecision[],
  budgetTokens: number,
): BudgetedContextResult {
  const safeBudget = Math.max(50, Math.min(4000, budgetTokens));
  const indexed = ranked.map((d, idx) => ({ d, idx, line: formatCompactLine(d) }));

  const isConstraint = (d: KnoxDecision) =>
    d.kind === 'decide' ||
    d.kind === 'guardrail' ||
    (d.kind === 'doubt' && !d.isResolved);

  const selected = new Set<number>();
  let usedTokens = 0;

  for (const item of indexed) {
    if (!isConstraint(item.d)) continue;
    const cost = estimateTokens(item.line);
    if (usedTokens + cost > safeBudget && selected.size > 0) continue;
    selected.add(item.idx);
    usedTokens += cost;
  }

  for (const item of indexed) {
    if (selected.has(item.idx)) continue;
    const cost = estimateTokens(item.line);
    if (usedTokens + cost > safeBudget) continue;
    selected.add(item.idx);
    usedTokens += cost;
  }

  const items = indexed.filter((item) => selected.has(item.idx)).map((item) => item.d);
  const digest = items.map(formatCompactLine).join('\n');

  return {
    digest,
    items,
    truncated: items.length < ranked.length,
    estimatedTokens: usedTokens,
  };
}

function formatCompactLine(d: KnoxDecision): string {
  const status = d.kind === 'doubt' && !d.isResolved ? 'OPEN_DOUBT' : d.kind.toUpperCase();
  const files = d.files.length > 0 ? ` [${d.files.slice(0, 3).join(', ')}]` : '';
  const rejected =
    d.rejectedAlternatives.length > 0
      ? ` | Avoid: ${d.rejectedAlternatives.join('; ')}`
      : '';
  return `- [${status}] ${d.summary}${files}${rejected}`;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}
