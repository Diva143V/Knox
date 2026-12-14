import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { GraphLegend } from '../components/graph/GraphLegend';
import { GraphToolbars } from '../components/graph/GraphToolbars';
import { KnoxGraphCanvas } from '../components/graph/KnoxGraphCanvas';

describe('GraphToolbars, GraphLegend & Empty KnoxGraphCanvas (T-B8)', () => {
  it('renders Cards/Cosmos toggle, kind filters, and search input in GraphToolbars', () => {
    const html = renderToStaticMarkup(
      React.createElement(GraphToolbars, {
        viewMode: 'cards',
        onChangeViewMode: vi.fn(),
        kindFilter: 'all',
        onKindFilterChange: vi.fn(),
        actorFilter: 'all',
        onActorFilterChange: vi.fn(),
        availableActors: ['architect', 'rovo-mcp'],
        currentOnly: true,
        onToggleCurrentOnly: vi.fn(),
        showFileNodes: true,
        onToggleFileNodes: vi.fn(),
        searchQuery: '',
        onSearchChange: vi.fn(),
        searchMatches: [],
        onSelectSearchMatch: vi.fn(),
        onFitView: vi.fn(),
        showLegend: true,
        onToggleLegend: vi.fn(),
        showMinimap: true,
        onToggleMinimap: vi.fn(),
        onOpenQuickThought: vi.fn(),
        onResetFilters: vi.fn(),
      }),
    );

    expect(html).toContain('Cards');
    expect(html).toContain('Cosmos');
    expect(html).toContain('All Kinds');
    expect(html).toContain('Guardrail');
    expect(html).toContain('Highlight node, file, symbol');
    expect(html).toContain('Thought');
  });

  it('renders GraphLegend counts and hides when toggled off', () => {
    const visibleHtml = renderToStaticMarkup(
      React.createElement(GraphLegend, {
        showLegend: true,
        onToggleLegend: vi.fn(),
        actionNodeCount: 5,
        fileNodeCount: 3,
        showFileNodes: true,
        totalDecisions: 5,
      }),
    );
    expect(visibleHtml).toContain('Legend');
    expect(visibleHtml).toContain('5');
    expect(visibleHtml).toContain('3');

    const hiddenHtml = renderToStaticMarkup(
      React.createElement(GraphLegend, {
        showLegend: false,
        onToggleLegend: vi.fn(),
        actionNodeCount: 5,
        fileNodeCount: 3,
        showFileNodes: true,
        totalDecisions: 5,
      }),
    );
    expect(hiddenHtml).toBe('');
  });

  it('renders empty state in KnoxGraphCanvas when no decisions exist', () => {
    const html = renderToStaticMarkup(
      React.createElement(KnoxGraphCanvas, {
        projectKey: 'DEMO',
        decisions: [],
        relations: [],
        selectedDecisionId: null,
        currentOnly: true,
        onSelectDecision: vi.fn(),
        onOpenQuickThought: vi.fn(),
      }),
    );

    expect(html).toContain('No decisions recorded yet');
    expect(html).toContain('Record Thought or Doubt');
  });
});
