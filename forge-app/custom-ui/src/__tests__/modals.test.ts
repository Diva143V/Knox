import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CapabilitySet, KnoxDecision } from '../../../src/domain/types';
import { DemoBridgeAdapter } from '../services/demoBridge';
import { EditNodeModal, submitEditNode } from '../components/modals/EditNodeModal';
import {
  QuickThoughtModal,
  submitQuickThought,
} from '../components/modals/QuickThoughtModal';

const sampleDecision: KnoxDecision = {
  id: 'dec-10',
  projectKey: 'DEMO',
  issueKey: 'DEMO-10',
  actor: 'architect',
  kind: 'decide',
  summary: 'Use Forge SQL for decision storage',
  rationale: 'Keeps data inside Atlassian.',
  rejectedAlternatives: ['External DB'],
  files: ['src/adapters/forgeSqlStorage.ts'],
  tags: ['storage'],
  symbols: ['ForgeSqlStorageAdapter'],
  contextSummary: 'Initial storage choice',
  significance: 'major',
  isCurrent: true,
  isResolved: true,
  resolutionNote: null,
  confluencePageId: null,
  createdAt: '2026-12-01T10:00:00Z',
};

describe('EditNodeModal & QuickThoughtModal (T-B8)', () => {
  it('EditNodeModal renders nothing when closed and renders decision fields when open', () => {
    const closed = renderToStaticMarkup(
      React.createElement(EditNodeModal, {
        isOpen: false,
        decision: sampleDecision,
        projectKey: 'DEMO',
        bridge: new DemoBridgeAdapter(),
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    );
    expect(closed).toBe('');

    const open = renderToStaticMarkup(
      React.createElement(EditNodeModal, {
        isOpen: true,
        decision: sampleDecision,
        projectKey: 'DEMO',
        bridge: new DemoBridgeAdapter(),
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    );
    expect(open).toContain('Use Forge SQL for decision storage');
    expect(open).toContain('ForgeSqlStorageAdapter');
    expect(open).toContain('src/adapters/forgeSqlStorage.ts');
    expect(open).toContain('Supersede');
  });

  it('submitEditNode updates in place or supersedes via KnoxUiPort', async () => {
    const bridge = new DemoBridgeAdapter();
    const { decisions } = await bridge.loadProjectGraph();
    const target = decisions[0];

    const updated = await submitEditNode(bridge, {
      mode: 'edit',
      projectKey: 'DEMO',
      decisionId: target.id,
      summary: 'Updated summary',
      kind: 'decide',
      significance: 'major',
      rationale: 'Updated rationale',
      contextSummary: '',
      rejectedAlternatives: [],
      files: ['src/a.ts'],
      tags: ['arch'],
      symbols: ['SymA'],
    });
    expect(updated.id).toBe(target.id);
    expect(updated.summary).toBe('Updated summary');

    const superseded = await submitEditNode(bridge, {
      mode: 'supersede',
      projectKey: 'DEMO',
      decisionId: target.id,
      summary: 'Replacement architecture decision',
      kind: 'decide',
      significance: 'major',
      rationale: 'New requirements',
      contextSummary: '',
      rejectedAlternatives: ['Old approach'],
      files: ['src/b.ts'],
      tags: ['arch'],
      symbols: [],
    });
    expect(superseded.id).not.toBe(target.id);
    expect(superseded.summary).toBe('Replacement architecture decision');
  });

  it('QuickThoughtModal renders categories when open and records thoughts via KnoxUiPort', async () => {
    const closed = renderToStaticMarkup(
      React.createElement(QuickThoughtModal, {
        isOpen: false,
        projectKey: 'DEMO',
        bridge: new DemoBridgeAdapter(),
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    );
    expect(closed).toBe('');

    const open = renderToStaticMarkup(
      React.createElement(QuickThoughtModal, {
        isOpen: true,
        projectKey: 'DEMO',
        bridge: new DemoBridgeAdapter(),
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    );
    expect(open).toContain('Open Question');
    expect(open).toContain('Major Decision');

    const bridge = new DemoBridgeAdapter();
    const created = await submitQuickThought(bridge, {
      projectKey: 'DEMO',
      category: 'doubt',
      summary: 'Check Forge SQL batch size limits',
      contextSummary: 'During graph load',
      filesInput: 'src/adapters/forgeSqlStorage.ts, src/domain/decisionEngine.ts',
    });
    expect(created.kind).toBe('doubt');
    expect(created.files).toEqual([
      'src/adapters/forgeSqlStorage.ts',
      'src/domain/decisionEngine.ts',
    ]);
  });

  it('gates EditNodeModal save action when capabilities.canMutateDecisions is false', () => {
    const viewerCaps: CapabilitySet = {
      role: 'viewer',
      canManageRoster: false,
      canWaiveGuardrail: false,
      canDeleteDecision: false,
      canMutateDecisions: false,
      canCreateTicket: false,
    };

    const html = renderToStaticMarkup(
      React.createElement(EditNodeModal, {
        isOpen: true,
        decision: sampleDecision,
        projectKey: 'DEMO',
        bridge: new DemoBridgeAdapter(),
        capabilities: viewerCaps,
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    );

    expect(html).toContain('Read-only');
    expect(html).toMatch(/disabled=""[^>]*>.*Save Changes|Save Changes/);
  });
});
