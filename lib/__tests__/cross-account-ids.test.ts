import { afterEach, describe, expect, it } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { setClientLookup } from '@/stores/client-registry';
import {
  buildCrossAccountIdPrefix,
  resolveAccountClient,
  splitLoginId,
  stripLocalAccountPrefix,
} from '@/lib/cross-account-ids';

afterEach(() => setClientLookup(() => undefined));

describe('ids of entities aggregated across logins', () => {
  it('are prefixed with the login and "::"', () => {
    expect(buildCrossAccountIdPrefix('login-2')).toBe('login-2::');
  });

  it('lose only their own login prefix', () => {
    expect(stripLocalAccountPrefix('login-2::book', 'login-2')).toBe('book');
    expect(stripLocalAccountPrefix('login-3::book', 'login-2')).toBe('login-3::book');
    expect(stripLocalAccountPrefix('login-2::book')).toBe('login-2::book');
    // A shared-account id inside a login prefix keeps its account.
    expect(stripLocalAccountPrefix('login-2::acc:book', 'login-2')).toBe('acc:book');
  });

  it('split into login and raw id', () => {
    expect(splitLoginId('login-2::acc:card')).toEqual({ localAccountId: 'login-2', raw: 'acc:card' });
    expect(splitLoginId('card')).toEqual({ localAccountId: null, raw: 'card' });
  });

  it('route to the client of their login, and never to another one', () => {
    const active = { name: 'active' } as unknown as IJMAPClient;
    const other = { name: 'other' } as unknown as IJMAPClient;
    setClientLookup((id) => (id === 'login-2' ? other : undefined));
    expect(resolveAccountClient(active)).toBe(active);
    expect(resolveAccountClient(active, null)).toBe(active);
    expect(resolveAccountClient(active, 'login-2')).toBe(other);
    expect(() => resolveAccountClient(active, 'login-3')).toThrow('Not connected');
  });
});
