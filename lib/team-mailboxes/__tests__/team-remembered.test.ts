import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { confirmGroups, forgetRememberedGroups, mailAccountKind, resetConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';
import { teamFor } from '../team';

// After a reload a team mailbox is drawn as one from the first render: the
// groups the server confirmed on the last visit stand in until it answers
// again, and its answer replaces them. Plugins never hear "group" from memory.

const policy = { ...DEFAULT_POLICY, organisation: { teamMailboxes: { enabled: true } } } as never;

function makeClient(types: Record<string, string>) {
  return {
    getAccountId: () => 'me',
    getUsername: () => 'tm-alice@example.org',
    getSharedAccounts: () => [{ id: 'g' }, { id: 's' }],
    getAccountInfo: (id: string) => (id === 'g' || id === 's' ? { name: `tm-${id}@example.org`, isPersonal: false, isReadOnly: false, accountCapabilities: {} } : null),
    getPrincipalTypes: vi.fn(async () => types),
  } as unknown as IJMAPClient;
}

afterEach(() => {
  resetConfirmedGroups();
  forgetRememberedGroups();
});

describe('team mailboxes after a reload', () => {
  it('draws the remembered team before the answer, and lets the answer replace it', async () => {
    const lastVisit = makeClient({ g: 'group', s: 'individual' });
    await confirmGroups(lastVisit, 'login');
    // The answer is kept after the lookup settles.
    await Promise.resolve();

    // A reload: a new client for the same login, nothing confirmed yet.
    resetConfirmedGroups();
    const reloaded = makeClient({ g: 'individual', s: 'individual' });
    expect(teamFor(reloaded, 'login', 'g', policy)?.accountId).toBe('g');
    expect(teamFor(reloaded, 'other-login', 'g', policy)).toBeNull();
    // Plugins wait for the server.
    expect(mailAccountKind(reloaded, 'g')).toBe('shared');

    await confirmGroups(reloaded, 'login');
    expect(teamFor(reloaded, 'login', 'g', policy)).toBeNull();
  });
});
