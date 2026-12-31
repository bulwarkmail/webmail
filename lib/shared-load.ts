import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { currentStoreEpoch } from '@/lib/store-epoch';

interface RunningLoad<T> { epoch: number; promise: Promise<T>; next?: Promise<T> }

/**
 * One load per login at a time: whoever asks while one is running gets that
 * one's answer. With `changed` the caller knows of a change the running load
 * may have missed. `after`: it gets the load that follows the running one,
 * and however many ask, one follows; for loads too large to run twice.
 * `at once`: it starts its own, and who asks next gets that one. A load from
 * before an account switch is nobody's any more.
 */
export function sharedLoad<T, O>(load: (client: IJMAPClient, options: O) => Promise<T>) {
  const running = new WeakMap<IJMAPClient, RunningLoad<T>>();

  function start(client: IJMAPClient, options: O): Promise<T> {
    const entry: RunningLoad<T> = { epoch: currentStoreEpoch(), promise: load(client, options) };
    running.set(client, entry);
    const over = () => { if (running.get(client) === entry && (!entry.next || currentStoreEpoch() !== entry.epoch)) running.delete(client); };
    entry.promise.then(over, over);
    return entry.promise;
  }

  return (client: IJMAPClient, options: O, { changed }: { changed?: 'after' | 'at once' } = {}): Promise<T> => {
    const entry = running.get(client);
    if (!entry || changed === 'at once' || entry.epoch !== currentStoreEpoch()) return start(client, options);
    if (entry.next) return entry.next;
    if (!changed) return entry.promise;
    const next = () => (currentStoreEpoch() === entry.epoch ? start(client, options) : entry.promise);
    entry.next = entry.promise.then(next, next);
    return entry.next;
  };
}
