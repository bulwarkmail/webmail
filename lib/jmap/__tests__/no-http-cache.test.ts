import { afterEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';

/** The browser's cache isn't encrypted, and Stalwart lets it keep a download for a year. */
/** Only Chromium has navigator.userAgentData. */
function asChromium() {
  Object.defineProperty(navigator, 'userAgentData', { value: { brands: [] }, configurable: true });
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete (navigator as { userAgentData?: unknown }).userAgentData;
});

describe('what the client fetches stays out of the HTTP cache', () => {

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

  it('a blob, as attachments and inline images use it', async () => {
    const { client, seen } = clientWithFetch();
    await client.fetchBlob('b1', 'photo.png', 'image/png');
    expect(seen).toEqual([expect.objectContaining({ cache: 'no-store' })]);
  });

  it('a raw message for an export or a move', async () => {
    const { client, seen } = clientWithFetch();
    await client.fetchBlobForTransfer('b2', 'a');
    expect(seen).toEqual([expect.objectContaining({ cache: 'no-store' })]);
  });

  it('a blob in Chromium too', async () => {
    asChromium();
    const { client, seen } = clientWithFetch();
    await client.fetchBlob('b1', 'photo.png', 'image/png');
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
