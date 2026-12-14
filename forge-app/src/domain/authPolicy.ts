import type { CapabilitySet, JiraPermissions, RosterMember } from './types';

export type { CapabilitySet };

export interface Principal {
  accountId: string | null;
  permissions: JiraPermissions;
}

export type CapabilityKey = keyof Omit<CapabilitySet, 'role'>;

/**
 * Resolves effective Knox RBAC capabilities for a Jira user against the
 * project's Ownership Roster.
 *
 * - Jira Project Admins (`ADMINISTER_PROJECTS`) or projects with an empty roster
 *   (bootstrap mode) receive full `admin` capabilities.
 * - Rostered members receive role-scoped capabilities (`guardrail_owner`,
 *   `doubt_resolver`, `code_reviewer`).
 * - Unlisted non-admin users receive read-only `viewer` capabilities, with
 *   `canCreateTicket` granted when Jira permits `CREATE_ISSUES` + `ASSIGN_ISSUES`.
 */
export function resolveCapabilities(
  principal: Principal,
  roster: RosterMember[],
): CapabilitySet {
  if (principal.permissions.administerProjects || roster.length === 0) {
    return {
      role: 'admin',
      canManageRoster: true,
      canWaiveGuardrail: true,
      canDeleteDecision: true,
      canMutateDecisions: true,
      canCreateTicket: true,
    };
  }

  const member = principal.accountId
    ? roster.find((m) => m.accountId === principal.accountId)
    : undefined;

  if (member) {
    if (member.role === 'guardrail_owner') {
      return {
        role: 'guardrail_owner',
        canManageRoster: false,
        canWaiveGuardrail: true,
        canDeleteDecision: false,
        canMutateDecisions: true,
        canCreateTicket: true,
      };
    }

    if (member.role === 'doubt_resolver') {
      return {
        role: 'doubt_resolver',
        canManageRoster: false,
        canWaiveGuardrail: false,
        canDeleteDecision: false,
        canMutateDecisions: true,
        canCreateTicket: true,
      };
    }

    return {
      role: 'code_reviewer',
      canManageRoster: false,
      canWaiveGuardrail: false,
      canDeleteDecision: false,
      canMutateDecisions: true,
      canCreateTicket: true,
    };
  }

  return {
    role: 'viewer',
    canManageRoster: false,
    canWaiveGuardrail: false,
    canDeleteDecision: false,
    canMutateDecisions: false,
    canCreateTicket:
      principal.permissions.createIssues && principal.permissions.assignIssues,
  };
}

/**
 * Asserts that `capabilities` grants `required`, throwing a descriptive error
 * if denied.
 */
export function assertCapability(
  capabilities: CapabilitySet,
  required: CapabilityKey,
  actionLabel?: string,
): void {
  if (!capabilities[required]) {
    const label = actionLabel ?? required;
    throw new Error(
      `Forbidden: ${label} requires ${required} capability (current role: ${capabilities.role}).`,
    );
  }
}
