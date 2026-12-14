import { describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { PrincipalListing } from '@/lib/jmap/types';

// The one attendee lookup Find a time, the scheduling assistant and booking
// approval share (#2126).

const listing = vi.hoisted(() => ({ value: null as unknown as PrincipalListing }));
vi.mock('@/lib/directory-scope', () => ({ loadScopedPrincipalDirectory: async () => listing.value }));

const { resolveAttendees } = await import('../participant-availability');

const client = { getUsername: () => ' Me@Example.org ', getAccountId: () => 'account-me' } as unknown as IJMAPClient;
const principals = [
  { id: 'p-me', email: 'me@example.org' },
  { id: 'p-ann', email: 'Ann@Example.org' },
] as PrincipalListing['principals'];

describe('resolveAttendees', () => {
  it('finds users by address, leaves out the organiser and repeats, and says why the rest are not looked up', async () => {
    listing.value = { principals, status: 'ok' };
    const result = await resolveAttendees(client, [
      { email: 'ME@example.org', name: 'Me' },
      { email: ' ann@example.org', name: 'Ann' },
      { email: 'ANN@example.org', name: 'Ann again' },
      { email: 'guest@elsewhere.net', name: 'Guest' },
      { email: '  ', name: 'Empty' },
    ]);
    expect(result.own).toBe('me@example.org');
    expect(result.ownId).toBe('p-me');
    expect(result.people.map((p) => [p.email, p.id ?? p.reason, p.attendee.name])).toEqual([
      ['ann@example.org', 'p-ann', 'Ann'],
      ['guest@elsewhere.net', 'external', 'Guest'],
    ]);
    expect(result.directoryQueriesOff).toBe(false);
  });

  it('falls back to the account id for the organiser and marks addresses an incomplete listing lacks as not found', async () => {
    listing.value = { principals: principals.slice(1), status: 'restricted', directoryQueriesOff: true };
    const result = await resolveAttendees(client, [{ email: 'bob@example.org', name: 'Bob' }]);
    expect(result.ownId).toBe('account-me');
    expect(result.people.map((p) => p.reason)).toEqual(['not_found']);
    expect(result.directoryQueriesOff).toBe(true);
  });
});
