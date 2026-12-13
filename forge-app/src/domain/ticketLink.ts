import type { DecisionEngine } from './decisionEngine.js';
import type {
  CreatedJiraIssue,
  KnoxDecision,
  RelationType,
} from './types.js';

export function ticketRelationType(decisionKind: string): RelationType {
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