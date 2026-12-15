import { logger } from '@/lib/logger';
import type { CollectionOptions, DocCollection } from '@/lib/shared-store';
import { isStoreUnavailable, StoredDataUnreadableError } from '@/lib/stored-data-errors';
import { errorMessage } from '@/lib/error-message';

/** The id of the one JSON state document each of these collections holds. */
export const STATE_DOC = 'state.json';

/**
 * A collection that holds one `state.json`, in `dir()` in local mode and
 * once for the whole deployment with a shared store.
 */
export function stateCollection(dir: () => string): CollectionOptions {
  return {
    local: {
      dir,
      idOf: (relative) => (relative === STATE_DOC ? relative : null),
    },
  };
}

export interface JsonStateDoc<T> {
  /** A fresh copy of the defaults. */
  defaults(): T;
  /** Stored bytes as state: the defaults with what is stored on top. Throws when they don't parse. */
  parse(data: Buffer): T;
  serialize(state: T): string;
  /**
   * The stored state, or the defaults when there is none or it can't be
   * read (logged, and the stored copy left alone). Throws
   * StoreUnavailableError when the shared store is down.
   */
  load(): Promise<T>;
  save(state: T): Promise<void>;
  /**
   * Change some fields against what is stored now, so a write that landed
   * meanwhile isn't undone. `change` may run more than once. Returns the
   * state written.
   */
  update(change: (state: T) => void): Promise<T>;
}

export interface JsonStateDocOptions<T> {
  docs: () => DocCollection;
  /** Prefix of the log lines, e.g. 'telemetry'. */
  label: string;
  defaults: () => T;
  /** Applied to the defaults merged with what is stored, for fields that need checking. */
  normalize?: (state: T, stored: Partial<T>) => T;
  /**
   * What update does with a stored state that doesn't parse. 'refuse'
   * throws StoredDataUnreadableError (for `name`) and leaves it
   * as it is: right for state that holds an admin's choices, which writing
   * the defaults with one change would throw away. 'reset' starts from the
   * defaults: right for state that only caches results, which the next
   * write heals.
   */
  unreadable: { mode: 'refuse'; name: string } | { mode: 'reset' };
}

export function jsonStateDoc<T extends object>(options: JsonStateDocOptions<T>): JsonStateDoc<T> {
  const { docs, label, defaults, normalize, unreadable } = options;

  function parse(data: Buffer): T {
    const stored = JSON.parse(data.toString('utf8')) as Partial<T>;
    const merged = { ...defaults(), ...stored };
    return normalize ? normalize(merged, stored) : merged;
  }

  function serialize(state: T): string {
    return JSON.stringify(state, null, 2);
  }

  async function load(): Promise<T> {
    try {
      const current = await docs().get(STATE_DOC);
      return current ? parse(current.data) : defaults();
    } catch (err) {
      if (isStoreUnavailable(err)) throw err;
      // Unreadable is not missing: answer with the defaults, and leave the
      // stored copy alone so a passing read error can't throw it away.
      logger.warn(`${label}: state read failed`, { error: errorMessage(err) });
      return defaults();
    }
  }

  async function save(state: T): Promise<void> {
    await docs().put(STATE_DOC, serialize(state));
  }

  async function update(change: (state: T) => void): Promise<T> {
    let next = defaults();
    await docs().update(STATE_DOC, (current) => {
      let state: T;
      try {
        state = current ? parse(current) : defaults();
      } catch (err) {
        if (unreadable.mode === 'refuse') throw new StoredDataUnreadableError(unreadable.name, { cause: err });
        state = defaults();
      }
      change(state);
      next = state;
      return serialize(state);
    });
    return next;
  }

  return { defaults, parse, serialize, load, save, update };
}
