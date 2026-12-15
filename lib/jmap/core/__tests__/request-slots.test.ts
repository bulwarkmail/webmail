import { afterEach, describe, expect, it, vi } from 'vitest';
import { JmapCore, call, sendBatch } from '../index';
import { RequestSlots } from '../request-slots';

const SERVER = 'https://jmap.example.test';
const LIMIT = JSON.stringify({ type: 'urn:ietf:params:jmap:error:limit', limit: 'maxConcurrentRequests', status: 400 });

function sessionWith(core: Record<string, unknown>) {
  return {
    apiUrl: `${SERVER}/api`,
    downloadUrl: `${SERVER}/download/{accountId}/{blobId}/{name}?type={type}`,
    uploadUrl: `${SERVER}/upload/{accountId}`,
    eventSourceUrl: `${SERVER}/events`,
    username: 'me@example.test',
    state: 's1',
    accounts: { a1: { name: 'me', isPersonal: true, isReadOnly: false, accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } } },
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'a1' },
    capabilities: { 'urn:ietf:params:jmap:core': { maxCallsInRequest: 16, maxObjectsInGet: 500, maxObjectsInSet: 500, maxSizeUpload: 1, ...core } },
  };
}

const ok = () => new Response(JSON.stringify({ methodResponses: [['Core/echo', {}, '0']], sessionState: 's1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });

/**
 * A server that counts the API requests it holds at once and refuses any
 * above `ceiling`, as Stalwart does. Answers wait until `release` runs.
 */
function countingServer(core: Record<string, unknown>, ceiling: number) {
  let inFlight = 0;
  let peak = 0;
  let refused = 0;
  const pending: Array<() => void> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (!String(input).endsWith('/api')) {
      return new Response(JSON.stringify(sessionWith(core)), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (inFlight >= ceiling) {
      refused++;
      return new Response(LIMIT, { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise<void>((resolve) => pending.push(resolve));
    inFlight--;
    return ok();
  }));
  return {
    peak: () => peak,
    refused: () => refused,
    async drain() {
      // Answer whatever is held until every request has been answered.
      for (let i = 0; i < 200; i++) {
        await new Promise((r) => setTimeout(r, 0));
        pending.splice(0).forEach((resolve) => resolve());
      }
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('requests in flight', () => {
  it('holds API requests to the session maxConcurrentRequests and queues the rest', async () => {
    const server = countingServer({ maxConcurrentRequests: 3 }, 3);
    const core = new JmapCore(SERVER, 'me@example.test', 'secret');
    await core.connect();
    const answers = Promise.all(Array.from({ length: 10 }, () => sendBatch(core.transport, [call('Core/echo', {})])));
    await server.drain();
    await expect(answers).resolves.toHaveLength(10);
    expect(server.peak()).toBe(3);
    expect(server.refused()).toBe(0);
    core.disconnect();
  });

  it('uses four when the session states no limit', async () => {
    const server = countingServer({}, 4);
    const core = new JmapCore(SERVER, 'me@example.test', 'secret');
    await core.connect();
    const answers = Promise.all(Array.from({ length: 9 }, () => sendBatch(core.transport, [call('Core/echo', {})])));
    await server.drain();
    await expect(answers).resolves.toHaveLength(9);
    expect(server.peak()).toBe(4);
    expect(server.refused()).toBe(0);
    core.disconnect();
  });

  it('replays a refusal after a short wait instead of dropping the answer', async () => {
    let apiCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (!String(input).endsWith('/api')) {
        return new Response(JSON.stringify(sessionWith({ maxConcurrentRequests: 4 })), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      apiCalls++;
      // Another tab holds the server's slots for a while: five refusals in a row.
      if (apiCalls <= 5) return new Response(LIMIT, { status: 400, headers: { 'Content-Type': 'application/json' } });
      return ok();
    }));
    const core = new JmapCore(SERVER, 'me@example.test', 'secret');
    await core.connect();
    vi.useFakeTimers();
    const answer = sendBatch(core.transport, [call('Core/echo', {})]);
    // Five back-offs, each at most twice its base: 2 * (200 + 400 + 800 + 1600 + 3200) ms.
    await vi.advanceTimersByTimeAsync(12_400);
    await expect(answer).resolves.toMatchObject({ methodResponses: [['Core/echo', {}, '0']] });
    expect(apiCalls).toBe(6);
    core.disconnect();
  });
});

describe('downloads in flight', () => {
  it('take at most half the slots, and an API request still goes out at once', async () => {
    const held: Array<() => void> = [];
    let downloads = 0;
    let api = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/download/')) {
        downloads++;
        await new Promise<void>((resolve) => held.push(resolve));
        downloads--;
        return new Response('blob', { status: 200 });
      }
      if (url.endsWith('/api')) {
        api++;
        return ok();
      }
      return new Response(JSON.stringify(sessionWith({ maxConcurrentRequests: 4 })), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    const core = new JmapCore(SERVER, 'me@example.test', 'secret');
    await core.connect();
    const blobs = Array.from({ length: 6 }, (_, i) => core.fetchBlob(`b${i}`));
    await new Promise((r) => setTimeout(r, 0));
    expect(downloads).toBe(2);
    await expect(sendBatch(core.transport, [call('Core/echo', {})])).resolves.toBeTruthy();
    expect(api).toBe(1);
    for (let i = 0; i < 50 && (held.length > 0 || downloads > 0); i++) {
      held.splice(0).forEach((resolve) => resolve());
      expect(downloads).toBeLessThanOrEqual(2);
      await new Promise((r) => setTimeout(r, 0));
    }
    await expect(Promise.all(blobs)).resolves.toHaveLength(6);
    core.disconnect();
  });
});

describe('RequestSlots', () => {
  /** A fake wire: each started request waits until `finish` answers it. */
  function wire() {
    const started: string[] = [];
    const open = new Map<string, () => void>();
    const send = (label: string) => () => {
      started.push(label);
      return new Promise<string>((resolve) => open.set(label, () => resolve(label)));
    };
    const finish = async (label: string) => {
      open.get(label)?.();
      open.delete(label);
      await Promise.resolve();
      await Promise.resolve();
    };
    return { started, send, finish, inFlight: () => open.size };
  }

  it('puts a user request on the wire before twenty queued background ones', async () => {
    const slots = new RequestSlots(() => 4);
    const w = wire();
    const running = Array.from({ length: 3 }, (_, i) => slots.run(w.send(`bg${i}`), { kind: 'background' }));
    const queued = Array.from({ length: 20 }, (_, i) => slots.run(w.send(`q${i}`), { kind: 'background' }));
    const user = slots.run(w.send('busy'));
    const click = slots.run(w.send('click'));
    expect(w.started).toEqual(['bg0', 'bg1', 'bg2', 'busy']);
    await w.finish('bg0');
    // The click goes next, ahead of the twenty that waited before it.
    expect(w.started.at(-1)).toBe('click');
    for (const label of ['bg1', 'bg2', 'busy', 'click', ...Array.from({ length: 20 }, (_, i) => `q${i}`)]) await w.finish(label);
    await Promise.all([...running, ...queued, user, click]);
  });

  it('keeps a slot free for a user request while background work is queued', async () => {
    const slots = new RequestSlots(() => 4);
    const w = wire();
    const work = Array.from({ length: 10 }, (_, i) => slots.run(w.send(`bg${i}`), { kind: 'background' }));
    // Background work takes three of the four slots, never the fourth.
    expect(w.inFlight()).toBe(3);
    const click = slots.run(w.send('click'));
    expect(w.started.at(-1)).toBe('click');
    expect(w.inFlight()).toBe(4);
    await w.finish('click');
    await expect(click).resolves.toBe('click');
    for (let i = 0; i < 10; i++) await w.finish(`bg${i}`);
    await Promise.all(work);
  });

  it('gives downloads and uploads at most half the slots', async () => {
    const slots = new RequestSlots(() => 4);
    const w = wire();
    const downloads = Array.from({ length: 6 }, (_, i) => slots.run(w.send(`dl${i}`), { kind: 'transfer' }));
    expect(w.started).toEqual(['dl0', 'dl1']);
    const a = slots.run(w.send('a'));
    const b = slots.run(w.send('b'));
    expect(w.started).toEqual(['dl0', 'dl1', 'a', 'b']);
    await w.finish('a');
    await w.finish('b');
    // Freed slots that only downloads want stay within their share.
    expect(w.inFlight()).toBe(2);
    for (let i = 0; i < 6; i++) await w.finish(`dl${i}`);
    await Promise.all([...downloads, a, b]);
  });

  it('counts the wait for a slot in the deadline and fails a request that waited past it, holding nothing', async () => {
    vi.useFakeTimers();
    const slots = new RequestSlots(() => 1);
    const w = wire();
    const first = slots.run(w.send('first'), { timeoutMs: 1000 });
    const late = slots.run(w.send('late'), { timeoutMs: 1000 }).catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(1000);
    const error = await late;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe('RequestTimeoutError');
    expect(w.started).toEqual(['first']);
    // The slot still belongs to the first request: the next one waits for it.
    const next = slots.run(w.send('next'));
    expect(w.started).toEqual(['first']);
    await w.finish('first');
    expect(w.started).toEqual(['first', 'next']);
    await w.finish('next');
    await Promise.all([first, next]);
  });

  it('hands what is left of the deadline to a request that waited', async () => {
    vi.useFakeTimers();
    const slots = new RequestSlots(() => 1);
    const w = wire();
    const first = slots.run(w.send('first'));
    let given: number | undefined;
    const second = slots.run((remaining) => { given = remaining; return Promise.resolve('second'); }, { timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(400);
    await w.finish('first');
    await expect(second).resolves.toBe('second');
    expect(given).toBe(600);
    await first;
  });

  it('drops an aborted request from the queue at once', async () => {
    const slots = new RequestSlots(() => 1);
    const w = wire();
    const first = slots.run(w.send('first'));
    const controller = new AbortController();
    const aborted = slots.run(w.send('aborted'), { signal: controller.signal }).catch((error: Error) => error.name);
    controller.abort();
    await expect(aborted).resolves.toBe('AbortError');
    const next = slots.run(w.send('next'));
    await w.finish('first');
    expect(w.started).toEqual(['first', 'next']);
    await w.finish('next');
    await Promise.all([first, next]);
  });

  it('frees the slot of a request that failed or threw', async () => {
    const slots = new RequestSlots(() => 1);
    await expect(slots.run(() => Promise.reject(new Error('refused')))).rejects.toThrow('refused');
    await expect(slots.run(() => { throw new Error('thrown'); })).rejects.toThrow('thrown');
    await expect(slots.run(() => Promise.resolve('ok'))).resolves.toBe('ok');
  });

  it('reads a limit given as a string', async () => {
    const slots = new RequestSlots(() => '3' as unknown as number);
    const w = wire();
    const all = Array.from({ length: 5 }, (_, i) => slots.run(w.send(`r${i}`)));
    expect(w.inFlight()).toBe(3);
    for (let i = 0; i < 5; i++) await w.finish(`r${i}`);
    await Promise.all(all);
  });
});
