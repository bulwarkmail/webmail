import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as metadata from '@/lib/jmap/bulwark-metadata';
import {
  MAX_METADATA_ENTRY_BYTES, MetadataChangedError, MetadataPatchError, MetadataRefusedError, MetadataTooLargeError, MetadataUnsupportedError, metadataValueBytes,
} from '@/lib/jmap/bulwark-metadata';
import { moveBeside } from '@/lib/offline/beside-store';
import { SET_ASIDE_PREFIX } from '@/lib/offline/state';
import { OWN_TAGS_KEY, joinOwnTags, readOwnTags } from '@/lib/own-tags-storage';
import { emitPushStateChange } from '@/lib/push-events';
import { saveTagEdit } from '@/lib/rename-tag';
import { forgetSignedOutCopies } from '@/lib/login-leftovers';
import { purgeSignedOutData } from '@/lib/sign-out-cleanup';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_KEYWORDS, type KeywordDefinition } from '@/stores/settings-keywords';
import { noteSettingsSyncOffered, setShownSettingsOwner, settleSettingsLoad } from '@/stores/settings-owner';
import { DEFAULT_SETTINGS } from '@/stores/settings-state';
import { useSettingsStore } from '@/stores/settings-store';
import { clients } from '../auth/connected-clients';
import { leaveSignedOutElsewhere } from '../auth/signed-out-elsewhere';
import { flushOwnTags, forgetTagsOf, onOwnTagsRefused, resetSharedTags, takeOwnTagsFromBrowser } from '@/stores/shared-tags-store';
import { addOwnTag, changeOwnTags, loadOwnTags, ownTags, removeOwnTag, updateOwnTag } from '../own-tags';
import { moveBrowserList, startOwnTags } from '../own-tags-sync';

const config = vi.hoisted(() => ({ settingsSyncEnabled: false }));
vi.mock('@/hooks/use-config', async (original) => ({ ...await original<object>(), getCachedConfig: () => config }));

/** With settings sync each login has a browser list of its own; `shown` says whose settings are here. */
function settingsSync(on: boolean, shown: string | null = null) {
  config.settingsSyncEnabled = on;
  noteSettingsSyncOffered(on);
  setShownSettingsOwner(shown);
  if (shown) settleSettingsLoad(shown, 'copy');
}

type Entry = Record<string, unknown>;
type Namespace = { tags: Record<string, Entry>; deleted?: Record<string, number> } | null;

/** One account's Inbox metadata, as Stalwart 1.0.3 to 1.4.0 keep it. */
class FakeAccount {
  namespace: Namespace = null;
  state = 1;
  offline = false;
  /** Reads work, and no write gets through. */
  noWrites = false;
  advertised = true;
  /** Runs once between a read and the write that follows it. */
  beforeWrite: (() => void) | null = null;
  /** The server takes the next write, and its answer is lost. */
  loseAnswer = false;
  /** What else is in the mailbox's metadata. */
  others: Record<string, unknown> = {};
  /** What this server lets the entry take, below our own limit. */
  limit = MAX_METADATA_ENTRY_BYTES;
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
    if (metadataValueBytes(next) > this.limit) throw new MetadataTooLargeError('exceeds the maximum');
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
      const read = { ...this.others, ...(this.namespace ? { tags: structuredClone(this.namespace) } : {}) };
      this.reads.set(read, this.state);
      return read;
    }),
    patchBulwarkMetadata: vi.fn(async (_id: string, _key: string, patches: Array<{ path: string[]; value: unknown }>, options?: { since?: object }) => {
      if (this.offline || this.noWrites) throw new TypeError('Failed to fetch');
      this.beforeWrite?.();
      this.beforeWrite = null;
      if (options?.since && this.reads.get(options.since) !== this.state) throw new MetadataChangedError();
      this.writes.push(patches);
      this.write(patches);
      if (this.loseAnswer) {
        this.loseAnswer = false;
        throw new TypeError('Failed to fetch');
      }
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
  usePolicyStore.setState({ loaded: true, partial: false, missing: false, subjectPending: false });
  useAccountStore.setState({ accounts: [ANNA, BEN].map((id) => ({ id, username: id, serverUrl: 'https://mail.example.org' })) as AccountEntry[] });
  settingsSync(false);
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

  it('is out of memory once its storage was set aside', async () => {
    anna.namespace = { tags: { secret: { label: 'Secret', color: 'red' } } };
    await start();
    // The new one isn't connected yet when what was here is set aside.
    useAuthStore.setState({ client: null, getClientForAccount: (() => undefined) as never });
    await moveBeside(ANNA, `${SET_ASIDE_PREFIX}x`);
    expect(readOwnTags()[ANNA]).toBeUndefined();
    expect(names()).toEqual(DEFAULT_KEYWORDS.map((tag) => tag.label));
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
    expect(readOwnTags()[ANNA][0].pending).toEqual([]);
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

  describe('in another tab', () => {
    beforeEach(async () => {
      anna.namespace = { tags: { clients: { label: 'Clients', color: 'teal' } }, deleted: {} };
      await start();
      anna.offline = true;
      addOwnTag(INVOICES);
      await settled();
      expect(localStorage.getItem(OWN_TAGS_KEY)).toContain('Clients');
    });
    /** This tab writes once more: an answer that was on its way. */
    const writeAgain = async () => {
      heard();
      window.dispatchEvent(new Event('online'));
      await settled();
    };

    it('of this login puts nothing back, and what waits stays', async () => {
      // As the other tab leaves it: the account list first, then the tags.
      const registry = JSON.parse(localStorage.getItem('account-registry')!);
      registry.state.accounts = registry.state.accounts.filter((account: { id: string }) => account.id !== ANNA);
      localStorage.setItem('account-registry', JSON.stringify(registry));
      forgetSignedOutCopies(ANNA);
      await writeAgain();
      expect(localStorage.getItem(OWN_TAGS_KEY)).not.toContain('Clients');
      expect(localStorage.getItem(OWN_TAGS_KEY)).toContain('Invoices');
    });

    it('of this login clears it here too, when its entry stays in the list', async () => {
      // An entry from before sign-ins had an id: nothing tells that it is gone.
      signIn(BEN);
      useAuthStore.setState({ isAuthenticated: true });
      clients.set(ANNA, { disconnect: vi.fn() } as never);
      expect(localStorage.getItem(OWN_TAGS_KEY)).toContain('Clients');
      vi.useFakeTimers();
      const left = leaveSignedOutElsewhere(useAuthStore.setState, useAuthStore.getState, ANNA);
      await vi.advanceTimersByTimeAsync(1_000);
      await left;
      useAuthStore.setState({ isAuthenticated: false });
      expect(localStorage.getItem(OWN_TAGS_KEY)).not.toContain('Clients');
      expect(localStorage.getItem(OWN_TAGS_KEY)).toContain('Invoices');
    });

    it('with its data kept for the next sign-in puts nothing back either', async () => {
      const registry = JSON.parse(localStorage.getItem('account-registry')!);
      for (const account of registry.state.accounts) if (account.id === ANNA) account.awaitingSignIn = true;
      localStorage.setItem('account-registry', JSON.stringify(registry));
      forgetSignedOutCopies(ANNA);
      await writeAgain();
      expect(localStorage.getItem(OWN_TAGS_KEY)).not.toContain('Clients');
      expect(localStorage.getItem(OWN_TAGS_KEY)).toContain('Invoices');
    });

    it('of everyone clears the same here, also what this one wrote meanwhile', async () => {
      forgetSignedOutCopies(ANNA);
      await writeAgain();
      window.dispatchEvent(new StorageEvent('storage', { key: 'bulwark:signed-out', newValue: '1' }));
      expect(names()).toEqual(DEFAULT_KEYWORDS.map((tag) => tag.label));
      await writeAgain();
      expect(localStorage.getItem(OWN_TAGS_KEY)).not.toContain('Clients');
      expect(localStorage.getItem(OWN_TAGS_KEY)).toContain('Invoices');
    });
  });

  const accounts = (...ids: string[]) => useAccountStore.setState({ accounts: ids.map((id) => ({ id, username: id, serverUrl: 'https://mail.example.org' })) as AccountEntry[] });

  it('of everyone takes this browser\'s list too, when an account keeps it', async () => {
    accounts(ANNA);
    browserList([CLIENTS]);
    await start();
    purgeSignedOutData();
    expect(settings().emailKeywords).toEqual(DEFAULT_KEYWORDS);
    expect(JSON.stringify({ ...localStorage })).not.toContain('Clients');
  });

  describe('with a second account that shows the list of this browser', () => {
    beforeEach(async () => {
      browserList([CLIENTS]);
      await start();
      signIn(BEN);
      await start(BEN);
      expect(names()).toEqual(['Clients']);
      expect(ben.namespace).toBeNull();
    });

    it('of everyone leaves the list for it', async () => {
      accounts();
      purgeSignedOutData();
      accounts(BEN);
      await start(BEN);
      expect(names()).toEqual(['Clients']);
    });

    it('leaves it also when the second account was signed out before the first', async () => {
      signIn(ANNA);
      accounts(ANNA);
      forgetTagsOf(BEN);
      forgetSignedOutCopies(BEN);
      reload();
      await start();
      accounts();
      purgeSignedOutData();
      accounts(BEN);
      signIn(BEN);
      await start(BEN);
      expect(names()).toEqual(['Clients']);
    });

    it('takes the list once the second account has tags of its own', async () => {
      addOwnTag(INVOICES);
      await settled();
      expect(serverNames(ben)).toEqual(['Clients', 'Invoices']);
      accounts();
      purgeSignedOutData();
      expect(settings().emailKeywords).toEqual(DEFAULT_KEYWORDS);
      expect(JSON.stringify({ ...localStorage })).not.toContain(BEN);
    });
  });

  it('of the account the settings were synced with leaves its list out of the account that stays', async () => {
    settingsSync(true, ANNA);
    localStorage.setItem('settings-sync-owner', ANNA);
    browserList([CLIENTS]);
    settingsSync(false);
    accounts(BEN);
    signIn(BEN);
    await start(BEN);
    expect(ben.writes).toEqual([]);
  });

  it('of everyone leaves a list that is nowhere else', async () => {
    anna.advertised = false;
    browserList([CLIENTS]);
    await start();
    purgeSignedOutData();
    expect(settings().emailKeywords).toEqual([CLIENTS]);
  });
});

// ─── What a second reader found ───────────────────────────────

const server = (tags: Record<string, Entry>, deleted: Record<string, number> = {}): Namespace => ({ tags, deleted });
const put = (id: string, label: string, color: string): Entry => ({ label, color, position: 1000 });
const inSeconds = (offset = 0) => Math.floor(Date.now() / 1000) + offset;
const heard = () => window.dispatchEvent(new StorageEvent('storage', { key: OWN_TAGS_KEY, storageArea: localStorage }));

/** Another tab of this browser: its own copy of every store, on the same storage and the same account. */
async function openTab() {
  vi.resetModules();
  // Both tabs know the errors the one server here throws.
  vi.doMock('@/lib/jmap/bulwark-metadata', () => metadata);
  const listen = vi.spyOn(window, 'addEventListener');
  const [auth, policy, accounts, owner, own, shared, settingsStore] = await Promise.all([
    import('@/stores/auth-store'), import('@/stores/policy-store'), import('@/stores/account-store'), import('@/stores/settings-owner'),
    import('../own-tags'), import('@/stores/shared-tags-store'), import('@/stores/settings-store'),
  ]);
  const listeners = listen.mock.calls.filter(([type]) => type === 'storage');
  listen.mockRestore();
  vi.doUnmock('@/lib/jmap/bulwark-metadata');
  settingsStore.useSettingsStore.setState({ ...DEFAULT_SETTINGS });
  policy.usePolicyStore.setState({ loaded: true });
  owner.noteSettingsSyncOffered(false);
  accounts.useAccountStore.setState({ accounts: useAccountStore.getState().accounts });
  auth.useAuthStore.setState({ activeAccountId: ANNA, client: anna.client as never, getClientForAccount: (() => anna.client) as never });
  own.loadOwnTags(ANNA);
  await settled();
  const close = () => {
    for (const [type, listener] of listeners) window.removeEventListener(type, listener);
    shared.resetSharedTags();
  };
  return { ...own, shown: () => own.ownTags().map((tag) => tag.label), close };
}

describe('two tabs of one browser', () => {
  beforeEach(async () => {
    anna.namespace = server({ a: put('a', 'A', 'red'), b: { ...put('b', 'B', 'red'), position: 2000 } });
    await start();
  });

  it('keep what each did without a connection, and send all of it once', async () => {
    const other = await openTab();
    anna.offline = true;
    addOwnTag({ id: 'one', label: 'One', color: 'blue' });
    other.addOwnTag({ id: 'two', label: 'Two', color: 'blue' });
    removeOwnTag('a');
    other.removeOwnTag('b');
    await settled();
    heard();
    expect(names().sort()).toEqual(['One', 'Two']);
    expect(other.shown().sort()).toEqual(['One', 'Two']);
    anna.offline = false;
    window.dispatchEvent(new Event('online'));
    await settled();
    expect(serverNames(anna).sort()).toEqual(['One', 'Two']);
    heard();
    expect(readOwnTags()[ANNA][0].pending).toEqual([]);
    expect(names().sort()).toEqual(['One', 'Two']);
    other.close();
  });

  it('put a change back that the other one wrote over, and nothing that was sent', async () => {
    anna.offline = true;
    addOwnTag({ id: 'mine', label: 'Mine', color: 'blue' });
    await settled();
    // The other tab hadn't seen it yet when it wrote its own.
    const all = readOwnTags();
    const theirs = { id: 'theirs', value: { label: 'Theirs', color: 'blue' }, at: inSeconds(), key: 'zz-other' };
    localStorage.setItem(OWN_TAGS_KEY, JSON.stringify({ [ANNA]: [{ ...all[ANNA][0], pending: [theirs] }] }));
    heard();
    expect(readOwnTags()[ANNA][0].pending.map((change) => change.id)).toEqual(['mine', 'theirs']);
    const old = localStorage.getItem(OWN_TAGS_KEY)!;
    anna.offline = false;
    window.dispatchEvent(new Event('online'));
    await settled();
    removeOwnTag('mine');
    await settled();
    // And one that still held the state from before writes it again.
    localStorage.setItem(OWN_TAGS_KEY, old);
    heard();
    await flushOwnTags(ANNA);
    expect(serverNames(anna).sort()).toEqual(['A', 'B', 'Theirs']);
  });

  it('agree on a change both sent at the same moment, and stop writing', async () => {
    anna.offline = true;
    addOwnTag({ id: 'one', label: 'One', color: 'blue' });
    await settled();
    const all = readOwnTags();
    const sentBy = (request: string) => {
      const [record] = all[ANNA];
      localStorage.setItem(OWN_TAGS_KEY, JSON.stringify({ [ANNA]: [{ ...record, pending: record.pending.map((change) => ({ ...change, tried: [request] })) }] }));
    };
    sentBy('r1');
    heard();
    sentBy('r2');
    const other = await openTab();
    heard();
    heard();
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    heard();
    expect(writes).not.toHaveBeenCalled();
    writes.mockRestore();
    expect(readOwnTags()[ANNA][0].pending[0].tried).toEqual(expect.arrayContaining(['r1', 'r2']));
    other.close();
  });

  it('both know that the server has no room, and stop writing', async () => {
    const other = await openTab();
    anna.limit = metadataValueBytes(anna.namespace);
    addOwnTag({ id: 'one', label: 'One', color: 'blue' });
    await settled();
    heard();
    heard();
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    heard();
    expect(writes).not.toHaveBeenCalled();
    writes.mockRestore();
    expect(readOwnTags()[ANNA][0].held).toBeDefined();
    other.close();
  });

  it('send what came in while a request was on its way', async () => {
    let answer!: () => void;
    const waits = new Promise<void>((resolve) => { answer = resolve; });
    anna.client.patchBulwarkMetadata.mockImplementationOnce(async (_id, _key, patches) => { await waits; anna.write(patches); return { newState: 'x' }; });
    addOwnTag({ id: 'one', label: 'One', color: 'blue' });
    await settled();
    const record = readOwnTags()[ANNA][0];
    localStorage.setItem(OWN_TAGS_KEY, JSON.stringify({ [ANNA]: [{ ...record, pending: [...record.pending, { id: 'two', value: { label: 'Two', color: 'blue' }, at: inSeconds(), key: 'zz' }] }] }));
    heard();
    answer();
    await settled();
    expect(serverNames(anna)).toEqual(['A', 'B', 'One', 'Two']);
  });
});

describe('a tab that is gone in the middle of a send', () => {
  const NEW = { id: 'new', label: 'New', color: 'blue' };
  beforeEach(async () => {
    anna.namespace = server({ a: put('a', 'A', 'red') });
    await start();
  });
  const patches = () => anna.client.patchBulwarkMetadata.mock.calls.length;
  /** The other tab's request is on its way when that tab is closed; `arrives` says whether the server took it. */
  async function closedOnTheWay(arrives: boolean) {
    const other = await openTab();
    anna.client.patchBulwarkMetadata.mockImplementationOnce(async (_id, _key, sent) => {
      // What is in storage by now is all that is left of it.
      expect(readOwnTags()[ANNA][0].pending).toEqual([expect.objectContaining({ id: 'new', tried: [expect.any(String)] })]);
      if (arrives) anna.write(sent);
      return new Promise<never>(() => {});
    });
    other.addOwnTag(NEW);
    await settled();
    other.close();
  }

  it('has its change sent by the one that is left', async () => {
    await closedOnTheWay(false);
    vi.useFakeTimers();
    heard();
    heard();
    const before = patches();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(patches()).toBe(before);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(serverNames(anna)).toEqual(['A', 'New']);
    expect(patches()).toBe(before + 1);
  });

  it('has a change sent by the one that is left that this one knew, too', async () => {
    // There was no room for it at first, and both tabs keep it.
    anna.limit = metadataValueBytes(anna.namespace);
    addOwnTag(NEW);
    await settled();
    expect(readOwnTags()[ANNA][0].held).toBeDefined();
    anna.limit = MAX_METADATA_ENTRY_BYTES;
    // The other one sent it, the server took it, and somebody renamed it since.
    const all = readOwnTags();
    const [change] = all[ANNA][0].pending;
    anna.write([{ path: ['tags', 'new'], value: { ...put('new', 'Important', 'green'), made: change.at } }]);
    all[ANNA][0].pending = [{ ...change, tried: ['zz-other'] }];
    localStorage.setItem(OWN_TAGS_KEY, JSON.stringify(all));
    vi.useFakeTimers();
    heard();
    addOwnTag(CLIENTS);
    await settled();
    expect(serverNames(anna)).toEqual(['A', 'Important', 'Clients']);
  });

  it.each([
    ['', false],
    [', nor when an earlier request got no answer', true],
  ])('doesn\'t wake the other one again and again when the server says no%s', async (_name, isEarlier) => {
    const other = await openTab();
    vi.useFakeTimers();
    let tries = 0;
    anna.client.patchBulwarkMetadata.mockImplementation(async () => {
      tries++;
      await new Promise((resolve) => { setTimeout(resolve, 1_500); });
      if (isEarlier && tries === 1) throw new TypeError('Failed to fetch');
      throw new MetadataRefusedError('forbidden', 'no');
    });
    addOwnTag(NEW);
    for (let i = 0; i < 50; i++) {
      await vi.advanceTimersByTimeAsync(1_000);
      heard();
    }
    expect(tries).toBeLessThanOrEqual(3);
    other.close();
  });

  it('leaves what others made of the tag since alone, also when the next change here comes at once', async () => {
    await closedOnTheWay(true);
    anna.write([{ path: ['tags', 'new', 'label'], value: 'Important' }]);
    heard();
    addOwnTag(CLIENTS);
    await settled();
    expect(serverNames(anna)).toEqual(['A', 'Important', 'Clients']);
  });
});

describe('a change made before the organisation\'s word is there', () => {
  it('waits and shows, and doesn\'t go into this browser\'s list', async () => {
    usePolicyStore.setState({ loaded: false });
    anna.namespace = server({ clients: put('clients', 'Clients', 'teal') });
    useSettingsStore.setState({ emailKeywordsMoved: { red: true } });
    addOwnTag(INVOICES);
    await settled();
    expect(names()).toContain('Invoices');
    expect(settings().emailKeywords).toEqual(DEFAULT_KEYWORDS);
    expect(settings().emailKeywordsMoved).toEqual({ red: true });
    expect(anna.client.getBulwarkMetadata).not.toHaveBeenCalled();
    usePolicyStore.setState({ loaded: true });
    await settled();
    expect(serverNames(anna)).toEqual(['Clients', 'Invoices']);
    expect(names()).toEqual(['Clients', 'Invoices']);
  });

  it.each([['the public part', { partial: true }], ['no scope for this login yet', { subjectPending: true }]])('reads and writes nothing with %s', async (_name, state) => {
    browserList([CLIENTS]);
    const { rawPolicy } = usePolicyStore.getState();
    usePolicyStore.setState({ ...state, rawPolicy: { ...rawPolicy, scopes: [{ id: 's' }] } as never });
    await start();
    expect(anna.client.getBulwarkMetadata).not.toHaveBeenCalled();
    usePolicyStore.setState({ partial: false, subjectPending: false, rawPolicy });
    await settled();
    expect(serverNames(anna)).toEqual(['Clients']);
  });

  it('starts when a scope turns own tags on after all', async () => {
    const { policy } = usePolicyStore.getState();
    usePolicyStore.setState({ policy: { ...policy, features: { ...policy.features, customKeywordsEnabled: false } } });
    anna.namespace = server({ clients: put('clients', 'Clients', 'teal') });
    await start();
    expect(anna.client.getBulwarkMetadata).not.toHaveBeenCalled();
    usePolicyStore.setState({ policy });
    await settled();
    expect(names()).toEqual(['Clients']);
  });
});

describe('when the organisation\'s word comes late', () => {
  const { policy } = usePolicyStore.getState();
  const notAllowed = { policy: { ...policy, features: { ...policy.features, customKeywordsEnabled: false } } };

  it('and the admin sets the tags, what waited is dropped', async () => {
    usePolicyStore.setState({ loaded: false });
    // All of it in the same millisecond.
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    addOwnTag(CLIENTS);
    await settled();
    expect(localStorage.getItem(OWN_TAGS_KEY)).toContain('Clients');
    usePolicyStore.setState({ loaded: true, ...notAllowed });
    await settled();
    expect(localStorage.getItem(OWN_TAGS_KEY)).toBeNull();
    usePolicyStore.setState({ policy });
    await settled();
    vi.restoreAllMocks();
    expect(anna.writes).toEqual([]);
  });

  it('no message changes for a new name until then', async () => {
    anna.namespace = server({ clients: put('clients', 'Clients', 'teal') });
    await start();
    usePolicyStore.setState({ missing: true });
    const migrateKeyword = vi.fn(async () => ({ refused: 0 }));
    const rename = () => saveTagEdit({ ...anna.client, migrateKeyword } as never, 'clients', { id: 'customers', label: 'Customers', color: 'teal' });
    expect(await rename()).toEqual({ ok: false, migrationFailed: true });
    expect(migrateKeyword).not.toHaveBeenCalled();
    expect(names()).toEqual(['Clients']);
    usePolicyStore.setState({ missing: false });
    expect((await rename()).ok).toBe(true);
    expect(names()).toEqual(['Customers']);
  });
});

describe('a login whose server turns out to keep no tags', () => {
  it('has everything that was changed before it connected in this browser\'s list', async () => {
    browserList([CLIENTS, INVOICES, { id: 'later', label: 'Later', color: 'blue' }, { id: 'not a keyword', label: 'Old', color: 'red' }]);
    const auth = useAuthStore.getState();
    useAuthStore.setState({ client: null, getClientForAccount: (() => undefined) as never });
    anna.advertised = false;
    removeOwnTag('clients');
    updateOwnTag('later', { label: 'Someday' });
    changeOwnTags((tags) => [tags.at(-1)!, ...tags.slice(0, -1)]);
    addOwnTag({ id: 'new', label: 'New', color: 'red' });
    useAuthStore.setState({ client: auth.client, getClientForAccount: auth.getClientForAccount });
    await start();
    expect(settings().emailKeywords.map((tag) => tag.label)).toEqual(['Someday', 'Invoices', 'New', 'Old']);
    expect(names()).toEqual(['Someday', 'Invoices', 'New', 'Old']);
    expect(localStorage.getItem(OWN_TAGS_KEY)).toBeNull();
  });
});

describe('a change that comes late', () => {
  beforeEach(async () => {
    anna.namespace = server({ a: put('a', 'A', 'red') });
    await start();
  });
  const connectAgain = async () => {
    window.dispatchEvent(new Event('online'));
    await settled();
  };

  it('a new tag whose answer was lost isn\'t written over what somebody made of it', async () => {
    anna.loseAnswer = true;
    addOwnTag(CLIENTS);
    await settled();
    anna.write([{ path: ['tags', 'clients', 'label'], value: 'Important' }, { path: ['tags', 'clients', 'color'], value: 'blue' }]);
    await connectAgain();
    expect(anna.namespace!.tags.clients).toMatchObject({ label: 'Important', color: 'blue' });
    expect(readOwnTags()[ANNA][0].pending).toEqual([]);
  });

  it('nor does it come back when it was deleted since', async () => {
    anna.loseAnswer = true;
    addOwnTag(CLIENTS);
    await settled();
    anna.write([{ path: ['tags', 'clients'], value: null }, { path: ['deleted', 'clients'], value: inSeconds(5) }]);
    await connectAgain();
    expect(serverNames(anna)).toEqual(['A']);
    expect(names()).toEqual(['A']);
  });

  it('a delete doesn\'t take a tag that was made again later', async () => {
    anna.loseAnswer = true;
    removeOwnTag('a');
    await settled();
    anna.write([{ path: ['tags', 'a'], value: { ...put('a', 'Again', 'blue'), made: inSeconds(5) } }, { path: ['deleted', 'a'], value: null }]);
    await connectAgain();
    expect(serverNames(anna)).toEqual(['Again']);
  });

  it('a tag made again says when, so a late delete elsewhere can tell', async () => {
    removeOwnTag('a');
    await settled();
    addOwnTag({ id: 'a', label: 'Again', color: 'blue' });
    await settled();
    expect(anna.namespace).toMatchObject({ tags: { a: { label: 'Again', made: expect.any(Number) } }, deleted: {} });
  });

  it('a tag the person makes again now counts, also with a clock that is behind', async () => {
    anna.write([{ path: ['tags', 'a'], value: null }, { path: ['deleted', 'a'], value: inSeconds(3600) }]);
    reload();
    await start();
    addOwnTag({ id: 'a', label: 'Mine', color: 'blue' });
    await settled();
    await flushOwnTags(ANNA);
    expect(serverNames(anna)).toEqual(['Mine']);
  });

  it('what a lock brings back doesn\'t bring a deleted tag back', async () => {
    anna.offline = true;
    addOwnTag(CLIENTS);
    await settled();
    const sealed = localStorage.getItem(OWN_TAGS_KEY)!;
    // The page goes on without it, and the tag was made and deleted elsewhere. Some time passes: what is read then is newer.
    await new Promise((resolve) => { setTimeout(resolve, 2); });
    localStorage.removeItem(OWN_TAGS_KEY);
    resetSharedTags();
    anna.offline = false;
    anna.namespace = server({ a: put('a', 'A', 'red') }, { clients: inSeconds(5) });
    await start();
    localStorage.setItem(OWN_TAGS_KEY, joinOwnTags(sealed, localStorage.getItem(OWN_TAGS_KEY)!));
    takeOwnTagsFromBrowser();
    expect(names()).toEqual(['A']);
    await flushOwnTags(ANNA);
    expect(serverNames(anna)).toEqual(['A']);
  });

  it('a tag made without a connection is there after all, also when another one of that name was deleted meanwhile', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    anna.offline = true;
    addOwnTag(CLIENTS);
    await settled();
    expect(anna.client.patchBulwarkMetadata).not.toHaveBeenCalled();
    anna.offline = false;
    onLine.mockRestore();
    anna.write([{ path: ['deleted', 'clients'], value: inSeconds(3600) }]);
    await connectAgain();
    expect(serverNames(anna)).toEqual(['A', 'Clients']);
  });

  it.each([
    ['the pause after a failed read', () => new MetadataUnsupportedError()],
    ['a server that says no', () => new MetadataRefusedError('forbidden', 'no')],
  ])('a tag isn\'t given up after %s: it never arrived', async (_name, refusal) => {
    anna.client.patchBulwarkMetadata.mockRejectedValueOnce(refusal());
    addOwnTag(CLIENTS);
    await settled();
    expect(readOwnTags()[ANNA][0].pending).toEqual([expect.not.objectContaining({ tried: expect.anything() })]);
    anna.write([{ path: ['deleted', 'clients'], value: inSeconds(3600) }]);
    await connectAgain();
    expect(serverNames(anna)).toEqual(['A', 'Clients']);
    // Its number is above the note it went over.
    expect(anna.namespace!.tags.clients.made).toBeGreaterThan(inSeconds(3590));
  });

  it('a request that was refused doesn\'t count as one that may have arrived', async () => {
    anna.namespace = { tags: { a: put('a', 'A', 'red') } };
    reload();
    await start();
    // Written whole, and somebody was faster: they had made a tag of that name and deleted it again.
    anna.beforeWrite = () => anna.write([{ path: ['deleted'], value: { clients: inSeconds(3600) } }]);
    changeOwnTags(() => [CLIENTS]);
    await settled();
    expect(serverNames(anna)).toContain('Clients');
  });

  it('a plugin\'s tag that the account has already keeps the name and color it has there', async () => {
    resetSharedTags();
    localStorage.clear();
    anna.namespace = server({ crm: { ...put('crm', 'My customers', 'pink'), addedBy: 'crm' } });
    addOwnTag({ id: 'crm', label: 'CRM', color: 'gray', addedBy: 'crm' });
    await settled();
    expect(anna.namespace!.tags.crm).toMatchObject({ label: 'My customers', color: 'pink' });
    expect(names()).toEqual(['My customers']);
  });
});

it('a record nobody can read leaves nothing behind once something is written', async () => {
  localStorage.setItem(OWN_TAGS_KEY, JSON.stringify({ 'old@example.org': { accountId: 'a', pending: [] }, 'odd@example.org': [{ accountId: 1 }] }));
  anna.namespace = server({ a: put('a', 'A', 'red') });
  await start();
  expect(Object.keys(JSON.parse(localStorage.getItem(OWN_TAGS_KEY)!))).toEqual([ANNA]);
});

it('a list that hasn\'t gone up yet goes up when the person comes back to the tab', async () => {
  browserList([CLIENTS]);
  anna.noWrites = true;
  await start();
  expect(anna.namespace).toBeNull();
  anna.noWrites = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await settled();
  expect(serverNames(anna)).toEqual(['Clients']);
});

describe('the notes about deleted tags', () => {
  it('of two browsers are both there when the entry had none yet', async () => {
    anna.namespace = { tags: { a: put('a', 'A', 'red'), b: put('b', 'B', 'red') } };
    await start();
    anna.beforeWrite = () => anna.write([{ path: ['tags', 'b'], value: null }, { path: ['deleted'], value: { b: 5 } }]);
    removeOwnTag('a');
    await settled();
    expect(anna.namespace).toEqual({ tags: {}, deleted: { a: expect.any(Number), b: 5 } });
  });

  it('have their place in every entry that is written', async () => {
    // Unsent changes of an account that has nothing any more.
    anna.namespace = server({ a: put('a', 'A', 'red') });
    await start();
    anna.offline = true;
    addOwnTag(CLIENTS);
    await settled();
    forgetTagsOf(ANNA);
    forgetSignedOutCopies(ANNA);
    anna.offline = false;
    anna.namespace = null;
    await start();
    expect(anna.namespace).toMatchObject({ tags: { clients: { label: 'Clients' } }, deleted: {} });
  });
});

describe('a server without room', () => {
  const told = vi.fn();
  let end: () => void;
  beforeEach(() => { told.mockClear(); end = onOwnTagsRefused(told); });
  afterEach(() => end());
  /** A minute of the page being open: every timer and every push. */
  const aWhile = async () => { for (let i = 0; i < 20; i++) { moveBrowserList(); await flushOwnTags(ANNA); await settled(); } };

  it('is asked once for a list that wants to move, and says so once, over reloads too', async () => {
    anna.namespace = server({ a: put('a', 'A', 'red') });
    anna.limit = 90;
    browserList([CLIENTS]);
    await start();
    await aWhile();
    expect(anna.client.patchBulwarkMetadata).toHaveBeenCalledTimes(1);
    expect(told).toHaveBeenCalledTimes(1);
    expect(names()).toEqual(['A', 'Clients']);
    reload();
    await start();
    await aWhile();
    expect(anna.client.patchBulwarkMetadata).toHaveBeenCalledTimes(1);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('is asked again once the person made room', async () => {
    anna.namespace = server({ a: put('a', 'A', 'red') });
    anna.limit = 90;
    await start();
    addOwnTag(CLIENTS);
    await settled();
    expect(serverNames(anna)).toEqual(['A']);
    anna.limit = 130;
    removeOwnTag('a');
    await settled();
    expect(serverNames(anna)).toEqual(['Clients']);
  });

  it('is asked again in an open page when something else in the mailbox made room', async () => {
    anna.namespace = server({ a: put('a', 'A', 'red') });
    anna.others = { templates: 'x'.repeat(400) };
    anna.limit = 90;
    await start();
    addOwnTag(CLIENTS);
    await settled();
    expect(anna.client.patchBulwarkMetadata).toHaveBeenCalledTimes(1);
    // Less, and still not enough: one try.
    anna.others = { templates: 'x'.repeat(300) };
    window.dispatchEvent(new Event('online'));
    await settled();
    await aWhile();
    expect(anna.client.patchBulwarkMetadata).toHaveBeenCalledTimes(2);
    anna.others = {};
    anna.limit = MAX_METADATA_ENTRY_BYTES;
    window.dispatchEvent(new Event('online'));
    await settled();
    await aWhile();
    expect(serverNames(anna)).toEqual(['A', 'Clients']);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('is asked again when there is less in the mailbox than at the refusal, and more than at the read before it', async () => {
    anna.namespace = server({ a: put('a', 'A', 'red') });
    anna.limit = 90;
    await start();
    anna.others = { templates: 'x'.repeat(400) };
    addOwnTag(CLIENTS);
    await settled();
    anna.others = { templates: 'x'.repeat(100) };
    anna.limit = MAX_METADATA_ENTRY_BYTES;
    window.dispatchEvent(new Event('online'));
    await settled();
    await aWhile();
    expect(serverNames(anna)).toEqual(['A', 'Clients']);
  });

  it('takes a delete all the same, without the note that needs room', async () => {
    anna.namespace = { tags: { a: { label: 'A' }, b: { label: 'B' } } };
    anna.limit = metadataValueBytes(anna.namespace);
    await start();
    removeOwnTag('a');
    await settled();
    expect(anna.namespace).toEqual({ tags: { b: { label: 'B' } } });
    expect(names()).toEqual(['B']);
    expect(told).not.toHaveBeenCalled();
  });

  it('keeps the old tag when there is none for its new name', async () => {
    anna.namespace = server({ a: put('a', 'A', 'red'), b: put('b', 'B', 'red') });
    anna.limit = metadataValueBytes(anna.namespace) + 30;
    await start();
    changeOwnTags((tags) => tags.map((tag) => (tag.id === 'a' ? { ...tag, id: 'a-much-longer-name', label: 'A much longer name for it' } : tag)));
    updateOwnTag('b', { color: 'blue' });
    await settled();
    expect(anna.namespace!.tags).toMatchObject({ a: { label: 'A' }, b: { color: 'blue' } });
    expect(names()).toEqual(['A much longer name for it', 'B']);
    expect(told).toHaveBeenCalledTimes(1);
    anna.limit = MAX_METADATA_ENTRY_BYTES;
    reload();
    anna.write([{ path: ['tags', 'b', 'label'], value: 'b' }]);
    await start();
    expect(serverNames(anna).sort()).toEqual(['A much longer name for it', 'b']);
  });

  it('that takes no first list loses nothing, also of a login that isn\'t active', async () => {
    ben.limit = 20;
    await start(BEN);
    addOwnTag(CLIENTS, BEN);
    await settled();
    expect(names(BEN)).toContain('Clients');
    expect(told).toHaveBeenCalledTimes(1);
    reload();
    await start(BEN);
    expect(names(BEN)).toContain('Clients');
    expect(ben.client.patchBulwarkMetadata).toHaveBeenCalledTimes(1);
    ben.limit = MAX_METADATA_ENTRY_BYTES;
    addOwnTag(INVOICES, BEN);
    await settled();
    expect(serverNames(ben)).toEqual(expect.arrayContaining(['Clients', 'Invoices']));
  });
});

describe('the same address', () => {
  const SECRET = { secret: put('secret', 'Secret', 'red') };

  it('on another server of the host is another account, even with the same JMAP id', async () => {
    anna.namespace = server(SECRET);
    await start();
    const second = new FakeAccount('a');
    Object.assign(second.client, { getServerUrl: () => 'https://mail.example.org/b' });
    anna = second;
    signIn(ANNA);
    await start();
    expect(names()).toEqual(DEFAULT_KEYWORDS.map((tag) => tag.label));
    expect(second.namespace).toBeNull();
  });

  it('is another account too when the page only knew it from the last time', async () => {
    anna.namespace = server(SECRET);
    await start();
    reload();
    // The new sign-in is in the account list before it connects.
    useAccountStore.setState((state) => ({ accounts: state.accounts.map((account) => (account.id === ANNA ? { ...account, serverUrl: 'https://mail.example.org/b' } : account)) }));
    anna = new FakeAccount('a');
    signIn(ANNA);
    await start();
    expect(names()).toEqual(DEFAULT_KEYWORDS.map((tag) => tag.label));
    expect(anna.namespace).toBeNull();
  });

  it('is another account when a tag was made before the first one ever connected', async () => {
    const auth = useAuthStore.getState();
    useAuthStore.setState({ client: null, getClientForAccount: (() => undefined) as never });
    addOwnTag({ id: 'secret', label: 'Secret', color: 'red' });
    const elsewhere = () => useAccountStore.setState((state) => ({ accounts: state.accounts.map((account) => (account.id === ANNA ? { ...account, serverUrl: 'https://mail.example.org/b' } : account)) }));
    elsewhere();
    useAuthStore.setState({ client: auth.client, getClientForAccount: auth.getClientForAccount });
    await start();
    expect(names()).not.toContain('Secret');
    expect(JSON.stringify(anna.writes)).not.toContain('Secret');
  });

  it('keeps its account in a tab when another tab writes for another one', async () => {
    anna.namespace = server(SECRET);
    await start();
    const record = readOwnTags()[ANNA][0];
    const other = { ...record, accountId: 'b', server: 'https://mail.example.org/b', knownAt: Date.now() + 1000, stored: { entries: { x: { label: 'Other' } }, extra: {}, patchable: true } };
    localStorage.setItem(OWN_TAGS_KEY, JSON.stringify({ [ANNA]: [other] }));
    heard();
    expect(names()).toEqual(['Secret']);
    addOwnTag(CLIENTS);
    await settled();
    expect(anna.client.patchBulwarkMetadata.mock.calls.at(-1)![0]).toBe('a');
    // Neither account's record is written over.
    expect(readOwnTags()[ANNA].map((kept) => kept.accountId).sort()).toEqual(['a', 'b']);
  });
});

describe('whose this browser\'s list is', () => {
  it('with settings sync it is the active login\'s: another one never shows or gets it', async () => {
    settingsSync(true, ANNA);
    browserList([CLIENTS]);
    await start(ANNA);
    await start(BEN);
    expect(names(BEN)).toEqual(DEFAULT_KEYWORDS.map((tag) => tag.label));
    addOwnTag(INVOICES, BEN);
    await settled();
    expect(serverNames(ben)).toEqual(['Invoices']);

    // Ben's own list comes with Ben's settings, and joins what was started.
    settingsSync(true, BEN);
    browserList([{ id: 'support', label: 'Support', color: 'red' }]);
    signIn(BEN);
    moveBrowserList();
    await settled();
    expect(serverNames(ben)).toEqual(['Invoices', 'Support']);
    expect(serverNames(anna)).toEqual(['Clients']);
  });

  it('a tag for a login whose server keeps none isn\'t put into the active one\'s list', async () => {
    settingsSync(true, ANNA);
    ben.advertised = false;
    await start(ANNA);
    addOwnTag(INVOICES, BEN);
    await settled();
    expect(names(BEN)).toContain('Invoices');
    expect(names(ANNA)).not.toContain('Invoices');
    settingsSync(true, BEN);
    signIn(BEN);
    await start(BEN);
    expect(names()).toContain('Invoices');
    expect(settings().emailKeywords).toContainEqual(expect.objectContaining({ id: 'invoices' }));
  });

  it('without sync a tag made for an account that keeps none is marked from the start', async () => {
    ben.advertised = false;
    signIn(BEN);
    await start(BEN);
    addOwnTag({ id: 'ben-private', label: 'Private', color: 'red' });
    signIn(ANNA);
    await start(ANNA);
    expect(serverNames(anna)).not.toContain('Private');
    addOwnTag(CLIENTS);
    await settled();
    expect(serverNames(anna)).toContain('Clients');
    expect(serverNames(anna)).not.toContain('Private');
    signIn(BEN);
    expect(names()).toContain('Private');
  });

  it('an admin in somebody else\'s account neither shows nor writes their own list, and leaves nothing here', async () => {
    browserList([CLIENTS]);
    useAccountStore.setState((state) => ({ accounts: state.accounts.map((account) => (account.id === BEN ? { ...account, impersonated: true } : account)) }));
    signIn(BEN);
    await start(BEN);
    expect(names()).toEqual(DEFAULT_KEYWORDS.map((tag) => tag.label));
    addOwnTag(INVOICES);
    await settled();
    expect(serverNames(ben)).toEqual([...DEFAULT_KEYWORDS.map((tag) => tag.label), 'Invoices']);
    expect(localStorage.getItem(OWN_TAGS_KEY)).toBeNull();
    expect(settings().emailKeywords).toEqual([CLIENTS]);
  });
});

describe('the organisation\'s word per login', () => {
  it('a login whose domain has no own tags is neither read nor shown them, while the active one is', async () => {
    const { rawPolicy } = usePolicyStore.getState();
    const scopes = [{ id: 'corp', match: { domains: ['corp.example'] }, policy: { features: { customKeywordsEnabled: false }, defaults: { emailKeywords: [INVOICES] } } }];
    usePolicyStore.setState({ rawPolicy: { ...rawPolicy, scopes } as never });
    Object.assign(ben.client, { getUsername: () => 'ben@corp.example' });
    ben.namespace = server({ clients: put('clients', 'Clients', 'teal') });
    anna.namespace = server({ clients: put('clients', 'Clients', 'teal') });
    await start(ANNA);
    await start(BEN);
    expect(names(ANNA)).toEqual(['Clients']);
    expect(names(BEN)).toEqual(['Invoices']);
    expect(ben.client.getBulwarkMetadata).not.toHaveBeenCalled();
    expect(addOwnTag(INVOICES, BEN)).toBe(false);
    usePolicyStore.setState({ rawPolicy });
  });
});

describe('mail coming in', () => {
  const push = (state: string) => emitPushStateChange({ '@type': 'StateChange', changed: { a: { Mailbox: state } } }, anna.client as never, 'active');

  it('makes the tags be read once a minute, and a lone change after 5 seconds', async () => {
    anna.namespace = server({ a: put('a', 'A', 'red') });
    await start();
    vi.useFakeTimers();
    const reads = () => anna.client.getBulwarkMetadata.mock.calls.length - 1;
    for (let i = 0; i < 30; i++) {
      push(`m${i}`);
      await vi.advanceTimersByTimeAsync(2_000);
    }
    expect(reads()).toBe(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reads()).toBe(2);
    anna.write([{ path: ['tags', 'b'], value: put('b', 'B', 'red') }]);
    push('change');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(names()).toEqual(['A', 'B']);
  });
});
