import { matchesPathPrefix } from './text';
import type {
  DecisionFilter,
  KnoxDecision,
  KnoxSession,
  QueryActionsResult,
  StatusReport,
} from './types';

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

/** Computes aggregate KPIs, distributions, and 7-day activity from project data. */
export function buildStatusReport(
  projectKey: string,
  decisions: KnoxDecision[],
  sessions: KnoxSession[],
  rosterCount: number,
  now = new Date(),
): StatusReport {
  const byActor: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  const fileCounts = new Map<string, number>();

  let currentDecisions = 0;
  let openDoubts = 0;
  let resolvedDoubts = 0;
  let activeGuardrails = 0;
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
    if (d.kind === 'guardrail' && d.isCurrent) activeGuardrails += 1;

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
