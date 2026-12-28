import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { RateLimitError } from '../core/errors';
import { isServerBusy, retryAfterMinutes, retryAfterMs, uploadRateLimit, uploadRefusedError } from '../core/upload-errors';
import { fileErrorKind } from '@/lib/file-errors';
import { jmapSetError } from '../core/errors';
import { useUploadRateLimitText } from '@/hooks/use-upload-rate-limit-text';
import { UploadXHR, uploadClient } from '@/lib/__tests__/helpers/upload-xhr';

// #1782: an upload refused with HTTP 429 says there were too many uploads,
// and when to try again if the server said so in Retry-After.

vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) =>
    `${ns}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
}));

const NOW = Date.parse('2026-11-20T12:00:00Z');
const file = () => new File(['0123456789'], 'A.txt', { type: 'text/plain' });

describe('retryAfterMs', () => {
  it('reads delay-seconds and an HTTP date', () => {
    expect(retryAfterMs('1505', NOW)).toBe(1_505_000);
    expect(retryAfterMs('Fri, 20 Nov 2026 12:25:00 GMT', NOW)).toBe(25 * 60_000);
  });

  it('is undefined without a readable value, and never negative', () => {
    expect(retryAfterMs(null, NOW)).toBeUndefined();
    expect(retryAfterMs('', NOW)).toBeUndefined();
    expect(retryAfterMs('soon', NOW)).toBeUndefined();
    expect(retryAfterMs('Fri, 20 Nov 2026 11:00:00 GMT', NOW)).toBe(0);
  });

  it('rounds up to whole minutes, at least one', () => {
    expect(retryAfterMinutes(1_505_000)).toBe(26);
    expect(retryAfterMinutes(0)).toBe(1);
  });
});

describe('uploadRateLimit', () => {
  it('tells a 429 from other refusals', () => {
    expect(uploadRateLimit(uploadRefusedError(429, '', '60'))).toEqual({ retryAfterMs: 60_000 });
    expect(uploadRateLimit(uploadRefusedError(429, '', null))).toEqual({});
    expect(uploadRateLimit(uploadRefusedError(413, 'too large', '60'))).toBeNull();
    expect(uploadRateLimit(new Error('Failed to upload file: 429 - quota'))).toEqual({});
    expect(uploadRateLimit(new RateLimitError(60_000))).toBeNull();
    expect(uploadRateLimit('Failed to upload file: 429')).toBeNull();
  });

  it('is a Files error kind of its own', () => {
    expect(fileErrorKind(uploadRefusedError(429, '', '60'))).toBe('rateLimited');
    expect(fileErrorKind(jmapSetError('Too many files.', { type: 'overQuota' }))).toBe('overQuota');
  });
});

describe('useUploadRateLimitText', () => {
  it('says when to try again, or later when the server did not say', () => {
    const { result } = renderHook(() => useUploadRateLimitText());
    expect(result.current(uploadRefusedError(429, '', '1505'))).toBe('upload_rate_limit.retry_in {"minutes":26}');
    expect(result.current(uploadRefusedError(429, '', null))).toBe('upload_rate_limit.retry_later');
    expect(result.current(uploadRefusedError(500, 'oops'))).toBeUndefined();
  });
});

describe('JMAPClient.uploadBlob refused with 429', () => {
  beforeEach(() => {
    UploadXHR.instances = [];
    vi.stubGlobal('XMLHttpRequest', UploadXHR);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps Retry-After on the XHR path, with the message the mail import reads', async () => {
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected networking'); }));
    const client = uploadClient();
    const upload = client.uploadBlob(file(), { onProgress: vi.fn() }).catch((e: unknown) => e);
    await vi.waitFor(() => expect(UploadXHR.instances).toHaveLength(1));
    UploadXHR.instances[0].load(429, 'You have exceeded the blob upload quota', { 'Retry-After': '1505' });
    const error = await upload;
    expect((error as Error).message).toBe('Failed to upload file: 429 - You have exceeded the blob upload quota');
    expect(uploadRateLimit(error)).toEqual({ retryAfterMs: 1_505_000 });
  });

  it('keeps Retry-After on the fetch path, still as a RateLimitError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 429, headers: { 'Retry-After': '1505' } })));
    const client = uploadClient();
    const error = await client.uploadBlob(file()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitError);
    expect(uploadRateLimit(error)).toEqual({ retryAfterMs: 1_505_000 });
  });

  it('says nothing about minutes when the browser cannot read Retry-After', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 429 })));
    const client = uploadClient();
    const error = await client.uploadBlob(file()).catch((e: unknown) => e);
    expect(uploadRateLimit(error)).toEqual({});
  });
});

// #2516: with the account open in more browsers, an upload is one request too many.
describe('JMAPClient.uploadBlob refused for being one too many at once', () => {
  const busy = (limit: string) => JSON.stringify({ type: 'urn:ietf:params:jmap:error:limit', status: 400, limit });
  const settled = (upload: Promise<unknown>) => upload.then((value) => ({ value }), (error: unknown) => ({ error }));

  beforeEach(() => {
    UploadXHR.instances = [];
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(['maxConcurrentRequests', 'maxConcurrentUpload'])('sends it again after a moment (%s)', async (limit) => {
    const fetched = vi.fn()
      .mockResolvedValueOnce(new Response(busy(limit), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ blobId: 'b1' }), { status: 201 }));
    vi.stubGlobal('fetch', fetched);
    const upload = settled(uploadClient().uploadBlob(file()));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetched).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(400);
    expect(await upload).toMatchObject({ value: { blobId: 'b1' } });
  });

  it('gives up when the server stays busy, and says so', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(busy('maxConcurrentRequests'), { status: 400 })));
    const upload = settled(uploadClient().uploadBlob(file()));
    await vi.advanceTimersByTimeAsync(30_000);
    const { error } = await upload as { error: unknown };
    expect(isServerBusy(error)).toBe(true);
    expect(isServerBusy(uploadRefusedError(400, busy('maxSizeUpload')))).toBe(false);
  });

  it('stops waiting once a file on its way up is taken off', async () => {
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected networking'); }));
    vi.stubGlobal('XMLHttpRequest', UploadXHR);
    const controller = new AbortController();
    const upload = settled(uploadClient().uploadBlob(file(), { signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(0);
    UploadXHR.instances[0].load(400, busy('maxConcurrentRequests'));
    await vi.advanceTimersByTimeAsync(50);
    controller.abort();
    expect(await upload).toMatchObject({ error: { name: 'AbortError' } });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(UploadXHR.instances).toHaveLength(1);
  });
});
