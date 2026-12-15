import { afterEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';

// A large attachment came down with no sign until all of it was in. The
// download now reports its bytes as they arrive, and can be cancelled.
describe('a blob download followed as it comes in', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function clientAnswering(answer: (init?: RequestInit) => Response | Promise<Response>) {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => answer(init));
    vi.stubGlobal('fetch', fetch);
    const client = JMAPClient.withBearer('https://mail.example.test', 'token', 'alice');
    const fields = client as unknown as { downloadUrl: string; accountId: string };
    fields.downloadUrl = 'https://mail.example.test/d/{accountId}/{blobId}/{name}?accept={type}';
    fields.accountId = 'a';
    return { client, fetch };
  }

  function streamed(chunks: string[], headers: Record<string, string>): Response {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    return new Response(body, { status: 200, headers });
  }

  it('reports the bytes against the Content-Length, and the blob is the same', async () => {
    const answer = () => streamed(['abcd', 'efgh', 'ij'], { 'Content-Type': 'video/quicktime', 'Content-Length': '10' });
    const { client } = clientAnswering(answer);
    const seen: Array<[number, number | null]> = [];

    const followed = await client.fetchBlob('b1', 'clip.mov', 'video/quicktime', undefined, {
      onProgress: (loaded, total) => seen.push([loaded, total]),
    });
    const plain = await client.fetchBlob('b1', 'clip.mov', 'video/quicktime');

    expect(seen[0]).toEqual([0, 10]);
    expect(seen.at(-1)).toEqual([10, 10]);
    expect(seen.map(([loaded]) => loaded)).toEqual([...seen.map(([loaded]) => loaded)].sort((a, b) => a - b));
    expect(await followed.text()).toBe('abcdefghij');
    expect(followed.type).toBe(plain.type);
  });

  it('has no total without a Content-Length', async () => {
    const { client } = clientAnswering(() => streamed(['abc'], { 'Content-Type': 'application/pdf' }));
    const seen: Array<[number, number | null]> = [];
    await client.fetchBlob('b1', 'a.pdf', 'application/pdf', undefined, { onProgress: (l, t) => seen.push([l, t]) });
    expect(seen.at(-1)).toEqual([3, null]);
  });

  it('drops the total once more came than the Content-Length said', async () => {
    // A body the browser decompressed: the header counted the compressed bytes.
    const { client } = clientAnswering(() => streamed(['abcd', 'efgh'], { 'Content-Length': '5' }));
    const seen: Array<[number, number | null]> = [];
    await client.fetchBlob('b1', 'a.txt', undefined, undefined, { onProgress: (l, t) => seen.push([l, t]) });
    expect(seen).toContainEqual([4, 5]);
    expect(seen.at(-1)).toEqual([8, null]);
  });

  it('stops at once when cancelled, without being replayed', async () => {
    const { client, fetch } = clientAnswering((init) => new Promise<Response>((_, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) reject(signal.reason);
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const controller = new AbortController();

    const blob = client.fetchBlob('b1', 'clip.mov', undefined, undefined, { signal: controller.signal });
    controller.abort();

    await expect(blob).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
