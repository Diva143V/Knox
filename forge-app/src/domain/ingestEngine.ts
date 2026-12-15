import { tryParseConfluencePageId } from './confluenceUrl';
import type { DecisionEngine } from './decisionEngine';
import {
  classifyByRules,
  detectFormat,
  extractGitHubVcsLinks,
  parseTranscript,
  type IngestToolName,
  type ParsedIngestEntry,
} from './transcriptParser';
import type {
  ConfluencePageSummary,
  ConfluencePort,
  DecisionKind,
  JiraPort,
  KnoxDecision,
  RecordDecisionInput,
  StoragePort,
} from './types';

export type { IngestToolName, ParsedIngestEntry } from './transcriptParser';

export interface MultiSourceIndexReport {
  source: 'jira' | 'confluence';
  scannedCount: number;
  storedCount: number;
  dryRun: boolean;
  createdIds: string[];
  summaries: string[];
}

export interface IngestPreviewReport {
  detectedFormat: Exclude<IngestToolName, 'auto'>;
  totalParsed: number;
  countsByKind: Record<DecisionKind, number>;
  duplicateCount: number;
  filesTouched: string[];
  entries: ParsedIngestEntry[];
}

export interface IngestCommitReport extends IngestPreviewReport {
  storedCount: number;
  createdIds: string[];
}

/**
 * Stateful Import Knowledge engine that indexes parsed transcripts,
 * Jira issues, and Confluence pages into Knox storage.
 */
export class IngestEngine {
  constructor(
    private readonly storage: StoragePort,
    private readonly decisions: DecisionEngine,
  ) {}

  detectFormat(raw: string): Exclude<IngestToolName, 'auto'> {
    return detectFormat(raw);
  }

  parseTranscript(
    raw: string,
    toolHint: IngestToolName = 'auto',
    actorOverride?: string,
  ): { format: Exclude<IngestToolName, 'auto'>; entries: ParsedIngestEntry[] } {
    return parseTranscript(raw, toolHint, actorOverride);
  }

  async previewIngest(
    projectKey: string,
    raw: string,
    toolHint: IngestToolName = 'auto',
    actorOverride?: string,
  ): Promise<IngestPreviewReport> {
    await this.storage.ensureReady();
    const { format, entries } = this.parseTranscript(raw, toolHint, actorOverride);
    const existing = await this.storage.listDecisions({ projectKey, currentOnly: true });
    const existingSummaries = new Set(existing.map((d) => d.summary.toLowerCase()));

    const countsByKind: Record<DecisionKind, number> = {
      decide: 0,
      doubt: 0,
      guardrail: 0,
      note: 0,
    };
    const touched = new Set<string>();
    let duplicateCount = 0;

    for (const entry of entries) {
      countsByKind[entry.kind] += 1;
      for (const f of entry.files) touched.add(f);
      if (existingSummaries.has(entry.summary.toLowerCase())) {
        duplicateCount += 1;
      }
    }

    return {
      detectedFormat: format,
      totalParsed: entries.length,
      countsByKind,
      duplicateCount,
      filesTouched: Array.from(touched),
      entries,
    };
  }

  async commitIngest(
    projectKey: string,
    raw: string,
    toolHint: IngestToolName = 'auto',
    actorOverride?: string,
  ): Promise<IngestCommitReport> {
    const preview = await this.previewIngest(projectKey, raw, toolHint, actorOverride);
    const createdIds: string[] = [];

    for (const entry of preview.entries) {
      const input: RecordDecisionInput = {
        projectKey,
        actor: entry.actor,
        kind: entry.kind,
        summary: entry.summary,
        rationale: entry.rationale,
        rejectedAlternatives: entry.rejectedAlternatives,
        files: entry.files,
        tags: [...entry.tags, preview.detectedFormat],
        commitSha: entry.commitSha,
        repositorySlug: entry.repositorySlug ?? null,
        prNumber: entry.prNumber ?? null,
        confidence: entry.confidence,
      };
      const saved: KnoxDecision = await this.decisions.recordDecision(input);
      if ((saved.seenCount ?? 1) === 1) {
        createdIds.push(saved.id);
      }
    }

    return {
      ...preview,
      storedCount: createdIds.length,
      createdIds,
    };
  }

  /**
   * Indexes Jira issues (by issueKey, JQL, or project default) into Knox decisions/doubts.
   */
  async indexJiraIssues(
    projectKey: string,
    options: { issueKey?: string; jql?: string; limit?: number },
    jira: JiraPort,
    dryRun = false,
  ): Promise<MultiSourceIndexReport> {
    await this.storage.ensureReady();
    const safeProject = projectKey.trim();
    const jql = options.jql?.trim()
      ? options.jql.trim()
      : options.issueKey?.trim()
        ? `key = "${options.issueKey.trim()}"`
        : `project = "${safeProject}" ORDER BY updated DESC`;

    const issues = await jira.searchIssues(jql, options.limit ?? 20);
    const createdIds: string[] = [];
    const summaries: string[] = [];

    for (const issue of issues) {
      const combined = [issue.summary, issue.descriptionText, issue.commentsText]
        .filter(Boolean)
        .join('\n');
      const parsed = classifyByRules(combined, issue.reporterName || 'jira', undefined, undefined);
      const kind: DecisionKind = parsed?.kind ?? 'note';
      const vcs = extractGitHubVcsLinks(combined);
      const summary = `${issue.key}: ${issue.summary}`.slice(0, 500);
      summaries.push(summary);

      if (dryRun) continue;

      const saved = await this.decisions.recordDecision({
        projectKey: safeProject,
        issueKey: issue.key,
        actor: issue.reporterName || 'jira',
        kind,
        summary,
        rationale: issue.descriptionText ? issue.descriptionText.slice(0, 4000) : null,
        rejectedAlternatives: parsed?.rejectedAlternatives ?? [],
        files: parsed?.files ?? [],
        tags: Array.from(
          new Set([
            'ingested',
            'source:jira',
            ...(vcs.repositorySlug ? ['source:github'] : []),
          ]),
        ),
        commitSha: vcs.commitSha ?? null,
        repositorySlug: vcs.repositorySlug ?? null,
        prNumber: vcs.prNumber ?? null,
        confidence: parsed?.confidence ?? 0.75,
      });
      if ((saved.seenCount ?? 1) === 1) {
        createdIds.push(saved.id);
      }
    }

    return {
      source: 'jira',
      scannedCount: issues.length,
      storedCount: createdIds.length,
      dryRun,
      createdIds,
      summaries,
    };
  }

  /**
   * Indexes a Confluence Page (ID or URL) or Space (by key/ID) into Knox decisions.
   */
  async indexConfluenceSource(
    projectKey: string,
    options: { pageIdOrUrl?: string; spaceKey?: string; limit?: number },
    confluence: ConfluencePort,
    dryRun = false,
  ): Promise<MultiSourceIndexReport> {
    await this.storage.ensureReady();
    const safeProject = projectKey.trim();
    const pages: ConfluencePageSummary[] = [];

    const pageId = options.pageIdOrUrl ? tryParseConfluencePageId(options.pageIdOrUrl) : null;
    if (pageId) {
      pages.push(await confluence.getPage(pageId));
    } else if (options.spaceKey?.trim()) {
      const spacePages = await confluence.listSpacePages(
        options.spaceKey.trim(),
        options.limit ?? 20,
      );
      pages.push(...spacePages);
    } else {
      throw new Error('Provide a Confluence Page ID/URL or Space Key.');
    }

    const createdIds: string[] = [];
    const summaries: string[] = [];

    for (const page of pages) {
      summaries.push(page.title);
      if (dryRun) continue;
      const saved = await this.decisions.importConfluenceAdr(
        safeProject,
        page.id,
        'confluence',
        confluence,
      );
      if ((saved.seenCount ?? 1) === 1) {
        createdIds.push(saved.id);
      }
    }

    return {
      source: 'confluence',
      scannedCount: pages.length,
      storedCount: createdIds.length,
      dryRun,
      createdIds,
      summaries,
    };
  }
}
