import { ForgeConfluenceAdapter } from '../adapters/forgeConfluenceAdapter';
import { ForgeJiraAdapter } from '../adapters/forgeJiraAdapter';
import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage';
import {
  AuthPolicy,
  type KnoxCapability,
} from '../domain/authPolicy';
import { parseConfluencePageId } from '../domain/confluenceUrl';
import { ContextEngine } from '../domain/contextEngine';
import { DecisionEngine } from '../domain/decisionEngine';
import { GuardrailMatcher } from '../domain/guardrailMatcher';
import { IngestEngine } from '../domain/ingestEngine';
import { createJiraProjectAccess } from '../domain/jiraProjectAccess';
import { RosterEngine } from '../domain/rosterEngine';
import { createAndLinkTicket } from '../domain/ticketLink';
import type { ConfluencePort, JiraPort, StoragePort } from '../domain/types';
import {
  optionalString,
  parseContextView,
  parseCsvOrJsonArray,
  parseDecisionKind,
  parseFileList,
  parseIngestToolName,
  parseOptionalBoolean,
  parseOptionalInteger,
  parseRelationType,
  parseRosterRole,
  requireString,
} from './schemas';

export interface ForgeActionContext {
  accountId?: string;
}

export interface ActionResponse {
  body: string;
}

export interface KnoxActionDeps {
  storage: StoragePort;
  jira?: JiraPort;
  decisions: DecisionEngine;
  guardrails: GuardrailMatcher;
  roster: RosterEngine;
  confluence: ConfluencePort;
  context: ContextEngine;
  ingest: IngestEngine;
  auth: AuthPolicy;
  /** Used to resolve accountId via /myself when Forge omits context on MCP calls. */
  jira?: JiraPort;
}

type RawActionEvent = Record<string, unknown> & {
  payload?: Record<string, unknown>;
};

function unwrapPayload(event: unknown): Record<string, unknown> {
  if (!event || typeof event !== 'object') {
    return {};
  }
  const record = event as RawActionEvent;
  if (record.payload && typeof record.payload === 'object') {
    return record.payload;
  }
  return record;
}

function readAccountId(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.accountId === 'string' && record.accountId.trim()) {
    return record.accountId.trim();
  }
  const principal = record.principal;
  if (principal && typeof principal === 'object') {
    const id = (principal as { accountId?: unknown }).accountId;
    if (typeof id === 'string' && id.trim()) return id.trim();
  }
  return undefined;
}

/**
 * Forge Rovo/MCP may pass identity as:
 * - second function arg `context` (Forge action signature)
 * - `event.context.accountId`
 * - `event.payload.context.accountId` (Rovo nested context)
 */
function unwrapContext(
  event: unknown,
  forgeContext?: unknown,
): ForgeActionContext {
  const fromForgeArg = readAccountId(forgeContext);
  if (fromForgeArg) return { accountId: fromForgeArg };

  if (!event || typeof event !== 'object') return {};
  const record = event as RawActionEvent & {
    context?: ForgeActionContext & { principal?: { accountId?: string } };
  };

  const topLevel = readAccountId(record.context);
  if (topLevel) return { accountId: topLevel };

  if (record.payload && typeof record.payload === 'object') {
    const nested = readAccountId(
      (record.payload as { context?: unknown }).context,
    );
    if (nested) return { accountId: nested };
  }

  // When the handler is invoked with the action inputs object directly,
  // Rovo may embed context on that same object.
  const embedded = readAccountId((record as { context?: unknown }).context);
  if (embedded) return { accountId: embedded };

  return record.context ?? {};
}

function formatMarkdown(title: string, lines: string[]): ActionResponse {
  return { body: `## ${title}\n\n${lines.join('\n')}` };
}

function formatGuardrailFindings(
  findings: Array<{
    severity: string;
    decision: { id: string; summary: string };
    reason: string;
    matchedFiles: string[];
    matchedRejectedAlternatives: string[];
  }>,
): string[] {
  return findings.map((finding, idx) => {
    const filesPart =
      finding.matchedFiles.length > 0
        ? ` files: ${finding.matchedFiles.join(', ')}`
        : '';
    const rejectedPart =
      finding.matchedRejectedAlternatives.length > 0
        ? ` rejected: ${finding.matchedRejectedAlternatives.join(', ')}`
        : '';
    return `${idx + 1}. **[${finding.severity}]** \`${finding.decision.id}\` ${finding.decision.summary} — ${finding.reason}${filesPart}${rejectedPart}`;
  });
}

export function createKnoxActionHandlers(deps: KnoxActionDeps) {
  const {
    storage: storagePort,
    decisions,
    guardrails,
    roster,
    confluence,
    context: contextEngine,
    ingest,
    auth,
  } = deps;

  async function resolveAccountId(context: ForgeActionContext): Promise<string> {
    if (context.accountId?.trim()) {
      return context.accountId.trim();
    }
    if (deps.jira) {
      try {
        const me = await deps.jira.getMyself();
        if (me.accountId?.trim()) {
          return me.accountId.trim();
        }
      } catch {
        // Fall through to requireAccountId error.
      }
    }
    return auth.requireAccountId(context.accountId);
  }

  async function authorizeAction(
    projectKey: string,
    context: ForgeActionContext,
    capability: KnoxCapability,
  ): Promise<string> {
    const accountId = await resolveAccountId(context);
    await auth.requireCapability(projectKey, accountId, capability);
    return accountId;
  }

  async function knoxRecordDecision(event: unknown, forgeContext?: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const context = unwrapContext(event, forgeContext);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    const actor = await authorizeAction(projectKey, context, 'mutateDecisions');
    const decision = await decisions.recordDecision({
      projectKey,
      actor,
      kind: parseDecisionKind(payload.kind),
      summary: requireString(payload.summary, 'summary'),
      rationale: optionalString(payload.rationale) ?? null,
      issueKey: optionalString(payload.issueKey) ?? null,
      rejectedAlternatives: parseCsvOrJsonArray(payload.rejectedAlternatives),
      files: parseCsvOrJsonArray(payload.files),
      tags: parseCsvOrJsonArray(payload.tags),
      supersedesId: optionalString(payload.supersedesId) ?? null,
      relatedToId: optionalString(payload.relatedToId) ?? null,
      relationType: parseRelationType(payload.relationType),
      confluencePageId: optionalString(payload.confluencePageId) ?? null,
    });

    return formatMarkdown('Knox decision recorded', [
      `- **Decision ID:** \`${decision.id}\``,
      `- **Project:** ${decision.projectKey}`,
      `- **Kind:** ${decision.kind}`,
      `- **Summary:** ${decision.summary}`,
      decision.issueKey ? `- **Linked issue:** ${decision.issueKey}` : '',
      decision.rationale ? `- **Rationale:** ${decision.rationale}` : '',
    ].filter(Boolean));
  }

  async function knoxCheckGuardrails(event: unknown, forgeContext?: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const context = unwrapContext(event, forgeContext);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    await authorizeAction(projectKey, context, 'read');

    const files = parseFileList(payload.files);
    if (files.length === 0) {
      throw new Error('files is required');
    }

    const result = await guardrails.checkFiles(
      projectKey,
      files,
      optionalString(payload.intent) ?? '',
    );

    if (result.passed && result.findings.length === 0) {
      return formatMarkdown('Guardrail check passed', [
        `No blockers for **${files.join(', ')}** in project **${payload.projectKey}**.`,
      ]);
    }

    return formatMarkdown('Guardrail findings', formatGuardrailFindings(result.findings));
  }

  async function knoxAsk(event: unknown, forgeContext?: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const context = unwrapContext(event, forgeContext);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    await authorizeAction(projectKey, context, 'read');

    const answer = await decisions.askProjectMemory(
      projectKey,
      requireString(payload.question, 'question'),
    );

    const citationLines =
      answer.citations.length === 0
        ? ['No citations.']
        : answer.citations.map(
            (citation, idx) =>
              `${idx + 1}. \`${citation.id}\` [${citation.kind}] ${citation.summary}`,
          );

    return formatMarkdown('Knox project memory', [answer.answer, '', '**Citations**', ...citationLines]);
  }

  async function knoxTrace(event: unknown, forgeContext?: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const context = unwrapContext(event, forgeContext);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    await authorizeAction(projectKey, context, 'read');

    const trace = await decisions.traceLineage(
      projectKey,
      requireString(payload.decisionId, 'decisionId'),
      parseOptionalInteger(payload.maxDepth, 4),
    );

    const formatNode = (node: { id: string; kind: string; summary: string }) =>
      `- \`${node.id}\` [${node.kind}] ${node.summary}`;

    return formatMarkdown('Decision lineage', [
      `**Root:** \`${trace.root.id}\` — ${trace.root.summary}`,
      '',
      `**Ancestors (${trace.ancestors.length})**`,
      trace.ancestors.length ? trace.ancestors.map(formatNode).join('\n') : '_none_',
      '',
      `**Descendants (${trace.descendants.length})**`,
      trace.descendants.length ? trace.descendants.map(formatNode).join('\n') : '_none_',
      '',
      `**Relations (${trace.relations.length})**`,
      trace.relations.length
        ? trace.relations
            .map(
              (rel) =>
                `- \`${rel.sourceId}\` --${rel.relationType}--> \`${rel.targetId}\``,
            )
            .join('\n')
        : '_none_',
    ]);
  }

  async function knoxAddRosterUser(event: unknown, forgeContext?: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const context = unwrapContext(event, forgeContext);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    const accountId = await resolveAccountId(context);
    await auth.requireAddRosterMember(projectKey, accountId);

    const member = await roster.addMember({
      projectKey,
      accountId: requireString(payload.accountId, 'accountId'),
      displayName: requireString(payload.displayName, 'displayName'),
      role: parseRosterRole(payload.role),
      ownedPaths: parseCsvOrJsonArray(payload.ownedPaths),
      avatarUrl: optionalString(payload.avatarUrl) ?? null,
    });

    return formatMarkdown('Roster user added', [
      `- **Account ID:** \`${member.accountId}\``,
      `- **Name:** ${member.displayName}`,
      `- **Role:** ${member.role}`,
      member.ownedPaths.length
        ? `- **Owned paths:** ${member.ownedPaths.join(', ')}`
        : '- **Owned paths:** _(none)_',
    ]);
  }

  async function knoxCreateTicket(event: unknown, forgeContext?: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const context = unwrapContext(event, forgeContext);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    const actor = await authorizeAction(projectKey, context, 'mutateDecisions');
    const decisionId = requireString(payload.decisionId, 'decisionId');

    const { created, linkDecision, relationType } = await createAndLinkTicket(
      { decisions, roster },
      {
        projectKey,
        decisionId,
        actor,
        issueType: optionalString(payload.issueType),
        assigneeAccountId: optionalString(payload.assigneeAccountId) ?? null,
        summaryOverride: optionalString(payload.summaryOverride),
      },
    );

    return formatMarkdown('Jira ticket created', [
      `- **Issue key:** **${created.key}**`,
      `- **Issue ID:** \`${created.id}\``,
      created.assigneeAccountId
        ? `- **Assignee:** \`${created.assigneeAccountId}\``
        : '- **Assignee:** _(unassigned)_',
      `- **Source decision:** \`${decisionId}\``,
      `- **Knox link decision:** \`${linkDecision.id}\` (${relationType})`,
      created.url ? `- **URL:** ${created.url}` : '',
    ].filter(Boolean));
  }

  async function knoxImportConfluenceAdr(event: unknown, forgeContext?: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const context = unwrapContext(event, forgeContext);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    const actor = await authorizeAction(projectKey, context, 'mutateDecisions');
    const imported = await decisions.importConfluenceAdr(
      projectKey,
      parseConfluencePageId(requireString(payload.pageId, 'pageId')),
      actor,
      confluence,
    );

    return formatMarkdown('Confluence ADR imported', [
      `- **Decision ID:** \`${imported.id}\``,
      `- **Confluence page ID:** ${imported.confluencePageId}`,
      `- **Summary:** ${imported.summary}`,
    ]);
  }

  async function knoxBegin(event: unknown, forgeContext?: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const actionContext = unwrapContext(event, forgeContext);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    const actor = await authorizeAction(projectKey, actionContext, 'mutateDecisions');
    const result = await contextEngine.beginSession({
      projectKey,
      actor,
      task: optionalString(payload.task) ?? null,
      budget: parseOptionalInteger(payload.budget, 1200),
    });

    const title = result.resumed ? 'Session resumed' : 'Session started';
    return formatMarkdown(title, [
      `- **Session ID:** \`${result.session.id}\``,
      `- **Project:** ${result.session.projectKey}`,
      `- **Actor:** ${result.session.actor}`,
      result.session.task ? `- **Task:** ${result.session.task}` : '',
      `- **Context items:** ${result.items.length}${result.truncated ? ' (truncated to budget)' : ''}`,
      '',
      '**Context Digest**',
      result.contextDigest || '_No active decisions recorded yet._',
    ].filter((line, idx, arr) => line !== '' || arr[idx - 1] !== ''));
  }

  async function knoxContext(event: unknown, forgeContext?: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const context = unwrapContext(event, forgeContext);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    await authorizeAction(projectKey, context, 'read');
    const view = parseContextView(payload.view);
    const budget = parseOptionalInteger(payload.budget, 1200);

    if (view === 'audit') {
      const [report, packed] = await Promise.all([
        storagePort.getStatusReport(projectKey),
        contextEngine.buildBudgetedContext({
          projectKey,
          view: 'context',
          budget,
        }),
      ]);

      return formatMarkdown('Knox architectural audit', [
        `- **Project:** ${report.projectKey}`,
        `- **Total decisions:** ${report.totalDecisions}`,
        `- **Current decisions:** ${report.currentDecisions}`,
        `- **Open doubts:** ${report.openDoubts}`,
        `- **Resolved doubts:** ${report.resolvedDoubts}`,
        `- **Active guardrails:** ${report.activeGuardrails}`,
        `- **Superseded decisions:** ${report.supersededCount}`,
        `- **Open sessions:** ${report.openSessions} / ${report.totalSessions}`,
        `- **Roster members:** ${report.rosterCount}`,
        '',
        '**Active Constraints Digest**',
        packed.digest || '_No active decisions recorded yet._',
      ]);
    }

    const packed = await contextEngine.buildBudgetedContext({
      projectKey,
      view,
      filePath: optionalString(payload.filePath),
      files: parseCsvOrJsonArray(payload.files),
      symbols: parseCsvOrJsonArray(payload.symbols),
      query: optionalString(payload.query),
      budget,
    });

    return formatMarkdown(`Knox context (${view})`, [
      `- **Project:** ${projectKey}`,
      `- **Items:** ${packed.items.length}`,
      `- **Estimated tokens:** ~${packed.estimatedTokens}${packed.truncated ? ' (truncated to budget)' : ''}`,
      '',
      packed.digest || '_No matching decisions found._',
    ]);
  }

  async function knoxHandoff(event: unknown, forgeContext?: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const context = unwrapContext(event, forgeContext);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    await authorizeAction(projectKey, context, 'mutateDecisions');
    const result = await contextEngine.handoffSession(
      projectKey,
      requireString(payload.sessionId, 'sessionId'),
      parseOptionalInteger(payload.budget, 800),
    );

    return formatMarkdown('Session handed off', [
      `- **Session ID:** \`${result.session.id}\``,
      `- **Project:** ${result.session.projectKey}`,
      `- **Actor:** ${result.session.actor}`,
      result.session.endedAt ? `- **Ended at:** ${result.session.endedAt}` : '',
      `- **Decisions captured:** ${result.decisionsCount}`,
      `- **Open doubts:** ${result.openDoubtsCount}`,
      '',
      '**Handoff Digest**',
      result.digest || '_No decisions captured in this session._',
    ].filter((line, idx, arr) => line !== '' || arr[idx - 1] !== ''));
  }

  async function knoxUpdate(event: unknown, forgeContext?: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const actionContext = unwrapContext(event, forgeContext);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    const raw = requireString(payload.raw, 'raw');
    const toolHint = parseIngestToolName(payload.toolHint);
    const dryRun = parseOptionalBoolean(payload.dryRun, false);

    if (dryRun) {
      await authorizeAction(projectKey, actionContext, 'read');
      const actor = optionalString(payload.actor) ?? actionContext.accountId?.trim();
      const preview = await ingest.previewIngest(projectKey, raw, toolHint, actor);
      const entryLines = preview.entries.slice(0, 10).map(
        (entry, idx) => `${idx + 1}. [${entry.kind}] ${entry.summary}`,
      );
      return formatMarkdown('Ingest preview', [
        `- **Project:** ${projectKey}`,
        `- **Detected format:** ${preview.detectedFormat}`,
        `- **Total parsed:** ${preview.totalParsed}`,
        `- **Duplicates:** ${preview.duplicateCount}`,
        `- **Counts:** decide=${preview.countsByKind.decide}, doubt=${preview.countsByKind.doubt}, guardrail=${preview.countsByKind.guardrail}, note=${preview.countsByKind.note}`,
        ...(entryLines.length > 0 ? ['', '**Sample entries**', ...entryLines] : []),
      ]);
    }

    const actor = await authorizeAction(projectKey, actionContext, 'mutateDecisions');
    const committed = await ingest.commitIngest(projectKey, raw, toolHint, actor);
    return formatMarkdown('Ingest committed', [
      `- **Project:** ${projectKey}`,
      `- **Detected format:** ${committed.detectedFormat}`,
      `- **Total parsed:** ${committed.totalParsed}`,
      `- **Stored decisions:** ${committed.storedCount}`,
      `- **Duplicates:** ${committed.duplicateCount}`,
      committed.createdIds.length > 0
        ? `- **Created IDs:** ${committed.createdIds.map((id) => `\`${id}\``).join(', ')}`
        : '- **Created IDs:** _(none)_',
    ]);
  }

  async function knoxCheckDiff(event: unknown, forgeContext?: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const context = unwrapContext(event, forgeContext);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    await authorizeAction(projectKey, context, 'read');
    const diff = requireString(payload.diff, 'diff');
    const commitSha = optionalString(payload.commitSha);
    const issueKey = optionalString(payload.issueKey);

    const result = await guardrails.checkDiff(projectKey, diff, commitSha, issueKey);
    const status = result.passed ? 'passed' : 'blocked';
    const headerLines = [
      `- **Project:** ${projectKey}`,
      `- **Status:** ${status}`,
      result.commitSha ? `- **Commit:** \`${result.commitSha}\`` : '',
      `- **Changed files:** ${result.parsedFiles.length > 0 ? result.parsedFiles.join(', ') : '_(none parsed)_'}`,
    ].filter(Boolean);

    if (result.findings.length === 0) {
      return formatMarkdown('Diff guardrail check', [
        ...headerLines,
        '',
        'No guardrail blockers or warnings found.',
      ]);
    }

    return formatMarkdown('Diff guardrail check', [
      ...headerLines,
      '',
      ...formatGuardrailFindings(result.findings),
    ]);
  }

  async function knoxWaiveGuardrail(event: unknown, forgeContext?: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const actionContext = unwrapContext(event, forgeContext);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    const waivedBy = await authorizeAction(projectKey, actionContext, 'waiveGuardrails');
    const decisionId = requireString(payload.decisionId, 'decisionId');
    const reason = requireString(payload.reason, 'reason');
    const issueKey = optionalString(payload.issueKey) ?? null;

    const updated = await guardrails.waiveGuardrail(
      projectKey,
      decisionId,
      waivedBy,
      reason,
      issueKey,
    );

    return formatMarkdown('Guardrail waived', [
      `- **Decision ID:** \`${updated.id}\``,
      `- **Summary:** ${updated.summary}`,
      `- **Waived by:** ${updated.waivedBy}`,
      `- **Reason:** ${updated.waiveReason}`,
      updated.waivedIssueKey ? `- **Scoped issue:** ${updated.waivedIssueKey}` : '- **Scoped issue:** _(project-wide)_',
    ]);
  }

  async function knoxResolveDoubt(event: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const actionContext = unwrapContext(event);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    await authorizeAction(projectKey, actionContext, 'resolveDoubts');
    const decisionId = requireString(payload.decisionId, 'decisionId');
    const resolutionNote = requireString(payload.resolutionNote, 'resolutionNote', 10_000);
    const resolved = await decisions.resolveDoubt(projectKey, decisionId, resolutionNote);
    return formatMarkdown('Doubt resolved', [
      `- **Decision ID:** \`${resolved.id}\``,
      `- **Summary:** ${resolved.summary}`,
      `- **Resolution:** ${resolved.resolutionNote ?? resolutionNote}`,
    ]);
  }

  async function knoxUpdateDecision(event: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const actionContext = unwrapContext(event);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    await authorizeAction(projectKey, actionContext, 'mutateDecisions');
    const decisionId = requireString(payload.decisionId, 'decisionId');
    const updated = await decisions.updateDecision({
      projectKey,
      id: decisionId,
      summary: optionalString(payload.summary, 500),
      rationale:
        payload.rationale !== undefined ? (optionalString(payload.rationale) ?? null) : undefined,
      files: payload.files !== undefined ? parseCsvOrJsonArray(payload.files) : undefined,
      tags: payload.tags !== undefined ? parseCsvOrJsonArray(payload.tags) : undefined,
      symbols: payload.symbols !== undefined ? parseCsvOrJsonArray(payload.symbols) : undefined,
      isCurrent:
        payload.isCurrent !== undefined && payload.isCurrent !== ''
          ? parseOptionalBoolean(payload.isCurrent)
          : undefined,
    });
    return formatMarkdown('Decision updated', [
      `- **Decision ID:** \`${updated.id}\``,
      `- **Summary:** ${updated.summary}`,
      `- **Current:** ${updated.isCurrent ? 'yes' : 'no'}`,
    ]);
  }

  async function knoxDeleteDecision(event: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const actionContext = unwrapContext(event);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    await authorizeAction(projectKey, actionContext, 'deleteDecisions');
    const decisionId = requireString(payload.decisionId, 'decisionId');
    await decisions.deleteDecision(projectKey, decisionId);
    return formatMarkdown('Decision deleted', [
      `- **Project:** ${projectKey}`,
      `- **Decision ID:** \`${decisionId}\``,
    ]);
  }

  async function knoxIndexJira(event: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const actionContext = unwrapContext(event);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    const dryRun = parseOptionalBoolean(payload.dryRun) ?? false;
    await authorizeAction(projectKey, actionContext, dryRun ? 'read' : 'mutateDecisions');
    if (!deps.jira) {
      throw new Error('Jira adapter not configured for knox-index-jira');
    }
    const report = await ingest.indexJiraIssues(
      projectKey,
      {
        issueKey: optionalString(payload.issueKey),
        jql: optionalString(payload.jql),
        limit: Math.min(50, parseOptionalInteger(payload.limit, 20)),
      },
      deps.jira,
      dryRun,
    );
    return formatMarkdown('Jira knowledge index', [
      `- **Project:** ${projectKey}`,
      `- **Scanned issues:** ${report.scannedCount}`,
      `- **Stored decisions:** ${report.storedCount}${report.dryRun ? ' (dry-run)' : ''}`,
      ...report.summaries.slice(0, 10).map((s) => `- ${s}`),
    ]);
  }

  async function knoxIndexConfluence(event: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const actionContext = unwrapContext(event);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    const dryRun = parseOptionalBoolean(payload.dryRun) ?? false;
    await authorizeAction(projectKey, actionContext, dryRun ? 'read' : 'mutateDecisions');
    const report = await ingest.indexConfluenceSource(
      projectKey,
      {
        pageIdOrUrl: optionalString(payload.pageIdOrUrl),
        spaceKey: optionalString(payload.spaceKey),
        limit: Math.min(50, parseOptionalInteger(payload.limit, 20)),
      },
      deps.confluence,
      dryRun,
    );
    return formatMarkdown('Confluence knowledge index', [
      `- **Project:** ${projectKey}`,
      `- **Scanned pages:** ${report.scannedCount}`,
      `- **Stored decisions:** ${report.storedCount}${report.dryRun ? ' (dry-run)' : ''}`,
      ...report.summaries.slice(0, 10).map((s) => `- ${s}`),
    ]);
  }

  return {
    knoxRecordDecision,
    knoxCheckGuardrails,
    knoxAsk,
    knoxTrace,
    knoxAddRosterUser,
    knoxCreateTicket,
    knoxImportConfluenceAdr,
    knoxBegin,
    knoxContext,
    knoxHandoff,
    knoxUpdate,
    knoxCheckDiff,
    knoxWaiveGuardrail,
    knoxResolveDoubt,
    knoxUpdateDecision,
    knoxDeleteDecision,
    knoxIndexJira,
    knoxIndexConfluence,
  };
}

const storage = new ForgeSqlStorageAdapter();
const decisionsEngine = new DecisionEngine(storage);
const defaultJira = new ForgeJiraAdapter();
const defaultAccess = createJiraProjectAccess(defaultJira);
const defaultDeps: KnoxActionDeps = {
  storage,
  jira: defaultJira,
  decisions: decisionsEngine,
  guardrails: new GuardrailMatcher(storage),
  roster: new RosterEngine(storage, defaultJira),
  confluence: new ForgeConfluenceAdapter(),
  context: new ContextEngine(storage),
  ingest: new IngestEngine(storage, decisionsEngine),
  auth: new AuthPolicy(storage, defaultAccess),
  jira: defaultJira,
};

const handlers = createKnoxActionHandlers(defaultDeps);

export const knoxRecordDecision = handlers.knoxRecordDecision;
export const knoxCheckGuardrails = handlers.knoxCheckGuardrails;
export const knoxAsk = handlers.knoxAsk;
export const knoxTrace = handlers.knoxTrace;
export const knoxAddRosterUser = handlers.knoxAddRosterUser;
export const knoxCreateTicket = handlers.knoxCreateTicket;
export const knoxImportConfluenceAdr = handlers.knoxImportConfluenceAdr;
export const knoxBegin = handlers.knoxBegin;
export const knoxContext = handlers.knoxContext;
export const knoxHandoff = handlers.knoxHandoff;
export const knoxUpdate = handlers.knoxUpdate;
export const knoxCheckDiff = handlers.knoxCheckDiff;
export const knoxWaiveGuardrail = handlers.knoxWaiveGuardrail;
export const knoxResolveDoubt = handlers.knoxResolveDoubt;
export const knoxUpdateDecision = handlers.knoxUpdateDecision;
export const knoxDeleteDecision = handlers.knoxDeleteDecision;
export const knoxIndexJira = handlers.knoxIndexJira;
export const knoxIndexConfluence = handlers.knoxIndexConfluence;