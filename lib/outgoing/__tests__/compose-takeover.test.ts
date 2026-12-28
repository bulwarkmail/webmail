import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetGivenUpTakeOvers, HookNoAnswerError, pluginErrorTracker } from '@/lib/plugin-hook-bus';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { beginComposeTakeover, composeTakeoverOptions, endComposeTakeover, openComposeTakeover, refuseGivenUpSend, resetComposeTakeovers } from '../compose-takeover';

// The header options the composer registers with a takeover, as a raw send
// from the plugin that runs it reads them back.

const OPTIONS = { replyTo: [{ name: 'Team', email: 'team@example.org' }], readReceiptTo: 'ann@example.com', priority: 'high' as const };

/** What `read` returns while the handler of `pluginId` runs the takeover. */
async function during<T>(pluginId: string, read: () => T): Promise<T> {
  let seen: T | undefined;
  emailHooks.onComposeSend.register(pluginId, () => {
    seen = read();
    return false;
  });
  await emailHooks.onComposeSend.takeOver({} as never);
  clearAllHooks();
  return seen as T;
}

afterEach(() => {
  clearAllHooks();
  resetComposeTakeovers();
  forgetGivenUpTakeOvers('smime');
  pluginErrorTracker.resetAll();
});

describe('the options of a composer send', () => {
  it('go to the plugin that runs the takeover, for the identity it was opened for', async () => {
    beginComposeTakeover('i1', OPTIONS);
    expect(await during('smime', () => [
      composeTakeoverOptions('smime', 'i1'),
      composeTakeoverOptions('other', 'i1'),
      composeTakeoverOptions('smime', 'i2'),
    ])).toEqual([OPTIONS, null, null]);
  });

  it('are gone outside the takeover and after it ended', async () => {
    const token = beginComposeTakeover('i1', OPTIONS);
    expect(composeTakeoverOptions('smime', 'i1')).toBeNull();
    endComposeTakeover(token);
    expect(await during('smime', () => composeTakeoverOptions('smime', 'i1'))).toBeNull();
  });

  it('are empty for a takeover opened without any', async () => {
    beginComposeTakeover('i1');
    expect(await during('smime', () => composeTakeoverOptions('smime', 'i1'))).toEqual({});
  });

  it('match an identity of another signed-in account by its own id', async () => {
    beginComposeTakeover('acct-2::i1', OPTIONS);
    expect(await during('smime', () => composeTakeoverOptions('smime', 'i1'))).toEqual(OPTIONS);
  });

  it('count for two sends of one identity at once when they agree, and refuse the send when not', async () => {
    beginComposeTakeover('i1', OPTIONS);
    beginComposeTakeover('i1', { ...OPTIONS });
    expect(await during('smime', () => composeTakeoverOptions('smime', 'i1'))).toEqual(OPTIONS);
    beginComposeTakeover('i1', { ...OPTIONS, priority: 'low' });
    const refused = await during('smime', () => {
      try {
        return composeTakeoverOptions('smime', 'i1');
      } catch (error) {
        return error;
      }
    });
    expect(refused).toBeInstanceOf(Error);
  });

  it('are each send\'s own: one with other options opens when the earlier is over', async () => {
    const read = () => during('smime', () => composeTakeoverOptions('smime', 'i1'));
    const first = await openComposeTakeover('i1', { requireTls: true });
    const opened: string[] = [];
    const second = openComposeTakeover('i1', OPTIONS).then((token) => { opened.push('second'); return token; });
    const third = openComposeTakeover('i1').then((token) => { opened.push('third'); return token; });
    expect(await read()).toEqual({ requireTls: true });
    expect(opened).toEqual([]);
    endComposeTakeover(first);
    endComposeTakeover(await second);
    expect(await third).toBeTruthy();
    expect(opened).toEqual(['second', 'third']);
    expect(await read()).toEqual({});
  });
});

describe('a raw send that comes after the composer gave up on the plugin', () => {
  /** A takeover for i1 that runs out of time; `settle` ends the plugin's handler afterwards. */
  async function givenUp() {
    let settle!: { resolve: (value: unknown) => void; reject: (error: Error) => void };
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      emailHooks.onComposeSend.register('smime', () => new Promise((resolve, reject) => { settle = { resolve, reject }; }));
      const token = beginComposeTakeover('i1', { requireTls: true });
      const taken = emailHooks.onComposeSend.takeOver({ identityId: 'acct-2::i1' } as never);
      await vi.advanceTimersByTimeAsync(10 * 60_000 + 100);
      expect(await taken).toBe('failed');
      endComposeTakeover(token);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      clearAllHooks();
    }
    return settle;
  }
  const late = (pluginId = 'smime', identityId = 'i1') => () => refuseGivenUpSend(pluginId, identityId);

  it('is refused each time, also after the wait for an answer ended, and says how to go on', async () => {
    const handler = await givenUp();
    let answered!: () => void;
    handler.reject(new HookNoAnswerError('onComposeSend', new Promise((resolve) => { answered = resolve; })));
    await Promise.resolve();
    expect(late('other')).not.toThrow();
    expect(late('smime', 'i2')).not.toThrow();
    expect(late()).toThrow(/Not sent.*reload/);
    expect(late()).toThrow('Not sent');
    answered();
    await vi.waitFor(() => expect(late()).not.toThrow());
  });

  it("goes again once the plugin's frame is gone", async () => {
    await givenUp();
    expect(late()).toThrow('Not sent');
    forgetGivenUpTakeOvers('smime');
    expect(late()).not.toThrow();
  });

  it('is refused while another send from the address is open, instead of taking its options', async () => {
    await givenUp();
    beginComposeTakeover('i1', OPTIONS);
    expect(await during('smime', () => { try { refuseGivenUpSend('smime', 'i1'); return 'sent'; } catch { return 'refused'; } })).toBe('refused');
  });

  it('is no longer expected once the plugin is done with the message', async () => {
    const handler = await givenUp();
    handler.resolve({ abort: true });
    await vi.waitFor(() => expect(late()).not.toThrow());
  });
});
