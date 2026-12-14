import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import type { KnoxDecision, StatusReport } from '../../../src/domain/types';
import { DemoBridgeAdapter } from '../services/demoBridge';
import {
  DashboardView,
  computeDashboardMetrics,
} from '../components/views/DashboardView';

const sampleDecisions: KnoxDecision[] = [
  {
    id: 'dec-old',
    projectKey: 'KNOX',
    issueKey: 'KNOX-1',
    actor: 'alice',
    kind: 'decide',
    summary: 'Older superseded decision',
    rationale: null,
    rejectedAlternatives: [],
    files: ['src/old.ts'],
    tags: [],
    symbols: ['OldFn'],
    significance: 'minor',
    isCurrent: false,
    isResolved: true,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-01T10:00:00Z',
  },
  {
    id: 'dec-doubt',
    projectKey: 'KNOX',
    issueKey: null,
    actor: 'bob',
    kind: 'doubt',
    summary: 'Should we batch Forge SQL writes?',
    rationale: 'Bulk ingest may exceed query timeout',
    rejectedAlternatives: [],
    files: ['src/storage.ts'],
    tags: ['perf'],
    significance: 'major',
    isCurrent: true,
    isResolved: false,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-13T12:00:00Z',
  },
  {
    id: 'dec-latest',
    projectKey: 'KNOX',
    issueKey: 'KNOX-9',
    actor: 'alice',
    kind: 'guardrail',
    summary: 'Enforce api.asUser() on Jira ticket mutations',
    rationale: 'Preserves reporter attribution',
    rejectedAlternatives: ['api.asApp()'],
    files: ['src/jira.ts', 'src/panel.ts'],
    tags: ['security'],
    symbols: ['createIssue', 'updateIssue'],
    significance: 'major',
    isCurrent: true,
    isResolved: true,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-14T14:00:00Z',
  },
];

const sampleStatus: StatusReport = {
  projectKey: 'KNOX',
  totalDecisions: 3,
  currentDecisions: 2,
  openDoubts: 1,
  resolvedDoubts: 0,
  activeGuardrails: 1,
  supersededCount: 1,
  openSessions: 2,
  totalSessions: 5,
  rosterCount: 4,
  byActor: { alice: 2, bob: 1 },
  byKind: { decide: 1, doubt: 1, guardrail: 1 },
  recentActivityByDay: [],
  topFiles: [{ file: 'src/jira.ts', count: 1 }],
  knowledgeGaps: [],
  guardrailHealth: { active: 1, waived: 0, total: 1 },
  ownershipCoverage: { unownedFiles: [], ownerCount: 4 },
};

describe('DashboardView', () => {
  const nowMs = new Date('2026-12-14T15:00:00Z').getTime();

  it('computes KPIs, latest memory, open doubts, stale count, and agent shares', () => {
    const m = computeDashboardMetrics(sampleDecisions, sampleStatus, nowMs);

    expect(m.latest?.id).toBe('dec-latest');
    expect(m.openDoubts.map((d) => d.id)).toEqual(['dec-doubt']);
    expect(m.staleDecisions.map((d) => d.id)).toEqual(['dec-old']);
    expect(m.activeGuardrails.map((d) => d.id)).toEqual(['dec-latest']);
    expect(m.weekCount).toBe(2);
    expect(m.totalDecisions).toBe(3);
    expect(m.openSessions).toBe(2);
    expect(m.totalSessions).toBe(5);
    expect(m.rosterCount).toBe(4);
    expect(m.attentionCount).toBe(2);
    expect(m.recentDecisions.map((d) => d.id)).toEqual([
      'dec-latest',
      'dec-doubt',
      'dec-old',
    ]);
    expect(m.agentShares).toEqual([
      { actor: 'alice', count: 2, share: 67 },
      { actor: 'bob', count: 1, share: 33 },
    ]);
  });

  it('falls back to computing actor shares from decisions when StatusReport is null', () => {
    const m = computeDashboardMetrics(sampleDecisions, null, nowMs);
    expect(m.totalDecisions).toBe(3);
    expect(m.agentShares[0]).toEqual({ actor: 'alice', count: 2, share: 67 });
  });

  it('renders KPIs, latest memory hero card, needs attention, and recent activity', () => {
    const port = new DemoBridgeAdapter();
    const html = renderToStaticMarkup(
      React.createElement(DashboardView, {
        port,
        projectKey: 'KNOX',
        decisions: sampleDecisions,
        status: sampleStatus,
        onSelectDecision: () => {},
        onNavigate: () => {},
      }),
    );

    expect(html).toContain('KNOX');
    expect(html).toContain('Latest recorded memory');
    expect(html).toContain('Enforce api.asUser() on Jira ticket mutations');
    expect(html).toContain('Needs attention');
    expect(html).toContain('Should we batch Forge SQL writes?');
    expect(html).toContain('Recent activity');
    expect(html).toContain('7-day activity');
  });

  it('surfaces knowledgeGaps with Promote to Doubt / Decision, guardrailHealth, and ownershipCoverage', () => {
    const statusWithTelemetry: StatusReport = {
      ...sampleStatus,
      knowledgeGaps: [
        {
          query: 'how to configure knox webhook secret',
          count: 3,
          lastAskedAt: '2026-12-14T14:30:00Z',
          emptyReason: 'no_matching_decisions',
        },
      ],
      guardrailHealth: { active: 2, waived: 1, total: 3 },
      ownershipCoverage: {
        unownedFiles: ['src/resolvers/gitWebhook.ts'],
        ownerCount: 4,
      },
    };

    const m = computeDashboardMetrics(sampleDecisions, statusWithTelemetry, nowMs);
    expect(m.knowledgeGaps).toHaveLength(1);
    expect(m.guardrailHealth).toEqual({ active: 2, waived: 1, total: 3 });
    expect(m.ownershipCoverage).toEqual({
      unownedFiles: ['src/resolvers/gitWebhook.ts'],
      ownerCount: 4,
    });

    const port = new DemoBridgeAdapter();
    const html = renderToStaticMarkup(
      React.createElement(DashboardView, {
        port,
        projectKey: 'KNOX',
        decisions: sampleDecisions,
        status: statusWithTelemetry,
        onSelectDecision: () => {},
        onNavigate: () => {},
        onPromoteGap: () => {},
      }),
    );

    expect(html).toContain('Guardrail Health');
    expect(html).toContain('1 waived');
    expect(html).toContain('Ownership Coverage');
    expect(html).toContain('src/resolvers/gitWebhook.ts');
    expect(html).toContain('Knowledge Gaps');
    expect(html).toContain('how to configure knox webhook secret');
    expect(html).toContain('Promote to Doubt / Decision');
  });
});
