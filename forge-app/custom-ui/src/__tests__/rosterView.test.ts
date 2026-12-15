import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DemoBridgeAdapter } from '../services/demoBridge';
import type { KnoxUiPort } from '../services/port';
import type { CapabilitySet } from '../../../src/domain/types';
import { KnoxWorkspaceProvider } from '../context/KnoxWorkspace';
import { parseCommaList } from '../lib/parseCommaList';
import {
  ROSTER_ROLE_OPTIONS,
  RosterView,
} from '../components/views/RosterView';
import {
  ArchitectureRulesPanel,
  FRAMEWORK_PACK_OPTIONS,
  applyFrameworkPackAction,
  checkDiffAction,
  checkGuardrailsAction,
} from '../components/views/ArchitectureRulesPanel';
import {
  TicketActionsPanel,
  buildAssigneeOptions,
  createTicketAction,
  reassignIssueAction,
} from '../components/views/TicketActionsPanel';

describe('RosterView (T-B10)', () => {
  it('renders Roster management, Create & Assign Ticket form, and Guardrail/Framework Pack panel', async () => {
    const port: KnoxUiPort = new DemoBridgeAdapter();
    const graph = await port.loadProjectGraph('DEMO');

    const html = renderToStaticMarkup(
      React.createElement(RosterView, {
        port,
        projectKey: 'DEMO',
        decisions: graph.decisions,
        roster: graph.roster,
      }),
    );

    expect(html).toContain('Team &amp; Permissions');
    expect(html).toContain('Diwakar Venkat');
    expect(html).toContain('Create &amp; Assign');
    expect(html).toContain('Guardrail Check');
    for (const pack of FRAMEWORK_PACK_OPTIONS) {
      expect(html).toContain(pack.value);
    }
    expect(ROSTER_ROLE_OPTIONS.map((r) => r.value)).toEqual([
      'guardrail_owner',
      'doubt_resolver',
      'reviewer',
      'contributor',
    ]);
    expect(html).toContain('guardrail_owner');
    expect(html).toContain('Role for Diwakar Venkat');
  });

  it('parses comma-separated file globs and checks guardrails', async () => {
    expect(parseCommaList('src/adapters/, src/resolvers/* ,, ')).toEqual([
      'src/adapters/',
      'src/resolvers/*',
    ]);

    const port: KnoxUiPort = new DemoBridgeAdapter();
    const checkSpy = vi.spyOn(port, 'checkGuardrails');
    const res = await checkGuardrailsAction(
      port,
      'DEMO',
      'src/adapters/forgeJiraAdapter.ts',
      'Create ticket',
    );
    expect(checkSpy).toHaveBeenCalledWith(
      'DEMO',
      ['src/adapters/forgeJiraAdapter.ts'],
      'Create ticket',
    );
    expect(typeof res.passed).toBe('boolean');
  });

  it('applies a framework pack and creates a Jira ticket via KnoxUiPort', async () => {
    const port: KnoxUiPort = new DemoBridgeAdapter();
    const packSpy = vi.spyOn(port, 'applyFrameworkPack');
    const created = await applyFrameworkPackAction(port, 'DEMO', 'atlassian-forge');
    expect(packSpy).toHaveBeenCalledWith('DEMO', 'atlassian-forge');
    expect(Array.isArray(created)).toBe(true);

    const ticket = await createTicketAction(port, {
      projectKey: 'DEMO',
      decisionId: 'demo-3',
      issueType: 'Task',
      assigneeAccountId: 'demo-user-1',
    });
    expect(ticket.key).toContain('DEMO-');
  });

  it('evaluates PR / Diff guardrails via checkDiffAction and renders PR/Diff Evaluator', async () => {
    const port: KnoxUiPort = new DemoBridgeAdapter();
    const graph = await port.loadProjectGraph('DEMO');
    const diffSpy = vi.spyOn(port, 'checkDiff');

    const diffResult = await checkDiffAction(port, {
      projectKey: 'DEMO',
      repositorySlug: 'acme/knox',
      prNumber: '42',
      commitSha: 'deadbeef',
      diff: '--- a/src/adapters/forgeJiraAdapter.ts\n+++ b/src/adapters/forgeJiraAdapter.ts\n@@ -1 +1 @@\n+api.asApp()',
    });

    expect(diffSpy).toHaveBeenCalledWith({
      projectKey: 'DEMO',
      repositorySlug: 'acme/knox',
      prNumber: 42,
      commitSha: 'deadbeef',
      diff: '--- a/src/adapters/forgeJiraAdapter.ts\n+++ b/src/adapters/forgeJiraAdapter.ts\n@@ -1 +1 @@\n+api.asApp()',
    });
    expect(diffResult.parsedFiles).toContain('src/adapters/forgeJiraAdapter.ts');

    const html = renderToStaticMarkup(
      React.createElement(RosterView, {
        port,
        projectKey: 'DEMO',
        decisions: graph.decisions,
        roster: graph.roster,
      }),
    );

    expect(html).toContain('PR / Diff Guardrail Evaluator');
    expect(html).toContain('Repository slug');
    expect(html).toContain('PR number');
    expect(html).toContain('Commit SHA');
    expect(html).toContain('Unified git diff');
  });

  it('surfaces Roster owners first in assignee picker and reassigns linked issues', async () => {
    const port: KnoxUiPort = new DemoBridgeAdapter();
    const graph = await port.loadProjectGraph('DEMO');
    const users = await port.searchAssignableUsers('DEMO', '');

    const options = buildAssigneeOptions(graph.roster, users, {
      [graph.roster[0]!.accountId]: 3,
    });
    expect(options[0]?.isRosterOwner).toBe(true);
    expect(options[0]?.openIssues).toBe(3);
    expect(options.some((o) => o.accountId === graph.roster[0]!.accountId)).toBe(true);
    // No duplicate accountIds
    const ids = options.map((o) => o.accountId);
    expect(new Set(ids).size).toBe(ids.length);

    const reassignSpy = vi.spyOn(port, 'reassignIssue');
    const res = await reassignIssueAction(port, 'DEMO', 'DEMO-12', 'demo-user-1');
    expect(reassignSpy).toHaveBeenCalledWith('DEMO', 'DEMO-12', 'demo-user-1');
    expect(res.ok).toBe(true);

    const html = renderToStaticMarkup(
      React.createElement(RosterView, {
        port,
        projectKey: 'DEMO',
        decisions: graph.decisions,
        roster: graph.roster,
      }),
    );
    expect(html).toContain('Reassign Linked Issue');
  });

  it('gates Roster mutations, Waivers, and Ticket creation via CapabilitySet', async () => {
    const port: KnoxUiPort = new DemoBridgeAdapter();
    const graph = await port.loadProjectGraph('DEMO');
    const viewerCaps: CapabilitySet = {
      role: 'viewer',
      canManageRoster: false,
      canWaiveGuardrail: false,
      canDeleteDecision: false,
      canMutateDecisions: false,
      canCreateTicket: false,
    };

    const html = renderToStaticMarkup(
      React.createElement(RosterView, {
        port,
        projectKey: 'DEMO',
        decisions: graph.decisions,
        roster: graph.roster,
        capabilities: viewerCaps,
      }),
    );

    expect(html).toContain('Read-only');
    // Remove member button should not be active/present or should be disabled
    expect(html).toMatch(/disabled=""[^>]*aria-label="Remove Diwakar Venkat"|aria-label="Remove Diwakar Venkat"[^>]*disabled=""/);
  });

  it('renders TicketActionsPanel and ArchitectureRulesPanel via KnoxWorkspaceProvider without props', () => {
    const port: KnoxUiPort = new DemoBridgeAdapter();
    const html = renderToStaticMarkup(
      React.createElement(
        KnoxWorkspaceProvider,
        { port },
        React.createElement(TicketActionsPanel),
        React.createElement(ArchitectureRulesPanel),
      ),
    );

    expect(html).toContain('Create &amp; Assign Jira Ticket');
    expect(html).toContain('Reassign Linked Issue');
    expect(html).toContain('Guardrail Check');
    expect(html).toContain('PR / Diff Guardrail Evaluator');
  });

  it('throws when decomposed panels are rendered without KnoxWorkspaceProvider or port prop', () => {
    expect(() =>
      renderToStaticMarkup(React.createElement(TicketActionsPanel)),
    ).toThrow(/KnoxWorkspaceProvider/);
    expect(() =>
      renderToStaticMarkup(React.createElement(ArchitectureRulesPanel)),
    ).toThrow(/KnoxWorkspaceProvider/);
  });
});
