import { afterEach, describe, expect, it } from 'vitest';
import { withVaultLock, withVaultLockIfFree } from '../vault-lock';

/** An exclusive lock manager as the browser's: one holder per name, the rest queue; `ifAvailable` gets null while held. */
function fakeLocks() {
  const queues = new Map<string, Array<() => void>>();
  const held = new Set<string>();
  const names: string[] = [];
  const release = (name: string) => {
    const next = queues.get(name)?.shift();
    if (next) next();
    else held.delete(name);
  };
  const manager = {
    request: async (name: string, ...rest: unknown[]) => {
      names.push(name);
      const callback = rest.at(-1) as (lock: unknown) => Promise<unknown>;
      const options = (rest.length > 1 ? rest[0] : {}) as { ifAvailable?: boolean };
      if (held.has(name)) {
        if (options.ifAvailable) return callback(null);
        await new Promise<void>((resolve) => {
          const queue = queues.get(name) ?? [];
          queue.push(resolve);
          queues.set(name, queue);
        });
      } else {
        held.add(name);
      }
      try {
        return await callback({ name });
      } finally {
        release(name);
      }
    },
  };
  Object.defineProperty(navigator, 'locks', { configurable: true, value: manager });
  return { names, held };
}

function deferred() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

afterEach(() => {
  delete (navigator as unknown as { locks?: unknown }).locks;
});

describe('the vault lock', () => {
  it('runs changes one at a time across tabs, under one name', async () => {
    const { names } = fakeLocks();
    const events: string[] = [];
    const gate = deferred();
    const first = withVaultLock(async () => {
      events.push('first starts');
      await gate.promise;
      events.push('first ends');
    });
    const second = withVaultLock(async () => {
      events.push('second runs');
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(['first starts']);
    gate.resolve();
    await Promise.all([first, second]);
    expect(events).toEqual(['first starts', 'first ends', 'second runs']);
    expect(new Set(names)).toEqual(new Set(['bulwark-app-lock-vault']));
  });

  it('a lock-time seal goes on at once while another change holds it, and takes it when it is free', async () => {
    const { held } = fakeLocks();
    const events: string[] = [];
    const gate = deferred();
    const holder = withVaultLock(async () => {
      events.push('PIN change holds the lock');
      await gate.promise;
      events.push('PIN change done');
    });
    await Promise.resolve();
    await withVaultLockIfFree(async () => {
      events.push('seal ran without waiting');
    });
    gate.resolve();
    await holder;
    let heldWhileSealing = false;
    await withVaultLockIfFree(async () => {
      heldWhileSealing = held.has('bulwark-app-lock-vault');
    });
    expect(events).toEqual(['PIN change holds the lock', 'seal ran without waiting', 'PIN change done']);
    expect(heldWhileSealing).toBe(true);
  });

  it('without Web Locks, this tab\'s own changes still take turns, and one that fails doesn\'t stop the next', async () => {
    expect((navigator as unknown as { locks?: unknown }).locks).toBeUndefined();
    const events: string[] = [];
    const gate = deferred();
    const first = withVaultLock(async () => {
      events.push('first starts');
      await gate.promise;
      throw new Error('failed');
    });
    const second = withVaultLock(async () => {
      events.push('second runs');
      return 2;
    });
    await Promise.resolve();
    expect(events).toEqual(['first starts']);
    gate.resolve();
    await expect(first).rejects.toThrow('failed');
    expect(await second).toBe(2);
    expect(events).toEqual(['first starts', 'second runs']);
  });
});
