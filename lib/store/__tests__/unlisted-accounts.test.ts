// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DEFAULT_SCOPE, type StoreArea } from '../area';
import { STORE_AREAS } from '../areas';
import { AccountEngine } from '../engine/account-engine';
import type { StoreSession } from '../engine/transport';
import type { StorageAdapter } from '../storage';
import { FakeContacts } from './helpers/fake-contacts';
import { FakeFiles } from './helpers/fake-files';
import { FAKE_SESSION, FakeJmap, JMAP_ACCOUNT } from './helpers/fake-jmap';
import { openMemoryStore } from './helpers/node-adapter';

// A share taken away: the session stops listing its account, and nothing of it
// stays on the device. A session that isn't whole says nothing about shares.

const SHARED = 'shared1';
const MAIL = 'urn:ietf:params:jmap:mail';
const CONTACTS = 'urn:ietf:params:jmap:contacts';
const FILES = 'urn:ietf:params:jmap:filenode';

function sessionWith(capability: string): StoreSession {
  const accountCapabilities = { [capability]: {} };
  return {
    ...FAKE_SESSION,
    primaryAccounts: { [capability]: JMAP_ACCOUNT },
    accounts: {
      [JMAP_ACCOUNT]: { name: 'a@example.org', isPersonal: true, accountCapabilities },
      [SHARED]: { name: 'team@example.org', isPersonal: false, accountCapabilities },
    },
    capabilities: accountCapabilities,
  };
}

function withoutShare(session: StoreSession): StoreSession {
  return { ...session, accounts: { [JMAP_ACCOUNT]: session.accounts[JMAP_ACCOUNT] } };
}

function engineFor(server: FakeJmap, session: StoreSession, db: StorageAdapter = openMemoryStore(), areas: readonly StoreArea[] = STORE_AREAS) {
  const engine = new AccountEngine({
    account: 'a@fake.test', db, session, transport: server, areas,
    scope: { ...DEFAULT_SCOPE, days: null }, now: () => Date.UTC(2026, 10, 3), sleep: async () => {},
  });
  return { db, engine };
}

/** The tables that still hold a row of this account. */
function tablesHolding(db: StorageAdapter, jmap: string): string[] {
  return db.all<{ name: string }>("SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name = 'jmap' ORDER BY m.name")
    .map((row) => row.name)
    .filter((name) => db.get(`SELECT 1 AS x FROM ${name} WHERE jmap = ? LIMIT 1`, [jmap]));
}

function rows(db: StorageAdapter, table: string): number {
  return Number(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)?.n);
}

async function sharedContacts() {
  const server = new FakeContacts();
  server.addCard({ name: { full: 'Own Person' } });
  server.addBook({ id: 'teambook', name: 'Team' }, SHARED);
  server.addCard({ id: 's1', name: { full: 'Team Person' } }, SHARED);
  const session = sessionWith(CONTACTS);
  const s = engineFor(server, session);
  await s.engine.requestSync();
  expect(tablesHolding(s.db, SHARED)).toContain('contact_card');
  return { ...s, session, server };
}

describe('an account the session no longer lists', () => {
  it('leaves no contacts behind, and an edit that can go nowhere becomes a conflict', async () => {
    const { db, engine, session } = await sharedContacts();
    engine.setOnline(false);
    await engine.answer([['ContactCard/set', { accountId: SHARED, update: { s1: { 'name/full': 'Edited here' } } }, '0']]);
    engine.setSession(withoutShare(session));
    engine.setOnline(true);
    await engine.requestSync();
    expect(tablesHolding(db, SHARED)).toEqual(['contact_conflict']);
    expect(await engine.areaCall('contacts.conflicts', undefined)).toMatchObject([
      { jmap: SHARED, recordId: 's1', kind: 'gone', local: { op: 'update', payload: { 'name/full': 'Edited here' } } },
    ]);
    expect(rows(db, 'contact_card')).toBe(1);
    expect(rows(db, 'contact_card_book')).toBe(1);
  });

  it('leaves no files behind, kept contents included', async () => {
    const server = new FakeFiles();
    server.addFile('own.txt');
    const file = server.addFile('team.txt', null, 10, {}, SHARED);
    const session = sessionWith(FILES);
    const { db, engine } = engineFor(server, session);
    await engine.requestSync();
    await engine.areaCall('files.pin', { jmap: SHARED, id: file.id });
    await engine.requestSync();
    expect(tablesHolding(db, SHARED)).toContain('file_blob');
    engine.setSession(withoutShare(session));
    await engine.requestSync();
    expect(tablesHolding(db, SHARED)).toEqual([]);
    expect(rows(db, 'file_node')).toBe(1);
  });

  it('leaves no mail behind, but keeps a draft that is only on this device', async () => {
    // The fake has one set of messages, which every account shows.
    const server = new FakeJmap();
    for (let i = 0; i < 3; i += 1) server.addEmail();
    const session = sessionWith(MAIL);
    const { db, engine } = engineFor(server, session);
    await engine.requestSync();
    const [local] = db.all<{ id: string }>('SELECT id FROM email WHERE jmap = ? LIMIT 1', [SHARED]);
    db.run("INSERT INTO draft_pending (local_id, jmap, seq, create_json, message_id, created_at) VALUES (?, ?, 1, '{}', 'm@x', 0)", [local.id, SHARED]);
    engine.setSession(withoutShare(session));
    await engine.requestSync();
    expect(db.all('SELECT id FROM email WHERE jmap = ?', [SHARED])).toEqual([{ id: local.id }]);
    expect(rows(db, 'email')).toBe(4);
    expect(rows(db, 'email_body')).toBe(4);
    expect(tablesHolding(db, SHARED)).not.toContain('sync_state');
    expect(tablesHolding(db, SHARED)).not.toContain('object');
  });

  it('keeps a draft saved while a large share is being removed', async () => {
    const server = new FakeJmap();
    // More than one batch.
    for (let i = 0; i < 210; i += 1) server.addEmail();
    const session = sessionWith(MAIL);
    const { db, engine } = engineFor(server, session);
    await engine.requestSync();
    const left = () => db.all<{ id: string }>('SELECT id FROM email WHERE jmap = ?', [SHARED]);
    expect(left()).toHaveLength(210);
    let draft: string | undefined;
    const transaction = db.transaction.bind(db);
    db.transaction = (work) => {
      const result = transaction(work);
      const rest = left();
      if (!draft && rest.length < 210) {
        draft = rest[0].id;
        db.run("INSERT INTO draft_pending (local_id, jmap, seq, create_json, message_id, created_at) VALUES (?, ?, 1, '{}', 'm@x', 0)", [draft, SHARED]);
      }
      return result;
    };
    engine.setSession(withoutShare(session));
    await engine.requestSync();
    expect(draft).toBeDefined();
    expect(left()).toEqual([{ id: draft }]);
  });
});

describe('a session that is not whole', () => {
  it.each<[string, (session: StoreSession) => unknown]>([
    ['no accounts at all', (session) => ({ ...session, accounts: {}, primaryAccounts: {} })],
    ['no main account named', (session) => ({ ...withoutShare(session), primaryAccounts: {} })],
    ['its main account missing', (session) => ({ ...session, accounts: { elsewhere: session.accounts[SHARED] } })],
    ['no list of main accounts', (session) => ({ ...withoutShare(session), primaryAccounts: undefined })],
  ])('takes nothing away: %s', async (_name, broken) => {
    const { db, engine, session } = await sharedContacts();
    const before = db.all('SELECT * FROM contact_card ORDER BY rowid');
    engine.setSession(broken(session) as StoreSession);
    await engine.requestSync();
    expect(db.all('SELECT * FROM contact_card ORDER BY rowid')).toEqual(before);
  });

  // Another tab, or this one before the share was made: its session is whole but old.
  it.each<[string, (server: FakeContacts, session: StoreSession) => StoreSession]>([
    ['it is older than the one the server has now', (server, session) => {
      server.sessionState = 'session2';
      return session;
    }],
    ['it has no state to compare', (_server, session) => ({ ...session, state: undefined })],
    ['the server names no state', (server, session) => {
      server.sessionState = undefined;
      return session;
    }],
    ['the server is too busy to say', (server, session) => {
      server.busyNext = 1000;
      return session;
    }],
  ])('takes nothing away, unsent edits included: %s', async (_name, prepare) => {
    const { db, engine, session, server } = await sharedContacts();
    engine.setOnline(false);
    await engine.answer([['ContactCard/set', { accountId: SHARED, update: { s1: { 'name/full': 'Edited here' } } }, '0']]);
    engine.setSession(prepare(server, withoutShare(session)));
    engine.setOnline(true);
    await engine.requestSync();
    expect(tablesHolding(db, SHARED)).toContain('contact_card');
    expect(tablesHolding(db, SHARED)).not.toContain('contact_conflict');
  });

  it('is asked about only when there is something to take away', async () => {
    const { engine, session, server } = await sharedContacts();
    const echoes = () => server.calls.filter(([name]) => name === 'Core/echo').length;
    expect(echoes()).toBe(0);
    engine.setSession(withoutShare(session));
    await engine.requestSync();
    await engine.requestSync();
    expect(echoes()).toBe(1);
  });

  it('takes nothing away while the server cannot be reached', async () => {
    const { db, engine } = await sharedContacts();
    engine.setOnline(false);
    await engine.requestSync();
    expect(tablesHolding(db, SHARED)).toContain('contact_card');
  });
});
