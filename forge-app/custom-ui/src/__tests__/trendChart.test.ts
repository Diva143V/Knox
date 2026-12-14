import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import type { KnoxDecision } from '../../../src/domain/types';
import { RecentTrendChart, buildTrendDays } from '../components/views/RecentTrendChart';

function makeDecision(id: string, createdAt: string): KnoxDecision {
  return {
    id,
    projectKey: 'KNOX',
    issueKey: null,
    actor: 'architect',
    kind: 'decide',
    summary: `Decision ${id}`,
    rationale: null,
    rejectedAlternatives: [],
    files: [],
    tags: [],
    isCurrent: true,
    isResolved: true,
    resolutionNote: null,
    confluencePageId: null,
    createdAt,
  };
}

describe('RecentTrendChart', () => {
  const nowMs = new Date('2026-12-14T15:00:00Z').getTime();

  it('buckets decisions across the last 7 days ending at nowMs', () => {
    const decisions = [
      makeDecision('d1', '2026-12-14T10:00:00Z'),
      makeDecision('d2', '2026-12-14T11:00:00Z'),
      makeDecision('d3', '2026-12-12T09:00:00Z'),
      makeDecision('d4', '2026-12-01T09:00:00Z'), // outside 7-day window
    ];

    const summary = buildTrendDays(decisions, undefined, nowMs);
    expect(summary.days).toHaveLength(7);
    expect(summary.days[6].isToday).toBe(true);
    expect(summary.days[6].dayName).toBe('Today');
    expect(summary.days[6].count).toBe(2);
    expect(summary.days[4].count).toBe(1);
    expect(summary.total7Days).toBe(3);
    expect(summary.maxCount).toBe(2);
    expect(summary.dailyAvg).toBe('0.4');
  });

  it('falls back to StatusReport recentActivityByDay when decisions list is empty', () => {
    const d = new Date(nowMs);
    const pad = (n: number) => String(n).padStart(2, '0');
    const todayIso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const summary = buildTrendDays([], [{ date: todayIso, count: 5 }], nowMs);
    expect(summary.total7Days).toBe(5);
    expect(summary.days[6].count).toBe(5);
  });

  it('renders empty state when there is no 7-day activity and SVG sparkline when active', () => {
    const emptyHtml = renderToStaticMarkup(
      React.createElement(RecentTrendChart, { decisions: [], nowMs }),
    );
    expect(emptyHtml).toContain('No activity in the last 7 days');

    const activeHtml = renderToStaticMarkup(
      React.createElement(RecentTrendChart, {
        decisions: [makeDecision('d1', '2026-12-14T10:00:00Z')],
        nowMs,
      }),
    );
    expect(activeHtml).toContain('7-Day Activity Trend');
    expect(activeHtml).toContain('<svg');
  });
});
