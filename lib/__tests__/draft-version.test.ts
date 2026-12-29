import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSameMessage } from '@/lib/draft-source';
import { discardDraftVersion, draftVersionOf, removeDraftVersion, type DraftVersion } from '@/lib/draft-version';
import type { JMAPClient } from '@/lib/jmap/client';
import { setOfflineHooks, type OfflineHooks } from '@/lib/jmap/offline-hooks';
import { useAuthStore } from '@/stores/auth-store';
import { useToastStore } from '@/stores/toast-store';
import { DraftServer, clientsOn, type StoredMessage } from './helpers/draft-server';

/**
 * Every save of a draft makes a new message and removes the one before. Only
 * that one goes, and only once it was read. A leftover copy is the worst case.
 */

let server: DraftServer;
let client: JMAPClient;
const at = (message: Pick<StoredMessage, 'id' | 'blobId'>, accountId = 'own') => draftVersionOf(message, { localAccountId: 'me', accountId })!;
const save = async (subject: string, previousDraft?: DraftVersion, accountId = 'own') => {
  const id = await client.createDraft(['bob@example.org'], subject, 'text', undefined, undefined, 'identity-1', 'me@example.org',
    previousDraft?.id, undefined, undefined, undefined, undefined, undefined, { accountId, previousDraftAccountId: previousDraft?.accountId, previousDraft });
  return draftVersionOf({ id, blobId: client.draftBlobIdOf(id, accountId) }, { localAccountId: 'me', accountId });
};
const send = (subject: string, draftVersion?: DraftVersion) => client.sendEmail(
  ['bob@example.org'], subject, 'text', undefined, undefined, 'identity-1', 'me@example.org', draftVersion?.id, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  { draftAccountId: draftVersion?.accountId, draftVersion },
);
const discard = (version?: DraftVersion) => discardDraftVersion(version, (key) => key);
const said = () => useToastStore.getState().toasts.map((toast) => toast.title);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  server = new DraftServer('one');
  client = clientsOn({ me: { server, account: 'own' } }).me;
  useAuthStore.setState({ client: client as never, activeAccountId: 'me', getClientForAccount: ((id: string) => (id === 'me' ? client : undefined)) as never });
  useToastStore.setState({ toasts: [] });
});
afterEach(() => { setOfflineHooks(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('an opened draft that is saved again', () => {
  it('leaves one draft after ten saves, with one read, and none after sending', async () => {
    let version: DraftVersion | undefined = at(server.put('own', 'e1', 'version 0', { draft: true }));
    for (let n = 1; n <= 10; n++) {
      version = await save(`version ${n}`, version);
      expect(server.subjects('own', 'drafts')).toEqual([`version ${n}`]);
    }
    expect(server.reads()).toEqual(['Email/get own e1']);
    const result = await send('the mail', version);
    expect(result.filingError).toBeUndefined();
    expect(server.subjects('own', 'drafts')).toEqual([]);
    expect(server.subjects('own', 'sent')).toEqual(['the mail']);
    expect(server.reads()).toHaveLength(1);
  });

  it('is removed when it is sent or discarded without another save', async () => {
    await send('the mail', at(server.put('own', 'e1', 'sent as it is', { draft: true })));
    await discard(at(server.put('own', 'e9', 'thrown away', { draft: true })));
    expect(server.subjects('own', 'drafts')).toEqual([]);
    expect(said()).toEqual([]);
  });

  it('stays when it cannot be read first, and the new version is saved', async () => {
    const opened = at(server.put('own', 'e1', 'old', { draft: true }));
    server.readsFail = true;
    await save('new', opened);
    expect((await send('the mail', opened)).filingError).toBeUndefined();
    await discard(opened);
    expect(server.subjects('own', 'drafts')).toEqual(['old', 'new']);
    expect(said()).toEqual(['notifications.error_deleting']);
  });

  it('is nothing to talk about when it is gone already', async () => {
    const opened = at(server.put('own', 'e1', 'old', { draft: true }));
    server.mail('own').delete('e1');
    await discard(opened);
    expect(said()).toEqual([]);
  });
});

describe('a message that is not that draft', () => {
  const cases = [['a mail', false], ['another draft', true]] as const;
  const opened: DraftVersion = { localAccountId: 'me', id: 'x1', accountId: 'other', blobId: 'blob-of-the-opened-draft' };
  const kept = () => expect(server.mail('other').get('x1')?.subject).toBe('not that draft');

  it.each(cases)('stays when the draft is saved, sent or discarded: %s', async (_what, draft) => {
    server.put('other', 'x1', 'not that draft', { draft });
    await save('saved', opened);
    expect((await send('the mail', opened)).filingError).toBeUndefined();
    await discard(opened);
    expect(said()).toEqual(['notifications.error_deleting']);
    expect(await removeDraftVersion(opened)).toBe(false);
    kept();
    expect(server.calls.filter((call) => call.includes('Email/set other x1'))).toEqual([]);
  });

  it.each(cases)('stays when nothing says what the draft was: %s', async (_what, draft) => {
    server.put('other', 'x1', 'not that draft', { draft });
    const createDraft = (previousDraftAccountId?: string) => client.createDraft(['bob@example.org'], 'saved', 'text', undefined, undefined, undefined, 'me@example.org',
      'x1', undefined, undefined, undefined, undefined, undefined, { accountId: 'other', previousDraftAccountId });
    await createDraft('other');
    await createDraft();
    await client.sendEmail(['bob@example.org'], 'the mail', 'text', undefined, undefined, 'identity-1', 'me@example.org', 'x1', undefined, undefined, undefined, undefined, undefined, undefined, undefined, { draftAccountId: 'other' });
    await discard(undefined);
    kept();
    for (const place of [{ accountId: 'other' }, {}]) expect(draftVersionOf({ id: 'x1', blobId: 'b' }, place)).toBeUndefined();
    expect(draftVersionOf({ id: 'x1' }, { localAccountId: 'me', accountId: 'other' })).toBeUndefined();
  });

  it('stays when it was sent from somewhere else meanwhile', async () => {
    const version = at(server.put('own', 'e1', 'my draft', { draft: true }));
    Object.assign(server.mail('own').get('e1')!, { keywords: { $seen: true }, mailboxIds: { sent: true } });
    await save('saved', version);
    expect(server.subjects('own', 'sent')).toEqual(['my draft']);
  });

  it('stays when it is a draft saved here before', async () => {
    expect(await save('not that draft', undefined, 'other')).toMatchObject({ id: 'e1', accountId: 'other' });
    await save('saved', { ...opened, id: 'e1' });
    expect(server.subjects('other', 'drafts')).toEqual(['not that draft']);
  });

  it('stays in a login that is signed out, and Discard says so', async () => {
    await discard({ ...opened, localAccountId: 'gone' });
    expect(said()).toEqual(['email_composer.discard_signed_out']);
  });
});

describe('isSameMessage', () => {
  const row = { id: 'x1', blobId: 'b1', threadId: 't1', receivedAt: '2026-12-01T10:00:00Z', size: 10 };
  it.each([
    ['the same blob id', row, { ...row, threadId: 't2' }, true],
    ['another blob id', row, { ...row, blobId: 'b2' }, false],
    ['no blob id on one side, and all else agrees', { ...row, blobId: undefined }, row, true],
    ['no blob id on one side, and something else differs', { ...row, blobId: undefined, size: 11 }, row, false],
    ['nothing to compare', { id: 'x1' }, row, false],
    ['nothing to compare on the other side', row, { id: 'x1' }, false],
    ['a draft still on this device', { id: 'local-1', blobId: 'local-1' }, { id: 'local-1', blobId: 'local-1' }, true],
    ['a draft made here that answers under another id', { ...row, id: 'local-1', blobId: 'local-1', size: 9 }, row, false],
  ])('%s', (_what, shown, read, same) => {
    expect(isSameMessage(shown, read)).toBe(same);
  });
});

describe('without the server', () => {
  // The device knows what it kept, and answers for the server while that is away.
  const known = new Map<string, Partial<StoredMessage>>();
  let queued: string[];
  const device = (over: Partial<OfflineHooks> = {}) => setOfflineHooks({
    skipNetwork: () => true, serverGone: async () => true, record: () => {}, noteNetwork: () => {},
    answer: async (_client: unknown, calls: Array<[string, Record<string, unknown>, string]>) => ({ methodResponses: calls.map(([name, args, id]) => {
      if (name === 'Mailbox/get') return [name, { list: [{ id: 'drafts', name: 'Drafts', role: 'drafts' }] }, id];
      if (name === 'Email/get') return [name, { list: (args.ids as string[]).flatMap((x) => known.get(`${args.accountId}/${x}`) ?? []) }, id];
      if (args.create) return [name, { created: Object.fromEntries(Object.keys(args.create as object).map((key) => [key, { id: 'local-1' }])) }, id];
      queued.push(`${args.accountId}/${(args.destroy as string[]).join()}${args.replacedBy ? ` for ${args.replacedBy as string}` : ''}`);
      return [name, { destroyed: args.destroy }, id];
    }) }),
    ...over,
  } as never);
  beforeEach(() => { known.clear(); queued = []; });

  it('hands the old version of a draft the device knows over to the new one', async () => {
    const opened = server.put('own', 'e1', 'old', { draft: true });
    known.set('own/e1', opened);
    device();
    await save('new', at(opened));
    expect(queued).toEqual(['own/e1 for local-1']);
  });

  it.each([['has never seen', undefined], ['knows as another message', { blobId: 'other', keywords: { $draft: true } }], ['knows as sent', { keywords: {} }]])(
    'queues no removal of a message the device %s', async (_what, kept) => {
      // Saved through this client a moment ago: the server would take it, the device doesn't know it.
      const saved = (await save('old'))!;
      if (kept) known.set(`own/${saved.id}`, { blobId: saved.blobId, ...kept });
      device();
      await save('new', saved);
      await discard(saved);
      expect(queued).toEqual([]);
      expect(said()).toEqual(['notifications.error_deleting']);
    });

  it('goes by the device when the server goes away during the removal', async () => {
    const saved = (await save('old'))!;
    known.set(`own/${saved.id}`, server.mail('own').get(saved.id)!);
    device({ skipNetwork: () => false });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    expect(await removeDraftVersion(saved)).toBe(true);
    expect(queued).toEqual([`own/${saved.id}`]);
  });

  it('drops a draft that was only ever on this device', async () => {
    known.set('own/local-7', { id: 'local-7', blobId: 'local-7', keywords: { $draft: true } });
    device();
    expect(await removeDraftVersion(draftVersionOf({ id: 'local-7' }, { localAccountId: 'me' }))).toBe(true);
    expect(queued).toEqual(['own/local-7']);
  });

  it.each([['is the draft', true, true], ['is no draft', false, false]])('looks at a draft made on this device that has reached the server: what is there %s', async (_what, draft, goes) => {
    server.put('own', 'e5', 'begun offline', { draft });
    device({ skipNetwork: () => false, resolveStandIns: async () => ({ 'local-7': 'e5' }) } as never);
    const version = draftVersionOf({ id: 'local-7', blobId: 'local-7' }, { localAccountId: 'me' })!;
    expect(version.blobId).toBeUndefined();
    expect(await client.isDraftVersion(version)).toBe(goes);
    expect(await removeDraftVersion(version)).toBe(goes);
    expect(server.mail('own').has('e5')).toBe(!goes);
    expect(queued).toEqual([]);
  });

  it.each([['account', { accountId: '' }], ['blob id', { blobId: undefined }], ['blob id of its own', { blobId: 'local-3' }], ['id', { id: '' }]])('asks for nothing without an %s', async (_what, missing) => {
    server.put('own', 'e5', 'my draft', { draft: true });
    device();
    expect(await client.removeDraftVersion({ localAccountId: 'me', accountId: 'own', id: 'e5', blobId: 'b', ...missing } as DraftVersion)).toBe(false);
    expect([server.calls, queued]).toEqual([[], []]);
  });
});
