import { afterEach, describe, expect, it, vi } from 'vitest';
import { setVaultLockDeadlineForTests, VaultBusyError, withVaultLock, withVaultLockIfFree } from '../vault-lock';
import { installFakeLocks } from './fake-locks';

function deferred() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

let locks: ReturnType<typeof installFakeLocks> | null = null;

afterEach(() => {
  locks?.uninstall();
  locks = null;
  setVaultLockDeadlineForTests(null);
});

describe('the vault lock', () => {
  it('runs changes one at a time across tabs, under one name', async () => {
    locks = installFakeLocks();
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
    await vi.waitFor(() => expect(events).toEqual(['first starts']));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events).toEqual(['first starts']);
    gate.resolve();
    await Promise.all([first, second]);
    expect(events).toEqual(['first starts', 'first ends', 'second runs']);
    expect(new Set(locks.requested)).toEqual(new Set(['bulwark-app-lock-vault']));
  });

  it('a lock-time seal goes on at once while another change holds it, and takes it when it is free', async () => {
    locks = installFakeLocks();
    const events: string[] = [];
    const gate = deferred();
    const holder = withVaultLock(async () => {
      events.push('PIN change holds the lock');
      await gate.promise;
      events.push('PIN change done');
    });
    await vi.waitFor(() => expect(events).toEqual(['PIN change holds the lock']));
    await withVaultLockIfFree(async (held) => {
      events.push(`seal ran without waiting, held ${held}`);
    });
    gate.resolve();
    await holder;
    let heldWhileSealing = false;
    await withVaultLockIfFree(async (held) => {
      heldWhileSealing = held && locks!.held.has('bulwark-app-lock-vault');
    });
    expect(events).toEqual(['PIN change holds the lock', 'seal ran without waiting, held false', 'PIN change done']);
    expect(heldWhileSealing).toBe(true);
  });

  it('gives up waiting after the deadline when another tab holds it and stopped, without running anything', async () => {
    locks = installFakeLocks();
    locks.holdForever('bulwark-app-lock-vault');
    setVaultLockDeadlineForTests(50);
    const work = vi.fn(async () => 'ran');
    await expect(withVaultLock(work)).rejects.toBeInstanceOf(VaultBusyError);
    expect(work).not.toHaveBeenCalled();
    // A lock-time seal still goes on, at once.
    expect(await withVaultLockIfFree(async (held) => (held ? 'held' : 'without'))).toBe('without');
  });

  it('a change that runs longer than the deadline isn\'t cut off: the deadline is for waiting', async () => {
    locks = installFakeLocks();
    setVaultLockDeadlineForTests(30);
    expect(await withVaultLock(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
      return 'finished';
    })).toBe('finished');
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
    await vi.waitFor(() => expect(events).toEqual(['first starts']));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events).toEqual(['first starts']);
    gate.resolve();
    await expect(first).rejects.toThrow('failed');
    expect(await second).toBe(2);
    expect(events).toEqual(['first starts', 'second runs']);
  });

  it('without Web Locks, a turn behind a change that never ends gives up after the deadline, and the queue goes on after it', async () => {
    setVaultLockDeadlineForTests(50);
    const gate = deferred();
    const stuck = withVaultLock(async () => {
      await gate.promise;
      return 'stuck done';
    });
    const behind = vi.fn(async () => 'ran');
    await expect(withVaultLock(behind)).rejects.toBeInstanceOf(VaultBusyError);
    expect(behind).not.toHaveBeenCalled();
    gate.resolve();
    expect(await stuck).toBe('stuck done');
    expect(await withVaultLock(async () => 'next')).toBe('next');
  });
});
