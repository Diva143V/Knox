import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { KnoxDecision } from '../../../src/domain/types';
import { Sidebar } from '../components/layout/Sidebar';
import { DetailInspector } from '../components/layout/DetailInspector';
import { Toast } from '../components/layout/Toast';
import { AppShell } from '../components/layout/AppShell';

const sampleDecision: KnoxDecision = {
  id: 'dec-42',
  projectKey: 'KNOX',
  issueKey: 'KNOX-42',
  actor: 'architect',
  kind: 'guardrail',
  summary: 'Block unauthenticated REST endpoints',
  rationale: 'All Forge resolvers must validate project context',
  rejectedAlternatives: ['API key in query string'],
  files: ['forge-app/src/resolvers/projectPageResolver.ts'],
  tags: ['security'],
  isCurrent: true,
  isResolved: false,
  resolutionNote: null,
  confluencePageId: null,
  createdAt: '2026-12-05T12:00:00Z',
};

describe('Layout Shell components', () => {
  it('Sidebar renders all 7 views and marks the active view', () => {
    const html = renderToStaticMarkup(
      React.createElement(Sidebar, {
        activeView: 'query',
        onSelectView: vi.fn(),
        onRefresh: vi.fn(),
        onOpenPalette: vi.fn(),
        isLoading: false,
      }),
    );

    expect(html).toContain('Decision Graph');
    expect(html).toContain('Dashboard');
    expect(html).toContain('Search &amp; Ask');
    expect(html).toContain('Analytics &amp; Stats');
    expect(html).toContain('Import Knowledge');
    expect(html).toContain('Connect AI Editors');
    expect(html).toContain('Team &amp; Permissions');
    expect(html).toContain('aria-current="page"');
  });

  it('DetailInspector hides when no decision is selected and shows metadata when selected', () => {
    const emptyHtml = renderToStaticMarkup(
      React.createElement(DetailInspector, {
        decision: null,
        onClose: vi.fn(),
      }),
    );
    expect(emptyHtml).toBe('');

    const openHtml = renderToStaticMarkup(
      React.createElement(DetailInspector, {
        decision: sampleDecision,
        onClose: vi.fn(),
      }),
    );
    expect(openHtml).toContain('Block unauthenticated REST endpoints');
    expect(openHtml).toContain('All Forge resolvers must validate project context');
    expect(openHtml).toContain('forge-app/src/resolvers/projectPageResolver.ts');
    expect(openHtml).toContain('KNOX-42');
  });

  it('Toast uses alert role for errors and status role for info', () => {
    const errHtml = renderToStaticMarkup(
      React.createElement(Toast, {
        message: 'Failed to load graph',
        variant: 'error',
        onDismiss: vi.fn(),
      }),
    );
    expect(errHtml).toContain('role="alert"');
    expect(errHtml).toContain('Failed to load graph');

    const infoHtml = renderToStaticMarkup(
      React.createElement(Toast, {
        message: 'Current only enabled',
        variant: 'info',
        onDismiss: vi.fn(),
      }),
    );
    expect(infoHtml).toContain('role="status"');
  });

  it('AppShell renders 3-zone layout with header controls and active view', () => {
    const html = renderToStaticMarkup(
      React.createElement(AppShell, {
        projectKey: 'KNOX',
        activeView: 'graph',
        currentOnly: true,
        isLoading: false,
        decisions: [sampleDecision],
        selectedDecision: sampleDecision,
        paletteOpen: false,
        toast: null,
        onSelectView: vi.fn(),
        onToggleCurrentOnly: vi.fn(),
        onRefresh: vi.fn(),
        onSelectDecision: vi.fn(),
        onSetPaletteOpen: vi.fn(),
        onDismissToast: vi.fn(),
        children: React.createElement('div', null, 'Graph Canvas Slot'),
      }),
    );

    expect(html).toContain('Primary navigation');
    expect(html).toContain('Graph Canvas Slot');
    expect(html).toContain('Detail inspector');
    expect(html).toContain('Current Only');
    expect(html).toContain('KNOX');
  });
});
