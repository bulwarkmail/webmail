import { afterEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
import { CONCURRENT_REQUEST_RETRY_DELAYS_MS } from '../core/server-quirks';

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

  function clientWith(answers: Array<() => Response>, quirks?: { replayConcurrencyRefusals: boolean }) {
    const fetch = vi.fn(async () => (answers.shift() ?? (() => new Response('png bytes', { status: 200 })))());
    vi.stubGlobal('fetch', fetch);
    const client = JMAPClient.withBearer('https://mail.example.test', 'token', 'alice');
    const fields = client as unknown as { downloadUrl: string; accountId: string; hooks: { quirks?: unknown } };
    fields.downloadUrl = 'https://mail.example.test/d/{accountId}/{blobId}/{name}?accept={type}';
    fields.accountId = 'a';
    if (quirks) fields.hooks.quirks = quirks;
    return { client, fetch };
  }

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
    const outcome = blob.then(() => 'loaded', (error: Error) => error.message);
    await vi.runAllTimersAsync();
    expect(await outcome).toBe('Failed to fetch blob: 400');
  });

  it('is not replayed when the quirk is off, nor for another 400', async () => {
    const { client, fetch } = clientWith([refusal], { replayConcurrencyRefusals: false });
    await expect(client.fetchBlob('b1')).rejects.toThrow('Failed to fetch blob: 400');
    expect(fetch).toHaveBeenCalledTimes(1);

    const other = clientWith([() => new Response('{"type":"urn:ietf:params:jmap:error:notRequest"}', { status: 400 })]);
    await expect(other.client.fetchBlob('b1')).rejects.toThrow('Failed to fetch blob: 400');
    expect(other.fetch).toHaveBeenCalledTimes(1);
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

  function clientWithFetch() {
    const seen: Array<{ url: string; cache?: RequestCache }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      seen.push({ url: String(url), cache: init?.cache });
      return new Response('raw message', { status: 200 });
    }));
    const client = JMAPClient.withBearer('https://mail.example.test', 'token', 'alice');
    const fields = client as unknown as { downloadUrl: string; accountId: string };
    fields.downloadUrl = 'https://mail.example.test/d/{accountId}/{blobId}/{name}?accept={type}';
    fields.accountId = 'a';
    return { client, seen };
  }

  it('a blob, as attachments, inline images and previews use it', async () => {
    const { client, seen } = clientWithFetch();
    await client.fetchBlob('b1', 'photo.png', 'image/png');
    expect(seen).toEqual([expect.objectContaining({ cache: 'no-store' })]);
  });

  it('a blob in Chromium too', async () => {
    asChromium();
    const { client, seen } = clientWithFetch();
    await client.fetchBlob('b1', 'photo.png', 'image/png');
    expect(seen).toEqual([expect.objectContaining({ cache: 'no-store' })]);
  });

  it('a raw message for an export or a move', async () => {
    const { client, seen } = clientWithFetch();
    await client.fetchBlobForTransfer('b2', 'a');
    expect(seen).toEqual([expect.objectContaining({ cache: 'no-store' })]);
  });

  it('bytes for a preview', async () => {
    const { client, seen } = clientWithFetch();
    await client.fetchBlobArrayBuffer('b3', 'report.pdf', 'application/pdf');
    expect(seen).toEqual([expect.objectContaining({ cache: 'no-store' })]);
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
