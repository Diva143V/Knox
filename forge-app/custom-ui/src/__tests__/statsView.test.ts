import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import type { KnoxDecision, StatusReport } from '../../../src/domain/types';
import { DemoBridgeAdapter } from '../services/demoBridge';
import { StatsView, computeStatsSummary } from '../components/views/StatsView';

const sampleDecisions: KnoxDecision[] = [
  {
    id: 's1',
    projectKey: 'KNOX',
    issueKey: null,
    actor: 'architect',
    kind: 'decide',
    summary: 'Use Forge SQL',
    rationale: null,
    rejectedAlternatives: [],
    files: ['src/storage.ts'],
    tags: [],
    isCurrent: true,
    isResolved: true,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-14T10:00:00Z',
  },
  {
    id: 's2',
    projectKey: 'KNOX',
    issueKey: null,
    actor: 'security-lead',
    kind: 'guardrail',
    summary: 'No external DB',
    rationale: null,
    rejectedAlternatives: [],
    files: ['src/storage.ts', 'src/auth.ts'],
    tags: [],
    isCurrent: true,
    isResolved: true,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-14T11:00:00Z',
  },
  {
    id: 's3',
    projectKey: 'KNOX',
    issueKey: null,
    actor: 'architect',
    kind: 'decide',
    summary: 'Old REST client',
    rationale: null,
    rejectedAlternatives: [],
    files: ['src/auth.ts'],
    tags: [],
    isCurrent: false,
    isResolved: true,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-10T10:00:00Z',
  },
];

const sampleStatus: StatusReport = {
  projectKey: 'KNOX',
  totalDecisions: 3,
  currentDecisions: 2,
  openDoubts: 0,
  resolvedDoubts: 0,
  activeGuardrails: 1,
  supersededCount: 1,
  openSessions: 1,
  totalSessions: 4,
  rosterCount: 2,
  byActor: { architect: 2, 'security-lead': 1 },
  byKind: { decide: 2, guardrail: 1 },
  recentActivityByDay: [],
  topFiles: [
    { file: 'src/storage.ts', count: 2 },
    { file: 'src/auth.ts', count: 2 },
  ],
  knowledgeGaps: [],
  guardrailHealth: { active: 1, waived: 0, total: 1 },
  ownershipCoverage: { unownedFiles: [], ownerCount: 2 },
};

describe('StatsView', () => {
  it('computes KPIs and distributions from StatusReport and falls back to decisions', () => {
    const fromStatus = computeStatsSummary(sampleDecisions, sampleStatus);
    expect(fromStatus.totalDecisions).toBe(3);
    expect(fromStatus.supersededCount).toBe(1);
    expect(fromStatus.supersededPct).toBe(33);
    expect(fromStatus.activeGuardrails).toBe(1);
    expect(fromStatus.openSessions).toBe(1);
    expect(fromStatus.totalSessions).toBe(4);
    expect(fromStatus.actorEntries).toEqual([
      { actor: 'architect', count: 2, pct: 67 },
      { actor: 'security-lead', count: 1, pct: 33 },
    ]);
    expect(fromStatus.kindEntries).toEqual([
      { kind: 'decide', count: 2, pct: 67 },
      { kind: 'guardrail', count: 1, pct: 33 },
    ]);
    expect(fromStatus.topFiles).toEqual([
      { file: 'src/storage.ts', count: 2 },
      { file: 'src/auth.ts', count: 2 },
    ]);

    const fallback = computeStatsSummary(sampleDecisions, null);
    expect(fallback.totalDecisions).toBe(3);
    expect(fallback.supersededCount).toBe(1);
    expect(fallback.actorEntries[0]?.actor).toBe('architect');
    expect(fallback.topFiles[0]?.count).toBe(2);
  });

  it('renders KPIs, 7-day trend chart, By Agent, By Kind, and Top Files', () => {
    const port = new DemoBridgeAdapter();
    const html = renderToStaticMarkup(
      React.createElement(StatsView, {
        port,
        projectKey: 'KNOX',
        decisions: sampleDecisions,
        status: sampleStatus,
        onNavigate: () => {},
      }),
    );

    expect(html).toContain('Metrics &amp; Graph Health');
    expect(html).toContain('Total Decisions');
    expect(html).toContain('Active Guardrails');
    expect(html).toContain('Superseded / Stale');
    expect(html).toContain('By Agent');
    expect(html).toContain('By Kind');
    expect(html).toContain('architect');
    expect(html).toContain('security-lead');
    expect(html).toContain('src/storage.ts');
  });

  it('surfaces knowledgeGaps with Promote to Doubt / Decision, guardrailHealth, and ownershipCoverage', () => {
    const statusWithGaps: StatusReport = {
      ...sampleStatus,
      knowledgeGaps: [
        {
          query: 'how are forge sql migrations versioned',
          count: 4,
          lastAskedAt: '2026-12-14T12:00:00Z',
          emptyReason: 'no_matching_decisions',
        },
        {
          query: 'where is webhook hmac verified',
          count: 2,
          lastAskedAt: '2026-12-14T11:00:00Z',
          emptyReason: 'below_confidence_threshold',
        },
      ],
      guardrailHealth: { active: 3, waived: 1, total: 4 },
      ownershipCoverage: {
        unownedFiles: ['src/resolvers/gitWebhook.ts', 'src/domain/authPolicy.ts'],
        ownerCount: 2,
      },
    };

    const summary = computeStatsSummary(sampleDecisions, statusWithGaps);
    expect(summary.knowledgeGaps).toHaveLength(2);
    expect(summary.guardrailHealth).toEqual({ active: 3, waived: 1, total: 4 });
    expect(summary.ownershipCoverage).toEqual({
      unownedFiles: ['src/resolvers/gitWebhook.ts', 'src/domain/authPolicy.ts'],
      ownerCount: 2,
    });

    const port = new DemoBridgeAdapter();
    const html = renderToStaticMarkup(
      React.createElement(StatsView, {
        port,
        projectKey: 'KNOX',
        decisions: sampleDecisions,
        status: statusWithGaps,
        onNavigate: () => {},
        onPromoteGap: () => {},
      }),
    );

    expect(html).toContain('Knowledge Gaps');
    expect(html).toContain('how are forge sql migrations versioned');
    expect(html).toContain('Promote to Doubt / Decision');
    expect(html).toContain('Guardrail Health');
    expect(html).toContain('1 waived');
    expect(html).toContain('Ownership Coverage');
    expect(html).toContain('src/resolvers/gitWebhook.ts');
  });
});
