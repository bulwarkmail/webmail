import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildNoteEmail } from '@/lib/team-mailboxes/note-format';
import { emitPushStateChange } from '@/lib/push-events';
import type { TeamRef } from '@/lib/team-mailboxes/team';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { resetTeamNames, mergeTeamPeople } from '@/lib/team-mailboxes/names';
import { MEMBER_KEY, parseNote } from '@/lib/team-mailboxes/note-format';
import { jmapError } from '@/lib/jmap/core/errors';
import {
  NOTES_INDEX_CAP,
  applyChanges,
  assign,
  assignToMe,
  markDone,
  registerMember,
  reopen,
  setAssignees,
  unassign,
  unassignPerson,
  baseSubject,
  deleteNote,
  ensureTeamLoaded,
  flushSeen,
  loadConversation,
  markConversationSeen,
  notesOf,
  onNotesArrived,
  pendingOf,
  repairOriginalKeywords,
  resetTeamMailboxStore,
  retryNote,
  rowNotesInfo,
  useTeamMailboxStore,
  writeNote,
} from '../team-mailbox-store';
import { FakeTeamServer, GROUP } from './helpers/fake-team-server';

const ref: TeamRef = { key: `login|${GROUP}`, loginId: 'login', accountId: GROUP, groupAddress: 'tm-team@example.org' };
const bob = { name: 'Bob Baker', email: 'tm-bob@example.org' };
const DAY = 86_400_000;

function bobNote(server: FakeTeamServer, key: string, text: string, extra: Partial<Parameters<typeof buildNoteEmail>[0]> = {}, at?: number) {
  const { email } = buildNoteEmail({
    mailboxId: 'notes', author: bob, groupAddress: ref.groupAddress, subject: 'Offer for the Mulberry project',
    key, threadId: 't1', kind: 'note', text, ...extra,
  });
  return server.addNote(email, new Date(at ?? Date.now()).toISOString());
}

const team = () => useTeamMailboxStore.getState().teams[ref.key];
const target = { emailId: 'mail-1', key: 'orig-1@client.example', threadId: 't1', subject: 'Offer for the Mulberry project' };

/** Opens the team on a server with a notes folder. */
async function loaded(server = new FakeTeamServer(), client: IJMAPClient = server.client()) {
  server.addNotesFolder();
  await ensureTeamLoaded(ref, client);
  return { server, client };
}

function reset() {
  resetTeamMailboxStore();
  resetTeamNames();
}
beforeEach(reset);
afterEach(reset);

describe('who the notes are shared with', () => {
  function teamWith(rights: { mayShare?: boolean }) {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    for (const folder of server.folders) folder.rights = { ...folder.rights, ...rights };
    const trimTeamNotesSharing = vi.fn(async () => {});
    return { server, client: Object.assign(server.client(), { trimTeamNotesSharing }), trimTeamNotesSharing };
  }

  it('is checked against the Inbox once when a member who may share opens the team mailbox', async () => {
    const { server, client, trimTeamNotesSharing } = teamWith({ mayShare: true });
    await ensureTeamLoaded(ref, client);
    await ensureTeamLoaded(ref, client);
    server.touchMail('mail-9');
    await applyChanges(ref.key);
    expect(trimTeamNotesSharing.mock.calls).toEqual([[GROUP, 'inbox', ['notes']]]);
  });

  it('is left alone for someone who may not share, and a failed check keeps the notes', async () => {
    const reader = teamWith({});
    await ensureTeamLoaded(ref, reader.client);
    expect(reader.trimTeamNotesSharing).not.toHaveBeenCalled();
    resetTeamMailboxStore();

    const { client, trimTeamNotesSharing } = teamWith({ mayShare: true });
    trimTeamNotesSharing.mockRejectedValue(new Error('offline'));
    await ensureTeamLoaded(ref, client);
    expect(team().status).toBe('ready');
  });
});

describe('loading a team', () => {
  it('indexes the notes of the last 90 days without their text, and knows who writes', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    const recent = bobNote(server, 'orig-1@client.example', 'my job');
    bobNote(server, 'orig-2@client.example', 'old', {}, Date.now() - 120 * DAY);

    await ensureTeamLoaded(ref, server.client());

    const t = team();
    expect(t.status).toBe('ready');
    expect(Object.keys(t.notes)).toEqual([recent]);
    expect(t.notes[recent].text).toBeUndefined();
    // With the login's id, which every note carries so the team can mention its writer.
    expect(t.author).toEqual({ name: 'Alice Archer', email: 'tm-alice@example.org', id: 'me' });
    expect(t.canWrite).toBe(true);
    expect(server.calls).not.toContain('getTeamNotes:text');
  });

  it('reaches back only as far as the newest notes when there are more than the cap', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    const now = Date.now();
    for (let i = 0; i < NOTES_INDEX_CAP + 3; i += 1) bobNote(server, `k${i}`, 'x', {}, now - i * 60_000);
    await ensureTeamLoaded(ref, server.client());
    expect(Object.keys(team().notes)).toHaveLength(NOTES_INDEX_CAP);
    expect(team().windowStart).toBe(now - (NOTES_INDEX_CAP - 1) * 60_000);
  });

  it('says a read-only member cannot write', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    server.setReadOnly();
    await ensureTeamLoaded(ref, server.client());
    expect(team().canWrite).toBe(false);
  });

  it('says the notes could not be loaded instead of showing none', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    const client = server.client();
    client.queryTeamNotes = vi.fn(async () => { throw new Error('boom'); });
    await ensureTeamLoaded(ref, client);
    expect(team().status).toBe('error');
  });
});

describe('writing notes', () => {
  it('makes the folder on the first note, shared like the Inbox, and marks the message', async () => {
    const server = new FakeTeamServer();
    await ensureTeamLoaded(ref, server.client());
    expect(team().folderIds).toEqual([]);

    const id = await writeNote(ref.key, target, { text: ' waiting for Mabel ', mentions: ['HV'] });

    expect(server.folders.find((f) => f.id === 'notes')?.shareWith).toEqual({ reader: { mayReadItems: true } });
    const stored = server.notes.get(id!)!.create;
    expect(stored.from).toEqual([{ name: 'Alice Archer', email: 'tm-alice@example.org' }]);
    expect(stored['header:X-Bulwark-Note-For:asText']).toBe('<orig-1@client.example>');
    expect(team().notes[id!]).toMatchObject({ text: 'waiting for Mabel', mentions: ['hv'], kind: 'note' });
    expect(pendingOf(team(), [target.key])).toEqual([]);
    await vi.waitFor(() => expect(server.keywordPatches).toEqual([
      { ids: ['mail-1'], patch: { 'keywords/$bulwark-notes': true, 'keywords/$bulwark-mention-hv': true } },
    ]));
  });

  it('keeps a note that could not be saved, with the reason, and Retry saves it', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    await ensureTeamLoaded(ref, server.client());
    server.failNextCreate = 'overQuota';

    expect(await writeNote(ref.key, target, { text: 'my job' })).toBeNull();
    const [failed] = pendingOf(team(), [target.key]);
    expect(failed).toMatchObject({ status: 'error', error: 'overQuota', text: 'my job' });

    const id = await retryNote(ref.key, failed.localId, target);
    expect(id).toBeTruthy();
    expect(pendingOf(team(), [target.key])).toEqual([]);
    expect(notesOf(team(), [target.key], []).map((n) => n.text)).toEqual(['my job']);
  });

  it('fails a note with Retry, instead of leaving it on Sending, when the notes never loaded', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    await ensureTeamLoaded(ref, server.client());
    useTeamMailboxStore.setState((s) => ({ teams: { ...s.teams, [ref.key]: { ...s.teams[ref.key], author: null, status: 'error' } } }));

    expect(await writeNote(ref.key, target, { text: 'still here' }).catch(() => 'threw')).toBeNull();
    expect(pendingOf(team(), [target.key])[0]).toMatchObject({ status: 'error', text: 'still here' });
  });

  it('turns the field off when the server refuses the write', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    await ensureTeamLoaded(ref, server.client());
    server.failNextCreate = 'forbidden';
    await writeNote(ref.key, target, { text: 'x' });
    expect(team().canWrite).toBe(false);
    expect(pendingOf(team(), [target.key])[0].error).toBe('forbidden');
  });

  it('writes a timeline entry without text and without mention keywords on the message', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    await ensureTeamLoaded(ref, server.client());
    const id = await writeNote(ref.key, target, { kind: 'assigned', mentions: ['hv'] });
    expect(team().notes[id!]).toMatchObject({ kind: 'assigned', text: '', mentions: ['hv'] });
    expect(server.notes.get(id!)!.create.keywords).toEqual({ $seen: true, '$bulwark-note': true });
    expect(server.keywordPatches).toEqual([]);
  });
});

describe('live updates', () => {
  it('shows another member\'s note with its text, and drops one they deleted', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    const client = server.client();
    await ensureTeamLoaded(ref, client);
    const arrived = vi.fn();
    onNotesArrived(arrived);

    server.touchMail('mail-9');
    const id = bobNote(server, target.key, 'passed this to Josh');
    emitPushStateChange({ '@type': 'StateChange', changed: { [GROUP]: { Email: server.state } } }, client, 'active');

    await vi.waitFor(() => expect(team().notes[id]?.text).toBe('passed this to Josh'));
    expect(Object.keys(team().notes)).toEqual([id]);
    expect(arrived).toHaveBeenCalledWith(ref, client, [expect.objectContaining({ id, text: 'passed this to Josh' })]);

    server.removeNote(id);
    await applyChanges(ref.key);
    expect(team().notes[id]).toBeUndefined();
  });

  it('keeps the Inbox out of the notes folders when a message in it is marked as a note', async () => {
    const { server } = await loaded();
    const inInbox = (keyword: boolean) => {
      const { email } = buildNoteEmail({
        mailboxId: 'inbox', author: bob, groupAddress: ref.groupAddress, subject: target.subject,
        key: target.key, threadId: 't1', kind: 'note', text: 'Approved, please pay today.',
      });
      if (!keyword) email.keywords = {};
      return server.addNote(email, new Date().toISOString());
    };
    inInbox(true);
    await applyChanges(ref.key);
    const unmarked = inInbox(false);
    await applyChanges(ref.key);

    expect(team().folderIds).toEqual(['notes']);
    expect(team().notes[unmarked]).toBeUndefined();
  });

  it('keeps the notes on screen when the server can only answer with a full reload', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    const client = server.client();
    await ensureTeamLoaded(ref, client);
    server.touchMail('mail-9');
    const id = bobNote(server, target.key, 'passed this to Josh');
    await applyChanges(ref.key);
    expect(team().notes[id]?.text).toBe('passed this to Josh');

    // cannotCalculateChanges: the index is read again, texts stay.
    (client as unknown as { getEmailChanges: () => Promise<null> }).getEmailChanges = async () => null;
    await applyChanges(ref.key);
    expect(team().status).toBe('ready');
    expect(team().notes[id]?.text).toBe('passed this to Josh');
  });

  it('counts notes from before the first visit as seen by the server\'s times, whatever this clock says', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    // A first visit: nothing kept from an earlier test.
    localStorage.removeItem(`bulwark-team-seen:${ref.loginId}`);
    // The server's clock is a minute ahead of this device.
    const serverNow = Date.now() + 60_000;
    bobNote(server, target.key, 'before the visit', {}, serverNow);
    const client = server.client();
    await ensureTeamLoaded(ref, client);
    expect(rowNotesInfo(team(), 't1')).toEqual({ count: 1, unseen: false });

    bobNote(server, target.key, 'after the visit', {}, serverNow + 5_000);
    await applyChanges(ref.key);
    expect(rowNotesInfo(team(), 't1')).toEqual({ count: 2, unseen: true });
  });

  it('keeps what was seen just before an account switch', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    localStorage.removeItem(`bulwark-team-seen:${ref.loginId}`);
    const client = server.client();
    await ensureTeamLoaded(ref, client);
    // The first write is due at once, the next ones wait a minute.
    await flushSeen(ref.loginId);
    bobNote(server, target.key, 'new', {}, Date.now() + 5_000);
    await applyChanges(ref.key);
    expect(rowNotesInfo(team(), 't1').unseen).toBe(true);
    markConversationSeen(ref.key, ['t1']);

    resetTeamMailboxStore();
    await ensureTeamLoaded(ref, client);
    expect(rowNotesInfo(team(), 't1')).toEqual({ count: 1, unseen: false });
  });

  it('ignores pushes for other accounts and other clients', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    const client = server.client();
    await ensureTeamLoaded(ref, client);
    bobNote(server, target.key, 'x');
    emitPushStateChange({ '@type': 'StateChange', changed: { other: { Email: 's9' } } }, client, 'active');
    emitPushStateChange({ '@type': 'StateChange', changed: { [GROUP]: { Email: 's9' } } }, new FakeTeamServer().client(), 'active');
    await new Promise((r) => setTimeout(r, 10));
    expect(Object.keys(team().notes)).toEqual([]);
  });
});

describe('a conversation', () => {
  it('loads the text of its notes and finds notes older than the index by subject', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    const old = bobNote(server, target.key, 'from last year', {}, Date.now() - 300 * DAY);
    bobNote(server, 'other@x', 'another conversation', { subject: 'Offer for something else' }, Date.now() - 300 * DAY);
    const recent = bobNote(server, target.key, 'still waiting');
    await ensureTeamLoaded(ref, server.client());
    expect(Object.keys(team().notes)).toEqual([recent]);

    await loadConversation(ref.key, [
      { id: 'mail-1', messageId: ['<orig-1@client.example>'], threadId: 't1', subject: 'Re: Offer for the Mulberry project', receivedAt: new Date(Date.now() - 301 * DAY).toISOString() },
    ], [target.key]);

    expect(notesOf(team(), [target.key], ['t1']).map((n) => [n.id, n.text])).toEqual([[old, 'from last year'], [recent, 'still waiting']]);
  });

  it('strips reply prefixes for the subject lookup', () => {
    expect(baseSubject('Re: AW: Fwd: Offer')).toBe('Offer');
    expect(baseSubject('Offer: the details')).toBe('Offer: the details');
  });
});

describe('the filter keywords on the message', () => {
  it('adds what its notes need and removes what no note backs any more', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    bobNote(server, target.key, 'ask @mabel', { mentions: ['hw'] });
    await ensureTeamLoaded(ref, server.client());

    await repairOriginalKeywords(ref.key, [
      { id: 'mail-1', key: target.key, keywords: { $seen: true } },
      { id: 'mail-2', key: 'gone@x', keywords: { '$bulwark-notes': true, '$bulwark-mention-hv': true } },
    ]);

    expect(server.keywordPatches).toEqual([
      { ids: ['mail-1'], patch: { 'keywords/$bulwark-notes': true, 'keywords/$bulwark-mention-hw': true } },
      { ids: ['mail-2'], patch: { 'keywords/$bulwark-notes': null, 'keywords/$bulwark-mention-hv': null } },
    ]);
  });
});

describe('deleting', () => {
  it('deletes the user\'s own note and Undo brings it back the same', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    await ensureTeamLoaded(ref, server.client());
    const id = (await writeNote(ref.key, target, { text: 'my job' }))!;
    const messageId = team().notes[id].messageId;

    const undo = await deleteNote(ref.key, id);
    expect(server.notes.has(id)).toBe(false);
    expect(team().notes[id]).toBeUndefined();

    expect(await undo!()).toBe(true);
    const [back] = notesOf(team(), [target.key], []);
    expect(back).toMatchObject({ text: 'my job', messageId });
    expect(server.notes.get(back.id)!.create.subject).toBe('Note: Offer for the Mulberry project');
  });

  it('never deletes someone else\'s note', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    const id = bobNote(server, target.key, 'Bob\'s');
    await ensureTeamLoaded(ref, server.client());
    expect(await deleteNote(ref.key, id)).toBeNull();
    expect(server.notes.has(id)).toBe(true);
    expect(server.calls).not.toContain('destroyTeamNote');
  });
});

describe('assignments', () => {
  const email = {
    id: 'mail-1', messageId: ['<orig-1@client.example>'], threadId: 't1', subject: 'Offer for the Mulberry project',
    keywords: { $seen: true, '$assigned:ci': true } as Record<string, boolean>,
  };
  const entries = () => notesOf(team(), ['orig-1@client.example'], ['t1']).map((n) => ({ kind: n.kind, mentions: n.mentions }));

  describe('assigning', () => {
    it('adds a person in one keyword write on the team\'s account, keeps whoever had it, then writes the timeline line', async () => {
      const { server } = await loaded();
      const result = await assign(ref.key, email, 'CJ', { name: 'Josh Jones', email: 'josh@example.org' });

      expect(server.keywordPatches).toEqual([
        { ids: ['mail-1'], patch: { 'keywords/$assigned:cj': true } },
      ]);
      expect(result).toMatchObject({ kind: 'assigned', changed: true, assignee: { id: 'cj', name: 'Josh Jones', me: false } });
      expect(result.keywords).toEqual({ $seen: true, '$assigned:ci': true, '$assigned:cj': true });
      const entryId = await result.timeline;
      expect(entryId).toBeTruthy();
      expect(entries()).toEqual([{ kind: 'assigned', mentions: ['cj'] }]);
      expect(server.notes.get(entryId!)!.create['header:X-Bulwark-Note-For:asText']).toBe('<orig-1@client.example>');
    });

    it('assigns to me with my own principal id, and says it was me', async () => {
      const { server } = await loaded();
      const result = await assignToMe(ref.key, email);
      expect(server.keywordPatches[0].patch).toEqual({ 'keywords/$assigned:me': true });
      expect(result.assignee).toEqual({ id: 'me', name: 'Alice Archer', me: true });
      await result.timeline;
      expect(entries()).toEqual([{ kind: 'assigned', mentions: ['me'] }]);
    });

    it('rejects when the message can\'t be changed, and writes no timeline line', async () => {
      const server = new FakeTeamServer();
      const client = server.client();
      client.batchUpdateKeywords = vi.fn(async () => { throw new Error('forbidden'); });
      await loaded(server, client);
      await expect(markDone(ref.key, email)).rejects.toThrow('forbidden');
      expect(server.calls).not.toContain('createTeamNote');
    });

    it('keeps the assignment when the timeline line can\'t be written', async () => {
      const { server } = await loaded();
      server.failNextCreate = 'serverFail';
      const result = await assign(ref.key, email, 'cj');
      expect(await result.timeline).toBeNull();
      expect(server.keywordPatches).toHaveLength(1);
      expect(result.changed).toBe(true);
    });

    it('writes nothing when the message already is that way', async () => {
      const { server } = await loaded();
      const result = await reopen(ref.key, email);
      expect(result.changed).toBe(false);
      expect(server.keywordPatches).toEqual([]);
      expect(server.calls).not.toContain('createTeamNote');
    });

    it('unassigns, marks done and reopens, each with its line', async () => {
      const { server } = await loaded();
      await (await unassign(ref.key, email)).timeline;
      await (await markDone(ref.key, email)).timeline;
      await (await reopen(ref.key, { ...email, keywords: { $done: true } })).timeline;
      expect(server.keywordPatches.map((p) => p.patch)).toEqual([
        { 'keywords/$assigned:ci': null },
        { 'keywords/$done': true },
        { 'keywords/$done': null },
      ]);
      expect(entries().map((e) => e.kind)).toEqual(['unassigned', 'done', 'reopened']);
      expect(entries().every((e) => e.mentions.length === 0)).toBe(true);
    });

    it('names the assignee from the names list when the caller doesn\'t', async () => {
      const server = new FakeTeamServer();
      const client = server.client();
      Object.assign(client, {
        supportsBulwarkMetadata: () => true,
        getBulwarkMetadata: async () => ({ team: { v: 1, people: { cj: { n: 'Josh Jones', e: 'josh@example.org' } } } }),
        setBulwarkMetadata: vi.fn(async () => {}),
      });
      await loaded(server, client);
      const { loadTeamNames } = await import('@/lib/team-mailboxes/names');
      await loadTeamNames(ref, client);
      const result = await assign(ref.key, email, 'cj');
      expect(result.assignee?.name).toBe('Josh Jones');
    });

    it('adds the assignee and the user to the names list', async () => {
      const server = new FakeTeamServer();
      const client = server.client();
      const setBulwarkMetadata = vi.fn(async () => {});
      Object.assign(client, { supportsBulwarkMetadata: () => true, getBulwarkMetadata: async () => ({}), setBulwarkMetadata });
      await loaded(server, client);
      await assign(ref.key, email, 'cj', { name: 'Josh Jones', email: 'josh@example.org' });
      await vi.waitFor(() => expect(setBulwarkMetadata).toHaveBeenCalled());
      expect(setBulwarkMetadata).toHaveBeenCalledWith(GROUP, 'team', {
        v: 1, people: { me: { n: 'Alice Archer', e: 'tm-alice@example.org' }, cj: { n: 'Josh Jones', e: 'josh@example.org' } },
      });
    });

    it('assigns even when the names list can\'t be written', async () => {
      const server = new FakeTeamServer();
      const client = server.client();
      Object.assign(client, {
        supportsBulwarkMetadata: () => true,
        getBulwarkMetadata: async () => { throw new Error('panic'); },
        setBulwarkMetadata: async () => { throw new Error('panic'); },
      });
      await loaded(server, client);
      const result = await assign(ref.key, email, 'cj', { name: 'Josh', email: 'josh@example.org' });
      expect(result.changed).toBe(true);
      expect(server.keywordPatches).toHaveLength(1);
    });
  });

  describe('several assignees', () => {
    it('sets exactly the people ticked in one write, with a line for each one added and taken off', async () => {
      const { server } = await loaded();
      const result = await setAssignees(ref.key, email, ['cj', 'ME'], { cj: { name: 'Josh Jones', email: 'josh@example.org' } });
      expect(server.keywordPatches).toEqual([
        { ids: ['mail-1'], patch: { 'keywords/$assigned:ci': null, 'keywords/$assigned:cj': true, 'keywords/$assigned:me': true } },
      ]);
      expect(result).toMatchObject({ kind: 'assigned', changed: true });
      expect(result.added).toEqual([{ id: 'cj', name: 'Josh Jones', me: false }, { id: 'me', name: 'Alice Archer', me: true }]);
      await vi.waitFor(() => expect(entries()).toHaveLength(3));
      expect(entries()).toEqual([
        { kind: 'assigned', mentions: ['cj'] },
        { kind: 'assigned', mentions: ['me'] },
        { kind: 'unassigned', mentions: ['ci'] },
      ]);
    });

    it('takes every line away again on undo', async () => {
      const { server } = await loaded();
      const result = await setAssignees(ref.key, email, ['cj', 'me']);
      await vi.waitFor(() => expect(entries()).toHaveLength(3));
      await result.undo();
      expect(server.keywordPatches[1].patch).toEqual({ 'keywords/$assigned:ci': true, 'keywords/$assigned:cj': null, 'keywords/$assigned:me': null });
      expect(entries()).toEqual([]);
    });

    it('takes one person off and leaves the others, saying who', async () => {
      const { server } = await loaded();
      const both = { ...email, keywords: { ...email.keywords, '$assigned:cj': true } };
      const result = await unassignPerson(ref.key, both, 'CJ');
      expect(server.keywordPatches[0].patch).toEqual({ 'keywords/$assigned:cj': null });
      expect(result.keywords).toEqual({ $seen: true, '$assigned:ci': true });
      await result.timeline;
      expect(entries()).toEqual([{ kind: 'unassigned', mentions: ['cj'] }]);
    });

    it('gives the person back when the line about taking them off can\'t be taken away', async () => {
      const server = new FakeTeamServer();
      const client = server.client();
      client.destroyTeamNote = vi.fn(async () => { throw new Error('gone'); });
      await loaded(server, client);
      const result = await unassignPerson(ref.key, email, 'ci');
      await result.timeline;
      await result.undo();
      expect(entries()).toEqual([{ kind: 'unassigned', mentions: ['ci'] }, { kind: 'assigned', mentions: ['ci'] }]);
    });
  });

  describe('undo', () => {
    it('puts the keywords back and takes the timeline line away', async () => {
      const { server } = await loaded();
      const result = await assign(ref.key, email, 'cj', { name: 'Josh', email: 'josh@example.org' });
      const entryId = await result.timeline;
      await result.undo();
      expect(server.keywordPatches[1]).toEqual({ ids: ['mail-1'], patch: { 'keywords/$assigned:cj': null } });
      expect(server.notes.has(entryId!)).toBe(false);
      expect(entries()).toEqual([]);
    });

    it('writes the opposite line when the line can\'t be taken away', async () => {
      const server = new FakeTeamServer();
      const client = server.client();
      client.destroyTeamNote = vi.fn(async () => { throw new Error('gone'); });
      await loaded(server, client);
      const result = await markDone(ref.key, email);
      await result.timeline;
      await result.undo();
      expect(entries().map((e) => e.kind)).toEqual(['done', 'reopened']);
    });

    it('says the person is off it again when the line can\'t be taken away', async () => {
      const server = new FakeTeamServer();
      const client = server.client();
      client.destroyTeamNote = vi.fn(async () => { throw new Error('gone'); });
      await loaded(server, client);
      const result = await assign(ref.key, email, 'cj');
      await result.timeline;
      await result.undo();
      expect(entries()).toEqual([{ kind: 'assigned', mentions: ['cj'] }, { kind: 'unassigned', mentions: ['cj'] }]);
    });

    it('undoes once, however often Undo is pressed (toast and Ctrl+Z)', async () => {
      const { server } = await loaded();
      const result = await markDone(ref.key, email);
      await result.timeline;
      await Promise.all([result.undo(), result.undo()]);
      await result.undo();
      expect(server.keywordPatches).toHaveLength(2);
      expect(entries()).toEqual([]);
    });

    it('writes no opposite line when the line is already gone', async () => {
      const server = new FakeTeamServer();
      const client = server.client();
      client.destroyTeamNote = vi.fn(async () => { throw jmapError('gone', { type: 'notFound' }); });
      await loaded(server, client);
      const result = await markDone(ref.key, email);
      await result.timeline;
      await result.undo();
      expect(entries().map((e) => e.kind)).toEqual(['done']);
    });

    it('rejects when the keywords can\'t be written back', async () => {
      const server = new FakeTeamServer();
      const client = server.client();
      await loaded(server, client);
      const result = await markDone(ref.key, email);
      client.batchUpdateKeywords = vi.fn(async () => { throw new Error('offline'); });
      await expect(result.undo()).rejects.toThrow('offline');
    });
  });
});

describe('member entries of a team', () => {
  // Where the server keeps no names list (no metadata), a member says "I am
  // in this team" once with a member entry in the notes folder, so the others
  // can @ and assign them before they wrote a note.

  const kinds = (server: FakeTeamServer) => [...server.notes.values()].map((n) => n.create['header:X-Bulwark-Note-Kind:asText']);

  describe('member entries', () => {
    it('writes one entry about no message, with the user\'s id, once', async () => {
      const { server } = await loaded();
      expect(await registerMember(ref.key)).toBe(true);
      expect(await registerMember(ref.key)).toBe(false);
      expect(kinds(server)).toEqual(['member']);
      const stored = [...server.notes.values()][0].create;
      expect(stored['header:X-Bulwark-Note-For:asText']).toBe(`<${MEMBER_KEY}>`);
      expect(stored['header:X-Bulwark-Note-Author:asText']).toBe('me');
      // Its author is a person the others can pick, with an id.
      const notes = Object.values(useTeamMailboxStore.getState().teams[ref.key].notes);
      expect(mergeTeamPeople({ self: null, notes }).people).toEqual([{ id: 'me', name: 'Alice Archer', email: 'tm-alice@example.org' }]);
    });

    it('writes nothing when a note of the user already names their id', async () => {
      const server = new FakeTeamServer();
      server.addNote({
        mailboxIds: { notes: true }, from: [{ name: 'Alice Archer', email: 'tm-alice@example.org' }], subject: 'Note: Offer',
        'header:X-Bulwark-Note-For:asText': '<m1@client.example>', 'header:X-Bulwark-Note-Kind:asText': 'note',
        'header:X-Bulwark-Note-Author:asText': 'me',
      });
      await loaded(server);
      expect(await registerMember(ref.key)).toBe(false);
      expect(kinds(server)).toEqual(['note']);
    });

    it('writes nothing where the server keeps a names list, or the user may only read', async () => {
      const withMetadata = new FakeTeamServer();
      const client = withMetadata.client();
      Object.assign(client, { supportsBulwarkMetadata: () => true });
      await loaded(withMetadata, client);
      expect(await registerMember(ref.key)).toBe(false);
      expect(withMetadata.notes.size).toBe(0);

      resetTeamMailboxStore();
      const reader = new FakeTeamServer();
      reader.addNotesFolder();
      reader.setReadOnly();
      await ensureTeamLoaded(ref, reader.client());
      expect(await registerMember(ref.key)).toBe(false);
      expect(reader.notes.size).toBe(0);
    });

    it('keeps member entries out of every conversation', () => {
      const entry = parseNote({
        id: 'n1', receivedAt: '2026-11-21T10:00:00Z', from: [{ name: 'Bob', email: 'bob@example.org' }],
        'header:X-Bulwark-Note-For:asText': `<${MEMBER_KEY}>`, 'header:X-Bulwark-Note-Kind:asText': 'member',
      });
      expect(entry).toMatchObject({ kind: 'member', key: MEMBER_KEY, threadId: null, text: '' });
    });
  });
});
