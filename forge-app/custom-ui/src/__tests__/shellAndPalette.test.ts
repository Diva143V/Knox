import { describe, expect, it } from 'vitest';
import type { KnoxDecision } from '../../../src/domain/types';
import {
  VIEW_ITEMS,
  createInitialShellState,
  shellReducer,
} from '../components/layout/shellState';
import {
  filterPaletteEntries,
  isPaletteShortcut,
} from '../components/CommandPalette';

const sampleDecisions: KnoxDecision[] = [
  {
    id: 'dec-1',
    projectKey: 'KNOX',
    issueKey: 'KNOX-1',
    actor: 'alice',
    kind: 'decide',
    summary: 'Use Forge Storage for decision graph',
    rationale: 'Zero external DB needed',
    rejectedAlternatives: ['External Postgres'],
    files: ['forge-app/src/storage/adapter.ts'],
    tags: ['architecture'],
    isCurrent: true,
    isResolved: true,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-01T10:00:00Z',
  },
  {
    id: 'dec-2',
    projectKey: 'KNOX',
    issueKey: null,
    actor: 'bob',
    kind: 'doubt',
    summary: 'Legacy REST polling fallback',
    rationale: null,
    rejectedAlternatives: [],
    files: ['src/legacy/poll.ts'],
    tags: ['legacy'],
    isCurrent: false,
    isResolved: false,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-11-15T10:00:00Z',
  },
];

describe('Shell state & navigation', () => {
  it('exposes all 7 parity views in VIEW_ITEMS', () => {
    expect(VIEW_ITEMS.map((v) => v.id)).toEqual([
      'graph',
      'dashboard',
      'query',
      'stats',
      'ingest',
      'mcp',
      'roster',
    ]);
  });

  it('switches views, toggles Current Only, and jumps to any decision', () => {
    let state = createInitialShellState();
    expect(state.activeView).toBe('graph');
    expect(state.currentOnly).toBe(true);

    state = shellReducer(state, { type: 'SET_PALETTE_OPEN', open: true });
    expect(state.paletteOpen).toBe(true);

    state = shellReducer(state, { type: 'SWITCH_VIEW', view: 'dashboard' });
    expect(state.activeView).toBe('dashboard');
    expect(state.paletteOpen).toBe(false);

    state = shellReducer(state, { type: 'TOGGLE_CURRENT_ONLY' });
    expect(state.currentOnly).toBe(false);
    expect(state.toast?.message).toContain('All historical');

    state = shellReducer(state, { type: 'JUMP_TO_DECISION', decisionId: 'dec-2' });
    expect(state.selectedDecisionId).toBe('dec-2');
    expect(state.activeView).toBe('graph');
    expect(state.paletteOpen).toBe(false);
  });
});

describe('CommandPalette filtering & shortcuts', () => {
  it('filters views, commands, and decisions respecting currentOnly', () => {
    const currentResult = filterPaletteEntries('', sampleDecisions, true);
    expect(currentResult.views).toHaveLength(7);
    expect(currentResult.commands.some((c) => c.id === 'toggle-current-only')).toBe(true);
    expect(currentResult.decisions.map((d) => d.id)).toEqual(['dec-1']);

    const allResult = filterPaletteEntries('', sampleDecisions, false);
    expect(allResult.decisions.map((d) => d.id)).toEqual(['dec-1', 'dec-2']);

    const byFile = filterPaletteEntries('legacy/poll.ts', sampleDecisions, false);
    expect(byFile.views).toHaveLength(0);
    expect(byFile.decisions.map((d) => d.id)).toEqual(['dec-2']);

    const byView = filterPaletteEntries('roster', sampleDecisions, true);
    expect(byView.views.map((v) => v.id)).toEqual(['roster']);
  });

  it('matches Cmd+K and Ctrl+K shortcuts', () => {
    expect(isPaletteShortcut({ key: 'k', metaKey: true, ctrlKey: false })).toBe(true);
    expect(isPaletteShortcut({ key: 'K', metaKey: false, ctrlKey: true })).toBe(true);
    expect(isPaletteShortcut({ key: 'k', metaKey: false, ctrlKey: false })).toBe(false);
  });
});
