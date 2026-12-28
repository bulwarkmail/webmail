import { describe, expect, it, vi } from 'vitest';

let loads = 0;
vi.mock('../shares', async (importActual) => {
  const actual = await importActual<typeof import('../shares')>();
  return {
    // The first load of the module fails, as when the network drops.
    get ShareSteps() {
      loads += 1;
      if (loads === 1) throw new Error('Loading the script failed');
      return actual.ShareSteps;
    },
  };
});

const { JMAPClient } = await import('../client');

describe('the parts of the client loaded on first use', () => {
  it('are loaded again after a load that failed', async () => {
    const client = new JMAPClient('https://mail.example.com', 'user', 'password');
    const first = client as unknown as { lazyDomain(key: string): Promise<object> };
    await expect(first.lazyDomain('shares')).rejects.toThrow('Loading the script failed');
    await expect(first.lazyDomain('shares')).resolves.toBeInstanceOf(Object);
  });
});
