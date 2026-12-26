import { describe, it, expect, afterEach } from 'vitest';
import { confirmGroups, forgetRememberedGroups, resetConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';
import { confirmedGroupAddresses, groupReplyAddressesForClients } from '@/lib/group-reply-addresses';

function makeClient(
  accounts: Record<string, { name: string; isPersonal: boolean }>,
  types: Record<string, string>,
) {
  return {
    getAccountId: () => Object.keys(accounts).find((id) => accounts[id].isPersonal) ?? Object.keys(accounts)[0],
    getSharedAccounts: () => Object.entries(accounts).map(([id, info]) => ({
      id,
      name: info.name,
      isPrimary: info.isPersonal,
      capabilities: { mail: true, sieve: false, calendars: false, contacts: false, filenode: false },
    })),
    getAccountInfo: (id: string) => (accounts[id]
      ? { ...accounts[id], isReadOnly: false, accountCapabilities: {} }
      : null),
    getPrincipalTypes: async () => types,
  };
}

afterEach(() => {
  resetConfirmedGroups();
  forgetRememberedGroups();
});

describe('group reply addresses (#2514)', () => {
  const client = makeClient(
    {
      primary: { name: 'me@example.com', isPersonal: true },
      team: { name: 'Team@Example.com', isPersonal: false },
      colleague: { name: 'colleague@example.com', isPersonal: false },
    },
    { team: 'group', colleague: 'individual' },
  );

  it('knows no group before the server has answered', () => {
    expect(confirmedGroupAddresses(client)).toEqual([]);
    expect(groupReplyAddressesForClients([client], ['me@example.com', 'team@example.com'])).toEqual([]);
  });

  it('returns only the confirmed group accounts, as their account address', async () => {
    await confirmGroups(client);
    expect(confirmedGroupAddresses(client)).toEqual(['Team@Example.com']);
  });

  it('keeps only the group addresses that are among the user own addresses', async () => {
    await confirmGroups(client);
    expect(groupReplyAddressesForClients([client], [
      'me@example.com',
      'team@example.com',
      'colleague@example.com',
      'outside@example.com',
    ])).toEqual(['Team@Example.com']);
  });

  it('ignores clients that are not objects or have no shared accounts', async () => {
    await confirmGroups(client);
    expect(groupReplyAddressesForClients([null, undefined, {}], ['team@example.com'])).toEqual([]);
  });
});
