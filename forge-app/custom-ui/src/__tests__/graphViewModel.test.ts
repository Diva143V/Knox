import { describe, expect, it } from 'vitest';
import type { DecisionRelation, KnoxDecision } from '../../../src/domain/types';
import {
  buildRichGraphViewModel,
  scoreGraphSearchMatches,
} from '../components/graph/graphViewModel';

const decisions: KnoxDecision[] = [
  {
    id: 'd1',
    projectKey: 'KNOX',
    issueKey: 'KNOX-1',
    actor: 'architect',
    kind: 'decide',
    summary: 'Use Forge SQL for decision storage',
    rationale: 'Runs on Atlassian with zero external DB.',
    rejectedAlternatives: ['External Postgres'],
    files: ['src/adapters/forgeSqlStorage.ts'],
    tags: ['storage', 'architecture'],
    symbols: ['ForgeSqlStorageAdapter'],
    significance: 'major',
    isCurrent: true,
    isResolved: true,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-01T10:00:00Z',
  },
  {
    id: 'd2',
    projectKey: 'KNOX',
    issueKey: 'KNOX-2',
    actor: 'security-lead',
    kind: 'guardrail',
    summary: 'Enforce api.asUser() for Jira mutations',
    rationale: 'Preserves user audit trail.',
    rejectedAlternatives: [],
    files: ['src/adapters/forgeJiraAdapter.ts'],
    tags: ['security'],
    symbols: ['ForgeJiraAdapter'],
    significance: 'major',
    isCurrent: true,
    isResolved: true,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-02T10:00:00Z',
  },
  {
    id: 'd3',
    projectKey: 'KNOX',
    issueKey: null,
    actor: 'rovo-mcp',
    kind: 'doubt',
    summary: 'Check 429 retry backoff on bulk Jira calls',
    rationale: 'Concurrent calls may hit rate limits.',
    rejectedAlternatives: [],
    files: ['src/adapters/forgeJiraAdapter.ts'],
    tags: ['resilience'],
    symbols: ['retryWithBackoff'],
    significance: 'minor',
    isCurrent: false,
    isResolved: false,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-03T10:00:00Z',
  },
];

const relations: DecisionRelation[] = [
  { id: 'r1', projectKey: 'KNOX', sourceId: 'd2', targetId: 'd1', relationType: 'depends_on' },
  { id: 'r2', projectKey: 'KNOX', sourceId: 'd3', targetId: 'd2', relationType: 'relates_to' },
];

describe('Graph ViewModel & Search (T-B8)', () => {
  it('builds cards mode nodes with project root, action nodes, deduplicated file nodes, and causal edges', () => {
    const result = buildRichGraphViewModel({
      projectKey: 'KNOX',
      decisions,
      relations,
      filter: { currentOnly: false },
      mode: 'cards',
      showFileNodes: true,
      selectedDecisionId: 'd2',
    });

    const projectNodes = result.nodes.filter((n) => n.type === 'projectRootNode');
    const actionNodes = result.nodes.filter((n) => n.type === 'actionNode');
    const fileNodes = result.nodes.filter((n) => n.type === 'fileNode');

    expect(projectNodes).toHaveLength(1);
    expect(actionNodes).toHaveLength(3);
    expect(fileNodes).toHaveLength(2);

    const jiraFileNode = fileNodes.find((n) => n.id === 'file:src/adapters/forgeJiraAdapter.ts');
    expect(jiraFileNode?.data.count).toBe(2);

    expect(result.edges.some((e) => e.id === 'r1' && e.type === 'causalEdge')).toBe(true);
    expect(result.stats).toEqual({ actionCount: 3, fileCount: 2 });
  });

  it('switches to circleNode in cosmos mode and hides file nodes when toggled off', () => {
    const result = buildRichGraphViewModel({
      projectKey: 'KNOX',
      decisions,
      relations,
      filter: { currentOnly: true },
      mode: 'cosmos',
      showFileNodes: false,
    });

    expect(result.nodes.every((n) => n.type === 'circleNode')).toBe(true);
    // 1 project + 2 current decisions (d1, d2)
    expect(result.nodes).toHaveLength(3);
    expect(result.stats).toEqual({ actionCount: 2, fileCount: 0 });
  });

  it('filters by kind and actor, and dims non-matching nodes during search', () => {
    const filtered = buildRichGraphViewModel({
      projectKey: 'KNOX',
      decisions,
      relations,
      filter: { kind: 'guardrail', actor: 'security-lead', currentOnly: true },
      mode: 'cards',
      showFileNodes: false,
    });
    expect(filtered.nodes.filter((n) => n.type === 'actionNode').map((n) => n.id)).toEqual(['d2']);

    const searched = buildRichGraphViewModel({
      projectKey: 'KNOX',
      decisions,
      relations,
      filter: { currentOnly: false, search: 'asUser' },
      mode: 'cards',
      showFileNodes: false,
    });
    const d1 = searched.nodes.find((n) => n.id === 'd1');
    const d2 = searched.nodes.find((n) => n.id === 'd2');
    expect(d2?.data.isHighlighted).toBe(true);
    expect(d2?.data.isDimmed).toBe(false);
    expect(d1?.data.isDimmed).toBe(true);
  });

  it('scores search matches across summary, symbol, file, tag, and actor', () => {
    const matches = scoreGraphSearchMatches(decisions, 'ForgeJiraAdapter');
    expect(matches.length).toBeGreaterThanOrEqual(2);
    expect(matches[0].decision.id).toBe('d2');
    expect(matches[0].matchField).toBe('symbol');
  });
});
