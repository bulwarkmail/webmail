import { describe, expect, it } from 'vitest';
import {
  ADMIN_GROUPS_MAX,
  claimValues,
  matchAdminGroup,
  readAdminGroups,
  readAdminGroupsClaim,
  sanitizeAdminGroups,
} from '../admin-groups';

describe('admin groups: the stored list', () => {
  it('trims names and drops empty ones and duplicates', () => {
    expect(sanitizeAdminGroups([' mail-admins ', '', 'ops', 'mail-admins'])).toEqual(['mail-admins', 'ops']);
  });

  it('refuses anything that is not a list of names', () => {
    expect(sanitizeAdminGroups('mail-admins')).toBeNull();
    expect(sanitizeAdminGroups([{ name: 'mail-admins' }])).toBeNull();
    expect(sanitizeAdminGroups(['a'.repeat(257)])).toBeNull();
    expect(sanitizeAdminGroups(Array.from({ length: ADMIN_GROUPS_MAX + 1 }, (_, i) => `g${i}`))).toBeNull();
  });

  it('reads a broken stored value as no groups, so it lets no one in', () => {
    expect(readAdminGroups(null)).toEqual([]);
    expect(readAdminGroups('mail-admins')).toEqual([]);
    expect(readAdminGroups(['ok', 7])).toEqual([]);
  });

  it('reads "groups" when no claim is set', () => {
    expect(readAdminGroupsClaim('')).toBe('groups');
    expect(readAdminGroupsClaim(undefined)).toBe('groups');
    expect(readAdminGroupsClaim(' roles ')).toBe('roles');
  });
});

describe('admin groups: what the provider reports', () => {
  it('reads a list of names', () => {
    expect(claimValues({ sub: 'u1', groups: ['mail-admins', 'staff'] }, 'groups')).toEqual(['mail-admins', 'staff']);
  });

  it('reads a single string as one group, not as a list to split', () => {
    expect(claimValues({ groups: 'CN=Mail Admins,OU=Groups,DC=example' }, 'groups')).toEqual(['CN=Mail Admins,OU=Groups,DC=example']);
  });

  it('skips what is not a name', () => {
    expect(claimValues({ groups: ['ok', 7, null, { name: 'x' }, '  '] }, 'groups')).toEqual(['ok']);
    expect(claimValues({ groups: { admins: true } }, 'groups')).toEqual([]);
    expect(claimValues({ groups: true }, 'groups')).toEqual([]);
    expect(claimValues({}, 'groups')).toEqual([]);
  });

  it('finds a namespaced claim whose name holds dots', () => {
    expect(claimValues({ 'https://example.com/groups': ['a'] }, 'https://example.com/groups')).toEqual(['a']);
  });

  it('follows dots into nested claims', () => {
    expect(claimValues({ realm_access: { roles: ['mail-admin'] } }, 'realm_access.roles')).toEqual(['mail-admin']);
    expect(claimValues({ realm_access: ['roles'] }, 'realm_access.roles')).toEqual([]);
  });

  it('does not read a claim off the prototype', () => {
    expect(claimValues({}, 'constructor')).toEqual([]);
    expect(claimValues({ a: {} }, 'a.toString')).toEqual([]);
  });
});

describe('admin groups: matching', () => {
  it('matches a name as written', () => {
    expect(matchAdminGroup(['mail-admins'], ['staff', 'mail-admins'])).toBe('mail-admins');
  });

  it('tells names apart by case and by a leading slash', () => {
    expect(matchAdminGroup(['mail-admins'], ['Mail-Admins'])).toBeUndefined();
    expect(matchAdminGroup(['mail-admins'], ['/mail-admins'])).toBeUndefined();
    expect(matchAdminGroup(['mail-admins'], ['mail-admins-readonly'])).toBeUndefined();
  });

  it('matches nothing when either side is empty', () => {
    expect(matchAdminGroup([], ['mail-admins'])).toBeUndefined();
    expect(matchAdminGroup(['mail-admins'], [])).toBeUndefined();
  });
});
