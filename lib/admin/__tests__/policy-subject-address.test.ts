import { describe, expect, it } from 'vitest';
import { policyAddressOfClient, policySubjectForClient } from '../policy-subject';
import { reportedAddress } from '@/lib/auth/account-address';

const session = (username: string, name = username) => ({
  username, primaryAccounts: { 'urn:ietf:params:jmap:mail': 'm' }, accounts: { m: { name }, g: { name: 'sales@a.test' } },
});
const client = (login: string, snapshot: unknown) => ({
  getUsername: () => login,
  getSessionSnapshot: () => snapshot,
  getSharedAccounts: () => [],
  getAccountInfo: () => null,
  getPrincipalTypes: async () => null,
}) as unknown as Parameters<typeof policySubjectForClient>[0] & object;

describe('the address the policy scopes match a client by', () => {
  it.each(['john', 'john@b.test', 'John@A.test'])('is the one the server reports, signed in as %s', async (login) => {
    expect((await policySubjectForClient(client(login, session('John@a.test'))))?.email).toBe('john@a.test');
  });

  it('is the login name without a session, or when the server reports no domain', () => {
    expect(policyAddressOfClient(client('John@a.test', null))).toBe('john@a.test');
    expect(policyAddressOfClient(client('john@a.test', session('john', 'John Doe')))).toBe('john@a.test');
    expect(policyAddressOfClient({ getUsername: () => 'john' })).toBe('john');
  });

  it('comes from the mail account when the session user has no domain, never from a shared account', () => {
    expect(reportedAddress(session('john', 'john@a.test'))).toBe('john@a.test');
    expect(reportedAddress(session('john', 'John Doe'))).toBe('');
    expect(reportedAddress(null)).toBe('');
  });
});
