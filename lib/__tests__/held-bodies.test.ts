// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHeldBodyBudget, HeldBodiesFullError, mailboxOwner } from '@/lib/security/held-bodies';
import { readBodyCapped } from '@/lib/security/capped-body';

const MB = 1024 * 1024;

describe('a budget for bodies held in memory', () => {
  const budget = () => createHeldBodyBudget(() => ({ runningPerOwner: 2, bytesPerOwner: 4 * MB, bytesInAll: 6 * MB }));

  it('lets one mailbox run only so many at once, and takes the next when one is done', () => {
    const b = budget();
    const first = b.take('a');
    expect(b.take('a')).not.toBeNull();
    expect(b.take('a')).toBeNull();
    expect(b.take('b')).not.toBeNull();
    first?.release();
    first?.release();
    expect(b.take('a')).not.toBeNull();
    expect(b.take('a')).toBeNull();
  });

  it('counts bytes per mailbox and in all, and gives them back', () => {
    const b = budget();
    const a = b.take('a')!;
    const c = b.take('c')!;
    expect(a.grow(4 * MB)).toBe(true);
    expect(a.grow(1)).toBe(false);
    expect(c.grow(3 * MB)).toBe(false);
    expect(c.grow(2 * MB)).toBe(true);
    a.release();
    expect(b.held()).toBe(2 * MB);
    expect(c.grow(2 * MB)).toBe(true);
    c.release();
    expect(b.held()).toBe(0);
  });

  it('stops reading a body that does not fit', async () => {
    const held = budget().take('a')!;
    held.grow(3 * MB);
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({ pull: (c) => c.enqueue(new Uint8Array(MB)), cancel: cancelled }, { highWaterMark: 0 });
    await expect(readBodyCapped(new Response(body), 100 * MB, undefined, held)).rejects.toBeInstanceOf(HeldBodiesFullError);
    expect(cancelled).toHaveBeenCalledOnce();
  });

  describe('an answer being sent', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    const bytes = new Uint8Array(2 * MB).map((_, i) => i % 251);
    const sending = () => {
      const b = budget();
      const held = b.take('a')!;
      held.grow(bytes.byteLength);
      return { b, response: new Response(held.respond(bytes)) };
    };

    it('counts until the last byte is taken, and arrives whole', async () => {
      const { b, response } = sending();
      expect(b.held()).toBe(2 * MB);
      expect(Buffer.from(await response.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
      expect(b.held()).toBe(0);
    });

    it('is given back when the reader goes away', async () => {
      const { b, response } = sending();
      await response.body!.cancel();
      expect(b.held()).toBe(0);
    });

    it('is given back when nobody reads it', async () => {
      const { b, response } = sending();
      await vi.advanceTimersByTimeAsync(6 * 60_000);
      expect(b.held()).toBe(0);
      await expect(response.arrayBuffer()).rejects.toThrow('not read in time');
    });

    it('is a plain body when it is small', () => {
      const b = budget();
      const held = b.take('a')!;
      const small = new ArrayBuffer(10);
      held.grow(10);
      expect(held.respond(small)).toBe(small);
      expect(b.held()).toBe(0);
    });
  });

  it('knows a mailbox by the account the sign-in resolved to', () => {
    expect(mailboxOwner({ serverUrl: 'https://m.example', username: 'ann', accountName: 'ann@m.example' }))
      .toBe(mailboxOwner({ serverUrl: 'https://m.example', username: 'ann@m.example' }));
  });
});
