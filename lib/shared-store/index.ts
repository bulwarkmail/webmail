import { hostname } from 'node:os';
import { logger } from '@/lib/logger';
import { readFileEnv } from '@/lib/read-file-env';
import { createLocalStore } from './local';
import { createRedisStore, randomHolderSuffix } from './redis';
import type { SharedStore } from './types';

export * from './types';

/**
 * The one store of this process. On globalThis, because Next evaluates this
 * module once per bundle entry (proxy, instrumentation, each route bundle)
 * and they must all share one connection and one set of local maps.
 */
interface StoreGlobals {
  store?: SharedStore;
  replicaId?: string;
  boot?: BootState;
  /** Local mode: how far instrumentation's admin boot got (see localBootState). */
  localBoot?: LocalBootState;
  refusalLogged?: boolean;
}

/**
 * starting: connecting to the store and loading. ready: serving.
 * store-lost: the store was emptied under a running deployment (see
 * changes.ts); the replica keeps its last loaded state and isn't ready.
 * blocked: this replica's local data conflicts with an already initialised
 * store (see boot.ts); it won't serve until an admin resolves it.
 * refused: the configured store address is refused (storeRefusal); it never
 * connects and won't serve until the address or the switch changes.
 * config-unreadable: an admin config file exists but can't be read; it won't
 * serve until it can (lib/admin/config-readable.ts), also in local mode.
 */
export type BootState = 'starting' | 'ready' | 'store-lost' | 'blocked' | 'refused' | 'config-unreadable';

/** Why a store address is refused: it has no password, or it isn't a URL. */
export type StoreRefusal = 'no-password' | 'invalid-url';

const KEY = Symbol.for('bulwark.sharedStore');

function globals(): StoreGlobals {
  const g = globalThis as typeof globalThis & { [KEY]?: StoreGlobals };
  return (g[KEY] ??= {});
}

/** The shared store URL from REDIS_URL or REDIS_URL_FILE, or null for local mode. */
export function sharedStoreUrl(): string | null {
  return process.env.REDIS_URL || readFileEnv(process.env.REDIS_URL_FILE) || null;
}

/**
 * The password ioredis will send for a store address, read the way its
 * parseURL reads it (ioredis 5, built/utils/index.js): '' for none,
 * undefined when ioredis can't read the address either.
 */
function storeUrlPassword(url: string): string | undefined {
  // The last ?password= wins, as in ioredis' loop over the query.
  const fromQuery = (query: string) => new URLSearchParams(query).getAll('password').pop() ?? '';
  try {
    // A port number alone.
    if (!Number.isNaN(Number(url)) && (parseFloat(url) | 0) === parseFloat(url)) return '';
    // A socket path takes its password from the query only.
    if (url.startsWith('/') && !url.startsWith('//')) {
      const q = url.indexOf('?');
      return q === -1 ? '' : fromQuery(url.slice(q + 1));
    }
    const parsed = new URL(/^rediss?:\/\//i.test(url) ? url : url.startsWith('//') ? `redis:${url}` : `redis://${url}`);
    // A user or a password in the address wins, even an empty password: the
    // query counts only when the address has neither.
    if (parsed.username || parsed.password) {
      decodeURIComponent(parsed.username);
      return decodeURIComponent(parsed.password);
    }
    return fromQuery(parsed.search);
  } catch {
    return undefined;
  }
}

/**
 * Why this process must not use the store at `url`, or null when it may. A
 * store without a password takes commands from anything that reaches it,
 * and it holds the admin config, the admin sign-in and the plugins, so the
 * address has to carry one unless SHARED_STORE_ALLOW_NO_PASSWORD=true says
 * only this deployment can reach the store.
 */
export function storeUrlRefusal(url: string): string | null {
  const refusal = refusalOf(url);
  return refusal && REFUSAL_LOG[refusal];
}

const REFUSAL_LOG: Record<StoreRefusal, string> = {
  'invalid-url':
    'The shared store address (REDIS_URL or REDIS_URL_FILE) is not a valid URL. A password with / ? # @ or % ' +
    'in it has to be percent-encoded; openssl rand -hex 32 makes one that needs no encoding.',
  'no-password':
    'The shared store address (REDIS_URL or REDIS_URL_FILE) has no password, so Bulwark does not connect. ' +
    'Set a password on the store and put it in the address (redis://:<password>@host:6379/0), or set ' +
    'SHARED_STORE_ALLOW_NO_PASSWORD=true if nothing but this deployment can reach the store.',
};

function refusalOf(url: string): StoreRefusal | null {
  const password = storeUrlPassword(url);
  if (password === undefined) return 'invalid-url';
  if (password || process.env.SHARED_STORE_ALLOW_NO_PASSWORD?.trim().toLowerCase() === 'true') return null;
  return 'no-password';
}

/** Why the configured store address is refused, or null (also once a store is in use). Never throws. */
export function storeRefusal(): StoreRefusal | null {
  if (globals().store) return null;
  const url = sharedStoreUrl();
  return url ? refusalOf(url) : null;
}

export function getStore(): SharedStore {
  const g = globals();
  if (!g.store) {
    const url = sharedStoreUrl();
    const refusal = url ? refusalOf(url) : null;
    if (refusal) {
      if (!g.refusalLogged) logger.error(REFUSAL_LOG[refusal]);
      g.refusalLogged = true;
      throw new Error(REFUSAL_LOG[refusal]);
    }
    g.store = url
      ? createRedisStore({ url, keyPrefix: process.env.REDIS_KEY_PREFIX || 'bulwark:' })
      : createLocalStore();
  }
  return g.store;
}

/** True when this process runs with a shared store (several replicas possible). */
export function isSharedMode(): boolean {
  return getStore().mode !== 'local';
}

/** Stable for the life of the process: host name plus a random suffix. */
export function replicaId(): string {
  const g = globals();
  g.replicaId ??= `${hostname()}-${randomHolderSuffix()}`;
  return g.replicaId;
}

/**
 * How far the boot chain got. Local mode starts out ready, as it always
 * has; shared mode is "starting" until instrumentation finished connecting,
 * importing and loading (see instrumentation.node.ts). A refused store
 * address is "refused" whatever boot set, and asking never throws for it.
 */
export function bootState(): BootState {
  const g = globals();
  if (storeRefusal()) return 'refused';
  return g.boot ?? (isSharedMode() ? 'starting' : 'ready');
}

export function setBootState(state: BootState): void {
  globals().boot = state;
}

/**
 * Local mode only: whether instrumentation finished the admin boot (config
 * load, admin password, session secret). Requests are served meanwhile, as
 * they always were; /api/ready waits for it, so an update that starts a new
 * container next to the old one switches over once the new one can sign
 * people in. Unset (tests, scripts that never booted) counts as done.
 */
export type LocalBootState = 'starting' | 'done' | 'failed';

export function localBootState(): LocalBootState {
  return globals().localBoot ?? 'done';
}

export function setLocalBootState(state: LocalBootState): void {
  globals().localBoot = state;
}

/** Replace the store (tests). Pass null to go back to the one from the environment. */
export function setStoreForTests(store: SharedStore | null): void {
  const g = globals();
  g.store = store ?? undefined;
  g.boot = undefined;
  g.localBoot = undefined;
  g.refusalLogged = undefined;
}
