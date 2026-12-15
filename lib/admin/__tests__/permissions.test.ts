import { describe, expect, it } from 'vitest';
import { allowed, matchingGrants, type AccessPolicy, type Assignment } from '../permissions';
import { validateAccess } from '../delegation';

const issuer = 'https://mail.example.org';
const identity = { account: 'Jo', issuer, providerGroups: ['Operations'], groups: ['team@example.org'] };
const grant: Assignment = {
  id: 'one', role: 'auditor', issuer, kind: 'account', principal: 'jo', scope: { domain: 'example.org' },
};
const policy: AccessPolicy = {
  roles: [{ id: 'lead', name: 'Lead', permissions: ['roles.create', 'audit.view'] }],
  assignments: [
    grant,
    { ...grant, id: 'two', role: 'security', kind: 'idp', principal: 'Operations', expires: 200, scope: { domain: 'example.net' } },
    { ...grant, id: 'three', role: 'helpdesk', kind: 'group', principal: 'team@example.org', scope: { server: issuer } },
  ],
};

describe('administrative privileges', () => {
  it('keeps every permission attached to its own scope', () => {
    const grants = matchingGrants(policy, identity, 100);
    expect(grants).toHaveLength(3);
    expect(allowed(policy, grants, 'audit.view', { domain: 'EXAMPLE.ORG' })).toBe(true);
    expect(allowed(policy, grants, 'audit.view', {})).toBe(false);
    expect(allowed(policy, grants, 'sessions.delete', grant.scope)).toBe(false);
    expect(allowed(policy, grants, 'sessions.delete', { server: issuer + '/' })).toBe(true);
    expect(allowed(policy, grants, 'audit.export', grant.scope)).toBe(false);
  });

  it('respects the issuer, group source, group changes and expiry boundary', () => {
    expect(matchingGrants(policy, { ...identity, issuer: 'https://other.example.org' }, 100)).toEqual([]);
    expect(matchingGrants(policy, { ...identity, groups: ['Operations'], providerGroups: [] }, 100)).toEqual([grant]);
    expect(matchingGrants(policy, identity, 200).map(a => a.id)).toEqual(['one', 'three']);
  });

  it('rejects unconnected scopes, built-in overrides and export-only roles in live configuration', () => {
    const valid = { roles: [], assignments: [{ ...grant, scope: {} }] };
    expect(validateAccess(valid, [issuer])).toMatchObject(valid);
    expect(validateAccess(valid, [])).toBeNull();
    const custom = { id: 'ops', name: 'Team', permissions: ['audit.view'] };
    expect(validateAccess({ ...valid, roles: [custom, { ...custom, id: 'alt', name: ' TEAM ' }] }, [issuer])).toBeNull();
    expect(validateAccess({ ...valid, roles: [{ ...custom, name: 'Read-only auditor' }] }, [issuer])).toBeNull();
    expect(validateAccess({ ...valid, assignments: [grant] }, [issuer])).toBeNull();
    for (const [id, permission] of [['super', 'audit.view'], ['x', 'audit.export'], ['x', 'roles.create']]) {
      expect(validateAccess({ ...valid, roles: [{ id, name: 'X', permissions: [permission] }] }, [issuer])).toBeNull();
    }
  });
});
