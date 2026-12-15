import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CapabilitySet, DecisionRelation, KnoxDecision } from '../../../src/domain/types';
import { DemoBridgeAdapter } from '../services/demoBridge';
import {
  ActionDetail,
  createAndAssignTicket,
  deleteDecisionAction,
  reassignLinkedIssueAction,
  resolveDoubtAction,
  waiveGuardrailAction,
} from '../components/graph/ActionDetail';

const sampleDecisions: KnoxDecision[] = [
  {
    id: 'dec-parent',
    projectKey: 'KNOX',
    issueKey: 'KNOX-1',
    actor: 'architect',
    kind: 'decide',
    summary: 'Adopt Forge SQL for decision persistence',
    rationale: 'Keeps data within Atlassian cloud.',
    rejectedAlternatives: ['External RDS'],
    files: ['src/adapters/forgeSqlStorage.ts'],
    tags: ['storage'],
    symbols: ['ForgeSqlStorageAdapter'],
    contextSummary: 'Storage selection for Codegeist 2026',
    significance: 'major',
    confidence: 0.95,
    commitSha: 'abc1234',
    sessionId: 'sess-12345678',
    seenCount: 2,
    isCurrent: true,
    isResolved: true,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-01T10:00:00Z',
  },
  {
    id: 'dec-doubt',
    projectKey: 'KNOX',
    issueKey: null,
    actor: 'rovo-mcp',
    kind: 'doubt',
    summary: 'Verify Jira 429 retry backoff',
    rationale: 'Bulk ticket creation may hit rate limits.',
    rejectedAlternatives: ['No retry'],
    files: ['src/adapters/forgeJiraAdapter.ts'],
    tags: ['resilience'],
    symbols: ['retryWithBackoff', 'ForgeJiraAdapter'],
    significance: 'major',
    isCurrent: true,
    isResolved: false,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-02T10:00:00Z',
  },
  {
    id: 'dec-guard',
    projectKey: 'KNOX',
    issueKey: null,
    actor: 'security-lead',
    kind: 'guardrail',
    summary: 'Always use api.asUser() for Jira mutations',
    rationale: 'Preserves reporter permissions.',
    rejectedAlternatives: ['api.asApp()'],
    files: ['src/adapters/forgeJiraAdapter.ts'],
    tags: ['security'],
    symbols: ['ForgeJiraAdapter'],
    significance: 'major',
    isCurrent: true,
    isResolved: true,
    resolutionNote: null,
    confluencePageId: null,
    createdAt: '2026-12-03T10:00:00Z',
  },
];

const relations: DecisionRelation[] = [
  {
    id: 'rel-1',
    projectKey: 'KNOX',
    sourceId: 'dec-doubt',
    targetId: 'dec-parent',
    relationType: 'depends_on',
  },
];

describe('ActionDetail Inspector & KnoxUiPort mutations (T-B8)', () => {
  it('renders full metadata: rationale, rejected alternatives, symbols, files, and causal lineage jumps', () => {
    const html = renderToStaticMarkup(
      React.createElement(ActionDetail, {
        decision: sampleDecisions[1],
        allDecisions: sampleDecisions,
        relations,
        projectKey: 'KNOX',
        bridge: new DemoBridgeAdapter(),
        onSelectDecision: vi.fn(),
        onOpenEdit: vi.fn(),
        onUpdated: vi.fn(),
        onDeleted: vi.fn(),
        onToast: vi.fn(),
      }),
    );

    expect(html).toContain('Bulk ticket creation may hit rate limits.');
    expect(html).toContain('No retry');
    expect(html).toContain('retryWithBackoff');
    expect(html).toContain('src/adapters/forgeJiraAdapter.ts');
    expect(html).toContain('Adopt Forge SQL for decision persistence');
    expect(html).toContain('Resolve Doubt');
    expect(html).toContain('Create &amp; Assign Ticket');
    expect(html).toContain('Edit / Supersede');
    expect(html).toContain('Delete');
  });

  it('hides Create & Assign Ticket when decision already has an issue key', () => {
    const html = renderToStaticMarkup(
      React.createElement(ActionDetail, {
        decision: sampleDecisions[0],
        allDecisions: sampleDecisions,
        relations,
        projectKey: 'KNOX',
        bridge: new DemoBridgeAdapter(),
        onSelectDecision: vi.fn(),
        onOpenEdit: vi.fn(),
        onUpdated: vi.fn(),
        onDeleted: vi.fn(),
        onToast: vi.fn(),
      }),
    );

    expect(html).not.toContain('Create &amp; Assign Ticket');
  });

  it('renders Waive Guardrail action for unwaived guardrails', () => {
    const html = renderToStaticMarkup(
      React.createElement(ActionDetail, {
        decision: sampleDecisions[2],
        allDecisions: sampleDecisions,
        relations,
        projectKey: 'KNOX',
        bridge: new DemoBridgeAdapter(),
        onSelectDecision: vi.fn(),
        onOpenEdit: vi.fn(),
        onUpdated: vi.fn(),
        onDeleted: vi.fn(),
        onToast: vi.fn(),
      }),
    );

    expect(html).toContain('Approve Exception');
  });

  it('resolves doubts, waives guardrails, deletes decisions, and creates+assigns Jira tickets via KnoxUiPort', async () => {
    const bridge = new DemoBridgeAdapter();
    const { decisions } = await bridge.loadProjectGraph();
    const doubt = decisions.find((d) => d.kind === 'doubt')!;
    const guardrail = decisions.find((d) => d.kind === 'guardrail')!;

    const resolved = await resolveDoubtAction(bridge, 'DEMO', doubt.id, 'Added exponential backoff');
    expect(resolved.isResolved).toBe(true);
    expect(resolved.resolutionNote).toBe('Added exponential backoff');

    const waived = await waiveGuardrailAction(bridge, 'DEMO', guardrail.id, 'Approved hotfix', 'DEMO-9');
    expect(waived.waiveReason).toBe('Approved hotfix');
    expect(waived.waivedBy).toBe('demo-user');

    const created = await createAndAssignTicket(bridge, 'DEMO', doubt.id);
    expect(created.key).toMatch(/^DEMO-\d+/);
    expect(created.assigneeAccountId).toBe('demo-user-1');

    const del = await deleteDecisionAction(bridge, 'DEMO', doubt.id);
    expect(del.ok).toBe(true);
  });

  it('renders Reassign Linked Issue when issueKey is set and calls bridge.reassignIssue', async () => {
    const bridge = new DemoBridgeAdapter();
    const reassignSpy = vi.spyOn(bridge, 'reassignIssue');

    const html = renderToStaticMarkup(
      React.createElement(ActionDetail, {
        decision: sampleDecisions[0],
        allDecisions: sampleDecisions,
        relations,
        projectKey: 'KNOX',
        bridge,
        onSelectDecision: vi.fn(),
        onOpenEdit: vi.fn(),
        onUpdated: vi.fn(),
        onDeleted: vi.fn(),
        onToast: vi.fn(),
      }),
    );

    expect(html).toContain('Reassign Linked Issue');

    const res = await reassignLinkedIssueAction(bridge, 'KNOX', 'KNOX-1', 'demo-user-1');
    expect(reassignSpy).toHaveBeenCalledWith('KNOX', 'KNOX-1', 'demo-user-1');
    expect(res.ok).toBe(true);
  });

  it('gates Edit/Resolve/Waive/Delete/Ticket/Reassign actions via CapabilitySet', () => {
    const viewerCaps: CapabilitySet = {
      role: 'viewer',
      canManageRoster: false,
      canWaiveGuardrail: false,
      canDeleteDecision: false,
      canMutateDecisions: false,
      canCreateTicket: false,
    };

    const htmlDoubt = renderToStaticMarkup(
      React.createElement(ActionDetail, {
        decision: sampleDecisions[1],
        allDecisions: sampleDecisions,
        relations,
        projectKey: 'KNOX',
        bridge: new DemoBridgeAdapter(),
        capabilities: viewerCaps,
        onSelectDecision: vi.fn(),
        onOpenEdit: vi.fn(),
        onUpdated: vi.fn(),
        onDeleted: vi.fn(),
      }),
    );

    expect(htmlDoubt).toContain('Read-only');
    expect(htmlDoubt).not.toContain('>Delete<');
    expect(htmlDoubt).not.toContain('>Edit / Supersede<');
    expect(htmlDoubt).not.toContain('>Resolve Doubt<');
    expect(htmlDoubt).not.toContain('>Create &amp; Assign Ticket<');
  });
});
