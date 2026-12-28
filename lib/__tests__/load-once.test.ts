import { describe, expect, it, vi } from 'vitest';
import { loadOnce } from '../load-once';

describe('loadOnce', () => {
  it('asks once for every caller, and again after a failure', async () => {
    const load = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('chunk')).mockResolvedValue('module');
    const get = loadOnce(load);
    await expect(Promise.all([get(), get()])).rejects.toThrow('chunk');
    expect(load).toHaveBeenCalledTimes(1);
    expect(await Promise.all([get(), get()])).toEqual(['module', 'module']);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
