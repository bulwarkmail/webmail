import { describe, expect, it, vi } from 'vitest';
import { createListeners } from '../listeners';

describe('createListeners', () => {
  it('reports a listener that fails and still calls the others', () => {
    const reported = vi.fn();
    vi.stubGlobal('reportError', reported);
    const listeners = createListeners<[string]>();
    const error = new Error('listener failed');
    const heard = vi.fn();
    listeners.subscribe(() => { throw error; });
    listeners.subscribe(heard);
    listeners.notify('news');
    vi.unstubAllGlobals();
    expect(heard).toHaveBeenCalledExactlyOnceWith('news');
    expect(reported).toHaveBeenCalledExactlyOnceWith(error);
  });

  it('leaves a listener added during the round for the next one', () => {
    const listeners = createListeners();
    const late = vi.fn();
    listeners.subscribe(() => { listeners.subscribe(late); });
    listeners.notify();
    expect(late).not.toHaveBeenCalled();
    listeners.notify();
    expect(late).toHaveBeenCalledOnce();
  });
});
