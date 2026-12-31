import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JMAPClient } from '@/lib/jmap/client';
import { discardSavedDraft } from '@/lib/compose/discard-saved-draft';
import { quickReplyDraftPlace, removeQuickReplyDraft, saveQuickReplyDraft } from '@/lib/outgoing/quick-reply-envelope';
import { trashDiscardedDraft } from '@/lib/popout/discarded-undo';
import { useAuthStore } from '@/stores/auth-store';
import { setOfflineHooks } from '@/lib/jmap/offline-hooks';
import { DraftServer, clientsOn } from './helpers/draft-server';

/**
 * Every save of a draft makes a new message and removes the one before. Only
 * that draft goes, once it was read; at worst a copy is left.
 */

let server: DraftServer;
let client: JMAPClient;
type Old = { draftId?: string; accountId?: string; blobId?: string };
const kept = vi.fn();
/** The composer's Discard, once its Undo is over. */
const discard = (old: Old) => discardSavedDraft(old.draftId!, { accountId: old.accountId, blobId: old.blobId, localAccountId: 'me' }, () => {}, kept);
const save = (subject: string, old: Old = {}, accountId?: string) => client.createDraft(
  ['bob@example.org'], subject, 'text', undefined, undefined, 'identity-1', 'me@example.org', old.draftId, undefined, undefined, undefined, undefined, undefined,
  { accountId, previousDraftAccountId: old.accountId, previousDraftBlobId: old.blobId },
);
const send = (subject: string, old: Old = {}) => client.sendEmail(
  ['bob@example.org'], subject, 'text', undefined, undefined, 'identity-1', 'me@example.org', old.draftId, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  { draftAccountId: old.accountId, draftBlobId: old.blobId },
);

beforeEach(() => {
  kept.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  server = new DraftServer('one');
  client = clientsOn({ me: { server, account: 'own' } }).me;
  useAuthStore.setState({ client: client as never, activeAccountId: 'me', getClientForAccount: ((id: string) => (id === 'me' ? client : undefined)) as never });
});
afterEach(() => { setOfflineHooks(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('an opened draft that is saved again', () => {
  it('leaves one draft after ten saves, and none after sending', async () => {
    const opened = server.put('own', 'e1', 'version 0', { draft: true });
    let at: Old = { draftId: opened.id, accountId: 'own', blobId: opened.blobId };
    for (let n = 1; n <= 10; n++) {
      const draftId = await save(`version ${n}`, at);
      at = { draftId, accountId: 'own', blobId: await client.draftBlobIdOf(draftId, 'own') };
      expect(server.subjects('own', 'drafts')).toEqual([`version ${n}`]);
    }
    const result = await send('the mail', at);
    expect(result.filingError).toBeUndefined();
    expect(server.subjects('own', 'drafts')).toEqual([]);
    expect(server.subjects('own', 'sent')).toEqual(['the mail']);
    // Read before every one of the eleven goes, and not twice.
    expect(server.reads()).toHaveLength(11);
  });

  it('leaves one draft too when the server names no blob id after a save', async () => {
    server.namesBlobs = false;
    let at: Old = {};
    for (let n = 1; n <= 3; n++) {
      const draftId = await save(`version ${n}`, at, 'own');
      at = { draftId, accountId: 'own', blobId: await client.draftBlobIdOf(draftId, 'own') };
    }
    expect(server.subjects('own', 'drafts')).toEqual(['version 3']);
  });

  it('is removed when it is sent or discarded without another save', async () => {
    const first = server.put('own', 'e1', 'sent as it is', { draft: true });
    await send('the mail', { draftId: first.id, accountId: 'own', blobId: first.blobId });
    const second = server.put('own', 'e9', 'thrown away', { draft: true });
    await discard({ draftId: second.id, accountId: 'own', blobId: second.blobId });
    expect(kept).not.toHaveBeenCalled();
    expect(server.subjects('own', 'drafts')).toEqual([]);
  });

  it('stays when it cannot be read first, and the new version is saved', async () => {
    const opened = server.put('own', 'e1', 'old', { draft: true });
    server.readsFail = true;
    await save('new', { draftId: opened.id, accountId: 'own', blobId: opened.blobId });
    const result = await send('the mail', { draftId: opened.id, accountId: 'own', blobId: opened.blobId });
    expect(result.filingError).toBeUndefined();
    await discard({ draftId: opened.id, accountId: 'own', blobId: opened.blobId });
    expect(kept).toHaveBeenCalledOnce();
    expect(server.subjects('own', 'drafts')).toEqual(['old', 'new']);
  });
});

describe('a message that is not that draft', () => {
  // What is read isn't what was opened.
  const cases = [['a mail', false], ['another draft', true]] as const;
  const opened = { draftId: 'x1', accountId: 'other', blobId: 'blob-of-the-opened-draft' };
  const stays = () => expect(server.mail('other').get('x1')?.subject).toBe('the other message');

  it.each(cases)('stays when the draft is saved, sent or discarded: %s', async (_what, draft) => {
    server.put('other', 'x1', 'the other message', { draft });
    await save('saved', opened);
    stays();
    expect((await send('the mail', opened)).filingError).toBeUndefined();
    stays();
    await discard(opened);
    stays();
    expect(await client.removeDraftVersion('x1', 'other', opened.blobId)).toBe(false);
    stays();
    expect(server.calls.filter((call) => call.includes('Email/set other x1'))).toEqual([]);
  });

  it.each([
    ['its blob id', { draftId: 'x1', accountId: 'own' }], ['its account', { draftId: 'x1', blobId: 'one-blob-1' }],
  ])('stays when a part of the version is missing: %s', async (_what, old) => {
    // It would be the right one: nothing stands in for what isn't known.
    server.put('own', 'x1', 'my draft', { draft: true });
    server.put('other', 'x1', 'the other message', { draft: true });
    await save('saved', old);
    await send('the mail', old);
    await discard(old);
    expect(server.mail('own').get('x1')?.subject).toBe('my draft');
    stays();
  });

  it('stays without an id or an account', async () => {
    server.put('own', 'e1', 'my draft', { draft: true });
    expect(await client.removeDraftVersion('', 'own', 'one-blob-1')).toBe(false);
    expect(await client.removeDraftVersion('e1', '', 'one-blob-1')).toBe(false);
    expect(await client.removeDraftVersion('local-1', undefined, 'local-1')).toBe(false);
    expect(server.calls).toEqual([]);
  });

  it('stays when it is a draft saved here before', async () => {
    const own = await save('the other message', {}, 'other');
    expect(own).toBe('e1');
    await save('saved', { draftId: 'e1', accountId: 'other', blobId: 'blob-of-the-opened-draft' });
    await save('saved again', { draftId: 'e1', accountId: 'other' });
    expect(server.subjects('other', 'drafts')).toEqual(['the other message']);
  });

  it('is not moved to Trash by a composer window\'s bin either', async () => {
    server.put('other', 'x1', 'the other message', { draft: true });
    const move = vi.spyOn(client, 'moveEmail').mockResolvedValue(undefined);
    expect(await trashDiscardedDraft(null, { draftId: 'x1', accountId: 'other', blobId: opened.blobId })).toBe(false);
    expect(move).not.toHaveBeenCalled();
    stays();
  });
});

describe('a draft made on this device that is on the server by now', () => {
  // The page still has its stand-in ids; the client puts in the server's.
  const madeHere = { draftId: 'local-1', blobId: 'local-1' };
  beforeEach(() => {
    setOfflineHooks({
      skipNetwork: () => false, answer: async () => null, record: () => {}, noteNetwork: () => {}, serverGone: async () => false,
      resolveStandIns: async (_client: unknown, ids: string[]) => Object.fromEntries(ids.map((id) => [id, id === 'local-1' ? { jmap: 'own', id: 'e1' } : null])),
    } as never);
  });

  it('is replaced where it is', async () => {
    server.put('own', 'e1', 'from this device', { draft: true });
    await save('edited', { ...madeHere, accountId: 'own' });
    expect(server.subjects('own', 'drafts')).toEqual(['edited']);
  });

  it.each([
    ['is a mail by now', 'own', false],
    ['is asked for in another account, where that id is a mail', 'other', false],
    ['is asked for in another account, where that id is a draft too', 'other', true],
  ])('stays when it %s, whichever way it is removed', async (_when, accountId, draft) => {
    server.put(accountId, 'e1', 'a mail', { draft });
    const old = { ...madeHere, accountId };
    await save('edited', old);
    await send('the mail', old);
    await discard(old);
    expect(kept).toHaveBeenCalledOnce();
    expect(server.mail(accountId).get('e1')?.subject).toBe('a mail');
  });
});

describe('a version saved on this device', () => {
  const saved = async (old: Old) => {
    const asked: Array<[string, Record<string, unknown>]> = [];
    setOfflineHooks({
      skipNetwork: () => true, record: () => {}, noteNetwork: () => {}, serverGone: async () => false,
      answer: async (_client: unknown, calls: Array<[string, Record<string, unknown>, string]>) => {
        for (const [method, args] of calls) if (method === 'Email/set') asked.push([method, args]);
        return { methodResponses: calls.map(([method, args, id]) => [method, { created: Object.fromEntries(Object.keys(args.create ?? {}).map((key) => [key, { id: 'local-9', blobId: 'local-9' }])), list: method === 'Mailbox/get' ? [{ id: 'drafts', role: 'drafts' }] : [] }, id]) };
      },
    } as never);
    expect(await save('on this device', old, 'own')).toBe('local-9');
    return asked.slice(1).map(([, args]) => args);
  };

  it('tells the device which version it replaces', async () => {
    const accountId = 'own';
    expect(await saved({ draftId: 'e1', accountId, blobId: 'one-blob-1' })).toEqual([{ accountId, destroy: ['e1'], replacedBy: 'local-9', replacedBlobId: 'one-blob-1' }]);
    expect(await saved({ draftId: 'local-1', accountId, blobId: 'local-1' })).toEqual([{ accountId, destroy: ['local-1'], replacedBy: 'local-9', replacedBlobId: 'local-1' }]);
    // A part of the version isn't known: nothing is asked for.
    expect(await saved({ draftId: 'e1', accountId })).toEqual([]);
    expect(await saved({ draftId: 'e1', blobId: 'one-blob-1' })).toEqual([]);
    expect(server.calls).toEqual([]);
  });

  it('keeps that to the device: the server is sent only what it knows', async () => {
    const opened = server.put('own', 'e1', 'old', { draft: true });
    await save('new', { draftId: opened.id, accountId: 'own', blobId: opened.blobId });
    expect(server.subjects('own', 'drafts')).toEqual(['new']);
    expect(vi.mocked(fetch).mock.calls.map(([, init]) => String(init?.body)).filter((body) => /replaced(By|BlobId)/.test(body))).toEqual([]);
  });
});

describe('the draft of a quick reply', () => {
  const input = {
    email: { id: 'm1', subject: 'Plans', from: [{ email: 'bob@example.org' }], to: [{ email: 'me@example.org' }], messageId: ['m1@example.org'] } as never,
    identities: [{ id: 'identity-1', email: 'me@example.org', name: 'Me' }] as never, replyPrefix: 'Re:',
  };

  it('is replaced and removed where it was saved, and Open is told that place', async () => {
    vi.spyOn(client, 'resolveSendAccountId').mockResolvedValue('group');
    server.put('own', 'e1', 'a mail');
    const first = await saveQuickReplyDraft({ client, ...input, body: 'one' });
    expect(first).toBe('e1');
    expect(quickReplyDraftPlace(client, first)).toEqual({ accountId: 'group', blobId: server.mail('group').get('e1')!.blobId });
    const second = await saveQuickReplyDraft({ client, ...input, body: 'two', draftId: first });
    expect(server.mail('group').size).toBe(1);
    await removeQuickReplyDraft(client, second);
    expect(server.mail('group').size).toBe(0);
    expect(server.subjects('own', 'inbox')).toEqual(['a mail']);
  });

  it('stays when it is not clear which one is meant', async () => {
    const saveIn = async (accountId: string, body: string, draftId?: string) => {
      vi.spyOn(client, 'resolveSendAccountId').mockResolvedValue(accountId);
      return saveQuickReplyDraft({ client, ...input, body, draftId });
    };
    const id = await saveIn('own', 'one');
    expect(await saveIn('group', 'two')).toBe(id);
    expect(quickReplyDraftPlace(client, id)).toBeNull();
    await removeQuickReplyDraft(client, id);
    await saveIn('own', 'three', id);
    expect(server.mail('group').has(id)).toBe(true);
    expect(server.mail('own').size).toBe(2);
  });
});
