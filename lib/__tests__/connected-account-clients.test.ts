import { describe, expect, it, vi } from 'vitest';

const clients: Record<string, { supportsCalendars: () => boolean; supportsContacts: () => boolean } | null> = {
  a: { supportsCalendars: () => true, supportsContacts: () => false },
  b: { supportsCalendars: () => true, supportsContacts: () => true },
  c: null,
};
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: { getState: () => ({ getClientForAccount: (id: string) => clients[id] ?? null }) },
}));

import { connectedAccountClients } from '../connected-account-clients';
import { accountDisplayLabel } from '../account-utils';

describe('connectedAccountClients', () => {
  const accounts = [
    { id: 'a', isConnected: true },
    { id: 'b', isConnected: true },
    { id: 'c', isConnected: true },
    { id: 'd', isConnected: false },
  ];

  it('keeps the connected logins whose client has the capability, in order', () => {
    const calendars = connectedAccountClients(accounts, (c) => c.supportsCalendars());
    expect(calendars.map((p) => p.localAccountId)).toEqual(['a', 'b']);
    expect(calendars[0].client).toBe(clients.a);
    const contacts = connectedAccountClients(accounts, (c) => c.supportsContacts());
    expect(contacts.map((p) => p.localAccountId)).toEqual(['b']);
  });
});

describe('accountDisplayLabel', () => {
  it('takes the label, else the address, else the login name', () => {
    expect(accountDisplayLabel({ label: 'Work', email: 'a@x.test', username: 'a' })).toBe('Work');
    expect(accountDisplayLabel({ label: '', email: 'a@x.test', username: 'a' })).toBe('a@x.test');
    expect(accountDisplayLabel({ label: '', email: '', username: 'a' })).toBe('a');
  });
});
