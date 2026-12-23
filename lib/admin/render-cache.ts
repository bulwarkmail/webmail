import { onSharedChange } from '@/lib/shared-store/changes';

/**
 * Images rendered from the branding (og-image, pwa-icon, pwa-screenshot),
 * kept so each is made once. Keyed by the source URL, which for an upload
 * carries the file's version (`?v=`), so a re-upload renders anew. Each
 * cache holds at most MAX_ENTRIES (the least recently used goes first; a
 * deployment with many domains used to grow it without bound), and all of
 * them are dropped when the branding or config changes, on this instance or
 * another one (#1066).
 *
 * On globalThis: one set of caches per process, whichever module copy asks.
 *
 * The routes answer anyone, so a source is asked for once however many ask
 * at a time, and one that fails (a linked logo that is gone, a file that is
 * no picture) isn't asked for again for a minute.
 */

export const MAX_ENTRIES = 256;
const FAILURE_TTL_MS = 60_000;

/** The source failed less than a minute ago and wasn't asked again. */
export class RecentlyFailedError extends Error {
  constructor(key: string) {
    super(`Not rendered again yet: ${key}`);
    this.name = 'RecentlyFailedError';
  }
}

export interface RenderCache {
  has(key: string): boolean;
  get(key: string): Blob | undefined;
  set(key: string, value: Blob): void;
  /**
   * The kept image, or the one `make` renders, which is then kept. Callers
   * that come while it is being made share it. Rejects as `make` does, and
   * with {@link RecentlyFailedError} for the minute after that.
   */
  render(key: string, make: () => Promise<Blob>): Promise<Blob>;
  readonly size: number;
}

const KEY = Symbol.for('bulwark.admin.renderCaches');
const RUNS_KEY = Symbol.for('bulwark.admin.renderRuns');

interface Runs {
  running: Map<string, Promise<Blob>>;
  /** When each failed source may be asked for again. */
  failed: Map<string, number>;
}

function caches(): Map<string, Map<string, Blob>> {
  const g = globalThis as typeof globalThis & { [KEY]?: Map<string, Map<string, Blob>> };
  return (g[KEY] ??= new Map());
}

function runs(): Runs {
  const g = globalThis as typeof globalThis & { [RUNS_KEY]?: Runs };
  return (g[RUNS_KEY] ??= { running: new Map(), failed: new Map() });
}

export function clearRenderCaches(): void {
  for (const cache of caches().values()) cache.clear();
  // What is being rendered now may be of the branding before the change.
  runs().running.clear();
  runs().failed.clear();
}

for (const area of ['branding', 'config']) onSharedChange(area, () => clearRenderCaches());

export function renderCache(name: string): RenderCache {
  const entries = () => {
    const all = caches();
    let cache = all.get(name);
    if (!cache) all.set(name, (cache = new Map()));
    return cache;
  };
  const set = (key: string, value: Blob) => {
    const cache = entries();
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  };
  return {
    has: (key) => entries().has(key),
    get(key) {
      const cache = entries();
      const value = cache.get(key);
      if (value !== undefined) {
        // Most recently used last.
        cache.delete(key);
        cache.set(key, value);
      }
      return value;
    },
    set,
    async render(key, make) {
      const kept = this.get(key);
      if (kept) return kept;
      const { running, failed } = runs();
      const id = `${name}|${key}`;
      const mayAskAt = failed.get(id);
      if (mayAskAt !== undefined) {
        if (mayAskAt > Date.now()) throw new RecentlyFailedError(id);
        failed.delete(id);
      }
      const others = running.get(id);
      if (others) return others;
      const work: Promise<Blob> = make().then((blob) => {
        if (running.get(id) === work) set(key, blob);
        return blob;
      }, (error) => {
        if (running.get(id) === work) {
          failed.set(id, Date.now() + FAILURE_TTL_MS);
          while (failed.size > MAX_ENTRIES) failed.delete(failed.keys().next().value!);
        }
        throw error;
      }).finally(() => {
        if (running.get(id) === work) running.delete(id);
      });
      running.set(id, work);
      return work;
    },
    get size() {
      return entries().size;
    },
  };
}
