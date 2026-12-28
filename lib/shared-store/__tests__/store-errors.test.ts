import { describe, expect, it, vi } from 'vitest';

// The answers to a list: the ids in the index, and one reply per EXISTS.
const server = vi.hoisted(() => ({ ids: [] as string[], exists: [] as Array<[Error | null, unknown]>, removed: [] as string[] }));
vi.mock('ioredis', () => ({
  default: class {
    defineCommand() {}
    on() { return this; }
    async smembers() { return server.ids; }
    pipeline() { return { exists: () => {}, exec: async () => server.exists }; }
    async srem(_key: string, ...ids: string[]) { server.removed.push(...ids); return ids.length; }
  },
}));

describe('isStoreUnavailableError', () => {
  it('recognises the error from another module copy, where instanceof does not', async () => {
    const first = await import('../types');
    const thrown = new first.StoreUnavailableError('down');
    vi.resetModules();
    const second = await import('../types');
    expect(thrown instanceof second.StoreUnavailableError).toBe(false);
    expect(second.isStoreUnavailableError(thrown)).toBe(true);
    expect(second.isStoreUnavailableError(new Error('other'))).toBe(false);
    expect(second.isStoreUnavailableError(null)).toBe(false);
  });
});

describe('redis store error mapping', () => {
  const reply = (message: string) => Object.assign(new Error(message), { name: 'ReplyError' });

  it('treats a full server (OOM under noeviction) and connection errors as unavailable', async () => {
    const { unavailable } = await import('../redis');
    const { isStoreUnavailableError } = await import('../types');
    for (const error of [reply('OOM command not allowed when used memory > \'maxmemory\'.'), reply('LOADING Redis is loading'), new Error('Stream isn\'t writeable')]) {
      let thrown: unknown;
      try { unavailable(error); } catch (e) { thrown = e; }
      expect(isStoreUnavailableError(thrown)).toBe(true);
    }
  });

  it('goes by the refused command when a transaction was discarded', async () => {
    const { unavailable } = await import('../redis');
    const { isStoreUnavailableError } = await import('../types');
    const thrownFor = (previous: string) => {
      const aborted = Object.assign(reply('EXECABORT Transaction discarded because of previous errors.'), { previousErrors: [reply(previous)] });
      try { unavailable(aborted); } catch (e) { return e; }
    };
    expect(isStoreUnavailableError(thrownFor('OOM command not allowed when used memory > \'maxmemory\'.'))).toBe(true);
    expect(isStoreUnavailableError(thrownFor('ERR wrong number of arguments for \'rpush\' command'))).toBe(false);
  });

  it('rethrows script and command errors as they are', async () => {
    const { unavailable } = await import('../redis');
    const bug = reply('ERR Error running script (call to f_x): attempt to compare nil');
    let thrown: unknown;
    try { unavailable(bug); } catch (e) { thrown = e; }
    expect(thrown).toBe(bug);
  });
});

describe('listing a collection of the redis store', () => {
  const devices = async () => (await import('../redis')).createRedisStore({ url: 'redis://:pw@valkey:6379/0' }).collection('devices', { local: { dir: () => '/unused' } });

  it('is unavailable, and forgets nothing, when the store did not answer for every document', async () => {
    const { isStoreUnavailableError } = await import('../types');
    Object.assign(server, { ids: ['a', 'b'], exists: [[null, 1], [new Error('Command timed out'), undefined]], removed: [] });
    const answer = await (await devices()).list().catch((error: unknown) => error);
    expect(isStoreUnavailableError(answer)).toBe(true);
    expect(server.removed).toEqual([]);
  });

  it('drops the ids of expired documents from the index', async () => {
    Object.assign(server, { ids: ['b', 'gone', 'a'], exists: [[null, 1], [null, 0], [null, 1]], removed: [] });
    expect(await (await devices()).list()).toEqual(['a', 'b']);
    expect(server.removed).toEqual(['gone']);
  });
});
