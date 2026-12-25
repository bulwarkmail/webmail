import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useToastStore } from '@/stores/toast-store';
import type { BlobFetchOptions } from '@/lib/jmap/core/blobs';
import { DOWNLOAD_PROGRESS_DELAY_MS, isDownloadCancelled, withDownloadProgress } from '../download-progress';

const labels = { title: 'Downloading...', name: 'clip.mov', cancel: 'Cancel' };

/** A download that waits for the test: it reports and finishes when told. */
function pendingDownload() {
  let transfer!: Required<BlobFetchOptions>;
  let finish!: () => void;
  let fail!: (error: unknown) => void;
  const result = withDownloadProgress(labels, (given) => {
    transfer = given;
    return new Promise<void>((resolve, reject) => {
      finish = resolve;
      fail = reject;
      given.signal.addEventListener('abort', () => reject(given.signal.reason), { once: true });
    });
  });
  return { result, transfer, finish, fail };
}

const shown = () => useToastStore.getState().toasts;

describe('the toast of an attachment download', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useToastStore.setState({ toasts: [] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('never shows for a download done within the delay', async () => {
    await withDownloadProgress(labels, async ({ onProgress }) => {
      onProgress(0, 10);
      onProgress(10, 10);
    });
    await vi.advanceTimersByTimeAsync(DOWNLOAD_PROGRESS_DELAY_MS * 2);
    expect(shown()).toEqual([]);
  });

  it('shows a slow one with its percentage and goes when the file is saved', async () => {
    const download = pendingDownload();
    download.transfer.onProgress(0, 1000);
    await vi.advanceTimersByTimeAsync(DOWNLOAD_PROGRESS_DELAY_MS);
    expect(shown()).toHaveLength(1);
    expect(shown()[0]).toMatchObject({ title: 'Downloading...', message: 'clip.mov · 0%', progress: 0 });

    download.transfer.onProgress(456, 1000);
    expect(shown()[0]).toMatchObject({ message: 'clip.mov · 45%', progress: 0.45 });

    download.finish();
    await download.result;
    expect(shown()).toEqual([]);
  });

  it('moves the toast once a percent, not once a chunk', async () => {
    const download = pendingDownload();
    await vi.advanceTimersByTimeAsync(DOWNLOAD_PROGRESS_DELAY_MS);
    const update = vi.spyOn(useToastStore.getState(), 'updateToast');
    for (let loaded = 450; loaded < 460; loaded++) download.transfer.onProgress(loaded, 1000);
    expect(update).toHaveBeenCalledTimes(1);
    download.finish();
    await download.result;
  });

  it('shows the name alone while the size is unknown', async () => {
    const download = pendingDownload();
    download.transfer.onProgress(5000, null);
    await vi.advanceTimersByTimeAsync(DOWNLOAD_PROGRESS_DELAY_MS);
    expect(shown()[0]).toMatchObject({ message: 'clip.mov', progress: null });
    download.finish();
    await download.result;
  });

  it('cancels the download from the toast', async () => {
    const download = pendingDownload();
    await vi.advanceTimersByTimeAsync(DOWNLOAD_PROGRESS_DELAY_MS);
    shown()[0].action!.onClick();

    const error = await download.result.catch((e: unknown) => e);
    expect(download.transfer.signal.aborted).toBe(true);
    expect(isDownloadCancelled(error)).toBe(true);
    expect(shown()).toEqual([]);
  });

  it('counts a download that failed after Cancel as cancelled', async () => {
    // What Chrome may report for a fetch aborted while its body was read.
    const result = withDownloadProgress(labels, ({ signal }) => new Promise<void>((_, reject) => {
      signal.addEventListener('abort', () => reject(new TypeError('Failed to fetch')), { once: true });
    }));
    await vi.advanceTimersByTimeAsync(DOWNLOAD_PROGRESS_DELAY_MS);
    shown()[0].action!.onClick();

    const error = await result.catch((e: unknown) => e);
    expect(isDownloadCancelled(error)).toBe(true);
    expect(shown()).toEqual([]);
  });

  it('goes when the download fails, and the error is the caller\'s', async () => {
    const download = pendingDownload();
    await vi.advanceTimersByTimeAsync(DOWNLOAD_PROGRESS_DELAY_MS);
    download.fail(new Error('Failed to fetch blob: 500'));
    const error = await download.result.catch((e: unknown) => e);
    expect(error).toMatchObject({ message: 'Failed to fetch blob: 500' });
    expect(isDownloadCancelled(error)).toBe(false);
    expect(shown()).toEqual([]);
  });

  it('tells a closed picker from a failure', () => {
    expect(isDownloadCancelled(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe(true);
    expect(isDownloadCancelled(Object.assign(new Error('x'), { name: 'SecurityError' }))).toBe(false);
    expect(isDownloadCancelled(null)).toBe(false);
  });
});
