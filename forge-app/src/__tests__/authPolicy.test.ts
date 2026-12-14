import { describe, expect, it } from 'vitest';
import {
  AuthPolicy,
  AuthorizationError,
  createProjectAccessFromMaps,
  validateRosterRole,
} from '../domain/authPolicy';
import { InMemoryStorageAdapter } from './fakes';

function policyFor(opts: {
  admins?: string[];
  browseDeny?: string[];
  projects?: string[];
}) {
  const storage = new InMemoryStorageAdapter();
  const access = createProjectAccessFromMaps({
    existingProjects: new Set(opts.projects ?? ['KNOX', 'OTHER']),
    administer: new Set((opts.admins ?? []).map((id) => `KNOX::${id}`)),
    browse: async (projectKey, accountId) => {
      if ((opts.browseDeny ?? []).includes(`${projectKey}::${accountId}`)) {
        return false;
      }
      return true;
    },
  });
  return { storage, auth: new AuthPolicy(storage, access) };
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
    expect(caps.role).toBe('contributor');
    await expect(
      auth.requireCapability('KNOX', 'user-1', 'deleteDecisions'),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('allows project admin to bootstrap empty roster', async () => {
    const { auth } = policyFor({ admins: ['admin-1'] });
    const caps = await auth.requireAddRosterMember('KNOX', 'admin-1');
    expect(caps.canBootstrapRoster).toBe(true);
    expect(caps.canManageRoster).toBe(true);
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
    });
    await expect(auth.resolveCapabilities('OTHER', 'user-a')).rejects.toThrow(
      /No browse access/,
    );
  });
});
