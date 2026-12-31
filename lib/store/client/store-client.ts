/**
 * The page's side of the local store. Each tab starts its own worker, which
 * waits for the owner lock. Calls go over a BroadcastChannel to whichever
 * worker owns the store, including this tab's own, so a tab doesn't need to
 * know whether it's the owner. A key never goes over the channel.
 */

import type { StoreEvent, StoreScope } from '../area';
import type { JmapResponse, MethodCall, StoreSession } from '../engine/transport';
import { SQLITE3MC_PUBLIC_DIR } from '../sqlite-version';
import {
  RPC_CHANNEL,
  type ChannelMessage,
  type OpenAccountParams,
  type PageToWorker,
  type RpcReply,
  type StoreRpc,
  type WorkerToPage,
} from '../worker/protocol';

const CALL_TIMEOUT_MS = 60_000;
const OWNER_WAIT_MS = 15_000;
/** Calls waiting on the owner ask it this often whether it's still there. */
const OWNER_PING_MS = 10_000;
const OWNER_PING_MISSES = 3;
/** A first sync of a large account runs a long time, and its promise is what ends "syncing". */
const SYNC_TIMEOUT_MS = 30 * 60_000;

export class StoreOwnerGoneError extends Error {
  constructor() {
    super('The local store is not available in this browser window');
    this.name = 'StoreOwnerGoneError';
  }
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export interface StoreClientOptions {
  /** NEXT_PUBLIC_BASE_PATH plus the build id, passed in so this works in tests. */
  basePath?: string;
  buildId?: string;
  onEvent?(event: StoreEvent): void;
  /** The tab became the owner: open its accounts. */
  onOwner?(): void;
  /** The worker asks for a fresh Authorization header. */
  onNeedAuth?(account: string): void;
  /** Another tab signed everyone out: this tab's worker is gone. */
  onHalted?(): void;
}

export class StoreClient {
  readonly clientId = crypto.randomUUID();
  private worker: Worker | null = null;
  /** The worker's script has loaded: it said something. */
  private workerRuns = false;
  private channel: BroadcastChannel | null = null;
  private owner: string | null = null;
  private isOwner = false;
  private readonly pending = new Map<string, Pending>();
  private readonly ownerWaiters: Array<() => void> = [];
  private ownerWatch: ReturnType<typeof setInterval> | null = null;
  private ownerAnswered: (() => void) | null = null;
  private lifecycleBound = false;

  constructor(private readonly options: StoreClientOptions = {}) {}

  static supported(): boolean {
    return typeof Worker === 'function'
      && typeof BroadcastChannel === 'function'
      && typeof navigator !== 'undefined'
      && Boolean(navigator.locks)
      && typeof navigator.storage?.getDirectory === 'function'
      // createSyncAccessHandle itself only exists inside a dedicated worker,
      // so the page can't check for it. A browser without it fails at the
      // worker's start, which the page hears as an error event.
      && typeof FileSystemFileHandle !== 'undefined';
  }

  start(): void {
    if (this.worker) return;
    this.channel = new BroadcastChannel(RPC_CHANNEL);
    this.channel.onmessage = (event: MessageEvent<ChannelMessage>) => this.onChannel(event.data);
    this.startWorker();
    navigator.serviceWorker?.addEventListener?.('controllerchange', this.onNewServiceWorker);
    // An owner from before this tab won't announce itself again.
    this.channel.postMessage({ kind: 'who-owns' } satisfies ChannelMessage);
    this.bindLifecycle();
  }

  private startWorker(): void {
    const base = this.options.basePath ?? '';
    const query = this.options.buildId ? `?v=${encodeURIComponent(this.options.buildId)}` : '';
    this.workerRuns = false;
    this.worker = new Worker(`${base}/store-worker.js${query}`, { type: 'module' });
    this.worker.onmessage = (event: MessageEvent<WorkerToPage>) => this.onWorker(event.data);
    this.post({
      kind: 'init',
      clientId: this.clientId,
      moduleUrl: new URL(`${base}/${SQLITE3MC_PUBLIC_DIR}/sqlite3.mjs`, location.origin).href,
    });
  }

  /**
   * A script request made while a new service worker takes over may never be
   * answered, with no error event either. A worker that hasn't run yet has
   * nothing open, so another one can take its place. One that runs is left
   * alone, however long it takes to get the store.
   */
  private readonly onNewServiceWorker = (): void => {
    if (!this.worker || this.workerRuns) return;
    this.worker.onmessage = null;
    this.worker.terminate();
    this.startWorker();
  };

  private bindLifecycle(): void {
    if (this.lifecycleBound) return;
    this.lifecycleBound = true;
    // A clean handover when the tab goes. If this doesn't get to run, the lock
    // and the handles die with the worker and the next owner retries.
    addEventListener('pagehide', (event) => {
      if (!event.persisted) void this.release().catch(() => {});
    });
  }

  private post(message: PageToWorker): void {
    this.worker?.postMessage(message);
  }

  private onWorker(message: WorkerToPage): void {
    this.workerRuns = true;
    switch (message.kind) {
      case 'owner':
        this.isOwner = true;
        // Not an owner to call yet. This message can overtake the worker's
        // channel getting registered, and a call posted then never reaches it,
        // so calls wait for the worker's answer on the channel itself.
        this.channel?.postMessage({ kind: 'who-owns' } satisfies ChannelMessage);
        this.options.onOwner?.();
        break;
      case 'result': {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) {
          const error = new Error(message.error);
          if (message.errorName) error.name = message.errorName;
          pending.reject(error);
        } else {
          pending.resolve(message.result);
        }
        break;
      }
      case 'need-auth':
        this.options.onNeedAuth?.(message.account);
        break;
      case 'event':
        // The owner's events also reach every other tab over the channel.
        this.options.onEvent?.(message.event);
        break;
    }
  }

  private onChannel(message: ChannelMessage): void {
    switch (message.kind) {
      case 'reply':
        if ((message as RpcReply).to === this.clientId) this.settle(message);
        break;
      case 'event':
        if (!this.isOwner) this.options.onEvent?.(message.event);
        break;
      case 'owner-changed':
        this.owner = message.owner;
        if (message.owner) this.ownerAnswered?.();
        if (message.owner) this.flushOwnerWaiters();
        break;
      case 'shutdown':
        this.halt();
        this.options.onHalted?.();
        break;
      default:
        break;
    }
  }

  private settle(message: RpcReply): void {
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) {
      const error = new Error(message.error);
      if (message.errorName) error.name = message.errorName;
      pending.reject(error);
    } else {
      pending.resolve(message.result);
    }
  }

  /**
   * A tab that's frozen or stuck keeps the lock, and nothing else would tell.
   * While calls wait, the owner is asked to answer; when it doesn't for a while,
   * they stop waiting instead of running into their long time limits.
   */
  private watchOwner(): void {
    if (this.ownerWatch) return;
    let unanswered = 0;
    this.ownerAnswered = () => { unanswered = 0; };
    this.ownerWatch = setInterval(() => {
      if (this.pending.size === 0) {
        this.stopWatchingOwner();
        return;
      }
      if (unanswered >= OWNER_PING_MISSES) {
        this.owner = null;
        this.stopWatchingOwner();
        for (const [id, pending] of this.pending) {
          this.pending.delete(id);
          clearTimeout(pending.timer);
          pending.reject(new StoreOwnerGoneError());
        }
        return;
      }
      unanswered += 1;
      this.channel?.postMessage({ kind: 'who-owns' } satisfies ChannelMessage);
    }, OWNER_PING_MS);
  }

  private stopWatchingOwner(): void {
    if (this.ownerWatch) clearInterval(this.ownerWatch);
    this.ownerWatch = null;
    this.ownerAnswered = null;
  }

  private flushOwnerWaiters(): void {
    for (const waiter of this.ownerWaiters.splice(0)) waiter();
  }

  private track<T>(id: string, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new StoreOwnerGoneError());
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
    });
  }

  private async waitForOwner(): Promise<void> {
    if (this.owner) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new StoreOwnerGoneError()), OWNER_WAIT_MS);
      this.ownerWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private async rpc<K extends keyof StoreRpc>(method: K, params: Parameters<StoreRpc[K]>[0], timeoutMs = CALL_TIMEOUT_MS): Promise<ReturnType<StoreRpc[K]>> {
    await this.waitForOwner();
    this.watchOwner();
    const id = crypto.randomUUID();
    const result = this.track<ReturnType<StoreRpc[K]>>(id, timeoutMs);
    this.channel?.postMessage({ kind: 'rpc', id, from: this.clientId, method, params } as ChannelMessage);
    return result;
  }

  private direct<T>(message: PageToWorker & { id: string }, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
    const result = this.track<T>(message.id, timeoutMs);
    this.post(message);
    return result;
  }

  // ---- Owner only: these carry keys or manage files ----

  get ownsStore(): boolean {
    return this.isOwner;
  }

  /** Whether it is this tab that owns the store, once some tab does. */
  async ownerIsHere(): Promise<boolean> {
    await this.waitForOwner();
    return this.owner === this.clientId;
  }

  /** `created`: there was no database under this name. */
  openAccount(params: OpenAccountParams): Promise<{ created?: boolean } | undefined> {
    return this.direct({ kind: 'open', id: crypto.randomUUID(), params });
  }

  /** Deletes every store file but these. */
  pruneFiles(keep: string[]): Promise<void> {
    return this.direct({ kind: 'prune-files', id: crypto.randomUUID(), keep });
  }

  /** Copies an open account into a new file under a new key. It ends with the account closed. */
  rekeyAccount(account: string, file: string, keyHex: string): Promise<void> {
    return this.direct({ kind: 'rekey', id: crypto.randomUUID(), account, file, keyHex }, SYNC_TIMEOUT_MS);
  }

  setAuth(account: string, auth: string | null): void {
    this.post({ kind: 'set-auth', account, auth });
  }

  setSession(account: string, session: StoreSession): void {
    this.post({ kind: 'set-session', account, session });
  }

  setInvertedKeywordSort(account: string, inverted: boolean): void {
    this.post({ kind: 'set-inverted', account, inverted });
  }

  /** Hands the store over: the worker closes everything, then lets go of the lock. */
  async release(): Promise<void> {
    if (!this.worker) return;
    if (this.isOwner) {
      await this.direct({ kind: 'release', id: crypto.randomUUID() });
      this.isOwner = false;
      this.owner = null;
    }
    this.halt();
  }

  /**
   * Stops at once, with no handover. For a sign-out: the data goes anyway, and
   * the worker's end frees the lock and the OPFS handles.
   */
  halt(): void {
    navigator.serviceWorker?.removeEventListener?.('controllerchange', this.onNewServiceWorker);
    this.worker?.terminate();
    this.worker = null;
    this.channel?.close();
    this.channel = null;
    this.isOwner = false;
    this.owner = null;
    this.stopWatchingOwner();
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new StoreOwnerGoneError());
    }
  }

  // ---- Any tab ----

  answer(account: string, calls: MethodCall[]): Promise<JmapResponse | null> {
    return this.rpc('answer', { account, calls });
  }

  sync(account: string): Promise<void> {
    return this.rpc('sync', { account }, SYNC_TIMEOUT_MS);
  }

  setScope(account: string, scope: StoreScope): Promise<void> {
    return this.rpc('setScope', { account, scope });
  }

  removeAccount(account: string, file: string): Promise<boolean> {
    return this.rpc('removeAccount', { account, file });
  }

  noteStateChange(account: string, changed: Record<string, Record<string, string>>): Promise<void> {
    return this.rpc('noteStateChange', { account, changed });
  }

  setOnline(online: boolean): Promise<void> {
    return this.rpc('setOnline', { online });
  }

  area<T = unknown>(account: string, name: string, params?: unknown): Promise<T> {
    return this.rpc('area', { account, name, params }) as Promise<T>;
  }
}
