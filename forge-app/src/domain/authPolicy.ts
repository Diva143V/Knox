import type { RosterMember, RosterRole, StoragePort } from './types';

const ROSTER_ROLES: RosterRole[] = [
  'guardrail_owner',
  'doubt_resolver',
  'reviewer',
  'contributor',
];

export type KnoxCapability =
  | 'read'
  | 'mutateDecisions'
  | 'resolveDoubts'
  | 'waiveGuardrails'
  | 'deleteDecisions'
  | 'manageRoster'
  | 'importExport'
  | 'bootstrapRoster';

export interface KnoxCapabilities {
  canRead: boolean;
  canMutateDecisions: boolean;
  canResolveDoubts: boolean;
  canWaiveGuardrails: boolean;
  canDeleteDecisions: boolean;
  canManageRoster: boolean;
  canImportExport: boolean;
  canBootstrapRoster: boolean;
  role: RosterRole | 'project_admin' | 'none';
  accountId: string;
  projectKey: string;
}

export interface ProjectAccessPort {
  canBrowse(projectKey: string, accountId: string): Promise<boolean>;
  canAdminister(projectKey: string, accountId: string): Promise<boolean>;
  projectExists(projectKey: string): Promise<boolean>;
}

export class AuthorizationError extends Error {
  readonly code = 'AUTHORIZATION_ERROR';

  constructor(message: string) {
    super(message);
    this.name = 'AuthorizationError';
  }
}

const DENY_ALL = (accountId: string, projectKey: string): KnoxCapabilities => ({
  canRead: false,
  canMutateDecisions: false,
  canResolveDoubts: false,
  canWaiveGuardrails: false,
  canDeleteDecisions: false,
  canManageRoster: false,
  canImportExport: false,
  canBootstrapRoster: false,
  role: 'none',
  accountId,
  projectKey,
});

function capabilitiesForRole(
  role: RosterRole | 'project_admin',
  accountId: string,
  projectKey: string,
): KnoxCapabilities {
  const base = DENY_ALL(accountId, projectKey);
  base.canRead = true;
  base.role = role;

  if (role === 'project_admin') {
    return {
      ...base,
      canMutateDecisions: true,
      canResolveDoubts: true,
      canWaiveGuardrails: true,
      canDeleteDecisions: true,
      canManageRoster: true,
      canImportExport: true,
      canBootstrapRoster: true,
    };
  }

  switch (role) {
    case 'contributor':
      return { ...base, canMutateDecisions: true };
    case 'doubt_resolver':
      return { ...base, canResolveDoubts: true, canMutateDecisions: true };
    case 'guardrail_owner':
      return {
        ...base,
        canMutateDecisions: true,
        canWaiveGuardrails: true,
      };
    case 'reviewer':
      return base;
    default:
      return base;
  }
}

function capabilityFlag(caps: KnoxCapabilities, capability: KnoxCapability): boolean {
  switch (capability) {
    case 'read':
      return caps.canRead;
    case 'mutateDecisions':
      return caps.canMutateDecisions;
    case 'resolveDoubts':
      return caps.canResolveDoubts;
    case 'waiveGuardrails':
      return caps.canWaiveGuardrails;
    case 'deleteDecisions':
      return caps.canDeleteDecisions;
    case 'manageRoster':
      return caps.canManageRoster;
    case 'importExport':
      return caps.canImportExport;
    case 'bootstrapRoster':
      return caps.canBootstrapRoster;
    default:
      return false;
  }
}

export class AuthPolicy {
  constructor(
    private readonly storage: StoragePort,
    private readonly access: ProjectAccessPort,
  ) {}

  requireAccountId(accountId: string | undefined | null): string {
    const id = accountId?.trim();
    if (!id) {
      throw new AuthorizationError('Authenticated accountId is required');
    }
    return id;
  }

  async resolveCapabilities(
    projectKey: string,
    accountId: string,
  ): Promise<KnoxCapabilities> {
    const key = projectKey.trim();
    const id = this.requireAccountId(accountId);

    const exists = await this.access.projectExists(key);
    if (!exists) {
      throw new AuthorizationError(`Unknown project key: ${key}`);
    }

    const canBrowse = await this.access.canBrowse(key, id);
    if (!canBrowse) {
      throw new AuthorizationError(`No browse access to project ${key}`);
    }

    const isAdmin = await this.access.canAdminister(key, id);
    const roster = await this.storage.listRosterMembers(key);
    const member = roster.find((m) => m.accountId === id) ?? null;

    if (isAdmin) {
      return capabilitiesForRole('project_admin', id, key);
    }

    if (!member) {
      // Browse-implies-contributor: any Jira user with Browse Projects can read
      // and record/mutate decisions (e.g. via MCP), while roster bootstrap/admin,
      // delete, waive, doubt resolution, and import/export stay gated.
      return capabilitiesForRole('contributor', id, key);
    }

    return capabilitiesForRole(member.role, id, key);
  }

  async requireCapability(
    projectKey: string,
    accountId: string,
    capability: KnoxCapability,
  ): Promise<KnoxCapabilities> {
    const caps = await this.resolveCapabilities(projectKey, accountId);
    if (!capabilityFlag(caps, capability)) {
      throw new AuthorizationError(
        `Missing capability '${capability}' for project ${projectKey}`,
      );
    }
    return caps;
  }

  /**
   * First roster entry: only Jira project admins may bootstrap.
   * Subsequent adds require manageRoster.
   */
  async requireAddRosterMember(
    projectKey: string,
    accountId: string,
  ): Promise<KnoxCapabilities> {
    const roster = await this.storage.listRosterMembers(projectKey.trim());
    if (roster.length === 0) {
      return this.requireCapability(projectKey, accountId, 'bootstrapRoster');
    }
    return this.requireCapability(projectKey, accountId, 'manageRoster');
  }
}

export function validateRosterRole(value: unknown): RosterRole {
  const role = String(value ?? '').trim() as RosterRole;
  if (!role || !ROSTER_ROLES.includes(role)) {
    throw new AuthorizationError(`Invalid roster role: ${String(value ?? '')}`);
  }
  return role;
}

export function memberRoleOrThrow(member: RosterMember): RosterRole {
  return validateRosterRole(member.role);
}

/**
 * Adapt JiraPort-like project lookup into ProjectAccessPort.
 * Permission maps are injectable for Forge vs tests.
 */
export function createProjectAccessFromMaps(options: {
  existingProjects?: Set<string> | ((key: string) => Promise<boolean>);
  browse?: Set<string> | ((projectKey: string, accountId: string) => Promise<boolean>);
  administer?: Set<string> | ((projectKey: string, accountId: string) => Promise<boolean>);
}): ProjectAccessPort {
  const projectOk = async (key: string) => {
    if (typeof options.existingProjects === 'function') {
      return options.existingProjects(key);
    }
    if (options.existingProjects) {
      return options.existingProjects.has(key.toUpperCase()) || options.existingProjects.has(key);
    }
    return true;
  };

  const check = async (
    setOrFn:
      | Set<string>
      | ((projectKey: string, accountId: string) => Promise<boolean>)
      | undefined,
    projectKey: string,
    accountId: string,
    defaultAllow: boolean,
  ) => {
    if (!setOrFn) return defaultAllow;
    if (typeof setOrFn === 'function') return setOrFn(projectKey, accountId);
    return setOrFn.has(`${projectKey}::${accountId}`) || setOrFn.has(accountId);
  };

  return {
    projectExists: projectOk,
    canBrowse: (pk, id) => check(options.browse, pk, id, true),
    canAdminister: (pk, id) => check(options.administer, pk, id, false),
  };
}

import type { CapabilitySet, JiraPermissions } from './types';

export interface Principal {
  accountId: string | null;
  jiraPermissions: JiraPermissions;
}

export type CapabilityKey =
  | 'canManageRoster'
  | 'canWaiveGuardrail'
  | 'canDeleteDecision'
  | 'canMutateDecisions'
  | 'canCreateTicket';

/**
 * Default-deny CapabilitySet resolver (P0-2):
 * - Empty roster never grants admin to non-admins.
 * - `reviewer` / `viewer` cannot mutate decisions.
 */
export function resolveCapabilities(
  principal: Principal,
  roster: RosterMember[],
): CapabilitySet {
  const canJiraTicket =
    principal.jiraPermissions.createIssues && principal.jiraPermissions.assignIssues;

  if (principal.jiraPermissions.administerProjects) {
    return {
      role: 'admin',
      canManageRoster: true,
      canWaiveGuardrail: true,
      canDeleteDecision: true,
      canMutateDecisions: true,
      canCreateTicket: true,
    };
  }

  const accountId = principal.accountId?.trim() || null;
  const member = accountId
    ? roster.find((m) => m.accountId === accountId)
    : undefined;

  if (!member) {
    if (!accountId) {
      return {
        role: 'viewer',
        canManageRoster: false,
        canWaiveGuardrail: false,
        canDeleteDecision: false,
        canMutateDecisions: false,
        canCreateTicket: false,
      };
    }
    return {
      role: 'contributor',
      canManageRoster: false,
      canWaiveGuardrail: false,
      canDeleteDecision: false,
      canMutateDecisions: true,
      canCreateTicket: canJiraTicket,
    };
  }

  switch (member.role) {
    case 'guardrail_owner':
      return {
        role: 'guardrail_owner',
        canManageRoster: false,
        canWaiveGuardrail: true,
        canDeleteDecision: false,
        canMutateDecisions: true,
        canCreateTicket: true,
      };
    case 'doubt_resolver':
    case 'contributor':
      return {
        role: 'doubt_resolver',
        canManageRoster: false,
        canWaiveGuardrail: false,
        canDeleteDecision: false,
        canMutateDecisions: true,
        canCreateTicket: true,
      };
    case 'reviewer':
    default:
      return {
        role: 'code_reviewer',
        canManageRoster: false,
        canWaiveGuardrail: false,
        canDeleteDecision: false,
        canMutateDecisions: false,
        canCreateTicket: canJiraTicket,
      };
  }
}

export function assertCapability(
  capabilities: CapabilitySet,
  required: CapabilityKey,
  actionLabel: string,
): void {
  if (!capabilities[required]) {
    throw new AuthorizationError(
      `Forbidden: role "${capabilities.role}" lacks ${required} for ${actionLabel}.`,
    );
  }
}
