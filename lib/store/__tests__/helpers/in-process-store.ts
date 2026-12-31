/**
 * The local store for tests of lib/offline: the real engine on node:sqlite in
 * the same process, behind the seam the page uses. Fetches nothing unless a
 * test hands it a transport.
 */

import { DEFAULT_SCOPE, type StoreEvent, type StoreScope } from '../../area';
import { STORE_AREAS } from '../../areas';
import type { StoreBackend, StorePageHooks } from '../../client/api';
import { AccountEngine } from '../../engine/account-engine';
import type { JmapTransport, MethodCall, StoreSession } from '../../engine/transport';
import type { StorageAdapter } from '../../storage';
import { FAKE_SESSION } from './fake-jmap';
import { openMemoryStore } from './node-adapter';

const NO_SERVER: JmapTransport = {
  request: async () => { throw new Error('This test has no server for the store'); },
  download: async () => new Uint8Array(),
  upload: async () => ({ blobId: 'x', type: '', size: 0 }),
};

/**
 * What crosses to the worker and back is a copy, except a Blob: that goes by
 * reference there, and jsdom's Blob can't be cloned here.
 */
function acrossWorker<T>(value: T): T {
  if (value instanceof Blob) return value;
  if (Array.isArray(value)) return value.map(acrossWorker) as T;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, acrossWorker(item)])) as T;
  }
  return structuredClone(value);
}

export class InProcessStore implements StoreBackend {
  readonly engines = new Map<string, AccountEngine>();
  readonly dbs = new Map<string, StorageAdapter>();
  /** What a test wants a failing store to do. */
  failArea: ((name: string) => boolean) | null = null;
  removed: string[] = [];
  stopped = 0;
  isSupported = true;

  /** What the page hears, including from a tab that doesn't own the store. */
  onEvent: ((event: StoreEvent) => void) | null = null;

  constructor(private readonly transport: JmapTransport = NO_SERVER, private readonly session: StoreSession = FAKE_SESSION) {}

  private page: () => StorePageHooks | null = () => null;
  private readonly opened = new Set<string>();

  usePage(hooks: () => StorePageHooks | null): void {
    this.page = hooks;
  }

  /** As the page does: each opening hands over the session of whoever is signed in, and the store keeps it. */
  private open(account: string): AccountEngine {
    const session = this.opened.has(account) ? null : this.page()?.inputs(account).session;
    const engine = this.engine(account, session);
    this.opened.add(account);
    if (session) engine.setSession(session);
    return engine;
  }

  supported(): boolean {
    return this.isSupported;
  }

  engine(account: string, session?: StoreSession | null): AccountEngine {
    let engine = this.engines.get(account);
    if (!engine) {
      const db = openMemoryStore();
      this.dbs.set(account, db);
      engine = new AccountEngine({
        account,
        db,
        session: session ?? this.session,
        transport: this.transport,
        areas: STORE_AREAS,
        scope: { ...DEFAULT_SCOPE, days: null },
        sleep: async () => {},
        emit: (event) => this.onEvent?.(event),
      });
      this.engines.set(account, engine);
    }
    return engine;
  }

  has(account: string): boolean {
    return this.engines.has(account);
  }

  async ensureOpen(account: string, session?: StoreSession | null): Promise<void> {
    this.engine(account, session);
  }

  refresh(): void {}

  async answer(account: string, calls: MethodCall[]) {
    const answer = await this.engine(account).answer(calls);
    // Across the worker boundary answers are copies.
    return answer ? structuredClone(answer) : null;
  }

  async area<T = unknown>(account: string, name: string, params?: unknown): Promise<T> {
    if (this.failArea?.(name)) throw new Error(`${name} failed`);
    await this.held.get(account);
    const result = await this.open(account).areaCall(name, acrossWorker(params));
    return (result === undefined ? undefined : acrossWorker(result)) as T;
  }

  async setScope(account: string, scope: StoreScope): Promise<void> {
    const engine = this.engine(account);
    if (engine.setScope(scope)) await engine.requestSync();
  }

  async sync(account: string): Promise<void> {
    await this.engine(account).requestSync();
  }

  async noteStateChange(account: string, changed: Record<string, Record<string, string>>): Promise<void> {
    this.engine(account).noteStateChange(changed);
  }

  async setOnline(online: boolean): Promise<void> {
    for (const engine of this.engines.values()) engine.setOnline(online);
  }

  async remove(account: string): Promise<void> {
    this.removed.push(account);
    await this.engines.get(account)?.close();
    this.dbs.get(account)?.close();
    this.engines.delete(account);
    this.dbs.delete(account);
    this.opened.delete(account);
  }

  hasStore(id: string): boolean {
    return this.engines.has(id);
  }

  async close(account: string): Promise<void> {
    this.opened.delete(account);
  }

  /** Whether this window owns the stores: without it, another one would have to open them. */
  owner = true;

  async ownsStore(): Promise<boolean> {
    return this.owner;
  }

  private readonly held = new Map<string, Promise<void>>();

  async hold(account: string): Promise<() => void> {
    let letGo = () => {};
    this.held.set(account, new Promise<void>((resolve) => { letGo = resolve; }));
    return () => {
      this.held.delete(account);
      letGo();
    };
  }

  async moveKey(from: string, to: string): Promise<void> {
    if (this.engines.has(to)) throw new Error('That id has a store');
    const engine = this.engines.get(from);
    const db = this.dbs.get(from);
    if (engine) this.engines.set(to, engine);
    if (db) this.dbs.set(to, db);
    this.engines.delete(from);
    this.dbs.delete(from);
    this.opened.delete(from);
  }

  stop(): void {
    this.stopped += 1;
    for (const engine of this.engines.values()) void engine.close();
    this.engines.clear();
    this.dbs.clear();
  }
}
