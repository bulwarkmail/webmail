import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BulwarkDesktopBridge, DesktopOsNotification } from '../types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email, Mailbox } from '@/lib/jmap/types';

/** New mail to a native notification: which messages count, what the toast may say. */

const playNotificationSound = vi.hoisted(() => vi.fn());
vi.mock('@/lib/notification-sound', () => ({ playNotificationSound }));

let pushWithoutContent = false;
vi.mock('@/lib/device-policy', () => ({ devicesForAccount: () => ({ pushWithoutContent }) }));

const accounts = [{ id: 'alice@one', cookieSlot: 3, serverUrl: 'https://one.example', username: 'alice@example.org', label: 'Work', email: 'alice@example.org' }];
let client: IJMAPClient;
/** Logins other than the first, by account entry id. */
const others = new Map<string, IJMAPClient>();
vi.mock('@/stores/account-store', () => ({ useAccountStore: { getState: () => ({ accounts }) } }));
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: {
    getState: () => ({
      activeAccountId: 'alice@one',
      client,
      getClientForAccount: (id: string) => others.get(id) ?? client,
      getAllConnectedClients: () => new Map([['alice@one', client], ...others]),
    }),
  },
}));

const INBOX = { id: 'in', role: 'inbox', name: 'Inbox' } as unknown as Mailbox;
const SENT = { id: 'out', role: 'sent', name: 'Sent' } as unknown as Mailbox;
const NEWS = { id: 'news', name: 'News' } as unknown as Mailbox;
const JUNK = { id: 'bad', role: 'junk', name: 'Junk' } as unknown as Mailbox;
const MAILBOXES = [INBOX, SENT, NEWS, JUNK];

function email(id: string, over: Partial<Email> = {}): Email {
  return {
    id,
    threadId: `t-${id}`,
    subject: `Secret ${id}`,
    preview: 'preview text',
    from: [{ name: 'Alice Sender', email: 'sender@example.org' }],
    mailboxIds: { in: true },
    keywords: {},
    receivedAt: new Date().toISOString(),
    ...over,
  } as unknown as Email;
}

function fakeClient(mail: Record<string, Email>, changes: { created: string[]; newState: string }[] = []) {
  const queue = [...changes];
  return {
    getAccountId: () => 'acc',
    hasClientFeature: (feature: string) => feature === 'emailChanges',
    getAllMailboxes: vi.fn(async () => MAILBOXES),
    getEmails: vi.fn(async () => ({ emails: [], hasMore: false, total: 0, state: 'seeded' })),
    getEmailChanges: vi.fn(async (since: string) => {
      const next = queue.shift();
      return next ? { oldState: since, newState: next.newState, created: next.created, updated: [], destroyed: [], hasMoreChanges: false } : null;
    }),
    getSomeEmails: vi.fn(async (ids: string[]) => ids.flatMap((id) => mail[id] ?? [])),
  } as unknown as IJMAPClient;
}

const labels = {
  newMail: 'new_mail',
  newMailCount: (count: number) => `count:${count}`,
  noSubject: 'no_subject',
  archive: 'archive',
  markRead: 'mark_read',
  delete: 'delete',
  reply: 'reply',
  replyPlaceholder: 'placeholder',
  copyCode: (code: string) => `copy ${code}`,
};

function setBridge(bridge: Partial<BulwarkDesktopBridge> | undefined) {
  window.bulwarkDesktop = bridge as BulwarkDesktopBridge | undefined;
}

beforeEach(async () => {
  vi.clearAllMocks();
  pushWithoutContent = false;
  const { useSettingsStore } = await import('@/stores/settings-store');
  useSettingsStore.setState({
    emailNotificationsEnabled: true,
    emailNotificationSound: true,
    doNotDisturb: false,
    pushNotifyInboxOnly: true,
    notificationMutes: { accounts: [], mailboxes: {} },
    notificationSoundChoice: 'involved',
  });
  const { setAppLockCheck } = await import('../app-lock-state');
  setAppLockCheck(null);
  const { usePolicyStore } = await import('@/stores/policy-store');
  usePolicyStore.setState({ loaded: true });
});

afterEach(() => {
  setBridge(undefined);
  vi.useRealTimers();
});

const NONE = { accounts: [], mailboxes: {} };
const INBOX_ONLY = { inboxOnly: true, mutes: NONE };
const EVERY_FOLDER = { inboxOnly: false, mutes: NONE };

describe('which new messages notify', () => {
  it('a new unread message in the Inbox', async () => {
    const { notifyingMailbox } = await import('../new-mail');
    expect(notifyingMailbox(email('a'), 'acc', 'acc', MAILBOXES, INBOX_ONLY)?.id).toBe('in');
  });

  it('nothing already read, a draft, or old mail coming back from an import', async () => {
    const { notifyingMailbox } = await import('../new-mail');
    expect(notifyingMailbox(email('a', { keywords: { $seen: true } }), 'acc', 'acc', MAILBOXES, INBOX_ONLY)).toBeNull();
    expect(notifyingMailbox(email('a', { keywords: { $draft: true } }), 'acc', 'acc', MAILBOXES, INBOX_ONLY)).toBeNull();
    const old = new Date(Date.now() - 3 * 86400_000).toISOString();
    expect(notifyingMailbox(email('a', { receivedAt: old }), 'acc', 'acc', MAILBOXES, INBOX_ONLY)).toBeNull();
  });

  it('with Inbox only on, mail filed elsewhere stays silent; off, it notifies, but never Junk or Sent', async () => {
    const { notifyingMailbox } = await import('../new-mail');
    const filed = email('a', { mailboxIds: { news: true } });
    expect(notifyingMailbox(filed, 'acc', 'acc', MAILBOXES, INBOX_ONLY)).toBeNull();
    expect(notifyingMailbox(filed, 'acc', 'acc', MAILBOXES, EVERY_FOLDER)?.id).toBe('news');
    expect(notifyingMailbox(email('b', { mailboxIds: { bad: true } }), 'acc', 'acc', MAILBOXES, EVERY_FOLDER)).toBeNull();
    expect(notifyingMailbox(email('c', { mailboxIds: { out: true } }), 'acc', 'acc', MAILBOXES, EVERY_FOLDER)).toBeNull();
  });

  it('never a team note, even unread in a folder that notifies', async () => {
    const { notifyingMailbox } = await import('../new-mail');
    expect(notifyingMailbox(email('a', { keywords: { '$bulwark-note': true } }), 'acc', 'acc', MAILBOXES, INBOX_ONLY)).toBeNull();
  });

  it('a muted folder or account stays silent', async () => {
    const { notifyingMailbox } = await import('../new-mail');
    expect(notifyingMailbox(email('a'), 'acc', 'acc', MAILBOXES, { inboxOnly: true, mutes: { accounts: [], mailboxes: { 'acc/in': true } } })).toBeNull();
    expect(notifyingMailbox(email('a'), 'acc', 'acc', MAILBOXES, { inboxOnly: true, mutes: { accounts: ['acc'], mailboxes: {} } })).toBeNull();
  });
});

describe('the watch', () => {
  const flush = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  it('resolves a push against its baseline, whatever page is open', async () => {
    const { startNewMailWatch } = await import('../new-mail');
    const { emitPushStateChange } = await import('@/lib/push-events');
    const fake = fakeClient({ a: email('a') }, [{ created: ['a'], newState: 's2' }]);
    const seen: string[] = [];
    const watch = startNewMailWatch((mail) => seen.push(...mail.map((m) => m.email.id)));
    watch.seed(fake);
    await flush();
    emitPushStateChange({ changed: { acc: { Email: 's2' } } } as never, fake, 'background');
    await flush();
    expect(fake.getEmailChanges).toHaveBeenCalledWith('seeded', 'acc', 200);
    expect(seen).toEqual(['a']);
    watch.stop();
  });

  it('goes by the Inbox only of the login the mail came to, not the active one\'s', async () => {
    const { startNewMailWatch } = await import('../new-mail');
    const { useNotificationFilterStore } = await import('@/stores/notification-filter-store');
    const { shownSettingsOwner, setShownSettingsOwner } = await import('@/stores/settings-owner');
    const shownBefore = shownSettingsOwner();
    // Alice is active, her copy is still loading. Each login's own, from when
    // its settings were on screen: Alice's Inbox only, Bob's every folder.
    setShownSettingsOwner('alice@one');
    client = fakeClient({ m: email('m', { mailboxIds: { news: true } }) });
    const bob = fakeClient({ n: email('n', { mailboxIds: { news: true } }) });
    others.set('bob@two', bob);
    useNotificationFilterStore.setState({ filters: { 'alice@one': INBOX_ONLY, 'bob@two': EVERY_FOLDER } });
    const seen: string[] = [];
    const watch = startNewMailWatch((mail) => seen.push(...mail.map((m) => m.email.id)));
    watch.noteCreated(client, 'acc', ['m']);
    watch.noteCreated(bob, 'acc', ['n']);
    await flush();
    expect(seen).toEqual(['n']);
    watch.stop();
    others.clear();
    setShownSettingsOwner(shownBefore);
    useNotificationFilterStore.setState({ filters: {} });
  });

  it('goes by the login the mail came to when its client is replaced before the mail is read', async () => {
    const { startNewMailWatch } = await import('../new-mail');
    const { useNotificationFilterStore } = await import('@/stores/notification-filter-store');
    const { shownSettingsOwner, setShownSettingsOwner } = await import('@/stores/settings-owner');
    const shownBefore = shownSettingsOwner();
    setShownSettingsOwner('alice@one');
    client = fakeClient({});
    const bob = fakeClient({ n: email('n', { mailboxIds: { news: true } }) });
    others.set('bob@two', bob);
    // Alice is active, and wants every folder.
    useNotificationFilterStore.setState({ filters: { 'alice@one': EVERY_FOLDER, 'bob@two': INBOX_ONLY } });
    const seen: string[] = [];
    const watch = startNewMailWatch((mail) => seen.push(...mail.map((m) => m.email.id)));
    watch.noteCreated(bob, 'acc', ['n']);
    others.set('bob@two', fakeClient({}));
    await flush();
    expect(seen).toEqual([]);
    watch.stop();
    others.clear();
    setShownSettingsOwner(shownBefore);
    useNotificationFilterStore.setState({ filters: {} });
  });

  it('tells a message once when the store and the push both report it', async () => {
    const { startNewMailWatch } = await import('../new-mail');
    const { emitPushStateChange } = await import('@/lib/push-events');
    const fake = fakeClient({ a: email('a') }, [{ created: ['a'], newState: 's2' }]);
    const seen: string[] = [];
    const watch = startNewMailWatch((mail) => seen.push(...mail.map((m) => m.email.id)));
    watch.seed(fake);
    await flush();
    watch.noteCreated(fake, 'acc', ['a']);
    await flush();
    emitPushStateChange({ changed: { acc: { Email: 's2' } } } as never, fake, 'active');
    await flush();
    expect(seen).toEqual(['a']);
    watch.stop();
  });

  it('a message the store has not got yet is not written off: its created event still tells it', async () => {
    const { startNewMailWatch } = await import('../new-mail');
    const { emitPushStateChange } = await import('@/lib/push-events');
    const held: Record<string, Email> = {};
    const fake = fakeClient(held, [{ created: ['a'], newState: 's2' }]);
    const seen: string[] = [];
    const watch = startNewMailWatch((mail) => seen.push(...mail.map((m) => m.email.id)));
    watch.seed(fake);
    await flush();
    // The push got here first. The device answers, and it doesn't have the message.
    emitPushStateChange({ changed: { acc: { Email: 's2' } } } as never, fake, 'active');
    await flush();
    expect(seen).toEqual([]);
    // The store has synced it now.
    held.a = email('a');
    watch.noteCreated(fake, 'acc', ['a']);
    await flush();
    expect(seen).toEqual(['a']);
    watch.stop();
  });

  it('without a baseline the first push only sets one: old mail is not news', async () => {
    const { startNewMailWatch } = await import('../new-mail');
    const { emitPushStateChange } = await import('@/lib/push-events');
    const fake = fakeClient({}, []);
    const onMail = vi.fn();
    const watch = startNewMailWatch(onMail);
    emitPushStateChange({ changed: { acc: { Email: 's1' } } } as never, fake, 'active');
    await flush();
    expect(fake.getEmailChanges).not.toHaveBeenCalled();
    expect(onMail).not.toHaveBeenCalled();
    watch.stop();
  });

  it('ignores a change after it stopped', async () => {
    const { startNewMailWatch } = await import('../new-mail');
    const { emitPushStateChange } = await import('@/lib/push-events');
    const fake = fakeClient({ a: email('a') }, [{ created: ['a'], newState: 's2' }]);
    const onMail = vi.fn();
    const watch = startNewMailWatch(onMail);
    watch.seed(fake);
    await flush();
    watch.stop();
    emitPushStateChange({ changed: { acc: { Email: 's2' } } } as never, fake, 'active');
    await flush();
    expect(onMail).not.toHaveBeenCalled();
  });
});

describe('what the notification says', () => {
  const one = (id = 'a', over: Partial<Email> = {}) => ({ client, accountId: 'acc', email: email(id, over) });

  beforeEach(() => {
    client = fakeClient({});
  });

  it('sender, subject, the buttons, and what a button needs after a restart', async () => {
    const { buildMailNotification } = await import('../mail-notifications');
    const { loginFingerprint } = await import('@/lib/pwa-notify/login-fingerprint');
    const notification = await buildMailNotification([one()], labels);
    expect(notification.title).toBe('Alice Sender');
    expect(notification.body).toBe('Secret a');
    expect(notification.actions?.map((a) => a.id)).toEqual(['archive', 'mark-read', 'delete']);
    expect(notification.reply?.label).toBe('reply');
    expect(JSON.parse(notification.context)).toEqual({
      accountId: 'acc',
      slot: 3,
      login: await loginFingerprint('https://one.example', 'alice@example.org'),
      emailId: 'a',
      threadId: 't-a',
    });
  });

  it('names the sender and the subject as the app shows them: no other address, nothing that turns text around', async () => {
    const { buildMailNotification } = await import('../mail-notifications');
    const mail = one('a', { from: [{ name: 'Bank <service@bank.example>', email: 'x7@mailer.example' }], subject: 'Invoice \u202egpj.exe' });
    expect(await buildMailNotification([mail], labels)).toMatchObject({ title: 'Bank', body: 'Invoice gpj.exe' });
    expect((await buildMailNotification([mail, mail], labels)).body).toBe('Bank: Invoice gpj.exe');
  });

  it('a sign-in mail gets a button that copies its code, first; with codes off in Settings, none', async () => {
    const { buildMailNotification } = await import('../mail-notifications');
    const { useSettingsStore } = await import('@/stores/settings-store');
    const signIn = one('a', { subject: 'Your verification code is 177945' });
    const notification = await buildMailNotification([signIn], labels);
    expect(notification.actions?.[0]).toEqual({ id: 'copy:177945', label: 'copy 177945' });
    expect(notification.actions?.map((a) => a.id)).toEqual(['copy:177945', 'archive', 'mark-read', 'delete']);

    useSettingsStore.setState({ showVerificationCodes: false });
    try {
      expect((await buildMailNotification([signIn], labels)).actions?.map((a) => a.id)).toEqual(['archive', 'mark-read', 'delete']);
    } finally {
      useSettingsStore.setState({ showVerificationCodes: true });
    }
  });

  it('no copy button on mail without a code, or while locked', async () => {
    const { buildMailNotification } = await import('../mail-notifications');
    const { setAppLockCheck } = await import('../app-lock-state');
    expect((await buildMailNotification([one('a', { subject: 'Invoice 177945' })], labels)).actions?.map((a) => a.id)).toEqual(['archive', 'mark-read', 'delete']);
    setAppLockCheck(() => true);
    const locked = await buildMailNotification([one('a', { subject: 'Your verification code is 177945' })], labels);
    expect(JSON.stringify(locked)).not.toContain('177945');
  });

  it('no Archive button where the organisation has it off', async () => {
    const { buildMailNotification } = await import('../mail-notifications');
    const notification = await buildMailNotification([one()], { ...labels, archive: null });
    expect(notification.actions?.map((a) => a.id)).toEqual(['mark-read', 'delete']);
  });

  it('while the app is locked: no sender, no subject, no buttons', async () => {
    const { buildMailNotification } = await import('../mail-notifications');
    const { setAppLockCheck } = await import('../app-lock-state');
    setAppLockCheck(() => true);
    const notification = await buildMailNotification([one()], labels);
    const text = JSON.stringify(notification);
    expect(notification.title).toBe('new_mail');
    expect(text).not.toContain('Alice Sender');
    expect(text).not.toContain('Secret');
    expect(notification.actions).toBeUndefined();
    expect(notification.reply).toBeUndefined();
  });

  it('where the organisation keeps content off notifications: the same', async () => {
    const { buildMailNotification } = await import('../mail-notifications');
    pushWithoutContent = true;
    const notification = await buildMailNotification([one()], labels);
    expect(JSON.stringify(notification)).not.toContain('Secret');
    expect(JSON.stringify(notification)).not.toContain('Alice Sender');
  });

  it('before the policy is known: the same', async () => {
    const { buildMailNotification } = await import('../mail-notifications');
    const { usePolicyStore } = await import('@/stores/policy-store');
    usePolicyStore.setState({ loaded: false });
    const notification = await buildMailNotification([one()], labels);
    expect(JSON.stringify(notification)).not.toContain('Secret');
    expect(JSON.stringify(notification)).not.toContain('Alice Sender');
  });

  it('several at once are told about once, and that one has no message to act on', async () => {
    const { buildMailNotification } = await import('../mail-notifications');
    const notification = await buildMailNotification([one('a'), one('b'), one('c')], labels);
    expect(notification.title).toBe('count:3');
    expect(notification.actions).toBeUndefined();
    expect(JSON.parse(notification.context).emailId).toBeUndefined();
  });

  it('with two accounts of the same name, it names the account by its address', async () => {
    const { buildMailNotification } = await import('../mail-notifications');
    accounts.push({ id: 'bob@one', cookieSlot: 4, serverUrl: 'https://one.example', username: 'bob@example.org', label: 'work ', email: 'bob@example.org' });
    try {
      expect((await buildMailNotification([one()], labels)).title).toBe('Alice Sender (alice@example.org)');
      expect((await buildMailNotification([one('a'), one('b')], labels)).title).toBe('count:2 (alice@example.org)');
      // Names that differ stay names.
      accounts[1].label = 'Home';
      expect((await buildMailNotification([one()], labels)).title).toBe('Alice Sender (Work)');
    } finally {
      accounts.splice(1);
    }
  });

  it('several at once while locked say only how many', async () => {
    const { buildMailNotification } = await import('../mail-notifications');
    const { setAppLockCheck } = await import('../app-lock-state');
    setAppLockCheck(() => true);
    const notification = await buildMailNotification([one('a'), one('b')], labels);
    expect(notification.title).toBe('count:2');
    expect(notification.body).toBe('');
  });
});

describe('from arrival to toast and sound', () => {
  /** The login's fingerprint comes from crypto.subtle, which no fake timer moves. */
  const settle = async () => {
    const end = performance.now() + 80;
    while (performance.now() < end) await new Promise((resolve) => setImmediate(resolve));
  };

  async function arrive(over: { result?: { shown: boolean; playSound: boolean } } = {}) {
    const { startMailNotifications, MAIL_BATCH_MS } = await import('../mail-notifications');
    const { emitPushStateChange } = await import('@/lib/push-events');
    const notify = vi.fn(async (_n: DesktopOsNotification) => over.result ?? { shown: true, playSound: true });
    setBridge({ version: 1, platform: 'win32', os: { notify } as never });
    client = fakeClient({ a: email('a') }, [{ created: ['a'], newState: 's2' }]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const mail = startMailNotifications(labels);
    mail.seed(client);
    await vi.advanceTimersByTimeAsync(10);
    emitPushStateChange({ changed: { acc: { Email: 's2' } } } as never, client, 'active');
    await vi.advanceTimersByTimeAsync(MAIL_BATCH_MS + 10);
    await settle();
    mail.stop();
    return notify;
  }

  it('asks main, and plays the picked sound when main says so', async () => {
    const notify = await arrive();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0].sound).toBe(true);
    expect(notify.mock.calls[0][0].attention).toBe(true);
    expect(playNotificationSound).toHaveBeenCalledWith('involved');
  });

  it('no sound when main says it is quiet', async () => {
    const notify = await arrive({ result: { shown: true, playSound: false } });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(playNotificationSound).not.toHaveBeenCalled();
  });

  it('nothing at all with mail notifications off or the app\'s Do not disturb on', async () => {
    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ emailNotificationsEnabled: false });
    expect(await arrive()).not.toHaveBeenCalled();
    useSettingsStore.setState({ emailNotificationsEnabled: true, doNotDisturb: true });
    expect(await arrive()).not.toHaveBeenCalled();
    expect(playNotificationSound).not.toHaveBeenCalled();
  });

  it("the store's created event reaches a running watch, and nothing else", async () => {
    const { startMailNotifications, MAIL_BATCH_MS } = await import('../mail-notifications');
    const { reportStoreCreatedMail: noteStoreCreated } = await import('../system-events');
    const notify = vi.fn(async () => ({ shown: true, playSound: false }));
    setBridge({ version: 1, platform: 'win32', os: { notify } as never });
    client = fakeClient({ a: email('a') });
    noteStoreCreated(client, 'acc', ['a']);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const mail = startMailNotifications(labels);
    noteStoreCreated(client, 'acc', ['a']);
    await vi.advanceTimersByTimeAsync(MAIL_BATCH_MS + 10);
    await settle();
    expect(notify).toHaveBeenCalledTimes(1);
    mail.stop();
    noteStoreCreated(client, 'acc', ['b']);
    await vi.advanceTimersByTimeAsync(MAIL_BATCH_MS + 10);
    await settle();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('mail for two accounts in one go: a notification for each, and the sound once', async () => {
    const { startMailNotifications, MAIL_BATCH_MS } = await import('../mail-notifications');
    const { reportStoreCreatedMail: noteStoreCreated } = await import('../system-events');
    const notify = vi.fn(async (_n: DesktopOsNotification) => ({ shown: true, playSound: true }));
    setBridge({ version: 1, platform: 'win32', os: { notify } as never });
    client = fakeClient({ a: email('a') });
    const second = { ...fakeClient({ b: email('b', { subject: 'For the other one' }) }), getAccountId: () => 'acc2' } as unknown as IJMAPClient;
    accounts.push({ id: 'bob@two', cookieSlot: 4, serverUrl: 'https://two.example', username: 'bob@example.org', label: 'Home', email: 'bob@example.org' });
    others.set('bob@two', second);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const mail = startMailNotifications(labels);
    noteStoreCreated(client, 'acc', ['a']);
    noteStoreCreated(second, 'acc2', ['b']);
    await vi.advanceTimersByTimeAsync(MAIL_BATCH_MS + 10);
    await settle();
    mail.stop();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls.map(([n]) => n.body).sort()).toEqual(['For the other one', 'Secret a']);
    expect(notify.mock.calls.map(([n]) => n.group).sort()).toEqual(['mail:alice@one|acc', 'mail:bob@two|acc2']);
    expect(notify.mock.calls.map(([n]) => n.title).sort()).toEqual(['Alice Sender (Home)', 'Alice Sender (Work)']);
    expect(playNotificationSound).toHaveBeenCalledTimes(1);
    accounts.splice(1);
    others.clear();
  });

  it('notifies for both logins when two servers share the same JMAP account id and message id', async () => {
    const { startMailNotifications, MAIL_BATCH_MS } = await import('../mail-notifications');
    const { reportStoreCreatedMail: noteStoreCreated } = await import('../system-events');
    const notify = vi.fn(async (_n: DesktopOsNotification) => ({ shown: true, playSound: true }));
    setBridge({ version: 1, platform: 'win32', os: { notify } as never });
    client = fakeClient({ m1: email('m1', { subject: 'From server one' }) });
    const second = fakeClient({ m1: email('m1', { subject: 'From server two' }) });
    accounts.push({ id: 'alice@two', cookieSlot: 4, serverUrl: 'https://two.example', username: 'alice@example.org', label: 'Work', email: 'alice@example.org' });
    others.set('alice@two', second);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const mail = startMailNotifications(labels);
    noteStoreCreated(client, 'acc', ['m1']);
    noteStoreCreated(second, 'acc', ['m1']);
    await vi.advanceTimersByTimeAsync(MAIL_BATCH_MS + 10);
    await settle();
    mail.stop();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls.map(([n]) => n.id).sort()).toEqual(['mail:alice@one|acc/m1', 'mail:alice@two|acc/m1']);
    expect(notify.mock.calls.map(([n]) => n.group).sort()).toEqual(['mail:alice@one|acc', 'mail:alice@two|acc']);
    expect(notify.mock.calls.map(([n]) => n.title).sort()).toEqual(['Alice Sender (alice@one)', 'Alice Sender (alice@two)']);
    expect(notify.mock.calls.map(([n]) => JSON.parse(n.context).slot).sort()).toEqual([3, 4]);
    accounts.splice(1);
    others.clear();
  });

  it('tells main the sound is off when the user has it off', async () => {
    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ emailNotificationSound: false });
    const notify = await arrive({ result: { shown: true, playSound: false } });
    expect(notify.mock.calls[0][0].sound).toBe(false);
  });
});
