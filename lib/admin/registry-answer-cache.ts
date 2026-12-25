import { onSharedChange } from '@/lib/shared-store/changes';

const CACHE_TTL_MS = 5_000;

interface Kept<T> {
  at: number;
  answer: T;
  /** Bumped on every change, so a read that started before can't store a stale answer. */
  generation: number;
}

/**
 * What the proxy asks the plugin registry on every page load, kept for five
 * seconds: short enough that an install shows at once without a read each time.
 * Any failure of `read` gives `empty`, so a broken registry never opens anything.
 *
 * On globalThis under `name`: the proxy has its own copy of this module, and an
 * install handled by a route must clear the proxy's cache too. Dropped at once
 * when the plugins (or the config and policy that gate them) change, on this
 * replica or another one (#1066).
 */
export function registryAnswerCache<T>(name: string, empty: T, read: () => Promise<T>) {
  const key = Symbol.for(name);
  const kept = (): Kept<T> =>
    (globalThis as unknown as Record<symbol, Kept<T>>)[key] ??= { at: 0, answer: empty, generation: 0 };

  /** Makes the next call, in every copy of the module, read the registry again. */
  const forget = (): void => {
    const cache = kept();
    cache.at = 0;
    cache.answer = empty;
    cache.generation++;
  };
  for (const area of ['plugins', 'config', 'policy']) onSharedChange(area, forget);

  const get = async (): Promise<T> => {
    const cache = kept();
    const now = Date.now();
    if (now - cache.at < CACHE_TTL_MS) return cache.answer;
    const { generation } = cache;
    const answer = await read().catch(() => empty);
    if (cache.generation === generation) {
      cache.answer = answer;
      cache.at = now;
    }
    return answer;
  };
  return { get, forget };
}
