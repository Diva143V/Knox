import { matchesPathPrefix } from './text';
import type {
  DecisionFilter,
  GuardrailHealth,
  KnowledgeGap,
  KnoxDecision,
  KnoxSession,
  OwnershipCoverage,
  QueryActionsResult,
  QueryLogEntry,
  RosterMember,
  StatusReport,
  StoragePort,
  UpdateDecisionInput,
} from './types';

/**
 * Merges mutable fields from an UpdateDecisionInput onto an existing KnoxDecision.
 * Copies array fields so callers and in-memory stores cannot share mutable references.
 */
export function mergeDecisionUpdate(
  existing: KnoxDecision,
  input: UpdateDecisionInput,
): KnoxDecision {
  return {
    ...existing,
    summary: input.summary !== undefined ? input.summary : existing.summary,
    kind: input.kind !== undefined ? input.kind : existing.kind,
    rationale: input.rationale !== undefined ? input.rationale : existing.rationale,
    rejectedAlternatives:
      input.rejectedAlternatives !== undefined
        ? [...input.rejectedAlternatives]
        : existing.rejectedAlternatives,
    files: input.files !== undefined ? [...input.files] : existing.files,
    tags: input.tags !== undefined ? [...input.tags] : existing.tags,
    symbols: input.symbols !== undefined ? [...input.symbols] : existing.symbols,
    contextSummary:
      input.contextSummary !== undefined ? input.contextSummary : existing.contextSummary,
    significance:
      input.significance !== undefined ? input.significance : existing.significance,
    isCurrent: input.isCurrent !== undefined ? input.isCurrent : existing.isCurrent,
    isResolved: input.isResolved !== undefined ? input.isResolved : existing.isResolved,
    resolutionNote:
      input.resolutionNote !== undefined ? input.resolutionNote : existing.resolutionNote,
    waivedBy: input.waivedBy !== undefined ? input.waivedBy : existing.waivedBy,
    waiveReason: input.waiveReason !== undefined ? input.waiveReason : existing.waiveReason,
    waivedIssueKey:
      input.waivedIssueKey !== undefined ? input.waivedIssueKey : existing.waivedIssueKey,
    repositorySlug:
      input.repositorySlug !== undefined ? input.repositorySlug : existing.repositorySlug,
    prNumber: input.prNumber !== undefined ? input.prNumber : existing.prNumber,
  };
}

/**
 * Loads an existing decision from StoragePort, merges the update fields,
 * and persists the updated record via saveDecision.
 */
export async function updateDecisionInStorage(
  storage: StoragePort,
  input: UpdateDecisionInput,
): Promise<KnoxDecision | null> {
  const existing = await storage.getDecision(input.projectKey, input.id);
  if (!existing) return null;

  const updated = mergeDecisionUpdate(existing, input);
  await storage.saveDecision(updated);
  return updated;
}

/**
 * Queries raw project records from StoragePort and assembles the StatusReport.
 */
export async function fetchStatusReport(
  storage: StoragePort,
  projectKey: string,
): Promise<StatusReport> {
  await storage.ensureReady();
  const [decisions, sessions, roster, queryLogs] = await Promise.all([
    storage.listDecisions({ projectKey }),
    storage.listRecentSessions(projectKey, 100),
    storage.listRosterMembers(projectKey),
    storage.listQueryLogs(projectKey, 200),
  ]);
  return buildStatusReport(projectKey, decisions, sessions, roster, queryLogs);
}

/**
 * Applies rich DecisionFilter predicates (text, file, actor, since, symbols,
 * tags, significance, cursor) and returns cursor-paginated results.
 */
export function filterAndPaginateDecisions(
  decisions: KnoxDecision[],
  filter: DecisionFilter,
): QueryActionsResult {
  const textLower = filter.text?.trim().toLowerCase() ?? '';
  const actorLower = filter.actor?.trim().toLowerCase() ?? '';
  const fileFilter = filter.file?.trim().replace(/\\/g, '/') ?? '';

  const filtered = decisions.filter((d) => {
    if (d.projectKey !== filter.projectKey) return false;
    if (filter.issueKey && d.issueKey !== filter.issueKey) return false;
    if (filter.kind && d.kind !== filter.kind) return false;
    if (filter.currentOnly && !d.isCurrent) return false;
    if (filter.unresolvedOnly && d.isResolved) return false;
    if (filter.isResolved !== undefined && d.isResolved !== filter.isResolved) {
      return false;
    }
    if (filter.significance && (d.significance ?? 'major') !== filter.significance) {
      return false;
    }
    if (actorLower && d.actor.toLowerCase() !== actorLower) return false;
    if (filter.since && d.createdAt < filter.since) return false;

    if (fileFilter) {
      const hasFile = d.files.some(
        (f) =>
          matchesPathPrefix(f, fileFilter) ||
          f.toLowerCase().includes(fileFilter.toLowerCase()),
      );
      if (!hasFile) return false;
    }

    if (filter.symbols && filter.symbols.length > 0) {
      const decSymbols = new Set((d.symbols ?? []).map((s) => s.toLowerCase()));
      if (!filter.symbols.some((s) => decSymbols.has(s.toLowerCase()))) return false;
    }

    if (filter.tags && filter.tags.length > 0) {
      const decTags = new Set(d.tags.map((t) => t.toLowerCase()));
      if (!filter.tags.some((t) => decTags.has(t.toLowerCase()))) return false;
    }

    if (textLower) {
      const haystack = [
        d.summary,
        d.rationale ?? '',
        d.contextSummary ?? '',
        d.rejectedAlternatives.join(' '),
        d.files.join(' '),
        d.tags.join(' '),
        (d.symbols ?? []).join(' '),
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(textLower)) return false;
    }

    return true;
  });

  filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const offset = decodeCursor(filter.cursor);
  const limit =
    filter.limit !== undefined && Number.isFinite(filter.limit)
      ? Math.floor(Math.max(1, Math.min(200, filter.limit)))
      : filtered.length;

  const items = filtered.slice(offset, offset + limit);
  const hasMore = offset + items.length < filtered.length;
  const nextCursor = hasMore ? encodeCursor(offset + items.length) : null;

  return {
    items,
    totalCount: filtered.length,
    hasMore,
    nextCursor,
  };
}

/** Computes aggregate KPIs, distributions, 7-day activity, and observability panels from project data. */
export function buildStatusReport(
  projectKey: string,
  decisions: KnoxDecision[],
  sessions: KnoxSession[],
  rosterOrCount: number | RosterMember[],
  queryLogsOrNow: QueryLogEntry[] | Date = [],
  nowArg = new Date(),
): StatusReport {
  const roster = Array.isArray(rosterOrCount) ? rosterOrCount : [];
  const rosterCount = Array.isArray(rosterOrCount) ? rosterOrCount.length : rosterOrCount;
  const queryLogs = Array.isArray(queryLogsOrNow) ? queryLogsOrNow : [];
  const now = queryLogsOrNow instanceof Date ? queryLogsOrNow : nowArg;
  const byActor: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  const fileCounts = new Map<string, number>();

  let currentDecisions = 0;
  let openDoubts = 0;
  let resolvedDoubts = 0;
  let activeGuardrails = 0;
  let waivedGuardrails = 0;
  let totalGuardrails = 0;
  let supersededCount = 0;

  for (const d of decisions) {
    byActor[d.actor] = (byActor[d.actor] ?? 0) + 1;
    byKind[d.kind] = (byKind[d.kind] ?? 0) + 1;
    if (d.isCurrent) currentDecisions += 1;
    else supersededCount += 1;
    if (d.kind === 'doubt') {
      if (d.isResolved) resolvedDoubts += 1;
      else openDoubts += 1;
    }
    if (d.kind === 'guardrail' && d.isCurrent) {
      totalGuardrails += 1;
      if (d.waivedBy || d.waivedIssueKey) {
        waivedGuardrails += 1;
      } else {
        activeGuardrails += 1;
      }
    }

    for (const file of d.files) {
      fileCounts.set(file, (fileCounts.get(file) ?? 0) + 1);
    }
  }

  const dayCounts = new Map<string, number>();
  for (let i = 6; i >= 0; i -= 1) {
    const dt = new Date(now);
    dt.setUTCDate(dt.getUTCDate() - i);
    dayCounts.set(dt.toISOString().slice(0, 10), 0);
  }
  for (const d of decisions) {
    const day = d.createdAt.slice(0, 10);
    if (dayCounts.has(day)) {
      dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1);
    }
  }

  const topFiles = Array.from(fileCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([file, count]) => ({ file, count }));

  const knowledgeGaps = aggregateKnowledgeGaps(queryLogs);
  const guardrailHealth: GuardrailHealth = {
    active: activeGuardrails,
    waived: waivedGuardrails,
    total: totalGuardrails,
  };
  const ownershipCoverage = computeOwnershipCoverage(decisions, roster);

  return {
    projectKey,
    totalDecisions: decisions.length,
    currentDecisions,
    openDoubts,
    resolvedDoubts,
    activeGuardrails,
    supersededCount,
    openSessions: sessions.filter((s) => s.isOpen).length,
    totalSessions: sessions.length,
    rosterCount,
    byActor,
    byKind,
    recentActivityByDay: Array.from(dayCounts.entries()).map(([date, count]) => ({
      date,
      count,
    })),
    topFiles,
    knowledgeGaps,
    guardrailHealth,
    ownershipCoverage,
  };
}

function aggregateKnowledgeGaps(queryLogs: QueryLogEntry[]): KnowledgeGap[] {
  const grouped = new Map<string, KnowledgeGap>();

  for (const log of queryLogs) {
    if (log.emptyReason === null || log.emptyReason === '') continue;
    const normalized = log.query.trim().toLowerCase();
    if (!normalized) continue;

    const existing = grouped.get(normalized);
    if (!existing) {
      grouped.set(normalized, {
        query: normalized,
        count: 1,
        lastAskedAt: log.createdAt,
        emptyReason: log.emptyReason,
      });
    } else {
      existing.count += 1;
      if (log.createdAt >= existing.lastAskedAt) {
        existing.lastAskedAt = log.createdAt;
        existing.emptyReason = log.emptyReason;
      }
    }
  }

  return Array.from(grouped.values())
    .sort((a, b) => b.count - a.count || b.lastAskedAt.localeCompare(a.lastAskedAt))
    .slice(0, 10);
}

function computeOwnershipCoverage(
  decisions: KnoxDecision[],
  roster: RosterMember[],
): OwnershipCoverage {
  const ownedPatterns = roster.flatMap((member) => member.ownedPaths);
  const uniqueFiles = new Set<string>();

  for (const d of decisions) {
    if (!d.isCurrent) continue;
    for (const file of d.files) {
      const normalized = file.trim();
      if (normalized) uniqueFiles.add(normalized);
    }
  }

  const unownedFiles = Array.from(uniqueFiles)
    .filter((file) => !ownedPatterns.some((pattern) => matchesPathPrefix(file, pattern)))
    .sort((a, b) => a.localeCompare(b));

  return {
    unownedFiles,
    ownerCount: roster.length,
  };
}

function encodeCursor(offset: number): string {
  return Buffer.from(String(offset), 'utf8').toString('base64');
}

function decodeCursor(cursor?: string): number {
  if (!cursor) return 0;
  try {
    const parsed = Number.parseInt(
      Buffer.from(cursor, 'base64').toString('utf8'),
      10,
    );
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  } catch {
    return 0;
  }
}
