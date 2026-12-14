import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import type { KnoxDecision } from '../../../src/domain/types';
import { DemoBridgeAdapter } from '../services/demoBridge';
import {
  QueryView,
  buildQueryFilter,
  filterByQueryFacet,
  parseGroundedAnswer,
} from '../components/views/QueryView';

const sampleDecisions: KnoxDecision[] = [
  {
    id: 'dec-1',
    projectKey: 'KNOX',
    issueKey: 'KNOX-1',
    actor: 'architect',
    kind: 'decide',
    summary: 'Use Forge SQL for decision storage',
    rationale: 'Runs on Atlassian',
    rejectedAlternatives: ['External Postgres'],
    files: ['src/adapters/forgeSqlStorage.ts'],
    tags: ['architecture'],
    significance: 'major',
    isCurrent: true,
    isResolved: true,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-14T10:00:00Z',
  },
  {
    id: 'dec-2',
    projectKey: 'KNOX',
    issueKey: null,
    actor: 'rovo-mcp',
    kind: 'doubt',
    summary: 'Should bulk ingest use batch transactions?',
    rationale: null,
    rejectedAlternatives: [],
    files: ['src/domain/ingestEngine.ts'],
    tags: ['perf'],
    significance: 'minor',
    isCurrent: true,
    isResolved: false,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-14T11:00:00Z',
  },
  {
    id: 'dec-3',
    projectKey: 'KNOX',
    issueKey: 'KNOX-4',
    actor: 'security-lead',
    kind: 'guardrail',
    summary: 'Require api.asUser() for Jira issue creation',
    rationale: null,
    rejectedAlternatives: [],
    files: ['src/adapters/forgeJiraAdapter.ts'],
    tags: ['security'],
    significance: 'major',
    isCurrent: true,
    isResolved: true,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-14T12:00:00Z',
  },
  {
    id: 'dec-4',
    projectKey: 'KNOX',
    issueKey: null,
    actor: 'dev',
    kind: 'note',
    summary: 'Reviewed retry backoff jitter',
    rationale: null,
    rejectedAlternatives: [],
    files: [],
    tags: [],
    significance: 'minor',
    isCurrent: false,
    isResolved: true,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-10T08:00:00Z',
  },
];

describe('QueryView', () => {
  it('builds a clean DecisionFilter from explorer controls', () => {
    const filter = buildQueryFilter('KNOX', {
      searchText: '  Forge SQL ',
      filePath: ' src/adapters/forgeSqlStorage.ts ',
      actor: 'architect',
      kind: 'decide',
      since: '2026-12-01T00:00:00Z',
      currentOnly: true,
      resolvedFilter: 'open',
      limit: 50,
    });

    expect(filter).toEqual({
      projectKey: 'KNOX',
      text: 'Forge SQL',
      file: 'src/adapters/forgeSqlStorage.ts',
      actor: 'architect',
      kind: 'decide',
      since: '2026-12-01T00:00:00Z',
      currentOnly: true,
      isResolved: false,
      limit: 50,
    });

    const minimal = buildQueryFilter('KNOX', {
      searchText: '',
      filePath: '',
      actor: '',
      kind: '',
      since: '',
      currentOnly: false,
      resolvedFilter: 'all',
      limit: 100,
    });
    expect(minimal).toEqual({
      projectKey: 'KNOX',
      currentOnly: false,
      limit: 100,
    });
  });

  it('filters results by cognitive memory facets', () => {
    expect(filterByQueryFacet(sampleDecisions, 'all')).toHaveLength(4);
    expect(filterByQueryFacet(sampleDecisions, 'doubts').map((d) => d.id)).toEqual(['dec-2']);
    expect(filterByQueryFacet(sampleDecisions, 'major').map((d) => d.id)).toEqual(['dec-1']);
    expect(filterByQueryFacet(sampleDecisions, 'guardrails').map((d) => d.id)).toEqual(['dec-3']);
    expect(filterByQueryFacet(sampleDecisions, 'notes').map((d) => d.id)).toEqual(['dec-4']);
  });

  it('parses [ref:id] and [act:id] citation tokens in grounded answers', () => {
    const segments = parseGroundedAnswer(
      'We chose Forge SQL [ref:dec-1] and enforced api.asUser() [act:dec-3].',
    );
    expect(segments).toEqual([
      { type: 'text', value: 'We chose Forge SQL ' },
      { type: 'citation', raw: '[ref:dec-1]', decisionId: 'dec-1' },
      { type: 'text', value: ' and enforced api.asUser() ' },
      { type: 'citation', raw: '[act:dec-3]', decisionId: 'dec-3' },
      { type: 'text', value: '.' },
    ]);
  });

  it('renders Explorer mode with filter controls and decision rows', () => {
    const port = new DemoBridgeAdapter();
    const html = renderToStaticMarkup(
      React.createElement(QueryView, {
        port,
        projectKey: 'KNOX',
        decisions: sampleDecisions,
        onSelectDecision: () => {},
      }),
    );

    expect(html).toContain('Actions Explorer');
    expect(html).toContain('Ask Knox');
    expect(html).toContain('Use Forge SQL for decision storage');
    expect(html).toContain('Open Doubts');
    expect(html).toContain('Guardrails');
  });

  it('renders Ask Knox mode with grounded answer input and suggestion chips', () => {
    const port = new DemoBridgeAdapter();
    const html = renderToStaticMarkup(
      React.createElement(QueryView, {
        port,
        projectKey: 'KNOX',
        decisions: sampleDecisions,
        initialMode: 'ask',
        onSelectDecision: () => {},
      }),
    );

    expect(html).toContain('Ask Knox');
    expect(html).toContain('Grounded Reasoning');
    expect(html).toContain('Suggestions:');
  });
});
