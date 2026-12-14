import { migrationRunner, sql } from '@forge/sql';
import { buildStatusReport, filterAndPaginateDecisions } from '../domain/queryFilter';
import type {
  DecisionFilter,
  DecisionKind,
  DecisionRelation,
  DecisionSignificance,
  KnoxDecision,
  KnoxSession,
  QueryActionsResult,
  QueryLogEntry,
  RelationType,
  RosterMember,
  RosterRole,
  StatusReport,
  StoragePort,
  UpdateDecisionInput,
} from '../domain/types';

interface DecisionRow {
  id: string;
  project_key: string;
  issue_key: string | null;
  actor: string;
  kind: string;
  summary: string;
  rationale: string | null;
  rejected_alternatives_json: string;
  files_json: string;
  tags_json: string;
  symbols_json?: string | null;
  context_summary?: string | null;
  significance?: string | null;
  confidence?: number | null;
  commit_sha?: string | null;
  repository_slug?: string | null;
  pr_number?: number | null;
  session_id?: string | null;
  seen_count?: number | null;
  dedupe_key?: string | null;
  waived_by?: string | null;
  waive_reason?: string | null;
  waived_issue_key?: string | null;
  is_current: number;
  is_resolved: number;
  resolution_note: string | null;
  confluence_page_id: string | null;
  created_at: string;
}

interface RelationRow {
  id: string;
  project_key: string;
  source_id: string;
  target_id: string;
  relation_type: string;
}

interface SessionRow {
  id: string;
  project_key: string;
  actor: string;
  task: string | null;
  started_at: string;
  ended_at: string | null;
  is_open: number;
}

interface RosterRow {
  project_key: string;
  account_id: string;
  display_name: string;
  avatar_url: string | null;
  role: string;
  owned_paths_json: string;
  added_at: string;
}

let migrationPromise: Promise<void> | null = null;

/**
 * Forge SQL implementation of StoragePort using TiDB-compatible MySQL tables
 * and idempotent migrationRunner checkpoints.
 */
export class ForgeSqlStorageAdapter implements StoragePort {
  async ensureReady(): Promise<void> {
    if (!migrationPromise) {
      migrationPromise = runMigrations().catch((err) => {
        migrationPromise = null;
        throw err;
      });
    }
    await migrationPromise;
  }

  async saveDecision(decision: KnoxDecision): Promise<void> {
    await this.ensureReady();
    const existingById = await sql
      .prepare<{ project_key: string }>(
        'SELECT project_key FROM knox_decisions WHERE id = ? LIMIT 1',
      )
      .bindParams(decision.id)
      .execute();
    const existingProjectKey = existingById.rows[0]?.project_key;
    if (
      existingProjectKey !== undefined &&
      existingProjectKey !== decision.projectKey
    ) {
      throw new Error(
        `Decision id ${decision.id} already belongs to project ${existingProjectKey}`,
      );
    }

    const query = `
      INSERT INTO knox_decisions (
        id, project_key, issue_key, actor, kind, summary, rationale,
        rejected_alternatives_json, files_json, tags_json,
        symbols_json, context_summary, significance, confidence,
        commit_sha, repository_slug, pr_number, session_id, seen_count, dedupe_key,
        waived_by, waive_reason, waived_issue_key,
        is_current, is_resolved, resolution_note, confluence_page_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        project_key = VALUES(project_key),
        issue_key = VALUES(issue_key),
        summary = VALUES(summary),
        rationale = VALUES(rationale),
        rejected_alternatives_json = VALUES(rejected_alternatives_json),
        files_json = VALUES(files_json),
        tags_json = VALUES(tags_json),
        symbols_json = VALUES(symbols_json),
        context_summary = VALUES(context_summary),
        significance = VALUES(significance),
        confidence = VALUES(confidence),
        commit_sha = VALUES(commit_sha),
        repository_slug = VALUES(repository_slug),
        pr_number = VALUES(pr_number),
        session_id = VALUES(session_id),
        seen_count = VALUES(seen_count),
        dedupe_key = VALUES(dedupe_key),
        waived_by = VALUES(waived_by),
        waive_reason = VALUES(waive_reason),
        waived_issue_key = VALUES(waived_issue_key),
        is_current = VALUES(is_current),
        is_resolved = VALUES(is_resolved),
        resolution_note = VALUES(resolution_note),
        confluence_page_id = VALUES(confluence_page_id)
    `;

    await sql
      .prepare(query)
      .bindParams(
        decision.id,
        decision.projectKey,
        decision.issueKey,
        decision.actor,
        decision.kind,
        decision.summary,
        decision.rationale,
        JSON.stringify(decision.rejectedAlternatives),
        JSON.stringify(decision.files),
        JSON.stringify(decision.tags),
        JSON.stringify(decision.symbols ?? []),
        decision.contextSummary ?? null,
        decision.significance ?? 'major',
        decision.confidence ?? null,
        decision.commitSha ?? null,
        decision.repositorySlug ?? null,
        decision.prNumber ?? null,
        decision.sessionId ?? null,
        decision.seenCount ?? 1,
        decision.dedupeKey ?? null,
        decision.waivedBy ?? null,
        decision.waiveReason ?? null,
        decision.waivedIssueKey ?? null,
        decision.isCurrent ? 1 : 0,
        decision.isResolved ? 1 : 0,
        decision.resolutionNote,
        decision.confluencePageId,
        decision.createdAt,
      )
      .execute();
  }

  async getDecision(projectKey: string, id: string): Promise<KnoxDecision | null> {
    await this.ensureReady();
    const result = await sql
      .prepare<DecisionRow>(
        'SELECT * FROM knox_decisions WHERE project_key = ? AND id = ? LIMIT 1',
      )
      .bindParams(projectKey, id)
      .execute();

    const row = result.rows[0];
    return row ? mapDecisionRow(row) : null;
  }

  async updateDecision(input: UpdateDecisionInput): Promise<KnoxDecision | null> {
    const existing = await this.getDecision(input.projectKey, input.id);
    if (!existing) return null;

    const updated: KnoxDecision = {
      ...existing,
      summary: input.summary !== undefined ? input.summary : existing.summary,
      kind: input.kind !== undefined ? input.kind : existing.kind,
      rationale: input.rationale !== undefined ? input.rationale : existing.rationale,
      rejectedAlternatives:
        input.rejectedAlternatives !== undefined
          ? input.rejectedAlternatives
          : existing.rejectedAlternatives,
      files: input.files !== undefined ? input.files : existing.files,
      tags: input.tags !== undefined ? input.tags : existing.tags,
      symbols: input.symbols !== undefined ? input.symbols : existing.symbols,
      contextSummary:
        input.contextSummary !== undefined ? input.contextSummary : existing.contextSummary,
      significance:
        input.significance !== undefined ? input.significance : existing.significance,
      isCurrent:
        input.isCurrent !== undefined ? input.isCurrent : existing.isCurrent,
      isResolved:
        input.isResolved !== undefined ? input.isResolved : existing.isResolved,
      resolutionNote:
        input.resolutionNote !== undefined ? input.resolutionNote : existing.resolutionNote,
      waivedBy: input.waivedBy !== undefined ? input.waivedBy : existing.waivedBy,
      waiveReason:
        input.waiveReason !== undefined ? input.waiveReason : existing.waiveReason,
      waivedIssueKey:
        input.waivedIssueKey !== undefined ? input.waivedIssueKey : existing.waivedIssueKey,
      repositorySlug:
        input.repositorySlug !== undefined ? input.repositorySlug : existing.repositorySlug,
      prNumber: input.prNumber !== undefined ? input.prNumber : existing.prNumber,
    };

    await this.saveDecision(updated);
    return updated;
  }

  async listDecisions(filter: DecisionFilter): Promise<KnoxDecision[]> {
    const result = await this.queryActions(filter);
    return result.items;
  }

  async queryActions(filter: DecisionFilter): Promise<QueryActionsResult> {
    await this.ensureReady();
    const clauses: string[] = ['project_key = ?'];
    const params: Array<string | number> = [filter.projectKey];

    if (filter.issueKey) {
      clauses.push('issue_key = ?');
      params.push(filter.issueKey);
    }
    if (filter.kind) {
      clauses.push('kind = ?');
      params.push(filter.kind);
    }
    if (filter.currentOnly) {
      clauses.push('is_current = 1');
    }
    if (filter.unresolvedOnly) {
      clauses.push('is_resolved = 0');
    } else if (filter.isResolved !== undefined) {
      clauses.push('is_resolved = ?');
      params.push(filter.isResolved ? 1 : 0);
    }
    if (filter.since) {
      clauses.push('created_at >= ?');
      params.push(filter.since);
    }

    const needsInMemoryFilter = Boolean(
      filter.text ||
        filter.file ||
        filter.actor ||
        filter.significance ||
        (filter.symbols && filter.symbols.length > 0) ||
        (filter.tags && filter.tags.length > 0) ||
        filter.cursor,
    );

    // Forge SQL rejects bound LIMIT placeholders (ER_WRONG_ARGUMENTS).
    let limitClause = ' LIMIT 500';
    if (!needsInMemoryFilter && filter.limit !== undefined && Number.isFinite(filter.limit)) {
      const safeLimit = Math.floor(Math.max(1, Math.min(200, filter.limit)));
      limitClause = ` LIMIT ${safeLimit}`;
    }

    const query = `SELECT * FROM knox_decisions WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC${limitClause}`;
    const result = await sql
      .prepare<DecisionRow>(query)
      .bindParams(...params)
      .execute();

    const mapped = result.rows.map(mapDecisionRow);
    return filterAndPaginateDecisions(mapped, filter);
  }

  async getStatusReport(projectKey: string): Promise<StatusReport> {
    const [decisions, sessions, roster, queryLogs] = await Promise.all([
      this.listDecisions({ projectKey }),
      this.listRecentSessions(projectKey, 100),
      this.listRosterMembers(projectKey),
      this.listQueryLogs(projectKey, 200),
    ]);
    return buildStatusReport(projectKey, decisions, sessions, roster, queryLogs);
  }

  async findDedupeCandidate(
    projectKey: string,
    dedupeKey: string,
    sinceIso?: string,
  ): Promise<KnoxDecision | null> {
    await this.ensureReady();
    const query = sinceIso
      ? 'SELECT * FROM knox_decisions WHERE project_key = ? AND is_current = 1 AND dedupe_key = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1'
      : 'SELECT * FROM knox_decisions WHERE project_key = ? AND is_current = 1 AND dedupe_key = ? ORDER BY created_at DESC LIMIT 1';
    const stmt = sql.prepare<DecisionRow>(query);
    const result = sinceIso
      ? await stmt.bindParams(projectKey, dedupeKey, sinceIso).execute()
      : await stmt.bindParams(projectKey, dedupeKey).execute();

    const row = result.rows[0];
    return row ? mapDecisionRow(row) : null;
  }

  async bumpSeenCount(projectKey: string, id: string): Promise<void> {
    await this.ensureReady();
    await sql
      .prepare(
        'UPDATE knox_decisions SET seen_count = COALESCE(seen_count, 1) + 1 WHERE project_key = ? AND id = ?',
      )
      .bindParams(projectKey, id)
      .execute();
  }

  async recordQueryLog(entry: QueryLogEntry): Promise<void> {
    await this.ensureReady();
    await sql
      .prepare(
        `INSERT INTO knox_query_log (id, project_key, query_text, result_count, empty_reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bindParams(
        entry.id,
        entry.projectKey,
        entry.query.slice(0, 500),
        entry.resultCount,
        entry.emptyReason,
        entry.createdAt,
      )
      .execute();
  }

  async listQueryLogs(projectKey: string, limit = 25): Promise<QueryLogEntry[]> {
    await this.ensureReady();
    const safeLimit = Math.floor(Math.max(1, Math.min(200, limit)));
    const result = await sql
      .prepare<{
        id: string;
        project_key: string;
        query_text: string;
        result_count: number;
        empty_reason: string | null;
        created_at: string;
      }>(
        `SELECT * FROM knox_query_log WHERE project_key = ? ORDER BY created_at DESC LIMIT ${safeLimit}`,
      )
      .bindParams(projectKey)
      .execute();

    return result.rows.map((r) => ({
      id: r.id,
      projectKey: r.project_key,
      query: r.query_text,
      resultCount: Number(r.result_count ?? 0),
      emptyReason: r.empty_reason,
      createdAt: r.created_at,
    }));
  }

  async listIssueLinkedDecisions(): Promise<KnoxDecision[]> {
    await this.ensureReady();
    const result = await sql
      .prepare<DecisionRow>(
        "SELECT * FROM knox_decisions WHERE issue_key IS NOT NULL AND issue_key != '' AND is_current = 1 ORDER BY created_at DESC LIMIT 200",
      )
      .execute();

    return result.rows.map(mapDecisionRow);
  }

  async markSuperseded(projectKey: string, id: string): Promise<void> {
    await this.ensureReady();
    await sql
      .prepare('UPDATE knox_decisions SET is_current = 0 WHERE project_key = ? AND id = ?')
      .bindParams(projectKey, id)
      .execute();
  }

  async deleteDecision(projectKey: string, id: string): Promise<void> {
    await this.ensureReady();
    await sql
      .prepare(
        'DELETE FROM knox_relations WHERE project_key = ? AND (source_id = ? OR target_id = ?)',
      )
      .bindParams(projectKey, id, id)
      .execute();
    await sql
      .prepare('DELETE FROM knox_decisions WHERE project_key = ? AND id = ?')
      .bindParams(projectKey, id)
      .execute();
  }

  async resolveDecisionDoubt(
    projectKey: string,
    id: string,
    resolutionNote: string,
  ): Promise<KnoxDecision | null> {
    await this.ensureReady();
    await sql
      .prepare(
        "UPDATE knox_decisions SET is_resolved = 1, resolution_note = ? WHERE project_key = ? AND id = ? AND kind = 'doubt'",
      )
      .bindParams(resolutionNote, projectKey, id)
      .execute();

    const updated = await this.getDecision(projectKey, id);
    return updated?.kind === 'doubt' ? updated : null;
  }

  async linkIssueToDecision(
    projectKey: string,
    id: string,
    issueKey: string,
  ): Promise<void> {
    await this.ensureReady();
    await sql
      .prepare('UPDATE knox_decisions SET issue_key = ? WHERE project_key = ? AND id = ?')
      .bindParams(issueKey, projectKey, id)
      .execute();
  }

  async saveRelation(relation: DecisionRelation): Promise<void> {
    await this.ensureReady();
    const [source, target] = await Promise.all([
      this.getDecision(relation.projectKey, relation.sourceId),
      this.getDecision(relation.projectKey, relation.targetId),
    ]);
    if (!source || !target) {
      throw new Error(
        `Cannot save relation ${relation.sourceId} -> ${relation.targetId}: missing decision in ${relation.projectKey}`,
      );
    }

    await sql
      .prepare(
        'INSERT INTO knox_relations (id, project_key, source_id, target_id, relation_type) VALUES (?, ?, ?, ?, ?)',
      )
      .bindParams(
        relation.id,
        relation.projectKey,
        relation.sourceId,
        relation.targetId,
        relation.relationType,
      )
      .execute();
  }

  async listRelations(projectKey: string): Promise<DecisionRelation[]> {
    await this.ensureReady();
    const result = await sql
      .prepare<RelationRow>(
        'SELECT id, project_key, source_id, target_id, relation_type FROM knox_relations WHERE project_key = ? LIMIT 1000',
      )
      .bindParams(projectKey)
      .execute();

    return result.rows.map((row) => ({
      id: row.id,
      projectKey: row.project_key,
      sourceId: row.source_id,
      targetId: row.target_id,
      relationType: row.relation_type as RelationType,
    }));
  }

  async startSession(session: KnoxSession): Promise<void> {
    await this.ensureReady();
    await sql
      .prepare(
        'INSERT INTO knox_sessions (id, project_key, actor, task, started_at, ended_at, is_open) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .bindParams(
        session.id,
        session.projectKey,
        session.actor,
        session.task,
        session.startedAt,
        session.endedAt,
        session.isOpen ? 1 : 0,
      )
      .execute();
  }

  async findOpenSession(projectKey: string, actor: string): Promise<KnoxSession | null> {
    await this.ensureReady();
    const result = await sql
      .prepare<SessionRow>(
        'SELECT id, project_key, actor, task, started_at, ended_at, is_open FROM knox_sessions WHERE project_key = ? AND actor = ? AND is_open = 1 ORDER BY started_at DESC LIMIT 1',
      )
      .bindParams(projectKey, actor)
      .execute();

    const row = result.rows[0];
    return row ? mapSessionRow(row) : null;
  }

  async endSession(
    projectKey: string,
    sessionId: string,
    endedAt: string,
  ): Promise<KnoxSession | null> {
    await this.ensureReady();
    await sql
      .prepare(
        'UPDATE knox_sessions SET is_open = 0, ended_at = ? WHERE project_key = ? AND id = ?',
      )
      .bindParams(endedAt, projectKey, sessionId)
      .execute();

    const result = await sql
      .prepare<SessionRow>(
        'SELECT id, project_key, actor, task, started_at, ended_at, is_open FROM knox_sessions WHERE project_key = ? AND id = ? LIMIT 1',
      )
      .bindParams(projectKey, sessionId)
      .execute();

    const row = result.rows[0];
    return row ? mapSessionRow(row) : null;
  }

  async listRecentSessions(projectKey: string, limit = 20): Promise<KnoxSession[]> {
    await this.ensureReady();
    const safeLimit = Math.floor(Math.max(1, Math.min(200, limit)));
    const result = await sql
      .prepare<SessionRow>(
        `SELECT id, project_key, actor, task, started_at, ended_at, is_open FROM knox_sessions WHERE project_key = ? ORDER BY started_at DESC LIMIT ${safeLimit}`,
      )
      .bindParams(projectKey)
      .execute();

    return result.rows.map(mapSessionRow);
  }

  async upsertRosterMember(member: RosterMember): Promise<void> {
    await this.ensureReady();
    const query = `
      INSERT INTO knox_roster (
        project_key, account_id, display_name, avatar_url, role, owned_paths_json, added_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        display_name = VALUES(display_name),
        avatar_url = VALUES(avatar_url),
        role = VALUES(role),
        owned_paths_json = VALUES(owned_paths_json)
    `;

    await sql
      .prepare(query)
      .bindParams(
        member.projectKey,
        member.accountId,
        member.displayName,
        member.avatarUrl,
        member.role,
        JSON.stringify(member.ownedPaths),
        member.addedAt,
      )
      .execute();
  }

  async removeRosterMember(projectKey: string, accountId: string): Promise<void> {
    await this.ensureReady();
    await sql
      .prepare('DELETE FROM knox_roster WHERE project_key = ? AND account_id = ?')
      .bindParams(projectKey, accountId)
      .execute();
  }

  async listRosterMembers(projectKey: string): Promise<RosterMember[]> {
    await this.ensureReady();
    const result = await sql
      .prepare<RosterRow>(
        'SELECT project_key, account_id, display_name, avatar_url, role, owned_paths_json, added_at FROM knox_roster WHERE project_key = ? ORDER BY display_name ASC LIMIT 200',
      )
      .bindParams(projectKey)
      .execute();

    return result.rows.map((row) => ({
      projectKey: row.project_key,
      accountId: row.account_id,
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      role: row.role as RosterRole,
      ownedPaths: parseJsonArray(row.owned_paths_json),
      addedAt: row.added_at,
    }));
  }
}

async function runMigrations(): Promise<void> {
  await migrationRunner
    .enqueue(
      'v001_decisions',
      `CREATE TABLE IF NOT EXISTS knox_decisions (
        id VARCHAR(64) PRIMARY KEY,
        project_key VARCHAR(32) NOT NULL,
        issue_key VARCHAR(32) NULL,
        actor VARCHAR(128) NOT NULL,
        kind VARCHAR(32) NOT NULL,
        summary VARCHAR(500) NOT NULL,
        rationale TEXT NULL,
        rejected_alternatives_json TEXT NOT NULL,
        files_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        is_current TINYINT(1) NOT NULL DEFAULT 1,
        is_resolved TINYINT(1) NOT NULL DEFAULT 1,
        resolution_note TEXT NULL,
        confluence_page_id VARCHAR(64) NULL,
        created_at VARCHAR(40) NOT NULL
      )`,
    )
    .enqueue(
      'v002_relations',
      `CREATE TABLE IF NOT EXISTS knox_relations (
        id VARCHAR(64) PRIMARY KEY,
        project_key VARCHAR(32) NOT NULL,
        source_id VARCHAR(64) NOT NULL,
        target_id VARCHAR(64) NOT NULL,
        relation_type VARCHAR(32) NOT NULL
      )`,
    )
    .enqueue(
      'v003_roster',
      `CREATE TABLE IF NOT EXISTS knox_roster (
        project_key VARCHAR(32) NOT NULL,
        account_id VARCHAR(128) NOT NULL,
        display_name VARCHAR(255) NOT NULL,
        avatar_url VARCHAR(512) NULL,
        role VARCHAR(64) NOT NULL,
        owned_paths_json TEXT NOT NULL,
        added_at VARCHAR(40) NOT NULL,
        PRIMARY KEY (project_key, account_id)
      )`,
    )
    .enqueue(
      'v004_v2_symbols',
      `ALTER TABLE knox_decisions ADD COLUMN IF NOT EXISTS symbols_json TEXT NULL`,
    )
    .enqueue(
      'v004_v2_context_summary',
      `ALTER TABLE knox_decisions ADD COLUMN IF NOT EXISTS context_summary TEXT NULL`,
    )
    .enqueue(
      'v004_v2_significance',
      `ALTER TABLE knox_decisions ADD COLUMN IF NOT EXISTS significance VARCHAR(16) NULL`,
    )
    .enqueue(
      'v004_v2_confidence',
      `ALTER TABLE knox_decisions ADD COLUMN IF NOT EXISTS confidence DOUBLE NULL`,
    )
    .enqueue(
      'v004_v2_commit_sha',
      `ALTER TABLE knox_decisions ADD COLUMN IF NOT EXISTS commit_sha VARCHAR(64) NULL`,
    )
    .enqueue(
      'v004_v2_session_id',
      `ALTER TABLE knox_decisions ADD COLUMN IF NOT EXISTS session_id VARCHAR(64) NULL`,
    )
    .enqueue(
      'v004_v2_seen_count',
      `ALTER TABLE knox_decisions ADD COLUMN IF NOT EXISTS seen_count INT NULL`,
    )
    .enqueue(
      'v004_v2_dedupe_key',
      `ALTER TABLE knox_decisions ADD COLUMN IF NOT EXISTS dedupe_key VARCHAR(128) NULL`,
    )
    .enqueue(
      'v004_v2_waived_by',
      `ALTER TABLE knox_decisions ADD COLUMN IF NOT EXISTS waived_by VARCHAR(128) NULL`,
    )
    .enqueue(
      'v004_v2_waive_reason',
      `ALTER TABLE knox_decisions ADD COLUMN IF NOT EXISTS waive_reason TEXT NULL`,
    )
    .enqueue(
      'v004_v2_waived_issue_key',
      `ALTER TABLE knox_decisions ADD COLUMN IF NOT EXISTS waived_issue_key VARCHAR(32) NULL`,
    )
    .enqueue(
      'v005_sessions',
      `CREATE TABLE IF NOT EXISTS knox_sessions (
        id VARCHAR(64) PRIMARY KEY,
        project_key VARCHAR(32) NOT NULL,
        actor VARCHAR(128) NOT NULL,
        task VARCHAR(500) NULL,
        started_at VARCHAR(40) NOT NULL,
        ended_at VARCHAR(40) NULL,
        is_open TINYINT(1) NOT NULL DEFAULT 1
      )`,
    )
    .enqueue(
      'v006_query_log',
      `CREATE TABLE IF NOT EXISTS knox_query_log (
        id VARCHAR(64) PRIMARY KEY,
        project_key VARCHAR(32) NOT NULL,
        query_text VARCHAR(500) NOT NULL,
        result_count INT NOT NULL DEFAULT 0,
        empty_reason VARCHAR(200) NULL,
        created_at VARCHAR(40) NOT NULL
      )`,
    )
    .enqueue(
      'v007_vcs_fields_repository_slug',
      `ALTER TABLE knox_decisions ADD COLUMN IF NOT EXISTS repository_slug VARCHAR(160) NULL`,
    )
    .enqueue(
      'v007_vcs_fields_pr_number',
      `ALTER TABLE knox_decisions ADD COLUMN IF NOT EXISTS pr_number INT NULL`,
    )
    .run();
}

function mapDecisionRow(row: DecisionRow): KnoxDecision {
  return {
    id: row.id,
    projectKey: row.project_key,
    issueKey: row.issue_key,
    actor: row.actor,
    kind: row.kind as DecisionKind,
    summary: row.summary,
    rationale: row.rationale,
    rejectedAlternatives: parseJsonArray(row.rejected_alternatives_json),
    files: parseJsonArray(row.files_json),
    tags: parseJsonArray(row.tags_json),
    symbols: row.symbols_json ? parseJsonArray(row.symbols_json) : [],
    contextSummary: row.context_summary ?? null,
    significance: (row.significance as DecisionSignificance | null) ?? 'major',
    confidence: row.confidence ?? null,
    commitSha: row.commit_sha ?? null,
    repositorySlug: row.repository_slug ?? null,
    prNumber: row.pr_number ?? null,
    sessionId: row.session_id ?? null,
    seenCount: row.seen_count ?? 1,
    dedupeKey: row.dedupe_key ?? null,
    waivedBy: row.waived_by ?? null,
    waiveReason: row.waive_reason ?? null,
    waivedIssueKey: row.waived_issue_key ?? null,
    isCurrent: Boolean(row.is_current),
    isResolved: Boolean(row.is_resolved),
    resolutionNote: row.resolution_note,
    confluencePageId: row.confluence_page_id,
    createdAt: row.created_at,
  };
}

function mapSessionRow(row: SessionRow): KnoxSession {
  return {
    id: row.id,
    projectKey: row.project_key,
    actor: row.actor,
    task: row.task,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    isOpen: Boolean(row.is_open),
  };
}

function parseJsonArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}
