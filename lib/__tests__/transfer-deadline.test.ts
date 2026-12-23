// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchJmapServer } from '@/lib/stalwart/server-fetch';
import { uploadDeadline } from '@/lib/stalwart/transfer-deadline';

vi.mock('@/lib/admin/config-manager', () => ({ configManager: { ensureLoaded: async () => {}, get: (_key: string, fallback: unknown) => fallback } }));
const guarded = vi.fn();
vi.mock('@/lib/security/url-guard', async (original) => ({
  ...(await original<typeof import('@/lib/security/url-guard')>()),
  fetchPublicUrl: (...args: unknown[]) => guarded(...args),
}));

const S = 1000;
const URL_ = 'https://mail.example/f';
const sleep = (ms: number) => (ms === 0 ? Promise.resolve() : new Promise<void>((resolve) => { setTimeout(resolve, ms); }));

/** A mail server that sends `pieces` pieces, one every `everyMs`, and ends with the request's signal like fetch does. */
function server(pieces: number, everyMs: number, options: { headersAfterMs?: number; readsUpload?: boolean } = {}) {
  const got = { uploaded: 0 };
  const answer = async (_url: string, init: { signal: AbortSignal; body?: ReadableStream<Uint8Array> }) => {
    const aborted = new Promise<never>((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
    });
    aborted.catch(() => {});
    if (options.readsUpload && init.body) {
      const reader = init.body.getReader();
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), aborted]);
        if (done) break;
        got.uploaded += value.byteLength;
      }
    }
    await Promise.race([sleep(options.headersAfterMs ?? 0), aborted]);
    let sent = 0;
    return new Response(new ReadableStream<Uint8Array>({
      async pull(c) {
        if (sent++ >= pieces) { c.close(); return; }
        await Promise.race([sleep(everyMs), aborted]);
        c.enqueue(new Uint8Array(10));
      },
    }, { highWaterMark: 0 }), { headers: { 'content-type': 'application/octet-stream', 'content-length': String(pieces * 10) } });
  };
  return { answer, got };
}

const read = async (response: Response) => (await response.arrayBuffer()).byteLength;
/** What `work` ends with, while the clock runs `ms` ahead. */
async function within<T>(ms: number, work: Promise<T>): Promise<T | string> {
  const settled = work.catch((error: Error) => error.name);
  await vi.advanceTimersByTimeAsync(ms);
  return settled;
}

const asked = vi.spyOn(AbortSignal, 'timeout');
beforeEach(() => {
  vi.useFakeTimers();
  // The platform's own deadline, on the test's clock.
  asked.mockClear().mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('', 'TimeoutError')), ms);
    return controller.signal;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  guarded.mockReset();
});

describe('a file passed on from the mail server', () => {
  it('arrives whole however long it takes, as long as it keeps coming', async () => {
    vi.stubGlobal('fetch', server(20, 10 * S).answer);
    const response = await fetchJmapServer(URL_, { method: 'GET' }, true, { transfer: true });
    expect(response.headers.get('content-length')).toBe('200');
    expect(await within(250 * S, read(response))).toBe(200);
  });

  it('waits for a reader that takes its time', async () => {
    vi.stubGlobal('fetch', server(3, 1 * S).answer);
    const reader = (await fetchJmapServer(URL_, {}, true, { transfer: true })).body!.getReader();
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(120 * S);
      expect(await within(2 * S, reader.read())).toMatchObject({ done: false });
    }
  });

  it('is given up when the server stops sending, and when it never starts', async () => {
    vi.stubGlobal('fetch', server(5, 40 * S).answer);
    expect(await within(35 * S, read(await fetchJmapServer(URL_, {}, true, { transfer: true })))).toBe('TimeoutError');
    vi.stubGlobal('fetch', server(5, 0, { headersAfterMs: 40 * S }).answer);
    expect(await within(35 * S, fetchJmapServer(URL_, {}, true, { transfer: true }))).toBe('TimeoutError');
  });

  it('may hold a server the user chose for ten minutes, not longer', async () => {
    guarded.mockImplementation(server(1000, 20 * S).answer);
    expect(await within(11 * 60 * S, read(await fetchJmapServer(URL_, {}, false, { transfer: true })))).toBe('TimeoutError');
    guarded.mockImplementation(server(20, 20 * S).answer);
    expect(await within(9 * 60 * S, read(await fetchJmapServer(URL_, {}, false, { transfer: true })))).toBe(200);
  });

  it('still ends with the caller\'s own signal', async () => {
    vi.stubGlobal('fetch', server(5, 10 * S).answer);
    const own = new AbortController();
    const response = await fetchJmapServer(URL_, { signal: own.signal }, true, { transfer: true });
    const result = read(response).catch((error: Error) => error.name);
    own.abort();
    expect(await result).toBe('AbortError');
  });
});

describe('a file sent to the mail server', () => {
  const upload = (pieces: number, everyMs: number) => {
    let sent = 0;
    return new ReadableStream<Uint8Array>({
      async pull(c) {
        if (sent++ >= pieces) { c.close(); return; }
        await sleep(everyMs);
        c.enqueue(new Uint8Array(10));
      },
    }, { highWaterMark: 0 });
  };

  it('is sent whole over a slow link, and leaves no deadline behind', async () => {
    const { answer, got } = server(0, 0, { readsUpload: true, headersAfterMs: 5 * S });
    vi.stubGlobal('fetch', answer);
    const response = await within(150 * S, fetchJmapServer(URL_, { method: 'PUT', body: upload(12, 10 * S), duplex: 'half' }, true, { transfer: true }));
    expect((response as Response).status).toBe(200);
    expect(got.uploaded).toBe(120);
    expect(await read(response as Response)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is given up when it stalls', async () => {
    vi.stubGlobal('fetch', server(0, 0, { readsUpload: true }).answer);
    expect(await within(40 * S, fetchJmapServer(URL_, { method: 'PUT', body: upload(3, 35 * S), duplex: 'half' }, true, { transfer: true }))).toBe('TimeoutError');
  });

  it('has time by its size when it is sent in one piece', () => {
    uploadDeadline(1000);
    uploadDeadline(100 * 1024 * 1024);
    expect(asked.mock.calls.map(([ms]) => ms)).toEqual([30_008, 830_000]);
  });
});

it('keeps one deadline over the whole exchange for everything else', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  await fetchJmapServer(URL_, { method: 'POST', body: '{}' }, true);
  expect(asked).toHaveBeenCalledWith(30_000);
});
