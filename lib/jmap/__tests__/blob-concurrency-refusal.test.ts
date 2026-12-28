import { afterEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
import { CONCURRENT_REQUEST_RETRY_DELAYS_MS } from '../core/server-quirks';
import { isServerBusy } from '../core/upload-errors';

function clientWith(answers: Array<() => Response> = [], quirks?: { replayConcurrencyRefusals: boolean }) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => (answers.shift() ?? (() => new Response('png bytes', { status: 200 })))());
  vi.stubGlobal('fetch', fetch);
  const client = JMAPClient.withBearer('https://mail.example.test', 'token', 'alice');
  const fields = client as unknown as { downloadUrl: string; accountId: string; hooks: { quirks?: unknown } };
  fields.downloadUrl = 'https://mail.example.test/d/{accountId}/{blobId}/{name}?accept={type}';
  fields.accountId = 'a';
  if (quirks) fields.hooks.quirks = quirks;
  return { client, fetch };
}

// A message with more inline images than the server's maxConcurrentRequests
// showed some of them blank: Stalwart refuses the surplus downloads with a
// 400 limit error, and the download was not tried again. (#2071)
describe('a download the server refused for being one too many in parallel', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const refusal = () => new Response(
    JSON.stringify({ type: 'urn:ietf:params:jmap:error:limit', limit: 'maxConcurrentRequests', status: 400 }),
    { status: 400, headers: { 'Content-Type': 'application/problem+json' } },
  );

  it('is replayed after a short wait', async () => {
    vi.useFakeTimers();
    const { client, fetch } = clientWith([refusal, refusal]);
    const blob = client.fetchBlob('b1', 'logo.png', 'image/png');
    await vi.runAllTimersAsync();
    expect(await (await blob).text()).toBe('png bytes');
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('still fails after the last replay', async () => {
    vi.useFakeTimers();
    const { client } = clientWith(Array.from({ length: CONCURRENT_REQUEST_RETRY_DELAYS_MS.length + 1 }, () => refusal));
    const blob = client.fetchBlob('b1', 'logo.png', 'image/png');
    const outcome = blob.then(() => 'loaded', (error: Error) => ({ message: error.message, busy: isServerBusy(error) }));
    await vi.runAllTimersAsync();
    expect(await outcome).toEqual({ message: 'Failed to fetch blob: 400', busy: true });
  });

  it('is not replayed when the quirk is off, nor for another 400', async () => {
    const { client, fetch } = clientWith([refusal], { replayConcurrencyRefusals: false });
    await expect(client.fetchBlob('b1')).rejects.toThrow('Failed to fetch blob: 400');
    expect(fetch).toHaveBeenCalledTimes(1);

    const other = clientWith([() => new Response('{"type":"urn:ietf:params:jmap:error:notRequest"}', { status: 400 })]);
    await expect(other.client.fetchBlob('b1')).rejects.toThrow('Failed to fetch blob: 400');
    expect(other.fetch).toHaveBeenCalledTimes(1);
  });

  it('fails immediately on non-400 errors without waiting for a stalled error body', async () => {
    const stalled = () => new Response(new ReadableStream({ start() {} }), { status: 502 });
    const { client } = clientWith([stalled, stalled]);
    await expect(client.fetchBlob('b1')).rejects.toThrow('Failed to fetch blob: 502');
    await expect(client.fetchBlobArrayBuffer('b2')).rejects.toThrow('Failed to fetch blob: 502');
  });

  it('bounds how long reading a stalled 400 error body may take', async () => {
    vi.useFakeTimers();
    const cancelled = vi.fn();
    const stalled400 = () => new Response(new ReadableStream({ start() {}, cancel: cancelled }), { status: 400 });
    const { client } = clientWith([stalled400]);
    const outcome = client.fetchBlobArrayBuffer('b1').then(
      () => ({ ok: true as const }),
      (error: Error) => ({ ok: false as const, message: error.message, busy: isServerBusy(error) }),
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await outcome).toEqual({ ok: false, message: 'Failed to fetch blob: 400', busy: false });
    expect(cancelled).toHaveBeenCalledTimes(1);
  });
});

/** Only Chromium has navigator.userAgentData. */
function asChromium() {
  Object.defineProperty(navigator, 'userAgentData', { value: { brands: [] }, configurable: true });
}

/** The browser's cache isn't encrypted, and Stalwart lets it keep a download for a year. */
describe('what the client fetches stays out of the HTTP cache', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as { userAgentData?: unknown }).userAgentData;
  });

  const uncached = [[expect.any(String), expect.objectContaining({ cache: 'no-store' })]];

  it('a blob, as attachments, inline images and previews use it', async () => {
    const { client, fetch } = clientWith();
    await client.fetchBlob('b1', 'photo.png', 'image/png');
    expect(fetch.mock.calls).toEqual(uncached);
  });

  it('a blob in Chromium too', async () => {
    asChromium();
    const { client, fetch } = clientWith();
    await client.fetchBlob('b1', 'photo.png', 'image/png');
    expect(fetch.mock.calls).toEqual(uncached);
  });

  it('a raw message for an export or a move', async () => {
    const { client, fetch } = clientWith();
    await client.fetchBlobForTransfer('b2', 'a');
    expect(fetch.mock.calls).toEqual(uncached);
  });

  it('bytes for a preview', async () => {
    const { client, fetch } = clientWith();
    await client.fetchBlobArrayBuffer('b3', 'report.pdf', 'application/pdf');
    expect(fetch.mock.calls).toEqual(uncached);
  });
});

/**
 * Chromium keeps no answer to a fetch() POST in its HTTP cache, and a cache mode
 * other than 'default' makes it skip its CORS preflight cache: with 'no-store'
 * every API call to a server on another origin cost an OPTIONS round trip first.
 */
describe('an API call', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as { userAgentData?: unknown }).userAgentData;
  });

  function apiClient() {
    const seen: Array<{ method?: string; cache?: RequestCache }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push({ method: init?.method, cache: init?.cache });
      return new Response(JSON.stringify({ methodResponses: [['Core/echo', {}, '0']], sessionState: 's' }), { status: 200 });
    }));
    const client = JMAPClient.withBearer('https://mail.example.test', 'token', 'alice');
    (client as unknown as { apiUrl: string }).apiUrl = 'https://mail.example.test/api';
    return { client, seen };
  }

  it('lets Chromium reuse its CORS preflight', async () => {
    asChromium();
    const { client, seen } = apiClient();
    await client.requestNetworkOnly([['Core/echo', {}, '0']]);
    expect(seen).toEqual([{ method: 'POST', cache: 'default' }]);
  });

  it('stays out of the HTTP cache in other browsers', async () => {
    const { client, seen } = apiClient();
    await client.requestNetworkOnly([['Core/echo', {}, '0']]);
    expect(seen).toEqual([{ method: 'POST', cache: 'no-store' }]);
  });
});
