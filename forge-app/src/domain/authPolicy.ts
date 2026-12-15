import type { JiraPort, RosterMember, RosterRole, StoragePort } from './types';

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

export type KnoxCapabilityRole = RosterRole | 'project_admin' | 'none';

export interface KnoxCapabilities {
  canRead: boolean;
  canMutateDecisions: boolean;
  canResolveDoubts: boolean;
  canWaiveGuardrails: boolean;
  canDeleteDecisions: boolean;
  canManageRoster: boolean;
  canImportExport: boolean;
  canBootstrapRoster: boolean;
  canCreateTicket: boolean;
  role: KnoxCapabilityRole;
  accountId: string;
  projectKey: string;
}

export type AuthJiraPort = Pick<
  JiraPort,
  'getProjectDetails' | 'getProjectPermissions'
>;

export class AuthorizationError extends Error {
  readonly code = 'AUTHORIZATION_ERROR';

  constructor(message: string) {
    super(message);
    this.name = 'AuthorizationError';
  }
}

function denyAll(accountId: string, projectKey: string): KnoxCapabilities {
  return {
    canRead: false,
    canMutateDecisions: false,
    canResolveDoubts: false,
    canWaiveGuardrails: false,
    canDeleteDecisions: false,
    canManageRoster: false,
    canImportExport: false,
    canBootstrapRoster: false,
    canCreateTicket: false,
    role: 'none',
    accountId,
    projectKey,
  };
}

export const READ_ONLY_CAPABILITIES: KnoxCapabilities = denyAll('', '');

export const DEFAULT_PERMISSIVE_CAPABILITIES: KnoxCapabilities = {
  canRead: true,
  canMutateDecisions: true,
  canResolveDoubts: true,
  canWaiveGuardrails: true,
  canDeleteDecisions: true,
  canManageRoster: true,
  canImportExport: true,
  canBootstrapRoster: true,
  canCreateTicket: true,
  role: 'project_admin',
  accountId: '',
  projectKey: '',
};

function capabilitiesForRole(
  role: RosterRole | 'project_admin',
  accountId: string,
  projectKey: string,
): KnoxCapabilities {
  const base = denyAll(accountId, projectKey);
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
      canCreateTicket: true,
    };
  }

  switch (role) {
    case 'contributor':
      return { ...base, canMutateDecisions: true, canCreateTicket: true };
    case 'doubt_resolver':
      return {
        ...base,
        canResolveDoubts: true,
        canMutateDecisions: true,
        canCreateTicket: true,
      };
    case 'guardrail_owner':
      return {
        ...base,
        canMutateDecisions: true,
        canWaiveGuardrails: true,
        canCreateTicket: true,
      };
    case 'reviewer':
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
    private readonly jira: AuthJiraPort,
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

    try {
      await this.jira.getProjectDetails(key);
    } catch {
      throw new AuthorizationError(`Unknown project key: ${key}`);
    }

    const perms = await this.jira.getProjectPermissions(key);
    if (!perms.browse) {
      throw new AuthorizationError(`No browse access to project ${key}`);
    }

    if (perms.administer) {
      return capabilitiesForRole('project_admin', id, key);
    }

    const roster = await this.storage.listRosterMembers(key);
    const member = roster.find((m) => m.accountId === id) ?? null;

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
