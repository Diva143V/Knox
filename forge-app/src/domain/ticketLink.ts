import type { DecisionEngine } from './decisionEngine';
import { browseUrlForIssue } from './jiraBrowseUrl';
import type { RosterEngine } from './rosterEngine';
import type {
  CreatedJiraIssue,
  DecisionKind,
  KnoxDecision,
  RelationType,
} from './types';

export function ticketRelationType(decisionKind: DecisionKind): RelationType {
  return decisionKind === 'doubt' ? 'resolves' : 'implements';
}

/**
 * Records a Knox note decision linking a newly created Jira issue back to its source decision.
 */
export async function linkTicketToDecision(
  decisions: DecisionEngine,
  input: {
    projectKey: string;
    source: KnoxDecision;
    created: CreatedJiraIssue;
    actor: string;
  },
): Promise<KnoxDecision> {
  const relationType = ticketRelationType(input.source.kind);
  return decisions.recordDecision({
    projectKey: input.projectKey,
    actor: input.actor,
    kind: 'note',
    summary: `Jira follow-up ${input.created.key}`,
    issueKey: input.created.key,
    relatedToId: input.source.id,
    relationType,
  });
}

/**
 * Shared orchestration for creating a Jira ticket from a Knox decision and
 * recording the causal link back to the source decision.
 */
export async function createAndLinkTicket(
  deps: {
    decisions: DecisionEngine;
    roster: RosterEngine;
  },
  input: {
    projectKey: string;
    decisionId: string;
    actor: string;
    issueType?: string;
    assigneeAccountId?: string | null;
    summaryOverride?: string;
  },
): Promise<{
  source: KnoxDecision;
  created: CreatedJiraIssue;
  linkDecision: KnoxDecision;
  relationType: RelationType;
}> {
  const source = await deps.decisions.getDecision(input.projectKey, input.decisionId);
  if (!source) {
    throw new Error(`Decision ${input.decisionId} not found in ${input.projectKey}`);
  }

  const relationType = ticketRelationType(source.kind);
  const relations = await deps.decisions.listRelations(input.projectKey);
  const existingLinkRel = relations.find(
    (rel) => rel.targetId === source.id && rel.relationType === relationType,
  );
  if (existingLinkRel) {
    const linkDecision = await deps.decisions.getDecision(
      input.projectKey,
      existingLinkRel.sourceId,
    );
    const followUpKey = linkDecision?.issueKey?.trim();
    if (linkDecision && followUpKey) {
      const created: CreatedJiraIssue = {
        id: followUpKey,
        key: followUpKey,
        url: browseUrlForIssue(followUpKey),
        assigneeAccountId: input.assigneeAccountId ?? null,
      };
      return { source, created, linkDecision, relationType };
    }
  }

  const created = await deps.roster.draftAndCreateTicket({
    projectKey: input.projectKey,
    decisionId: input.decisionId,
    issueType: input.issueType,
    assigneeAccountId: input.assigneeAccountId,
    summaryOverride: input.summaryOverride,
  });

  const linkDecision = await linkTicketToDecision(deps.decisions, {
    projectKey: input.projectKey,
    source,
    created,
    actor: input.actor,
  });

  return { source, created, linkDecision, relationType };
}
