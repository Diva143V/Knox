import { ForgeConfluenceAdapter } from '../adapters/forgeConfluenceAdapter.js';
import { ForgeJiraAdapter } from '../adapters/forgeJiraAdapter.js';
import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage.js';
import { DecisionEngine } from '../domain/decisionEngine.js';
import { importConfluenceAdr } from '../domain/demoSeeder.js';
import { GuardrailMatcher } from '../domain/guardrailMatcher.js';
import { RosterEngine } from '../domain/rosterEngine.js';
import type { ConfluencePort, RelationType } from '../domain/types.js';
import {
  optionalString,
  parseCsvOrJsonArray,
  parseDecisionKind,
  parseFileList,
  parseOptionalInteger,
  parseRelationType,
  parseRosterRole,
  requireString,
} from './schemas.js';

export interface ForgeActionContext {
  accountId?: string;
}

export interface ActionResponse {
  body: string;
}

export interface KnoxActionDeps {
  decisions: DecisionEngine;
  guardrails: GuardrailMatcher;
  roster: RosterEngine;
  confluence: ConfluencePort;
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

function unwrapContext(event: unknown): ForgeActionContext {
  if (!event || typeof event !== 'object') return {};
  const record = event as RawActionEvent & { context?: ForgeActionContext };
  return record.context ?? {};
}

function resolveActor(payload: Record<string, unknown>, context: ForgeActionContext): string {
  return context.accountId?.trim() || requireString(payload.actor, 'actor');
}

function ticketRelationType(decisionKind: string): RelationType {
  return decisionKind === 'doubt' ? 'resolves' : 'implements';
}

function formatMarkdown(title: string, lines: string[]): ActionResponse {
  return { body: `## ${title}\n\n${lines.join('\n')}` };
}

export function createKnoxActionHandlers(deps: KnoxActionDeps) {
  const { decisions, guardrails, roster, confluence } = deps;

  async function knoxRecordDecision(
    event: unknown,
  ): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const context = unwrapContext(event);
    const decision = await decisions.recordDecision({
      projectKey: requireString(payload.projectKey, 'projectKey'),
      actor: resolveActor(payload, context),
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

  async function knoxCheckGuardrails(event: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const files = parseFileList(payload.files);
    if (files.length === 0) {
      throw new Error('files is required');
    }

    const result = await guardrails.checkFiles(
      requireString(payload.projectKey, 'projectKey'),
      files,
      optionalString(payload.intent) ?? '',
    );

    if (result.passed) {
      return formatMarkdown('Guardrail check passed', [
        `No blockers for **${files.join(', ')}** in project **${payload.projectKey}**.`,
      ]);
    }

    const lines = result.findings.map((finding, idx) => {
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

    return formatMarkdown('Guardrail findings', lines);
  }

  async function knoxAsk(event: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const answer = await decisions.askProjectMemory(
      requireString(payload.projectKey, 'projectKey'),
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

  async function knoxTrace(event: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const trace = await decisions.traceLineage(
      requireString(payload.projectKey, 'projectKey'),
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

  async function knoxAddRosterUser(event: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const member = await roster.addMember({
      projectKey: requireString(payload.projectKey, 'projectKey'),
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

  async function knoxCreateTicket(event: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const context = unwrapContext(event);
    const projectKey = requireString(payload.projectKey, 'projectKey');
    const decisionId = requireString(payload.decisionId, 'decisionId');

    const source = await decisions.listDecisions({
      projectKey,
      limit: 1000,
    }).then((items) => items.find((item) => item.id === decisionId));
    if (!source) {
      throw new Error(`Decision ${decisionId} not found in ${projectKey}`);
    }

    const created = await roster.draftAndCreateTicket({
      projectKey,
      decisionId,
      issueType: optionalString(payload.issueType),
      assigneeAccountId: optionalString(payload.assigneeAccountId) ?? null,
      summaryOverride: optionalString(payload.summaryOverride),
    });

    const relationType = ticketRelationType(source.kind);
    const linkDecision = await decisions.recordDecision({
      projectKey,
      actor: resolveActor(payload, context),
      kind: 'note',
      summary: `Jira follow-up ${created.key}`,
      issueKey: created.key,
      relatedToId: decisionId,
      relationType,
    });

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

  async function knoxImportConfluenceAdr(event: unknown): Promise<ActionResponse> {
    const payload = unwrapPayload(event);
    const context = unwrapContext(event);
    const imported = await importConfluenceAdr(
      requireString(payload.projectKey, 'projectKey'),
      requireString(payload.pageId, 'pageId'),
      resolveActor(payload, context),
      confluence,
      decisions,
    );

    return formatMarkdown('Confluence ADR imported', [
      `- **Decision ID:** \`${imported.id}\``,
      `- **Confluence page ID:** ${imported.confluencePageId}`,
      `- **Summary:** ${imported.summary}`,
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
  };
}

const storage = new ForgeSqlStorageAdapter();
const defaultDeps: KnoxActionDeps = {
  decisions: new DecisionEngine(storage),
  guardrails: new GuardrailMatcher(storage),
  roster: new RosterEngine(storage, new ForgeJiraAdapter()),
  confluence: new ForgeConfluenceAdapter(),
};

const handlers = createKnoxActionHandlers(defaultDeps);

export const knoxRecordDecision = handlers.knoxRecordDecision;
export const knoxCheckGuardrails = handlers.knoxCheckGuardrails;
export const knoxAsk = handlers.knoxAsk;
export const knoxTrace = handlers.knoxTrace;
export const knoxAddRosterUser = handlers.knoxAddRosterUser;
export const knoxCreateTicket = handlers.knoxCreateTicket;
export const knoxImportConfluenceAdr = handlers.knoxImportConfluenceAdr;