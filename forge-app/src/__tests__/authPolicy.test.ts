import { describe, expect, it } from 'vitest';
import { assertCapability, resolveCapabilities } from '../domain/authPolicy';
import type { RosterMember } from '../domain/types';

function makeMember(
  accountId: string,
  role: RosterMember['role'],
  ownedPaths: string[] = [],
): RosterMember {
  return {
    projectKey: 'KNOX',
    accountId,
    displayName: accountId,
    avatarUrl: null,
    role,
    ownedPaths,
    addedAt: '2026-12-14T00:00:00.000Z',
  };
}

describe('AuthorizationPolicy RBAC (T-A11)', () => {
  it('grants full admin capabilities to Jira Project Admin even when roster is non-empty', () => {
    const roster = [makeMember('user-2', 'guardrail_owner', ['src/**'])];
    const caps = resolveCapabilities(
      {
        accountId: 'admin-1',
        permissions: {
          administerProjects: true,
          createIssues: false,
          assignIssues: false,
        },
      },
      roster,
    );

    expect(caps).toEqual({
      role: 'admin',
      canManageRoster: true,
      canWaiveGuardrail: true,
      canDeleteDecision: true,
      canMutateDecisions: true,
      canCreateTicket: true,
    });
  });

  it('grants full admin capabilities when roster is empty (bootstrap mode)', () => {
    const caps = resolveCapabilities(
      {
        accountId: 'user-1',
        permissions: {
          administerProjects: false,
          createIssues: false,
          assignIssues: false,
        },
      },
      [],
    );

    expect(caps.role).toBe('admin');
    expect(caps.canManageRoster).toBe(true);
    expect(caps.canDeleteDecision).toBe(true);
  });

  it('grants guardrail_owner waive + mutate + ticket without roster admin or delete', () => {
    const roster = [makeMember('owner-1', 'guardrail_owner', ['src/auth/**'])];
    const caps = resolveCapabilities(
      {
        accountId: 'owner-1',
        permissions: {
          administerProjects: false,
          createIssues: false,
          assignIssues: false,
        },
      },
      roster,
    );

    expect(caps).toEqual({
      role: 'guardrail_owner',
      canManageRoster: false,
      canWaiveGuardrail: true,
      canDeleteDecision: false,
      canMutateDecisions: true,
      canCreateTicket: true,
    });
  });

  it('grants doubt_resolver and reviewer mutate + ticket without waive/roster/delete', () => {
    const roster = [
      makeMember('resolver-1', 'doubt_resolver'),
      makeMember('reviewer-1', 'reviewer'),
    ];

    const resolverCaps = resolveCapabilities(
      {
        accountId: 'resolver-1',
        permissions: {
          administerProjects: false,
          createIssues: false,
          assignIssues: false,
        },
      },
      roster,
    );
    expect(resolverCaps).toEqual({
      role: 'doubt_resolver',
      canManageRoster: false,
      canWaiveGuardrail: false,
      canDeleteDecision: false,
      canMutateDecisions: true,
      canCreateTicket: true,
    });

    const reviewerCaps = resolveCapabilities(
      {
        accountId: 'reviewer-1',
        permissions: {
          administerProjects: false,
          createIssues: false,
          assignIssues: false,
        },
      },
      roster,
    );
    expect(reviewerCaps).toEqual({
      role: 'code_reviewer',
      canManageRoster: false,
      canWaiveGuardrail: false,
      canDeleteDecision: false,
      canMutateDecisions: true,
      canCreateTicket: true,
    });
  });

  it('treats unlisted non-admin user as read-only viewer, granting canCreateTicket only with CREATE_ISSUES + ASSIGN_ISSUES', () => {
    const roster = [makeMember('owner-1', 'guardrail_owner')];

    const readOnly = resolveCapabilities(
      {
        accountId: 'stranger-1',
        permissions: {
          administerProjects: false,
          createIssues: true,
          assignIssues: false,
        },
      },
      roster,
    );
    expect(readOnly).toEqual({
      role: 'viewer',
      canManageRoster: false,
      canWaiveGuardrail: false,
      canDeleteDecision: false,
      canMutateDecisions: false,
      canCreateTicket: false,
    });

    const canTicketViewer = resolveCapabilities(
      {
        accountId: 'stranger-2',
        permissions: {
          administerProjects: false,
          createIssues: true,
          assignIssues: true,
        },
      },
      roster,
    );
    expect(canTicketViewer).toEqual({
      role: 'viewer',
      canManageRoster: false,
      canWaiveGuardrail: false,
      canDeleteDecision: false,
      canMutateDecisions: false,
      canCreateTicket: true,
    });
  });

  it('assertCapability throws descriptive error when capability is missing and passes when granted', () => {
    const roster = [makeMember('owner-1', 'guardrail_owner')];
    const caps = resolveCapabilities(
      {
        accountId: 'owner-1',
        permissions: {
          administerProjects: false,
          createIssues: false,
          assignIssues: false,
        },
      },
      roster,
    );

    expect(() => assertCapability(caps, 'canWaiveGuardrail', 'waive guardrail')).not.toThrow();
    expect(() => assertCapability(caps, 'canManageRoster', 'manage roster')).toThrow(
      /manage roster/i,
    );
  });
});
