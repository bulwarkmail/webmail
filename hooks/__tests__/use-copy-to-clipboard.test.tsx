import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCopyToClipboard } from '../use-copy-to-clipboard';

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast: toastMock }));

import { copyWithToast } from '@/lib/clipboard';

let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  toastMock.success.mockReset();
  toastMock.error.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useCopyToClipboard', () => {
  it('copies the text and shows it as copied until the reset', async () => {
    const { result } = renderHook(() => useCopyToClipboard(2000));
    let ok = false;
    await act(async () => { ok = await result.current.copy('secret'); });
    expect(ok).toBe(true);
    expect(writeText).toHaveBeenCalledWith('secret');
    expect(result.current.copied).toBe(true);
    act(() => { vi.advanceTimersByTime(1999); });
    expect(result.current.copied).toBe(true);
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current.copied).toBe(false);
  });

  it('starts the reset over on a second copy', async () => {
    const { result } = renderHook(() => useCopyToClipboard(1500));
    await act(async () => { await result.current.copy('a'); });
    act(() => { vi.advanceTimersByTime(1000); });
    await act(async () => { await result.current.copy('b'); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current.copied).toBe(true);
    act(() => { vi.advanceTimersByTime(500); });
    expect(result.current.copied).toBe(false);
  });

  it('resolves false and shows nothing when the clipboard refuses', async () => {
    writeText.mockRejectedValueOnce(new Error('NotAllowedError'));
    const { result } = renderHook(() => useCopyToClipboard());
    let ok = true;
    await act(async () => { ok = await result.current.copy('x'); });
    expect(ok).toBe(false);
    expect(result.current.copied).toBe(false);
  });

  it('ends the moment early on reset', async () => {
    const { result } = renderHook(() => useCopyToClipboard());
    await act(async () => { await result.current.copy('old link'); });
    act(() => { result.current.reset(); });
    expect(result.current.copied).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves no timer running after unmount', async () => {
    const { result, unmount } = renderHook(() => useCopyToClipboard());
    await act(async () => { await result.current.copy('x'); });
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('copyWithToast', () => {
  it('says it was copied', async () => {
    await expect(copyWithToast('a@x.test', { copied: 'Copied', failed: 'Failed' })).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('a@x.test');
    expect(toastMock.success).toHaveBeenCalledWith('Copied');
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it('says it failed when the clipboard refuses', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'));
    await expect(copyWithToast('a@x.test', { copied: 'Copied', failed: 'Failed' })).resolves.toBe(false);
    expect(toastMock.error).toHaveBeenCalledWith('Failed');
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});
