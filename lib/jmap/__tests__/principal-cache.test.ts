import { describe, it, expect, vi } from 'vitest';
import { cachedPrincipals } from '../principal-cache';
import type { IJMAPClient } from '../client-interface';
import type { Principal } from '../types';

const alice: Principal = { id: 'a', type: 'individual', name: 'alice', email: 'alice@example.com' };

describe('cachedPrincipals', () => {
  it('asks the server once per client', async () => {
    const getPrincipals = vi.fn().mockResolvedValue([alice]);
    const client = { getPrincipals } as unknown as IJMAPClient;

    expect(await cachedPrincipals(client)).toEqual([alice]);
    expect(await cachedPrincipals(client)).toEqual([alice]);
    expect(getPrincipals).toHaveBeenCalledTimes(1);
  });

  it('does not keep an empty or failed answer, so the next caller asks again', async () => {
    const getPrincipals = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([alice]);
    const client = { getPrincipals } as unknown as IJMAPClient;

    expect(await cachedPrincipals(client)).toEqual([]);
    expect(await cachedPrincipals(client)).toEqual([]);
    expect(await cachedPrincipals(client)).toEqual([alice]);
    expect(await cachedPrincipals(client)).toEqual([alice]);
    expect(getPrincipals).toHaveBeenCalledTimes(3);
  });

  it('threads the background option through to getPrincipals (#2180)', async () => {
    const bgGet = vi.fn().mockResolvedValue([alice]);
    const fgGet = vi.fn().mockResolvedValue([alice]);

    await cachedPrincipals({ getPrincipals: bgGet } as unknown as IJMAPClient, { background: true });
    await cachedPrincipals({ getPrincipals: fgGet } as unknown as IJMAPClient);

    expect(bgGet).toHaveBeenCalledWith(undefined, { background: true });
    expect(fgGet).toHaveBeenCalledWith();
  });
});
