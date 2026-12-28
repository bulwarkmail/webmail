import { beforeEach, describe, expect, it, vi } from 'vitest';

// Windows of one browser: the store loaded anew for each, over the same storage. None hears
// what another one did to the list; what is stored has to be right after any write.

const SERVER = 'https://mail.example.org';
const id = (name: string) => `${name}@mail.example.org`;
const entry = (name: string) => ({
  label: name, serverUrl: SERVER, username: name, authMode: 'basic' as const, rememberMe: true, displayName: name, email: `${name}@example.org`,
  lastLoginAt: 0, isConnected: true, hasError: false, isDefault: false,
});

async function openWindow() {
  vi.resetModules();
  const { useAccountStore } = await import('../account-store');
  const { noteSlotSignIn, releaseSlots } = await import('../auth/session-ownership');
  const store = () => useAccountStore.getState();
  return {
    store,
    signIn(name: string) {
      store().addAccount(entry(name));
      store().updateAccount(id(name), { signInId: `${name}-${Math.random()}`, awaitingSignIn: undefined });
      noteSlotSignIn(id(name));
    },
    signOut(name: string) {
      releaseSlots(store().getAccountById(id(name))!);
      store().removeAccount(id(name));
    },
    /** Something that happens by itself in any window: a connection check. */
    writeByItself: (name: string) => store().updateAccount(id(name), { hasError: !store().getAccountById(id(name))!.hasError }),
  };
}

const stored = () => JSON.parse(localStorage.getItem('account-registry')!).state;
const names = () => stored().accounts.map((account: { username: string }) => account.username);

describe('the stored account list with several windows', () => {
  beforeEach(async () => {
    localStorage.clear();
    const first = await openWindow();
    first.signIn('alice');
    first.signIn('bob');
  });

  it('keeps an account another window signed in, and not one it signed out, when an older window writes', async () => {
    const [one, two, three] = [await openWindow(), await openWindow(), await openWindow()];
    one.signOut('alice');
    one.signIn('carol');
    two.writeByItself('alice');
    three.writeByItself('bob');
    expect(names()).toEqual(['bob', 'carol']);
    // As it leaves alice (stores/auth/signed-out-elsewhere.ts).
    two.store().setActiveAccount(id('bob'));
    two.store().removeAccount(id('alice'), 'wiped');
    expect(names()).toEqual(['bob', 'carol']);
    expect((await openWindow()).store().accounts.map((account) => account.username)).toEqual(['bob', 'carol']);
  });

  it('keeps the accounts all three windows signed in', async () => {
    const windows = [await openWindow(), await openWindow(), await openWindow()];
    ['carol', 'dave', 'erin'].forEach((name, index) => windows[index].signIn(name));
    for (const each of windows) each.writeByItself('bob');
    expect(names()).toEqual(['alice', 'bob', 'carol', 'dave', 'erin']);
    expect(new Set(stored().accounts.map((account: { cookieSlot: number }) => account.cookieSlot)).size).toBe(5);
  });

  it('keeps the default account, the order, a colour and the account on screen another window chose', async () => {
    const [one, two] = [await openWindow(), await openWindow()];
    one.store().setDefaultAccount(id('bob'));
    one.store().reorderAccounts([id('bob'), id('alice')]);
    one.store().updateAccount(id('alice'), { avatarColor: '#123456' });
    one.store().setActiveAccount(id('bob'));
    two.writeByItself('alice');
    expect(names()).toEqual(['bob', 'alice']);
    expect(stored()).toMatchObject({ defaultAccountId: id('bob'), activeAccountId: id('bob') });
    expect(stored().accounts.map((account: { isDefault: boolean }) => account.isDefault)).toEqual([true, false]);
    expect(stored().accounts[1].avatarColor).toBe('#123456');
    // And what it chooses itself goes over that.
    two.store().setDefaultAccount(id('bob'));
    two.store().setDefaultAccount(id('alice'));
    expect(stored().defaultAccountId).toBe(id('alice'));
    expect(stored().accounts[1].avatarColor).toBe('#123456');
  });

  it('keeps a new sign-in of an account whose old one an older window drops', async () => {
    const [one, two] = [await openWindow(), await openWindow()];
    one.signOut('alice');
    one.signIn('alice');
    two.store().removeAccount(id('alice'), 'evicted');
    expect(names()).toEqual(['bob', 'alice']);
  });

  it('brings nobody back after everyone signed out in another window', async () => {
    const [one, two] = [await openWindow(), await openWindow()];
    one.signOut('alice');
    one.signOut('bob');
    localStorage.removeItem('account-registry');
    two.writeByItself('bob');
    expect(names()).toEqual([]);
  });
});
