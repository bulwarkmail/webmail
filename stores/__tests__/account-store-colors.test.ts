import { beforeEach, describe, expect, it } from 'vitest';
import { useAccountStore } from '../account-store';
import { accountColorsClash } from '@/lib/account-utils';

// #1968: a new account gets a hue none of the other accounts has, and the
// accounts stored before get a new colour once where theirs was red or
// clashed with another's.

function entry(id: string, avatarColor: string) {
  return {
    id,
    cookieSlot: 0,
    username: `${id}@example.org`,
    serverUrl: 'https://mail.example.org',
    displayName: id,
    email: `${id}@example.org`,
    avatarColor,
    lastLoginAt: 1_700_000_000_000,
    isConnected: false,
    hasError: false,
    isDefault: false,
  };
}

function seedStorage(accounts: Array<Record<string, unknown>>, version: number) {
  localStorage.setItem(
    'account-registry',
    JSON.stringify({ state: { accounts, activeAccountId: accounts[0]?.id ?? null, defaultAccountId: null }, version }),
  );
}

const add = (name: string) => useAccountStore.getState().addAccount({
  username: `${name}@example.org`, serverUrl: 'https://mail.example.org', authMode: 'basic', rememberMe: false,
  label: name, displayName: name, email: `${name}@example.org`, lastLoginAt: 0,
  isConnected: true, hasError: false, isDefault: false,
});

describe('account colours (#1968)', () => {
  beforeEach(() => {
    localStorage.clear();
    useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  });

  it('gives each new account a hue the others do not have', () => {
    for (const name of ['anna', 'ben', 'cleo', 'dana']) add(name);
    const colors = useAccountStore.getState().accounts.map((a) => a.avatarColor);
    for (let i = 0; i < colors.length; i++) {
      for (let j = i + 1; j < colors.length; j++) expect(accountColorsClash(colors[i], colors[j])).toBe(false);
    }
  });

  it('recolours a stored red account once, keeping the others', async () => {
    seedStorage([entry('a', '#dc2626'), entry('b', '#db2777'), entry('c', '#ea580c')], 0);
    await useAccountStore.persist.rehydrate();

    const colors = useAccountStore.getState().accounts.map((a) => a.avatarColor);
    expect(colors[0]).not.toBe('#dc2626');
    expect(colors.slice(1)).toEqual(['#db2777', '#ea580c']);
    expect(JSON.parse(localStorage.getItem('account-registry')!).version).toBe(1);
  });

  it('leaves colours stored after the change alone', async () => {
    seedStorage([entry('a', '#dc2626'), entry('b', '#dc2626')], 1);
    await useAccountStore.persist.rehydrate();

    expect(useAccountStore.getState().accounts.map((a) => a.avatarColor)).toEqual(['#dc2626', '#dc2626']);
  });
});
