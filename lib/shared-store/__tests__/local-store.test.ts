import { afterEach, vi } from 'vitest';
import { createLocalStore, resetLocalStoreForTests } from '../local';
import { runStoreContract } from './contract';

afterEach(() => { vi.useRealTimers(); });

runStoreContract({
  name: 'local (memory + files)',
  makeStores: (n) => {
    // One process: every handle is the same store, as every module copy is.
    const store = createLocalStore();
    return Array.from({ length: n }, () => store);
  },
  cleanup: async () => resetLocalStoreForTests(),
  // The local store expires by Date.now(), so its clock moves on instead of the test waiting.
  passTime: async (ms) => {
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now + ms);
  },
});
