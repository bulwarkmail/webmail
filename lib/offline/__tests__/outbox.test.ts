import { JMAP_ACCOUNT } from '@/lib/store/__tests__/helpers/fake-jmap';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestNotSentError } from '@/lib/jmap/core/errors';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { purgeSignedOutData } from '@/lib/sign-out-cleanup';
import { setStoreBackend } from '@/lib/store/client/api';
import { DraftServer, clientsOn } from '@/lib/__tests__/helpers/draft-server';
import { FakeJmapMail } from '@/lib/store/__tests__/helpers/fake-jmap-mail';
import { InProcessStore } from '@/lib/store/__tests__/helpers/in-process-store';
import { startOfflineMode, wipeEverything } from '../offline-mode';
import { setLockedHere } from '@/lib/app-lock/state';
import { flushQueue } from '../flush';
import { holdFile, readQueue } from '../queue';
import { forgetLegacyMove } from '../migrate-legacy';
import { useOfflineStore, writeEnabled, OFFLINE_ACCOUNTS_KEY } from '../state';
import { setOnline } from './helpers/browser-online';
import { signedInClient } from './helpers/signed-in-client';
import type { JMAPClient } from '@/lib/jmap/client';

// Whose the store is, isn't asked here (store-owner.test.ts).
vi.mock('@/lib/offline/state', async (original) => ({ ...(await original<object>()), storeIsOf: () => true }));

let server: FakeJmapMail;
let store: InProcessStore;

const fakeClient = (overrides: Record<string, unknown> = {}) => signedInClient(server, {
  getMailboxes: vi.fn(async () => [{ id: 'sent', role: 'sent' }, { id: 'drafts', role: 'drafts' }]),
  sendRawEmail: vi.fn(async () => ({ scheduled: false })),
  submitRawEmail: vi.fn(async () => ({ scheduled: false })),
  ...overrides,
});

let stop: () => void = () => {};

beforeEach(async () => {
  server = new FakeJmapMail({ mailboxes: [{ id: 'inbox', role: 'inbox' }, { id: 'drafts', role: 'drafts' }, { id: 'sent', role: 'sent' }] });
  server.addEmail({ id: 'm1', keywords: {}, subject: 'One' });
  store = new InProcessStore(server);
  setStoreBackend(store);
  forgetLegacyMove();
  localStorage.clear();
  useOfflineStore.setState({ enabled: [], outbox: [], pendingChanges: 0, conflicts: [], browserOffline: false, downServers: [], startedOffline: false });
  usePolicyStore.setState({ loaded: true, subject: { email: 'alice@example.org', groups: [] }, policy: { ...usePolicyStore.getState().policy, organisation: DEFAULT_ORGANISATION_POLICY } });
  useAccountStore.setState({ accounts: [{ id: 'acc', label: 'alice', serverUrl: 'https://mail.example.org', username: 'alice@example.org' } as never] });
});

afterEach(async () => {
  stop();
  stop = () => {};
  setOnline(true);
  await wipeEverything();
  setStoreBackend(null);
});

const sendArgs = (client: unknown, options: Record<string, unknown>, draftId = 'draft-1', delayedUntil?: string) => useEmailStore.getState().sendEmail(
  client as never, ['bob@example.org'], 'Quarterly numbers', 'Hi Bob', undefined, undefined, 'id-1', 'alice@example.org',
  draftId, 'Alice', '<p>Hi Bob</p>', [{ blobId: 'blob-1', name: 'a.txt', type: 'text/plain', size: 3 }], undefined, undefined, delayedUntil, undefined, options as never,
);

const patchOffline = (update: Record<string, unknown>) => store.answer('acc', [['Email/set', { update }, '0']]);

describe('the outbox', () => {
  it('keeps a composer send while offline, with its label and a fixed Message-ID, and sends nothing', async () => {
    const client = fakeClient();
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc' });
    writeEnabled(['acc']);
    stop = startOfflineMode();
    setOnline(false);

    const result = await sendArgs(client, { outbox: true, labelHeaders: { 'header:SIO-Label:asRaw': ' marking="CONFIDENTIAL"' } });
    expect(result.queued).toBe(true);
    expect(client.sendEmail).not.toHaveBeenCalled();
    const { outbox } = await readQueue('acc');
    expect(outbox).toHaveLength(1);
    expect(outbox[0].summary).toEqual({ subject: 'Quarterly numbers', to: ['bob@example.org'] });
    expect(outbox[0].item).toMatchObject({ kind: 'email' });
    expect(outbox[0].messageId).toMatch(/@example\.org$/);
    const options = (outbox[0].item as { args: unknown[] }).args[15] as Record<string, unknown>;
    expect(options.labelHeaders).toEqual({ 'header:SIO-Label:asRaw': ' marking="CONFIDENTIAL"' });
    expect(options).not.toHaveProperty('outbox');
  });

  it('takes the domain of a Message-ID from a sender written with a name', async () => {
    const client = fakeClient();
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc' });
    writeEnabled(['acc']);
    stop = startOfflineMode();
    setOnline(false);
    await useEmailStore.getState().sendEmail(client as never, ['b@example.org'], 'S', 'x', undefined, undefined, 'i', 'Alice <alice@example.net>', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, { outbox: true } as never);
    expect((await readQueue('acc')).outbox[0].messageId).toMatch(/@example\.net$/);
  });

  it('sends with the Message-ID fixed at queueing, and the same one after a retry', async () => {
    const client = fakeClient({
      sendEmail: vi.fn()
        .mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'SendNotStartedError' }))
        .mockResolvedValue({ scheduled: false }),
    });
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc' });
    writeEnabled(['acc']);
    stop = startOfflineMode();
    setOnline(false);
    await sendArgs(client, { outbox: true });
    const fixed = (await readQueue('acc')).outbox[0].messageId;
    setOnline(true);
    await flushQueue('acc', client as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true });
    await flushQueue('acc', client as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true });
    const calls = (client.sendEmail as ReturnType<typeof vi.fn>).mock.calls as unknown[][];
    expect(calls).toHaveLength(2);
    expect((calls[0][15] as { messageId: string }).messageId).toBe(fixed);
    expect((calls[1][15] as { messageId: string }).messageId).toBe(fixed);
    expect((await readQueue('acc')).outbox).toEqual([]);
  });

  it('leaves sends from elsewhere (plugin forward, phishing report) to the network', async () => {
    const client = fakeClient({ sendEmail: vi.fn(async () => { throw new TypeError('Failed to fetch'); }) });
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc' });
    writeEnabled(['acc']);
    stop = startOfflineMode();
    setOnline(false);
    await expect(sendArgs(client, {})).rejects.toThrow('Failed to fetch');
    expect((await readQueue('acc')).outbox).toHaveLength(0);
  });

  it('sends normally while online, and without offline mode', async () => {
    const client = fakeClient();
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc' });
    stop = startOfflineMode();
    setOnline(false);
    // Offline mode is off for this account: nothing is kept.
    await sendArgs(client, { outbox: true });
    expect(client.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('sends what waited in order once the server answers: changes first, then mail', async () => {
    const order: string[] = [];
    const client = fakeClient({
      requestNetworkOnly: vi.fn(async (calls: Array<[string]>) => {
        if (calls[0][0] === 'Email/set') order.push('patch');
        return server.request(calls as never);
      }),
      sendEmail: vi.fn(async () => { order.push('send'); return { scheduled: false }; }),
    });
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc' });
    writeEnabled(['acc']);
    stop = startOfflineMode();
    await store.sync('acc');
    setOnline(false);
    await patchOffline({ m1: { 'keywords/$seen': true } });
    const held = await holdFile('acc', new File(['hello'], 'note.txt', { type: 'text/plain' }), 'note.txt');
    await useEmailStore.getState().sendEmail(client as never, ['bob@example.org'], 'With file', 'x', undefined, undefined, 'id-1', 'alice@example.org', undefined, 'Alice', undefined,
      [{ blobId: held.blobId, name: 'note.txt', type: 'text/plain', size: 5 }], undefined, undefined, new Date(Date.now() + 5000).toISOString(), undefined, { outbox: true } as never);

    setOnline(true);
    const notify = vi.fn();
    await flushQueue('acc', client as unknown as JMAPClient, { notify, allowed: () => true });
    expect(order).toEqual(['patch', 'send']);
    expect(server.emails.get('m1')?.keywords).toEqual({ $seen: true });
    const args = (client.sendEmail as ReturnType<typeof vi.fn>).mock.calls[0] as unknown[];
    expect(args[1]).toBe('With file');
    // The file attached offline was uploaded first; the passed undo hold was dropped.
    expect(args[10]).toEqual([{ blobId: 'server-note.txt', name: 'note.txt', type: 'text/plain', size: 5 }]);
    expect(args[13]).toBeUndefined();
    expect(notify).toHaveBeenCalledWith({ kind: 'sent', subject: 'With file' });
    const left = await readQueue('acc');
    expect(left.outbox).toHaveLength(0);
    expect(left.patches).toBe(0);
  });

  it('a change made after a send goes after it', async () => {
    const order: string[] = [];
    const client = fakeClient({
      requestNetworkOnly: vi.fn(async (calls: Array<[string]>) => {
        if (calls[0][0] === 'Email/set') order.push('patch');
        return server.request(calls as never);
      }),
      sendEmail: vi.fn(async () => { order.push('send'); return { scheduled: false }; }),
    });
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc' });
    writeEnabled(['acc']);
    stop = startOfflineMode();
    await store.sync('acc');
    setOnline(false);
    await sendArgs(client, { outbox: true });
    await patchOffline({ m1: { 'keywords/$answered': true } });
    setOnline(true);
    await flushQueue('acc', client as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true });
    expect(order).toEqual(['send', 'patch']);
  });

  // A reply kept offline flagged its original as answered at once, and the
  // flag went to the server even when the reply was refused (#2130).
  it('flags the message a reply answers only once the outbox delivered the reply', async () => {
    const answer = { emailId: 'm1', keyword: '$answered', login: 'acc' };
    const refusing = fakeClient({ sendEmail: vi.fn(async () => { throw new Error('Recipient address rejected'); }) });
    useAuthStore.setState({ client: refusing as never, activeAccountId: 'acc' });
    writeEnabled(['acc']);
    stop = startOfflineMode();
    setOnline(false);
    await sendArgs(refusing, { outbox: true, answers: answer });
    setOnline(true);
    const onAnswered = vi.fn();
    await flushQueue('acc', refusing as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true, onAnswered });
    expect(onAnswered).not.toHaveBeenCalled();

    const client = fakeClient();
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc' });
    setOnline(false);
    await sendArgs(client, { outbox: true, answers: answer });
    setOnline(true);
    await flushQueue('acc', client as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true, onAnswered });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(answer);
  });

  it('keeps a send the server refused, marked failed, and one cut off on the way, marked uncertain', async () => {
    const client = fakeClient({ sendEmail: vi.fn(async () => { throw new Error('Recipient address rejected'); }) });
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc' });
    writeEnabled(['acc']);
    stop = startOfflineMode();
    setOnline(false);
    await sendArgs(client, { outbox: true });
    setOnline(true);
    await flushQueue('acc', client as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true });
    let { outbox } = await readQueue('acc');
    expect(outbox[0].status).toBe('failed');
    expect(outbox[0].error).toEqual({ text: 'Recipient address rejected' });

    store.stop();
    writeEnabled(['acc']);
    // The lookup that follows can't reach the server either, so it stays uncertain.
    const cut = fakeClient({
      sendEmail: vi.fn(async () => { throw new TypeError('Failed to fetch'); }),
      requestNetworkOnly: vi.fn(async () => { throw new TypeError('Failed to fetch'); }),
    });
    useAuthStore.setState({ client: cut as never, activeAccountId: 'acc' });
    setOnline(false);
    await sendArgs(cut, { outbox: true });
    setOnline(true);
    await flushQueue('acc', cut as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true });
    ({ outbox } = await readQueue('acc'));
    expect(outbox[0].status).toBe('uncertain');
    // Not tried again on its own.
    await flushQueue('acc', cut as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true });
    expect(cut.sendEmail).toHaveBeenCalledTimes(1);

    // With the server still there, nothing else would start the lookup.
    const entry = (await readQueue('acc')).outbox[0];
    await store.area('acc', 'outbox.update', { id: entry.id, status: 'waiting' });
    const retryLater = vi.fn();
    await flushQueue('acc', cut as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true, retryLater });
    expect(retryLater).toHaveBeenCalledTimes(1);
  });

  it('keeps a send that never got a connection to the server as waiting, not uncertain', async () => {
    const client = fakeClient({ sendEmail: vi.fn(async () => { throw new RequestNotSentError(30_000); }) });
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc' });
    writeEnabled(['acc']);
    stop = startOfflineMode();
    setOnline(false);
    await sendArgs(client, { outbox: true });
    setOnline(true);
    const retryLater = vi.fn();
    const notify = vi.fn();
    await flushQueue('acc', client as unknown as JMAPClient, { notify, allowed: () => true, retryLater });
    const { outbox } = await readQueue('acc');
    expect(outbox[0].status).toBe('waiting');
    expect(retryLater).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'send-failed' }));
  });

  it('sends nothing once the organisation forbids offline mode', async () => {
    const client = fakeClient();
    await store.sync('acc');
    await patchOffline({ m1: { 'keywords/$seen': true } });
    await flushQueue('acc', client as unknown as JMAPClient, { notify: vi.fn(), allowed: () => false });
    expect(client.requestNetworkOnly).not.toHaveBeenCalled();
    expect(server.emails.get('m1')?.keywords).toEqual({});
  });
});

describe('the app locking during a flush', () => {
  it('stops before the next message, and the rest goes after the unlock', async () => {
    const sent: unknown[] = [];
    const client = fakeClient({
      sendEmail: vi.fn(async (...args: unknown[]) => {
        sent.push(args);
        // The timer fires while the first send is under way.
        if (sent.length === 1) setLockedHere(true);
        return { scheduled: false, emailId: `sent-${sent.length}`, emailSubmissionId: `sub-${sent.length}` };
      }),
    });
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc' });
    writeEnabled(['acc']);
    stop = startOfflineMode();
    setOnline(false);
    await sendArgs(client, { outbox: true });
    await sendArgs(client, { outbox: true });
    // Only the flush below: nothing starts one of its own when the network comes back.
    stop();
    stop = () => {};
    setOnline(true);
    expect((await readQueue('acc')).outbox).toHaveLength(2);
    (client.sendEmail as ReturnType<typeof vi.fn>).mockClear();
    try {
      await flushQueue('acc', client as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true });
    } finally {
      setLockedHere(false);
    }
    expect(sent).toHaveLength(1);
    const waiting = (await readQueue('acc')).outbox;
    expect(waiting).toHaveLength(1);
    expect(waiting[0].status).toBe('waiting');

    await flushQueue('acc', client as unknown as JMAPClient, { notify: vi.fn(), allowed: () => true });
    expect(sent).toHaveLength(2);
    expect((await readQueue('acc')).outbox).toHaveLength(0);
  });
});

describe('a send whose response got lost', () => {
  /** The draft the send replaces, as it was when it was opened. */
  const OLD = { draftAccountId: JMAP_ACCOUNT, draftBlobId: 'as-opened' };
  async function uncertainSend(client: ReturnType<typeof fakeClient>, replaces: { draftAccountId?: string; draftBlobId?: string } = {}, draftId?: string, delayedUntil?: string) {
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc' });
    writeEnabled(['acc']);
    stop = startOfflineMode();
    setOnline(false);
    await sendArgs(client, { outbox: true, ...replaces }, draftId, delayedUntil);
    setOnline(true);
    const entry = (await readQueue('acc')).outbox[0];
    await store.area('acc', 'outbox.claim', { id: entry.id });
    await store.area('acc', 'outbox.update', { id: entry.id, status: 'uncertain' });
    // The wait before a lookup has passed.
    store.dbs.get('acc')!.run('UPDATE outbox SET last_attempt_at = ?', [Date.now() - 31_000]);
    return entry;
  }

  const flush = (client: ReturnType<typeof fakeClient>, notify = vi.fn()) => flushQueue('acc', client as unknown as JMAPClient, { notify, allowed: () => true });

  const copy = (messageId: string | undefined, over: Record<string, unknown>) => server.addEmail({
    id: 'copy', messageId: [messageId as string], receivedAt: new Date().toISOString(), ...over,
  });

  it('never arrived: sends it again, with the same Message-ID', async () => {
    const client = fakeClient();
    const entry = await uncertainSend(client);
    const notify = vi.fn();
    await flush(client, notify);
    expect(client.sendEmail).toHaveBeenCalledTimes(1);
    const args = (client.sendEmail as ReturnType<typeof vi.fn>).mock.calls[0] as unknown[];
    expect((args[15] as { messageId?: string; existingCopyId?: string })).toMatchObject({ messageId: entry.messageId });
    expect(args[15]).not.toHaveProperty('existingCopyId');
    expect(notify).toHaveBeenCalledWith({ kind: 'sent', subject: 'Quarterly numbers' });
  });

  it('draft arrived, submission didn\'t: submits that copy and uploads nothing again', async () => {
    const client = fakeClient();
    const entry = await uncertainSend(client);
    copy(entry.messageId, { mailboxIds: { drafts: true }, keywords: { $draft: true } });
    await flush(client);
    expect(client.sendEmail).toHaveBeenCalledTimes(1);
    const args = (client.sendEmail as ReturnType<typeof vi.fn>).mock.calls[0] as unknown[];
    expect(args[15]).toMatchObject({ messageId: entry.messageId, existingCopyId: 'copy' });
    expect(client.uploadBlob).not.toHaveBeenCalled();
  });

  it('held for the Undo delay, and there is no submission: submits that copy', async () => {
    const client = fakeClient();
    const entry = await uncertainSend(client, {}, undefined, new Date(Date.now() + 5_000).toISOString());
    copy(entry.messageId, { mailboxIds: { drafts: true }, keywords: { $draft: true } });
    await flush(client);
    expect(client.sendEmail).toHaveBeenCalledTimes(1);
    expect((await readQueue('acc')).outbox).toEqual([]);
  });

  it.each([[5_000, 'waiting'], [86_400_000, 'uncertain']])('a finished message held for %d ms is %s after the lookup', async (hold, status) => {
    const client = fakeClient({ sendRawEmail: vi.fn(async () => { throw new TypeError('Failed to fetch'); }) });
    await uncertainSend(client, {}, undefined, undefined);
    const item = { kind: 'raw', blobId: 'bulwark-local-x', identityId: 'id-1', delayedUntil: new Date(Date.now() + hold).toISOString() };
    store.dbs.get('acc')!.run("UPDATE outbox SET kind = 'raw', payload = json_set(payload, '$.item', json(?))", [JSON.stringify(item)]);
    copy((await readQueue('acc')).outbox[0].messageId, { mailboxIds: { drafts: true }, keywords: { $draft: true } });
    const seen: string[] = [];
    const area = store.area.bind(store);
    vi.spyOn(store, 'area').mockImplementation(((id: string, name: string, params?: { status?: string }) => {
      if (name === 'outbox.update' && params?.status) seen.push(params.status);
      return area(id, name, params);
    }) as never);
    await flush(client);
    expect(seen[0] ?? 'uncertain').toBe(status);
  });

  it('scheduled, and its submission is gone: doesn\'t go by itself, someone may have canceled it', async () => {
    const client = fakeClient();
    const entry = await uncertainSend(client, {}, undefined, new Date(Date.now() + 86_400_000).toISOString());
    copy(entry.messageId, { mailboxIds: { drafts: true }, keywords: { $draft: true } });
    await flush(client);
    expect(client.sendEmail).not.toHaveBeenCalled();
    expect((await readQueue('acc')).outbox[0].status).toBe('uncertain');
  });

  it('both arrived: done, nothing sent, and the old draft goes', async () => {
    const client = fakeClient();
    const entry = await uncertainSend(client, OLD);
    copy(entry.messageId, { mailboxIds: { sent: true }, keywords: {} });
    server.addEmail({ id: 'draft-1', blobId: OLD.draftBlobId, mailboxIds: { drafts: true }, keywords: { $draft: true } });
    const notify = vi.fn();
    await flush(client, notify);
    expect(client.sendEmail).not.toHaveBeenCalled();
    expect((await readQueue('acc')).outbox).toEqual([]);
    expect(server.emails.has('draft-1')).toBe(false);
    expect(notify).toHaveBeenCalledWith({ kind: 'sent', subject: 'Quarterly numbers' });
  });

  it.each([
    ['is another draft', OLD, { blobId: 'another', keywords: { $draft: true } }],
    ['is no draft', OLD, { blobId: OLD.draftBlobId, keywords: {} }],
    ['was queued before its version was kept', {}, { blobId: OLD.draftBlobId, keywords: { $draft: true } }],
    ['names no account', { draftBlobId: OLD.draftBlobId }, { blobId: OLD.draftBlobId, keywords: { $draft: true } }],
  ])('both arrived: nothing goes when the old draft %s', async (_what, replaces, message) => {
    const client = fakeClient();
    const entry = await uncertainSend(client, replaces);
    copy(entry.messageId, { mailboxIds: { sent: true }, keywords: {} });
    server.addEmail({ id: 'draft-1', mailboxIds: { drafts: true }, ...message });
    await flush(client);
    expect((await readQueue('acc')).outbox).toEqual([]);
    expect(server.emails.has('draft-1')).toBe(true);
  });

  /** A draft of this account that is only on this device, under the id the queued send has. */
  async function madeHere() {
    setOnline(false);
    await store.answer('acc', [['Email/set', { create: { d: { subject: 'Made here', mailboxIds: { drafts: true }, keywords: { $draft: true }, from: [{ email: 'alice@example.org' }], bodyValues: { 1: { value: 'x' } }, textBody: [{ partId: '1' }] } } }, '0']]);
    setOnline(true);
    expect(store.dbs.get('acc')!.run("UPDATE draft_pending SET local_id = 'local-1'").changes).toBe(1);
  }

  it.each([
    ['goes with its account', { draftAccountId: JMAP_ACCOUNT }, 1],
    ['stays without one', {}, 0],
  ])('both arrived: a draft made on this device %s', async (_what, replaces, discards) => {
    const client = fakeClient();
    const entry = await uncertainSend(client, replaces, 'local-1');
    copy(entry.messageId, { mailboxIds: { sent: true }, keywords: {} });
    await madeHere();
    const area = vi.spyOn(store, 'area');
    await flush(client);
    expect((await readQueue('acc')).outbox).toEqual([]);
    expect(area.mock.calls.filter(([, call]) => call === 'drafts.discard')).toHaveLength(discards);
  });

  describe('both arrived: a draft made here that reached the server', () => {
    // Read and removed by a real client, which puts in the id it has there.
    it.each([
      ['goes', JMAP_ACCOUNT, { draft: true }, false],
      ['stays once it is no draft any more', JMAP_ACCOUNT, { mailboxIds: { sent: true } }, true],
      ['goes only while it is a draft', 'group', {}, true],
    ])('%s', async (_what, madeIn, message, stays) => {
      const mail = new DraftServer('mail');
      const { real } = clientsOn({ real: { server: mail, account: JMAP_ACCOUNT } });
      const connected = useAuthStore.getState().getAllConnectedClients;
      try {
        useAuthStore.setState({ getAllConnectedClients: () => new Map([['acc', real]]) as never });
        const removeDraftVersion = vi.fn((...version: [string, string | undefined, string | undefined]) => real.removeDraftVersion(...version));
        const client = fakeClient({ removeDraftVersion });
        const entry = await uncertainSend(client, { draftAccountId: JMAP_ACCOUNT, draftBlobId: 'local-1' }, 'local-1');
        copy(entry.messageId, { mailboxIds: { sent: true }, keywords: {} });
        mail.put(JMAP_ACCOUNT, 'srv1', 'on the server', message);
        server.addEmail({ id: 'srv1', mailboxIds: { inbox: true }, keywords: {} });
        store.dbs.get('acc')!.run('INSERT INTO draft_id_map (local_id, jmap, server_id, at) VALUES (?, ?, ?, ?)', ['local-1', madeIn, 'srv1', Date.now()]);
        await flush(client);
        await flush(client);
        expect((await readQueue('acc')).outbox).toEqual([]);
        expect(removeDraftVersion).toHaveBeenCalledOnce();
        expect(mail.mail(JMAP_ACCOUNT).has('srv1')).toBe(stays);
        // Nothing went the other way, through the changes waiting on this device.
        expect(server.emails.has('srv1')).toBe(true);
      } finally {
        useAuthStore.setState({ getAllConnectedClients: connected });
        vi.unstubAllGlobals();
      }
    });

    it('stays when it cannot be read', async () => {
      const mail = new DraftServer('mail');
      const { real } = clientsOn({ real: { server: mail, account: JMAP_ACCOUNT } });
      mail.readsFail = true;
      mail.put(JMAP_ACCOUNT, 'srv1', 'on the server', { draft: true });
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const client = fakeClient({ removeDraftVersion: () => real.removeDraftVersion('srv1', JMAP_ACCOUNT, 'mail-blob-1') });
        const entry = await uncertainSend(client, OLD, 'local-1');
        copy(entry.messageId, { mailboxIds: { sent: true }, keywords: {} });
        await flush(client);
        expect((await readQueue('acc')).outbox).toEqual([]);
        expect(mail.mail(JMAP_ACCOUNT).has('srv1')).toBe(true);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  it('scheduled: done, the submission stays', async () => {
    const client = fakeClient();
    const entry = await uncertainSend(client);
    copy(entry.messageId, { mailboxIds: { drafts: true }, keywords: { $draft: true } });
    server.addSubmission('copy', 'pending');
    await flush(client);
    expect(client.sendEmail).not.toHaveBeenCalled();
    expect((await readQueue('acc')).outbox).toEqual([]);
  });

  it('canceled: done without a "sent" notice, and it doesn\'t go', async () => {
    const client = fakeClient();
    const entry = await uncertainSend(client);
    copy(entry.messageId, { mailboxIds: { drafts: true }, keywords: { $draft: true } });
    server.addSubmission('copy', 'canceled');
    const notify = vi.fn();
    await flush(client, notify);
    expect(client.sendEmail).not.toHaveBeenCalled();
    expect((await readQueue('acc')).outbox).toEqual([]);
    expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'sent' }));
  });

  it('canceled: the draft it was to replace stays on the server', async () => {
    const client = fakeClient();
    const entry = await uncertainSend(client, OLD);
    copy(entry.messageId, { mailboxIds: { drafts: true }, keywords: { $draft: true } });
    server.addSubmission('copy', 'canceled');
    server.addEmail({ id: 'draft-1', blobId: OLD.draftBlobId, mailboxIds: { drafts: true }, keywords: { $draft: true } });
    await flush(client);
    expect((await readQueue('acc')).outbox).toEqual([]);
    expect(server.emails.has('draft-1')).toBe(true);
  });

  it.each([
    ['still on this device goes', false],
    ['that reached the server stays there', true],
  ])('canceled: a draft made here %s', async (_what, arrived) => {
    const client = fakeClient();
    const entry = await uncertainSend(client, OLD, 'local-1');
    copy(entry.messageId, { mailboxIds: { drafts: true }, keywords: { $draft: true } });
    server.addSubmission('copy', 'canceled');
    const db = store.dbs.get('acc')!;
    if (arrived) {
      server.addEmail({ id: 'draft-1', blobId: OLD.draftBlobId, mailboxIds: { drafts: true }, keywords: { $draft: true } });
      db.run('INSERT INTO draft_id_map (local_id, jmap, server_id, at) VALUES (?, ?, ?, ?)', ['local-1', JMAP_ACCOUNT, 'draft-1', Date.now()]);
    } else {
      await madeHere();
    }
    await flush(client);
    await flush(client);
    expect((await readQueue('acc')).outbox).toEqual([]);
    expect(db.all('SELECT local_id FROM draft_pending')).toEqual([]);
    expect([...server.emails.values()].map((email) => email.id).sort()).toEqual(arrived ? ['copy', 'draft-1', 'm1'] : ['copy', 'm1']);
  });

  it('a lookup that can\'t decide leaves it uncertain for the user, who can still send it', async () => {
    const client = fakeClient();
    const entry = await uncertainSend(client);
    // The store's own sync mustn't take the failure meant for the lookup.
    await store.sync('acc');
    server.failNext.set('Email/query', 'forbidden');
    await flush(client);
    expect(client.sendEmail).not.toHaveBeenCalled();
    expect((await readQueue('acc')).outbox[0].status).toBe('uncertain');

    const { retryOutboxEntry } = await import('../flush');
    await retryOutboxEntry('acc', entry.id);
    expect((await readQueue('acc')).outbox[0].status).toBe('waiting');
    await flush(client);
    expect(client.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('a send that fails on the server clears the copy, so a retry starts clean', async () => {
    const client = fakeClient({ sendEmail: vi.fn(async () => { throw new Error('Refused'); }) });
    const entry = await uncertainSend(client);
    copy(entry.messageId, { mailboxIds: { drafts: true }, keywords: { $draft: true } });
    await flush(client);
    const [after] = (await readQueue('acc')).outbox;
    expect(after.status).toBe('failed');
    expect(after.copyId).toBeUndefined();
  });
});

describe('what the other areas queued', () => {
  const flushWith = async (tally: unknown) => {
    const { flushAll } = await import('../offline-mode');
    const client = fakeClient();
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc' });
    usePolicyStore.setState({ fetchPolicy: vi.fn(async () => {}), source: 'server' } as never);
    const realArea = store.area.bind(store);
    const calls: string[] = [];
    store.area = (async (account: string, name: string, params?: unknown) => {
      if (name.endsWith('.flush')) {
        calls.push(name);
        return tally;
      }
      return realArea(account, name, params);
    }) as typeof store.area;
    const { subscribePushStateChanges } = await import('@/lib/push-events');
    const pushes: unknown[] = [];
    const unsubscribe = subscribePushStateChanges((change, _client, role) => pushes.push([change.changed, role]));
    useAccountStore.setState({ accounts: [{ id: 'acc', serverUrl: 'https://mail.example.org', username: 'alice@example.org' } as never] });
    useAuthStore.setState({ getClientForAccount: () => client } as never);
    writeEnabled(['acc']);
    await flushAll();
    unsubscribe();
    return { calls, pushes };
  };

  it('flushes them, also with nothing in the outbox, and has the page read again', async () => {
    const { calls, pushes } = await flushWith({ sent: 1, conflicts: 0, pending: 0 });
    expect(calls).toEqual(['calendar.flush', 'contacts.flush']);
    expect(pushes).toEqual([
      [{ acc1: { Calendar: 'flushed', CalendarEvent: 'flushed' } }, 'active'],
      [{ acc1: { AddressBook: 'flushed', ContactCard: 'flushed' } }, 'active'],
    ]);
  });

  it('tries again after some minutes what the server couldn\u2019t do yet, and only that', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const waits = () => timers.mock.calls.filter(([, ms]) => ms === 5 * 60_000);
    try {
      await flushWith({ sent: 1, conflicts: 0, pending: 0 });
      expect(waits()).toHaveLength(0);
      const { calls } = await flushWith({ sent: 0, conflicts: 0, pending: 1 });
      const [again] = waits().at(-1)!;
      calls.length = 0;
      (again as () => void)();
      await vi.waitFor(() => expect(calls).toEqual(['calendar.flush', 'contacts.flush']));
    } finally {
      timers.mockRestore();
    }
  });

  it('doesn\u2019t have the page read again when nothing went out', async () => {
    const { pushes } = await flushWith({ sent: 0, conflicts: 0, pending: 0 });
    expect(pushes).toEqual([]);
  });
});

describe('conflicts reach the page', () => {
  it('lists a refused change and tells the user', async () => {
    const client = fakeClient();
    useAuthStore.setState({ client: client as never, activeAccountId: 'acc' });
    writeEnabled(['acc']);
    stop = startOfflineMode();
    await store.sync('acc');
    await patchOffline({ m1: { 'keywords/$seen': true } });
    server.refuse.set('m1', { type: 'forbidden' });
    const notify = vi.fn();
    await flushQueue('acc', client as unknown as JMAPClient, { notify, allowed: () => true });
    expect(notify).toHaveBeenCalledWith({ kind: 'conflict', count: 1 });
    const { conflicts, patches } = await readQueue('acc');
    expect(patches).toBe(0);
    expect(conflicts).toEqual([expect.objectContaining({ account: 'acc', recordId: 'm1', summary: expect.objectContaining({ subject: 'One', reason: 'refused' }) })]);
  });
});

describe('wiping offline data', () => {
  it('wipes an account that signs out or is removed on purpose', async () => {
    useAccountStore.setState({ accounts: [{ id: 'acc' } as never, { id: 'other' } as never] });
    writeEnabled(['acc', 'other']);
    stop = startOfflineMode();
    await store.sync('acc');
    await store.sync('other');
    useAccountStore.getState().removeAccount('acc');
    await vi.waitFor(() => expect(useOfflineStore.getState().enabled).toEqual(['other']));
    await vi.waitFor(() => expect(store.removed).toEqual(['acc']));
    expect(store.has('acc')).toBe(false);
    expect(store.has('other')).toBe(true);
  });

  it('deletes the old database, the key database and the switch at a full sign-out', async () => {
    writeEnabled(['acc']);
    await new Promise<void>((resolve) => {
      const request = indexedDB.open('bulwark-offline');
      request.onsuccess = () => { request.result.close(); resolve(); };
    });
    await new Promise<void>((resolve) => {
      const request = indexedDB.open('bulwark-store');
      request.onsuccess = () => { request.result.close(); resolve(); };
    });
    const removeEntry = vi.fn(async () => {});
    const getDirectory = vi.fn(async () => ({ removeEntry }));
    Object.defineProperty(window.navigator, 'storage', { configurable: true, value: { getDirectory } });
    try {
      purgeSignedOutData();
      expect(localStorage.getItem(OFFLINE_ACCOUNTS_KEY)).toBeNull();
      await vi.waitFor(async () => {
        const dbs = (await indexedDB.databases()).map((d) => d.name);
        expect(dbs).not.toContain('bulwark-offline');
        expect(dbs).not.toContain('bulwark-store');
      });
      // With no worker running: straight from the page.
      await vi.waitFor(() => expect(removeEntry).toHaveBeenCalledWith('.bulwark-store', { recursive: true }));
      expect(store.stopped).toBeGreaterThan(0);
    } finally {
      delete (window.navigator as { storage?: unknown }).storage;
    }
  });
});

describe('after a sign-out', () => {
  it('starting offline mode on the sign-in page doesn\'t create the store again', async () => {
    const stopHere = startOfflineMode();
    await new Promise((r) => setTimeout(r, 50));
    const { refreshQueueState, refreshUsage } = await import('../offline-mode');
    await refreshQueueState();
    await refreshUsage();
    stopHere();
    expect(store.engines.size).toBe(0);
    expect((await indexedDB.databases()).map((d) => d.name)).not.toContain('bulwark-store');
  });
});
