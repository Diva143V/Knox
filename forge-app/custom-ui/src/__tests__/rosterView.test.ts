import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DemoBridgeAdapter } from '../services/demoBridge';
import type { KnoxUiPort } from '../services/port';
import {
  FRAMEWORK_PACK_OPTIONS,
  ROSTER_ROLE_OPTIONS,
  RosterView,
  applyFrameworkPackAction,
  checkGuardrailsAction,
  createTicketAction,
  parseCommaList,
} from '../components/views/RosterView';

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

    expect(html).toContain('Knox Roster');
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
});
