import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_METADATA_ENTRY_BYTES, MetadataChangedError, MetadataPatchError, MetadataTooLargeError, metadataValueBytes,
} from '@/lib/jmap/bulwark-metadata';
import { OWN_TAGS_KEY, readOwnTags } from '@/lib/own-tags-storage';
import { saveTagEdit } from '@/lib/rename-tag';
import { forgetSignedOutCopies } from '@/lib/login-leftovers';
import { purgeSignedOutData } from '@/lib/sign-out-cleanup';
import { useAuthStore } from '@/stores/auth-store';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_KEYWORDS, type KeywordDefinition } from '@/stores/settings-keywords';
import { DEFAULT_SETTINGS } from '@/stores/settings-state';
import { useSettingsStore } from '@/stores/settings-store';
import { forgetTagsOf, onOwnTagsRefused, resetSharedTags, takeOwnTagsFromBrowser } from '@/stores/shared-tags-store';
import { addOwnTag, changeOwnTags, loadOwnTags, ownTags, removeOwnTag, updateOwnTag } from '../own-tags';
import { moveBrowserList, startOwnTags } from '../own-tags-sync';

vi.mock('@/hooks/use-config', async (original) => ({ ...await original<object>(), getCachedConfig: () => ({ settingsSyncEnabled: false }) }));

type Entry = Record<string, unknown>;
type Namespace = { tags: Record<string, Entry>; deleted?: Record<string, number> } | null;

/** One account's Inbox metadata, as Stalwart 1.0.3 to 1.4.0 keep it. */
class FakeAccount {
  namespace: Namespace = null;
  state = 1;
  offline = false;
  advertised = true;
  /** Runs once between a read and the write that follows it. */
  beforeWrite: (() => void) | null = null;
  writes: Array<Array<{ path: string[]; value: unknown }>> = [];
  constructor(readonly id: string) {}

  write(patches: Array<{ path: string[]; value: unknown }>): void {
    let next = structuredClone(this.namespace) as Entry | null;
    for (const { path, value } of patches) {
      if (path.length === 0) { next = value as Entry; continue; }
      let parent = next;
      for (const segment of path.slice(0, -1)) parent = (parent?.[segment] ?? null) as Entry | null;
      if (!parent) throw new MetadataPatchError('A parent of the patched value does not exist');
      if (value === null) delete parent[path.at(-1)!];
      else parent[path.at(-1)!] = value;
    }
    if (metadataValueBytes(next) > MAX_METADATA_ENTRY_BYTES) throw new MetadataTooLargeError('exceeds the maximum');
    this.namespace = structuredClone(next) as Namespace;
    this.state += 1;
  }

  client = {
    getAccountId: () => this.id,
    advertisesBulwarkMetadata: () => this.advertised,
    supportsBulwarkMetadata: () => this.advertised,
    discoverKeywords: vi.fn(),
    getBulwarkMetadata: vi.fn(async () => {
      if (this.offline) return null;
      const read = this.namespace ? { tags: structuredClone(this.namespace) } : {};
      this.reads.set(read, this.state);
      return read;
    }),
    patchBulwarkMetadata: vi.fn(async (_id: string, _key: string, patches: Array<{ path: string[]; value: unknown }>, options?: { since?: object }) => {
      if (this.offline) throw new TypeError('Failed to fetch');
      this.beforeWrite?.();
      this.beforeWrite = null;
      if (options?.since && this.reads.get(options.since) !== this.state) throw new MetadataChangedError();
      this.writes.push(patches);
      this.write(patches);
      return { newState: `s${this.state}` };
    }),
  };
  private reads = new WeakMap<object, number>();
}

const ANNA = 'anna@example.org';
const BEN = 'ben@example.org';
const CLIENTS = { id: 'clients', label: 'Clients', color: 'teal' };
const INVOICES = { id: 'invoices', label: 'Invoices', color: 'amber' };

let anna: FakeAccount;
let ben: FakeAccount;
let stop: () => void;

const settings = () => useSettingsStore.getState();
const names = (login?: string) => ownTags(login).map((tag) => tag.label);
const serverNames = (account: FakeAccount) => Object.values(account.namespace?.tags ?? {}).map((tag) => tag.label);
const settled = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

function signIn(active: string) {
  useAuthStore.setState({
    activeAccountId: active,
    client: (active === ANNA ? anna : ben).client as never,
    getClientForAccount: ((id: string) => (id === ANNA ? anna.client : id === BEN ? ben.client : undefined)) as never,
  });
}

/** The list a person made in this browser, or with `chosen` false the one everybody starts with. */
function browserList(tags: KeywordDefinition[], chosen = true) {
  useSettingsStore.setState({ emailKeywords: tags, emailKeywordsMoved: {}, explicitSettings: chosen ? ['emailKeywords'] : [] });
}

async function start(login = ANNA) {
  loadOwnTags(login);
  await settled();
  moveBrowserList();
  await settled();
}

/** The page is loaded again: what isn't in browser storage is gone. */
function reload() {
  stop();
  resetSharedTags();
  takeOwnTagsFromBrowser();
  stop = startOwnTags();
}

beforeEach(() => {
  localStorage.clear();
  resetSharedTags();
  anna = new FakeAccount('a');
  ben = new FakeAccount('a');
  useSettingsStore.setState({ ...DEFAULT_SETTINGS });
  usePolicyStore.setState({ loaded: true });
  signIn(ANNA);
  stop = startOwnTags();
});
afterEach(() => {
  stop();
  usePolicyStore.setState({ policy: { ...usePolicyStore.getState().policy, defaults: {}, features: { ...usePolicyStore.getState().policy.features, customKeywordsEnabled: true } } });
  vi.useRealTimers();
});

describe('where the tags are', () => {
  it('shows the account\'s copy and leaves this browser\'s list as it was', async () => {
    browserList(DEFAULT_KEYWORDS, false);
    anna.namespace = { tags: { b: { label: 'Second', color: 'red', position: 2000 }, a: { label: 'First', color: 'blue', position: 1000 }, z: { label: 'From the phone', color: 'red' } } };
    await start();
    expect(names()).toEqual(['First', 'Second', 'From the phone']);
    updateOwnTag('a', { color: 'green' });
    await settled();
    expect(anna.writes).toEqual([[{ path: ['tags', 'a', 'color'], value: 'green' }]]);
    expect(settings().emailKeywords).toEqual(DEFAULT_KEYWORDS);
  });

  it('shows no tags when the person deleted all of them', async () => {
    anna.namespace = { tags: {} };
    await start();
    expect(ownTags()).toEqual([]);
  });

  it('keeps using this browser\'s list where the server keeps no metadata', async () => {
    anna.advertised = false;
    browserList([CLIENTS]);
    await start();
    addOwnTag(INVOICES);
    await settled();
    expect(names()).toEqual(['Clients', 'Invoices']);
    expect(settings().emailKeywords).toEqual([CLIENTS, INVOICES]);
    expect(anna.client.getBulwarkMetadata).not.toHaveBeenCalled();
  });

  it('writes the whole list with the first change of an account that has none', async () => {
    browserList(DEFAULT_KEYWORDS, false);
    await start();
    expect(anna.writes).toEqual([]);
    updateOwnTag('red', { label: 'Urgent' });
    expect(names()[0]).toBe('Urgent');
    await settled();
    expect(serverNames(anna)).toEqual(['Urgent', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple', 'Pink']);
    expect(settings().emailKeywords).toEqual(DEFAULT_KEYWORDS);
  });

  it('writes a copy again that is gone from the account as a whole', async () => {
    anna.namespace = { tags: { clients: { label: 'Clients', color: 'teal' } } };
    await start();
    anna.namespace = null;
    reload();
    await start();
    expect(serverNames(anna)).toEqual(['Clients']);
  });
});

describe('several accounts', () => {
  it('each has its own, also with the same JMAP account id', async () => {
    anna.namespace = { tags: { clients: { label: 'Clients', color: 'teal' } } };
    ben.namespace = { tags: { clients: { label: 'Billing', color: 'red' } } };
    await start(ANNA);
    await start(BEN);
    addOwnTag(INVOICES, BEN);
    await settled();
    expect(names(ANNA)).toEqual(['Clients']);
    expect(names(BEN)).toEqual(['Billing', 'Invoices']);
    expect(anna.writes).toEqual([]);
    expect(serverNames(ben)).toEqual(['Billing', 'Invoices']);
  });

  it('a list goes into one account only', async () => {
    browserList([CLIENTS]);
    await start(ANNA);
    signIn(BEN);
    await start(BEN);
    expect(serverNames(anna)).toEqual(['Clients']);
    expect(ben.namespace).toBeNull();
    // The other account goes on showing it.
    expect(names(BEN)).toEqual(['Clients']);
  });

  it('a tag made for an account that keeps none doesn\'t end up in the other', async () => {
    browserList([CLIENTS]);
    await start(ANNA);
    ben.advertised = false;
    signIn(BEN);
    await start(BEN);
    addOwnTag(INVOICES);
    signIn(ANNA);
    await start(ANNA);
    expect(serverNames(anna)).toEqual(['Clients']);
    signIn(BEN);
    expect(names()).toEqual(['Clients', 'Invoices']);
  });

  it('starts over when the address belongs to another account now', async () => {
    anna.namespace = { tags: { clients: { label: 'Clients', color: 'teal' } } };
    await start();
    reload();
    anna = new FakeAccount('another');
    signIn(ANNA);
    await start();
    expect(anna.namespace).toBeNull();
    expect(names()).toEqual(DEFAULT_KEYWORDS.map((tag) => tag.label));
  });
});

describe('the list this browser had', () => {
  it('moves as it is into an account without tags, once', async () => {
    browserList([INVOICES, { ...CLIENTS, visibility: 'hide', addedBy: 'crm' }]);
    await start();
    expect(anna.namespace!.tags).toEqual({
      invoices: { label: 'Invoices', color: 'amber', position: 1000 },
      clients: { label: 'Clients', color: 'teal', visibility: 'hide', addedBy: 'crm', position: 2000 },
    });
    expect(ownTags()).toEqual([INVOICES, { ...CLIENTS, visibility: 'hide', addedBy: 'crm' }]);
    expect(settings().emailKeywordsMoved).toEqual({ invoices: true, clients: true });
    expect(anna.writes).toHaveLength(1);
  });

  it.each([
    ['nobody chose', () => browserList([CLIENTS], false)],
    ['is the stock one', () => browserList(DEFAULT_KEYWORDS)],
    ['is the admin\'s', () => {
      browserList([CLIENTS]);
      usePolicyStore.setState({ policy: { ...usePolicyStore.getState().policy, defaults: { emailKeywords: [CLIENTS] } } });
    }],
  ])('stays when it %s', async (_name, setUp) => {
    setUp();
    await start();
    expect(anna.writes).toEqual([]);
  });

  it('adds only what the account doesn\'t have, behind the others', async () => {
    anna.namespace = { tags: { clients: { label: 'Customers', color: 'red', position: 1000 } } };
    browserList([INVOICES, CLIENTS]);
    await start();
    expect(ownTags()).toEqual([{ id: 'clients', label: 'Customers', color: 'red' }, INVOICES]);
  });

  it('doesn\'t bring back a tag that was deleted in another browser before this one came', async () => {
    anna.namespace = { tags: { clients: { label: 'Clients', color: 'teal' } }, deleted: { invoices: 1_767_000_000 } };
    browserList([CLIENTS, INVOICES]);
    await start();
    expect(serverNames(anna)).toEqual(['Clients']);
    expect(names()).toEqual(['Clients']);
  });

  it('doesn\'t bring back a tag deleted after it moved, by a client that leaves no note', async () => {
    browserList([CLIENTS, INVOICES]);
    await start();
    delete anna.namespace!.tags.invoices;
    anna.namespace!.deleted = {};
    reload();
    await start();
    expect(serverNames(anna)).toEqual(['Clients']);
  });

  it('takes along what an older version added to it since', async () => {
    browserList([CLIENTS]);
    await start();
    settings().setEmailKeywords([CLIENTS, INVOICES]);
    await settled();
    reload();
    await start();
    expect(serverNames(anna)).toEqual(['Clients', 'Invoices']);
  });

  it('keeps the tags of both browsers when they move at the same moment', async () => {
    browserList([CLIENTS]);
    anna.beforeWrite = () => anna.write([{ path: [], value: { tags: { invoices: { label: 'Invoices', color: 'amber', position: 1000 } }, deleted: {} } }]);
    await start();
    expect(serverNames(anna)).toEqual(['Invoices', 'Clients']);
    expect(names()).toEqual(['Invoices', 'Clients']);
  });

  it('stays in this browser when the account has no room for it, and can still be changed', async () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ id: `tag-number-${i}`, label: `Tag number ${i}`, color: 'blue' }));
    browserList(many);
    await start();
    expect(anna.writes).toEqual([]);
    updateOwnTag('tag-number-3', { label: 'Three' });
    expect(ownTags()).toHaveLength(200);
    expect(names()[3]).toBe('Three');
  });
});

describe('changes', () => {
  beforeEach(async () => {
    anna.namespace = { tags: { clients: { label: 'Clients', color: 'teal', position: 1000 }, invoices: { label: 'Invoices', color: 'amber', position: 2000 }, later: { label: 'Later', color: 'blue', position: 3000 } }, deleted: {} };
    await start();
  });

  it('a new place is one patch, and an edit elsewhere of the same tag stays', async () => {
    anna.write([{ path: ['tags', 'later', 'label'], value: 'Someday' }]);
    changeOwnTags(([clients, invoices, later]) => [clients, later, invoices]);
    await settled();
    expect(anna.writes).toEqual([[{ path: ['tags', 'invoices', 'position'], value: 4000 }]]);
    expect(names()).toEqual(['Clients', 'Later', 'Invoices']);
    expect(anna.namespace!.tags.later.label).toBe('Someday');
  });

  it('a tag deleted elsewhere stays deleted when this browser edits it', async () => {
    anna.write([{ path: ['tags', 'invoices'], value: null }]);
    updateOwnTag('invoices', { color: 'red' });
    updateOwnTag('clients', { color: 'red' });
    await settled();
    expect(serverNames(anna)).toEqual(['Clients', 'Later']);
    expect(ownTags().map(({ id, color }) => [id, color])).toEqual([['clients', 'red'], ['later', 'blue']]);
  });

  it('notes a deleted tag, and forgets the note when it comes back', async () => {
    const [, invoices] = ownTags();
    removeOwnTag('invoices');
    await settled();
    expect(anna.namespace!.deleted).toEqual({ invoices: expect.any(Number) });
    changeOwnTags(([first, ...rest]) => [first, invoices, ...rest]);
    await settled();
    expect(anna.namespace!.deleted).toEqual({});
    expect(names()).toEqual(['Clients', 'Invoices', 'Later']);
  });

  it('made without a connection show, survive a reload and go up with the next good read', async () => {
    anna.offline = true;
    addOwnTag({ id: 'new', label: 'New', color: 'red' });
    removeOwnTag('later');
    await settled();
    reload();
    expect(names()).toEqual(['Clients', 'Invoices', 'New']);
    await start();
    expect(names()).toEqual(['Clients', 'Invoices', 'New']);
    anna.offline = false;
    window.dispatchEvent(new Event('online'));
    await settled();
    expect(serverNames(anna)).toEqual(['Clients', 'Invoices', 'New']);
    expect(readOwnTags()[ANNA].pending).toEqual([]);
  });

  it('that don\'t fit are turned down, and nothing else is lost', async () => {
    const told = vi.fn();
    const end = onOwnTagsRefused(told);
    const many = Array.from({ length: 200 }, (_, i) => ({ id: `tag-number-${i}`, label: `Tag number ${i}`, color: 'blue' }));
    expect(changeOwnTags((tags) => [...tags, ...many])).toBe(false);
    await settled();
    expect(told).toHaveBeenCalledWith(ANNA);
    expect(names()).toEqual(['Clients', 'Invoices', 'Later']);
    expect(anna.writes).toEqual([]);
    end();
  });
});

describe('a rename that changes the id', () => {
  it('touches no message when the account has no room for the new name', async () => {
    const tags = Object.fromEntries(Array.from({ length: 118 }, (_, i) => [`tag-number-${i}`, { label: `Tag number ${i}`, color: 'blue', position: i }]));
    anna.namespace = { tags, deleted: {} };
    await start();
    const migrateKeyword = vi.fn();
    const label = 'a very long name '.repeat(14).trim();
    const result = await saveTagEdit({ ...anna.client, migrateKeyword } as never, 'tag-number-1', { id: label.replaceAll(' ', '-'), label, color: 'blue' });
    expect(result.ok).toBe(false);
    expect(migrateKeyword).not.toHaveBeenCalled();
    expect(names()[1]).toBe('Tag number 1');
  });
});

describe('tags set by the admin', () => {
  it('everyone sees the admin\'s, and the account is neither read nor written', async () => {
    const { policy } = usePolicyStore.getState();
    usePolicyStore.setState({ policy: { ...policy, defaults: { emailKeywords: [INVOICES] }, features: { ...policy.features, customKeywordsEnabled: false } } });
    anna.namespace = { tags: { clients: { label: 'Clients', color: 'teal' } } };
    browserList([CLIENTS]);
    await start();
    expect(ownTags()).toEqual([INVOICES]);
    expect(addOwnTag(CLIENTS)).toBe(false);
    await settled();
    expect(anna.client.getBulwarkMetadata).not.toHaveBeenCalled();
    expect(anna.writes).toEqual([]);
  });
});

describe('signing out', () => {
  it('leaves nothing of the tags the server has, and keeps unsent ones for the next sign-in', async () => {
    anna.namespace = { tags: { clients: { label: 'Clients', color: 'teal' } }, deleted: {} };
    await start();
    expect(localStorage.getItem(OWN_TAGS_KEY)).toContain('Clients');
    forgetTagsOf(ANNA);
    forgetSignedOutCopies(ANNA);
    expect(localStorage.getItem(OWN_TAGS_KEY)).toBeNull();

    await start();
    anna.offline = true;
    addOwnTag(INVOICES);
    await settled();
    forgetTagsOf(ANNA);
    forgetSignedOutCopies(ANNA);
    expect(localStorage.getItem(OWN_TAGS_KEY)).not.toContain('Clients');
    anna.offline = false;
    await start();
    expect(serverNames(anna)).toEqual(['Clients', 'Invoices']);
  });

  it('of everyone takes this browser\'s list too, when an account keeps it', async () => {
    browserList([CLIENTS]);
    await start();
    purgeSignedOutData();
    expect(settings().emailKeywords).toEqual(DEFAULT_KEYWORDS);
    expect(JSON.stringify({ ...localStorage })).not.toContain('Clients');
  });

  it('of everyone leaves a list that is nowhere else', async () => {
    anna.advertised = false;
    browserList([CLIENTS]);
    await start();
    purgeSignedOutData();
    expect(settings().emailKeywords).toEqual([CLIENTS]);
  });
});
