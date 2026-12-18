import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureStore, getStore, setStoreBackend, STORE_OPENED_KEY } from '../client/api';
import { forgetAccountKey, getAccountRecord } from '../client/keys';
import { purgeStoreFiles } from '../client/purge';
import { StoreClient, StoreOwnerGoneError } from '../client/store-client';
import { storeFilesToPrune } from '../worker/host';
import { FAKE_SESSION } from './helpers/fake-jmap';

/** vi.waitFor, looking every millisecond instead of every 50: the fakes here answer within a few ticks. */
const waitFor = <T>(callback: () => T | Promise<T>) => vi.waitFor(callback, { interval: 1 });

/** Everything on one page: a BroadcastChannel that also reaches other objects here, as in a browser. */
class FakeChannel {
  static open = new Set<FakeChannel>();
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(readonly name: string) {
    FakeChannel.open.add(this);
  }
  postMessage(data: unknown): void {
    for (const channel of FakeChannel.open) {
      if (channel !== this && channel.name === this.name) channel.onmessage?.({ data } as MessageEvent);
    }
  }
  close(): void {
    FakeChannel.open.delete(this);
  }
}

class FakeWorker {
  static all: FakeWorker[] = [];
  static openResult: unknown;
  onmessage: ((event: MessageEvent) => void) | null = null;
  posted: Array<Record<string, unknown>> = [];
  terminated = false;
  constructor(readonly url: string, readonly options: unknown) {
    FakeWorker.all.push(this);
  }
  postMessage(message: Record<string, unknown>): void {
    this.posted.push(message);
    if (message.kind === 'open' || message.kind === 'prune-files') queueMicrotask(() => this.onmessage?.({ data: { kind: 'result', id: message.id, result: message.kind === 'open' ? FakeWorker.openResult : undefined } } as MessageEvent));
  }
  terminate(): void {
    this.terminated = true;
  }
  becomeOwner(): void {
    this.onmessage?.({ data: { kind: 'owner' } } as MessageEvent);
  }
}

beforeEach(() => {
  FakeChannel.open.clear();
  FakeWorker.all = [];
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  vi.stubGlobal('Worker', FakeWorker);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setStoreBackend(null);
  configureStore(null);
});

describe('whether the store can run here', () => {
  afterEach(() => {
    delete (window.navigator as { storage?: unknown }).storage;
    delete (window.navigator as { locks?: unknown }).locks;
  });

  it('doesn’t ask the page for what only exists in a worker', () => {
    expect(StoreClient.supported()).toBe(false);
    Object.defineProperty(window.navigator, 'storage', { configurable: true, value: { getDirectory: async () => ({}) } });
    Object.defineProperty(window.navigator, 'locks', { configurable: true, value: { request: async () => {} } });
    // As on a real page: the class is there, without createSyncAccessHandle on it.
    vi.stubGlobal('FileSystemFileHandle', class {});
    expect(StoreClient.supported()).toBe(true);
  });
});

describe('re-encrypting a store', () => {
  function ownerWithWorker() {
    const failed: string[] = [];
    configureStore({
      inputs: () => ({ session: FAKE_SESSION, auth: 'x', invertedKeywordSort: null }),
      refreshAuth: async () => null,
      onEvent: () => {},
      onRekeyFailed: (account) => failed.push(account),
    });
    Object.defineProperty(window.navigator, 'locks', { configurable: true, value: { request: async () => {} } });
    Object.defineProperty(window.navigator, 'storage', { configurable: true, value: { getDirectory: async () => ({}) } });
    vi.stubGlobal('FileSystemFileHandle', class {});
    return { failed };
  }

  afterEach(() => {
    delete (window.navigator as { storage?: unknown }).storage;
    delete (window.navigator as { locks?: unknown }).locks;
  });

  const settle = (worker: FakeWorker, kind: string, error?: string) => {
    const message = worker.posted.find((entry) => entry.kind === kind && !(entry as { answered?: boolean }).answered);
    if (!message) return false;
    (message as { answered?: boolean }).answered = true;
    worker.onmessage?.({ data: { kind: 'result', id: message.id, error } } as MessageEvent);
    return true;
  };

  it('a record that asks for it gets a new key and file once the copy is done, and the old file goes', async () => {
    ownerWithWorker();
    const { openAccountKey, rewrapAccountKey } = await import('../client/keys');
    const before = await openAccountKey('rk1');
    await rewrapAccountKey('rk1', [], [], { rekey: true });
    const store = getStore();
    const opening = store.ensureOpen('rk1', FAKE_SESSION);
    FakeWorker.all[0].becomeOwner();
    await opening;
    const worker = FakeWorker.all[0];
    await waitFor(() => expect(worker.posted.some((entry) => entry.kind === 'rekey')).toBe(true));
    const asked = worker.posted.find((entry) => entry.kind === 'rekey') as { file: string; keyHex: string; account: string };
    expect(asked.account).toBe('rk1');
    expect(asked.file).not.toBe(before.record.file);
    expect(asked.keyHex).not.toBe(before.keyHex);
    // Nothing changes on disk until the copy is whole.
    expect((await getAccountRecord('rk1'))?.file).toBe(before.record.file);
    settle(worker, 'rekey');
    await waitFor(async () => expect((await getAccountRecord('rk1'))?.file).toBe(asked.file));
    const stored = await getAccountRecord('rk1');
    expect(stored?.rekey).toBeUndefined();
    await waitFor(() => {
      const prunes = worker.posted.filter((entry) => entry.kind === 'prune-files') as unknown as Array<{ keep: string[] }>;
      expect(prunes.at(-1)?.keep).toContain(asked.file);
      expect(prunes.at(-1)?.keep).not.toContain(before.record.file);
    });
    // It opens again, on the new file, with the new key.
    await waitFor(() => {
      const opens = worker.posted.filter((entry) => entry.kind === 'open') as unknown as Array<{ params: { file: string; keyHex: string } }>;
      expect(opens.at(-1)?.params).toMatchObject({ file: asked.file, keyHex: asked.keyHex });
    });
    store.stop();
    await forgetAccountKey('rk1');
  });

  it('a failed copy keeps the old key and file, says so, and asks to be tried again', async () => {
    const { failed } = ownerWithWorker();
    const { openAccountKey, rewrapAccountKey } = await import('../client/keys');
    const before = await openAccountKey('rk2');
    await rewrapAccountKey('rk2', [], [], { rekey: true });
    const store = getStore();
    const opening = store.ensureOpen('rk2', FAKE_SESSION);
    FakeWorker.all[0].becomeOwner();
    await opening;
    const worker = FakeWorker.all[0];
    await waitFor(() => expect(worker.posted.some((entry) => entry.kind === 'rekey')).toBe(true));
    settle(worker, 'rekey', 'The disk is full');
    await waitFor(() => expect(failed).toEqual(['rk2']));
    const stored = await getAccountRecord('rk2');
    expect(stored?.file).toBe(before.record.file);
    expect(stored?.rekey).toBe(true);
    // It opens again on the old file, and doesn't try again until the next start.
    await waitFor(() => expect(worker.posted.filter((entry) => entry.kind === 'open').length).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(worker.posted.filter((entry) => entry.kind === 'rekey').length).toBe(1);
    store.stop();
    await forgetAccountKey('rk2');
  });
});

describe('a tab that starts after the owner', () => {
  it('asks who owns the store, so its calls don\'t wait for an announcement that never comes', async () => {
    const owner = new FakeChannel('bulwark-store-rpc');
    const asked: unknown[] = [];
    owner.onmessage = (event) => {
      asked.push(event.data);
      if ((event.data as { kind: string }).kind === 'who-owns') owner.postMessage({ kind: 'owner-changed', owner: 'other-tab' });
      if ((event.data as { kind: string }).kind === 'rpc') {
        const { id, from } = event.data as { id: string; from: string };
        owner.postMessage({ kind: 'reply', id, to: from, result: { answered: true } });
      }
    };
    const client = new StoreClient();
    client.start();
    expect(asked).toEqual([{ kind: 'who-owns' }]);
    await expect(client.area('a', 'x.y')).resolves.toEqual({ answered: true });
    client.halt();
  });

  it('passes the error\'s name over the channel, so a caller can wait for the account to open', async () => {
    const owner = new FakeChannel('bulwark-store-rpc');
    owner.onmessage = (event) => {
      if ((event.data as { kind: string }).kind === 'who-owns') owner.postMessage({ kind: 'owner-changed', owner: 'other-tab' });
      if ((event.data as { kind: string }).kind === 'rpc') {
        const { id, from } = event.data as { id: string; from: string };
        owner.postMessage({ kind: 'reply', id, to: from, error: 'Not open', errorName: 'StoreAccountClosedError' });
      }
    };
    const client = new StoreClient();
    client.start();
    await expect(client.area('a', 'x.y')).rejects.toMatchObject({ name: 'StoreAccountClosedError' });
    client.halt();
  });
});

describe('an owner that stopped answering', () => {
  afterEach(() => vi.useRealTimers());

  async function clientWithOwner(answers: () => boolean) {
    vi.useFakeTimers();
    const owner = new FakeChannel('bulwark-store-rpc');
    owner.onmessage = (event) => {
      const data = event.data as { kind: string };
      if (data.kind === 'who-owns' && answers()) owner.postMessage({ kind: 'owner-changed', owner: 'elsewhere' });
    };
    const client = new StoreClient({ basePath: '' });
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    return client;
  }

  it('stops its calls waiting, long before their own time limit', async () => {
    let answering = true;
    const client = await clientWithOwner(() => answering);
    const call = client.sync('a@x');
    const failed = vi.fn();
    void call.catch(failed);
    await vi.advanceTimersByTimeAsync(0);
    answering = false;
    await vi.advanceTimersByTimeAsync(39_000);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(failed.mock.calls[0][0]).toBeInstanceOf(StoreOwnerGoneError);
    client.halt();
  });

  it('leaves calls alone while the owner answers', async () => {
    const client = await clientWithOwner(() => true);
    const failed = vi.fn();
    void client.sync('a@x').catch(failed);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(failed).not.toHaveBeenCalled();
    client.halt();
  });
});

describe('the owner tab calling its own worker', () => {
  it('waits for the worker on the channel, since a call posted before that is lost', async () => {
    const worker = new FakeChannel('bulwark-store-rpc');
    const heard: Array<{ kind: string; id?: string; from?: string }> = [];
    worker.onmessage = (event) => heard.push(event.data as { kind: string });
    const client = new StoreClient();
    client.start();
    FakeWorker.all[0].becomeOwner();
    expect(client.ownsStore).toBe(true);

    const call = client.area('a', 'x.y');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(heard.some(({ kind }) => kind === 'rpc')).toBe(false);
    // It asked again, for when the first announcement was missed.
    expect(heard.filter(({ kind }) => kind === 'who-owns')).toHaveLength(2);

    worker.postMessage({ kind: 'owner-changed', owner: client.clientId });
    await waitFor(() => expect(heard.some(({ kind }) => kind === 'rpc')).toBe(true));
    const rpc = heard.find(({ kind }) => kind === 'rpc')!;
    worker.postMessage({ kind: 'reply', id: rpc.id, to: rpc.from, result: 'done' });
    await expect(call).resolves.toBe('done');
    client.halt();
  });
});

describe('a sign-out in any tab', () => {
  it('stops this tab\'s worker and rejects what was waiting', async () => {
    const halted = vi.fn();
    const client = new StoreClient({ onHalted: halted });
    client.start();
    const owner = new FakeChannel('bulwark-store-rpc');
    owner.postMessage({ kind: 'owner-changed', owner: 'x' });
    const pending = client.area('a', 'x.y');
    await Promise.resolve();
    owner.postMessage({ kind: 'shutdown' });
    await expect(pending).rejects.toMatchObject({ name: 'StoreOwnerGoneError' });
    expect(FakeWorker.all[0].terminated).toBe(true);
    expect(halted).toHaveBeenCalled();
  });
});

describe('purgeStoreFiles', () => {
  function storage(removeEntry: (name: string, options: unknown) => Promise<void>) {
    Object.defineProperty(window.navigator, 'storage', { configurable: true, value: { getDirectory: async () => ({ removeEntry }) } });
  }

  afterEach(() => {
    delete (window.navigator as { storage?: unknown }).storage;
    delete (window.navigator as { locks?: unknown }).locks;
  });

  it('forgets the keys first, tells every tab, and deletes the pool holding the owner lock', async () => {
    const seen: unknown[] = [];
    const tab = new FakeChannel('bulwark-store-rpc');
    tab.onmessage = (event) => seen.push(event.data);
    const order: string[] = [];
    Object.defineProperty(window.navigator, 'locks', {
      configurable: true,
      value: { request: async (name: string, _options: unknown, run: () => Promise<void>) => { order.push(`lock ${name}`); await run(); order.push('unlock'); } },
    });
    storage(async (name, options) => {
      order.push(`remove ${name} ${JSON.stringify(options)}`);
    });
    await purgeStoreFiles();
    expect(seen).toEqual([{ kind: 'shutdown' }]);
    expect(order).toEqual(['lock bulwark-store-owner', 'remove .bulwark-store {"recursive":true}', 'unlock']);
    expect((await indexedDB.databases()).map((d) => d.name)).not.toContain('bulwark-store');
  });

  it('deletes what it can when another tab never lets go of the owner lock', async () => {
    const remove = vi.fn(async () => {});
    storage(remove);
    let waited: AbortSignal | undefined;
    Object.defineProperty(window.navigator, 'locks', {
      configurable: true,
      value: {
        // The browser gives up when the signal says so.
        request: async (_name: string, options: { signal: AbortSignal }) => {
          waited = options.signal;
          throw new DOMException('Took too long', 'TimeoutError');
        },
      },
    });
    await purgeStoreFiles();
    expect(waited).toBeInstanceOf(AbortSignal);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('waits out a worker that still holds the files, and shrugs at a pool that isn\'t there', async () => {
    const remove = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('busy'), { name: 'NoModificationAllowedError' }))
      .mockResolvedValue(undefined);
    storage(remove);
    await purgeStoreFiles();
    expect(remove).toHaveBeenCalledTimes(2);

    storage(async () => { throw Object.assign(new Error('none'), { name: 'NotFoundError' }); });
    await expect(purgeStoreFiles()).resolves.toBeUndefined();
  });
});

describe('which files have no key', () => {
  it('names store files with no key, and leaves anything else alone', () => {
    expect(storeFilesToPrune(['/a01.db', '/a02.db', '/a02.db-journal', '/other', '/ab.DB'], ['/a02.db'])).toEqual(['/a01.db']);
  });
});

describe('the page\'s store', () => {
  function allowEngine() {
    configureStore({
      inputs: () => ({ session: FAKE_SESSION, auth: 'Basic x', invertedKeywordSort: true }),
      refreshAuth: async () => 'Bearer fresh',
      onEvent: () => {},
    });
  }

  it('opens an account only as the owner, with the key to its own worker', async () => {
    allowEngine();
    const store = getStore();
    await store.ensureOpen('a@x');
    const worker = FakeWorker.all[0];
    expect(worker.posted.some((m) => m.kind === 'open')).toBe(false);
    worker.becomeOwner();
    await waitFor(() => expect(worker.posted.some((m) => m.kind === 'open')).toBe(true));
    const open = worker.posted.find((m) => m.kind === 'open') as { params: { account: string; keyHex: string; file: string; auth: string; invertedKeywordSort: boolean } };
    expect(open.params).toMatchObject({ account: 'a@x', auth: 'Basic x', invertedKeywordSort: true });
    expect(open.params.keyHex).toMatch(/^[0-9a-f]{64}$/);
    expect(open.params.file).toMatch(/^\/a[0-9a-f]+\.db$/);
    store.stop();
    expect(worker.terminated).toBe(true);
  });

  describe('when the key or the file of a store is gone', () => {
    const lost = vi.fn();
    const open = async () => {
      configureStore({
        inputs: () => ({ session: FAKE_SESSION, auth: 'Basic x', invertedKeywordSort: true }),
        refreshAuth: async () => null,
        onEvent: () => {},
        onStoreLost: lost,
      });
      const store = getStore();
      await store.ensureOpen('lost@x');
      const worker = FakeWorker.all[FakeWorker.all.length - 1];
      worker.becomeOwner();
      await waitFor(() => expect(worker.posted.some((m) => m.kind === 'open')).toBe(true));
      await waitFor(() => expect(localStorage.getItem(STORE_OPENED_KEY)).toContain('lost@x'));
      store.stop();
      return worker;
    };

    beforeEach(() => {
      lost.mockClear();
      localStorage.clear();
    });

    afterEach(async () => {
      await forgetAccountKey('lost@x');
    });

    it('stays quiet about a first open, and removes nothing a key still names', async () => {
      const worker = await open();
      expect(lost).not.toHaveBeenCalled();
      const prune = worker.posted.find((m) => m.kind === 'prune-files') as unknown as { keep: string[] };
      const record = await getAccountRecord('lost@x');
      expect(prune.keep).toContain(record!.file);
    });

    it('deletes the orphan and tells the page when the key went', async () => {
      await open();
      const before = await getAccountRecord('lost@x');
      await forgetAccountKey('lost@x');
      const worker = await open();
      const after = await getAccountRecord('lost@x');
      expect(after!.file).not.toBe(before!.file);
      const prune = worker.posted.find((m) => m.kind === 'prune-files') as unknown as { keep: string[] };
      expect(prune.keep).toContain(after!.file);
      expect(prune.keep).not.toContain(before!.file);
      expect(lost).toHaveBeenCalledWith('lost@x');
    });

    it('still tells the page when a new owner takes over the open that found the key gone', async () => {
      await open();
      const before = await getAccountRecord('lost@x');
      await forgetAccountKey('lost@x');
      configureStore({
        inputs: () => ({ session: FAKE_SESSION, auth: 'Basic x', invertedKeywordSort: true }),
        refreshAuth: async () => null,
        onEvent: () => {},
        onStoreLost: lost,
      });
      const store = getStore();
      await store.ensureOpen('lost@x');
      const worker = FakeWorker.all[FakeWorker.all.length - 1];
      const post = worker.postMessage.bind(worker);
      let dropped = false;
      worker.postMessage = (message) => {
        if (message.kind === 'open' && !dropped) {
          // The first open never gets its answer: ownership moved under it.
          dropped = true;
          worker.posted.push(message);
          return;
        }
        post(message);
      };
      worker.becomeOwner();
      await waitFor(() => expect(dropped).toBe(true));
      worker.becomeOwner();
      await waitFor(() => expect(lost).toHaveBeenCalledWith('lost@x'));
      expect(lost).toHaveBeenCalledTimes(1);
      const after = await getAccountRecord('lost@x');
      const prunes = worker.posted.filter((m) => m.kind === 'prune-files') as unknown as Array<{ keep: string[] }>;
      expect(prunes.at(-1)?.keep).toContain(after!.file);
      expect(prunes.at(-1)?.keep).not.toContain(before!.file);
      store.stop();
    });

    it('stays quiet on a normal reopen', async () => {
      await open();
      const worker = await open();
      expect(lost).not.toHaveBeenCalled();
      expect(worker.posted.some((m) => m.kind === 'prune-files')).toBe(false);
    });

    it('tells the page when the file went and the key stayed', async () => {
      await open();
      FakeWorker.openResult = { created: true };
      try {
        await open();
      } finally {
        FakeWorker.openResult = undefined;
      }
      expect(lost).toHaveBeenCalledWith('lost@x');
    });

    it('doesn\'t remember an account that was removed', async () => {
      await open();
      vi.spyOn(StoreClient.prototype, 'removeAccount').mockResolvedValue(true as never);
      await getStore().remove('lost@x');
      getStore().stop();
      vi.restoreAllMocks();
      await open();
      expect(lost).not.toHaveBeenCalled();
    });
  });

  it('runs the client\'s refresh when the worker needs auth, and hands the result over', async () => {
    allowEngine();
    const store = getStore();
    await store.ensureOpen('a@x');
    const worker = FakeWorker.all[0];
    worker.onmessage?.({ data: { kind: 'need-auth', account: 'a@x' } } as MessageEvent);
    await waitFor(() => expect(worker.posted).toContainEqual({ kind: 'set-auth', account: 'a@x', auth: 'Bearer fresh' }));
    store.stop();
  });

  it('forgets the key when an account is removed, also in a tab that isn\'t the owner', async () => {
    allowEngine();
    const store = getStore();
    await store.ensureOpen('a@x');
    const worker = FakeWorker.all[0];
    worker.becomeOwner();
    await waitFor(() => expect(worker.posted.some((m) => m.kind === 'open')).toBe(true));
    expect(await getAccountRecord('a@x')).not.toBeNull();

    const owner = new FakeChannel('bulwark-store-rpc');
    owner.postMessage({ kind: 'owner-changed', owner: 'worker' });
    const removed: unknown[] = [];
    owner.onmessage = (event) => {
      const message = event.data as { kind: string; id: string; from: string; method: string; params: unknown };
      if (message.kind !== 'rpc') return;
      removed.push([message.method, message.params]);
      owner.postMessage({ kind: 'reply', id: message.id, to: message.from, result: true });
    };
    const record = await getAccountRecord('a@x');
    await store.remove('a@x');
    expect(await getAccountRecord('a@x')).toBeNull();
    expect(removed).toEqual([['removeAccount', { account: 'a@x', file: record?.file }]]);
    store.stop();
  });

  it('opens an account again once another tab removed it', async () => {
    allowEngine();
    const store = getStore();
    await store.ensureOpen('a@x');
    const worker = FakeWorker.all[0];
    worker.becomeOwner();
    await waitFor(() => expect(worker.posted.filter((m) => m.kind === 'open')).toHaveLength(1));
    await store.ensureOpen('a@x');
    expect(worker.posted.filter((m) => m.kind === 'open')).toHaveLength(1);

    worker.onmessage?.({ data: { kind: 'event', event: { type: 'removed', account: 'a@x' } } } as MessageEvent);
    await store.ensureOpen('a@x');
    await waitFor(() => expect(worker.posted.filter((m) => m.kind === 'open')).toHaveLength(2));
    store.stop();
  });

  it('sends the scope at every refresh once it has heard the policy, and none before', async () => {
    let hear: () => void = () => {};
    configureStore({
      inputs: () => ({ session: FAKE_SESSION, auth: 'Basic x', scope: { days: 7, attachments: true, maxAttachmentBytes: 1, maxTotalBytes: 1 }, invertedKeywordSort: true }),
      refreshAuth: async () => null,
      onEvent: () => {},
      ownerTaken: () => new Promise<void>((resolve) => { hear = resolve; }),
    });
    const store = getStore();
    await store.ensureOpen('a@x');
    const worker = FakeWorker.all[0];
    const owner = new FakeChannel('bulwark-store-rpc');
    const sent: string[] = [];
    owner.onmessage = (event) => {
      const message = event.data as { kind: string; id: string; from: string; method: string };
      if (message.kind === 'who-owns') owner.postMessage({ kind: 'owner-changed', owner: 'worker' });
      if (message.kind !== 'rpc') return;
      sent.push(message.method);
      owner.postMessage({ kind: 'reply', id: message.id, to: message.from });
    };
    worker.becomeOwner();
    await waitFor(() => expect(worker.posted.some((m) => m.kind === 'open')).toBe(true));
    const open = worker.posted.find((m) => m.kind === 'open') as { params: { scope?: unknown } };
    expect(open.params.scope).toBeUndefined();
    store.refresh('a@x');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(sent).toEqual([]);

    hear();
    await waitFor(() => expect(sent).toEqual(['setScope']));
    store.refresh('a@x');
    await waitFor(() => expect(sent).toEqual(['setScope', 'setScope']));
    store.stop();
  });

  it('stops waiting when the engine couldn\'t start in this browser', async () => {
    allowEngine();
    const store = getStore();
    await store.ensureOpen('a@x');
    FakeWorker.all[0].onmessage?.({ data: { kind: 'event', event: { type: 'error', account: '', area: 'store', message: 'no wasm' } } } as MessageEvent);
    await expect(store.answer('a@x', [])).rejects.toThrow('could not start');
    store.stop();
  });
});
