import { describe, expect, it } from 'vitest';
import {
  AuthPolicy,
  AuthorizationError,
  READ_ONLY_CAPABILITIES,
  validateRosterRole,
  type AuthJiraPort,
} from '../domain/authPolicy';
import { InMemoryStorageAdapter } from './fakes';

function policyFor(opts: {
  admins?: string[];
  browseDeny?: string[];
  projects?: string[];
  currentAccountId?: string;
}) {
  const storage = new InMemoryStorageAdapter();
  const projects = new Set(opts.projects ?? ['KNOX', 'OTHER']);
  const admins = new Set(opts.admins ?? []);
  const browseDeny = new Set(opts.browseDeny ?? []);

  const jira: AuthJiraPort = {
    async getProjectDetails(projectKey: string) {
      if (!projects.has(projectKey) && !projects.has(projectKey.toUpperCase())) {
        throw new Error(`Project ${projectKey} not found`);
      }
      return {
        key: projectKey,
        name: `${projectKey} Project`,
        issueTypes: ['Task'],
      };
    },
    async getProjectPermissions(projectKey: string) {
      const id = opts.currentAccountId ?? 'user-1';
      return {
        browse: !browseDeny.has(`${projectKey}::${id}`),
        administer: admins.has(id) || admins.has(`${projectKey}::${id}`),
      };
    },
  };
  return { storage, auth: new AuthPolicy(storage, jira) };
}

describe('AuthPolicy', () => {
  it('grants contributor read + mutate (never admin/delete/waive) when browse is allowed on empty or unlisted roster', async () => {
    const { auth } = policyFor({});
    const caps = await auth.resolveCapabilities('KNOX', 'user-1');
    expect(caps.canRead).toBe(true);
    expect(caps.canMutateDecisions).toBe(true);
    expect(caps.canDeleteDecisions).toBe(false);
    expect(caps.canWaiveGuardrails).toBe(false);
    expect(caps.canManageRoster).toBe(false);
    expect(caps.canBootstrapRoster).toBe(false);
    expect(caps.canImportExport).toBe(false);
    expect(caps.canResolveDoubts).toBe(false);
    expect(caps.canCreateTicket).toBe(true);
    expect(caps.role).toBe('contributor');
    await expect(
      auth.requireCapability('KNOX', 'user-1', 'deleteDecisions'),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('allows project admin to bootstrap empty roster', async () => {
    const { auth } = policyFor({ admins: ['admin-1'], currentAccountId: 'admin-1' });
    const caps = await auth.requireAddRosterMember('KNOX', 'admin-1');
    expect(caps.canBootstrapRoster).toBe(true);
    expect(caps.canManageRoster).toBe(true);
    expect(caps.canCreateTicket).toBe(true);
  });

  it('gives reviewer read-only capabilities', async () => {
    const { storage, auth } = policyFor({});
    await storage.upsertRosterMember({
      projectKey: 'KNOX',
      accountId: 'rev-1',
      displayName: 'Reviewer',
      avatarUrl: null,
      role: 'reviewer',
      ownedPaths: [],
      addedAt: new Date().toISOString(),
    });
    const caps = await auth.resolveCapabilities('KNOX', 'rev-1');
    expect(caps.canRead).toBe(true);
    expect(caps.canMutateDecisions).toBe(false);
    expect(caps.canDeleteDecisions).toBe(false);
    expect(caps.canWaiveGuardrails).toBe(false);
    expect(caps.canCreateTicket).toBe(false);
  });

  it('exposes READ_ONLY_CAPABILITIES with all permissions false', () => {
    expect(READ_ONLY_CAPABILITIES).toEqual({
      role: 'none',
      accountId: '',
      projectKey: '',
      canRead: false,
      canMutateDecisions: false,
      canResolveDoubts: false,
      canWaiveGuardrails: false,
      canDeleteDecisions: false,
      canManageRoster: false,
      canImportExport: false,
      canBootstrapRoster: false,
      canCreateTicket: false,
    });
  });

  it('gives contributor mutate but not delete or waive', async () => {
    const { storage, auth } = policyFor({});
    await storage.upsertRosterMember({
      projectKey: 'KNOX',
      accountId: 'c-1',
      displayName: 'Contributor',
      avatarUrl: null,
      role: 'contributor',
      ownedPaths: [],
      addedAt: new Date().toISOString(),
    });
    const caps = await auth.resolveCapabilities('KNOX', 'c-1');
    expect(caps.canMutateDecisions).toBe(true);
    expect(caps.canDeleteDecisions).toBe(false);
    expect(caps.canWaiveGuardrails).toBe(false);
    expect(caps.canImportExport).toBe(false);
  });

  it('rejects unknown project keys', async () => {
    const { auth } = policyFor({ projects: ['KNOX'] });
    await expect(auth.resolveCapabilities('GHOST', 'user-1')).rejects.toThrow(
      /Unknown project key/,
    );
  });

  it('rejects missing accountId', () => {
    const { auth } = policyFor({});
    expect(() => auth.requireAccountId('')).toThrow(AuthorizationError);
  });

  it('rejects invalid roster roles', () => {
    expect(() => validateRosterRole('code_reviewer')).toThrow(/Invalid roster role/);
    expect(validateRosterRole('contributor')).toBe('contributor');
  });

  it('blocks browse denial as IDOR surface', async () => {
    const { auth } = policyFor({
      browseDeny: ['OTHER::user-a'],
      currentAccountId: 'user-a',
    });
    await expect(auth.resolveCapabilities('OTHER', 'user-a')).rejects.toThrow(
      /No browse access/,
    );
  });
});
