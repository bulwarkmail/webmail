import { afterEach, describe, expect, it, vi } from 'vitest';
import { JmapCore, call, sendBatch } from '../index';
import { RequestSlots, decide, keptSlots, uploadCap, usableLimit, type SlotCounts, type SlotKind } from '../request-slots';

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
    /** Answers whatever is held until `answers` settles. */
    async drain(answers: Promise<unknown>) {
      let settled = false;
      void answers.then(() => { settled = true; }, () => { settled = true; });
      for (let i = 0; i < 200 && !settled; i++) {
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
    await server.drain(answers);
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
    await server.drain(answers);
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
  it('leave the kept slot to an API request, which goes out at once', async () => {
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
    expect(downloads).toBe(3);
    await expect(sendBatch(core.transport, [call('Core/echo', {})])).resolves.toBeTruthy();
    expect(api).toBe(1);
    for (let i = 0; i < 50 && (held.length > 0 || downloads > 0); i++) {
      held.splice(0).forEach((resolve) => resolve());
      expect(downloads).toBeLessThanOrEqual(3);
      await new Promise((r) => setTimeout(r, 0));
    }
    await expect(Promise.all(blobs)).resolves.toHaveLength(6);
    core.disconnect();
  });
});

describe('an upload that waited for its slot', () => {
  it('gets its whole deadline from the moment it is sent', async () => {
    vi.useFakeTimers();
    const uploadTimes = [250_000, 100_000];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/upload/')) {
        const ms = uploadTimes.shift()!;
        await new Promise((resolve, reject) => {
          setTimeout(resolve, ms);
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        });
        return new Response(JSON.stringify({ blobId: `blob-${ms}`, size: 1, type: 'text/plain' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify(sessionWith({ maxConcurrentRequests: 1 })), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    const core = new JmapCore(SERVER, 'me@example.test', 'secret');
    await core.connect();
    const file = () => new File(['x'], 'a.txt', { type: 'text/plain' });
    const first = core.uploadBlob(file());
    // Waits 250 s for the first, then takes 100 s itself: 350 s in all.
    const second = core.uploadBlob(file()).then((r) => r.blobId, (e: Error) => e.name);
    await vi.advanceTimersByTimeAsync(400_000);
    await expect(first).resolves.toMatchObject({ blobId: 'blob-250000' });
    await expect(second).resolves.toBe('blob-100000');
    core.disconnect();
  });
});

describe('the keep-alive echo', () => {
  function stub(limit: number, hang: (url: string, body: string) => boolean) {
    const echoes: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = String(init?.body ?? '');
      if (body.includes('Core/echo')) echoes.push(url);
      if (hang(url, body)) return new Promise<Response>(() => {});
      if (url.endsWith('/api')) return ok();
      if (url.includes('/download/')) return new Response('blob', { status: 200 });
      return new Response(JSON.stringify(sessionWith({ maxConcurrentRequests: limit })), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    return echoes;
  }

  it('skips a tick while an echo is still on its way', async () => {
    vi.useFakeTimers();
    // Every echo hangs, and ignores its deadline.
    const echoes = stub(4, (_url, body) => body.includes('Core/echo'));
    const core = new JmapCore(SERVER, 'me@example.test', 'secret');
    await core.connect();
    await vi.advanceTimersByTimeAsync(95_000);
    expect(echoes).toHaveLength(1);
    core.disconnect();
  });

  it('reports a lost connection within 30 s of the tick, also while every slot it may take is held', async () => {
    vi.useFakeTimers();
    let holdApi = true;
    const echoes = stub(2, (url, body) => (url.includes('/download/')) || (holdApi && url.endsWith('/api') && body.includes('Mailbox/get')));
    const core = new JmapCore(SERVER, 'me@example.test', 'secret');
    const changes: Array<[boolean, number]> = [];
    const start = Date.now();
    core.onConnectionChange((up) => changes.push([up, Date.now() - start]));
    await core.connect();
    // A user request and a download hold both slots of 2 and never answer.
    void sendBatch(core.transport, [call('Mailbox/get', { accountId: 'a1' })]).catch(() => {});
    void core.fetchBlob('b1').catch(() => {});
    holdApi = false;
    await vi.advanceTimersByTimeAsync(60_000);
    const lost = changes.find(([up]) => !up);
    expect(lost).toBeDefined();
    // Tick at 30 s, noticed by 60 s.
    expect(lost![1]).toBeLessThanOrEqual(60_000);
    expect(echoes).toHaveLength(0);
    core.disconnect();
  });
});

const counts = (partial: Partial<SlotCounts> = {}): SlotCounts => ({ user: 0, download: 0, upload: 0, background: 0, ...partial });

describe('the scheduling rules', () => {
  it('keeps one slot for user requests above a limit of 1, the same rule at every limit', () => {
    expect([1, 2, 3, 4, 8].map(keptSlots)).toEqual([0, 1, 1, 1, 1]);
    // At 2: one upload running, a download waits, a user request goes.
    expect(decide(2, counts({ upload: 1 }), counts({ download: 1, user: 1 }))).toEqual(['user']);
    // At 1: a user request waits behind a running upload.
    expect(decide(1, counts({ upload: 1 }), counts({ user: 1 }))).toEqual([]);
  });

  it('caps uploads only: at most half the limit, one at least', () => {
    expect([1, 2, 3, 4, 8].map(uploadCap)).toEqual([1, 1, 1, 2, 4]);
    // At 4, two uploads running: a download starts at once.
    expect(decide(4, counts({ upload: 2 }), counts({ upload: 1, download: 1 }))).toEqual(['download']);
  });

  it('lets background work past a queued upload while a slot is free', () => {
    expect(decide(4, counts({ upload: 2 }), counts({ upload: 1, background: 1 }))).toEqual(['background']);
    expect(decide(3, counts({ upload: 1 }), counts({ upload: 1, background: 2 }))).toEqual(['background']);
  });

  it('holds background work while a user request or a download waits', () => {
    expect(decide(4, counts({ user: 4 }), counts({ user: 1, background: 1 }))).toEqual([]);
    // The last free slot for other work goes to the waiting download.
    expect(decide(4, counts({ user: 1, download: 1, background: 1 }), counts({ download: 1, background: 1 }))).toEqual(['download']);
  });

  it('starts user requests first, then downloads, then uploads, then background work', () => {
    expect(decide(4, counts(), counts({ user: 4, download: 1 }))).toEqual(['user', 'user', 'user', 'user']);
    // One slot left for work other than users: the upload gets it.
    expect(decide(4, counts({ user: 1, download: 2 }), counts({ upload: 1, background: 1 }))).toEqual(['upload']);
    expect(decide(4, counts({ user: 1, upload: 1, background: 1 }), counts({ download: 1, upload: 1 }))).toEqual(['download']);
  });

  it('reads an unusable limit as the session default of 4', () => {
    expect([-1, 0, NaN, '8', 'x', undefined, Infinity, 2.7].map(usableLimit)).toEqual([4, 4, 4, 8, 4, 4, 4, 2]);
  });
});

/**
 * The model: random events at limits 1 to 8, the rules checked after each.
 * A small seeded generator, so a failure names the step it happened at.
 */
/**
 * The model: the real RequestSlots driven by random events on fake timers
 * (arrivals of each kind, ends, aborts, waits that run out, limit changes),
 * at limits 1 to 8. The rules are restated here from the file's comment, not
 * read from its helpers, and every start is checked when it happens.
 */
describe('the scheduler against the rules', () => {
  const SEED = 20261216;
  // 1500 events catch a wrong upload cap, a missing kept slot, a wrong kind
  // order and a queue run last-in-first-out alike.
  const STEPS = 1500;

  function random(seed: number) {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const ORDER: SlotKind[] = ['user', 'download', 'upload', 'background'];
  // Rules 1, 3 and 4, read off the comment: room for non-user work, the upload cap.
  const nonUserRoom = (L: number) => (L === 1 ? 1 : L - 1);
  const uploadRoom = (L: number) => (L < 4 ? 1 : Math.trunc(L / 2));
  const fits = (kind: SlotKind, L: number, run: Record<SlotKind, number>) => {
    const total = run.user + run.download + run.upload + run.background;
    if (total >= L) return false;
    if (kind === 'user') return true;
    if (total - run.user >= nonUserRoom(L)) return false;
    return kind !== 'upload' || run.upload < uploadRoom(L);
  };

  interface Req { id: number; kind: SlotKind; state: 'waiting' | 'running' | 'done' | 'left'; sent: boolean; arrivedAt: number; timeoutMs?: number; finish?: () => void; abort?: AbortController }

  async function drive(seed: number, steps: number, drainOnly = false) {
    vi.useFakeTimers();
    const next = random(seed);
    let limit = 1 + Math.floor(next() * 8);
    const slots = new RequestSlots(() => limit);
    const reqs: Req[] = [];
    const running = () => {
      const run = { user: 0, download: 0, upload: 0, background: 0 };
      for (const r of reqs) if (r.state === 'running') run[r.kind]++;
      return run;
    };
    // A waiter whose counted deadline left too little to be sent fails as it would start: not a candidate.
    const expired = (r: Req) => r.timeoutMs !== undefined && r.timeoutMs - (Date.now() - r.arrivedAt) < Math.min(10_000, r.timeoutMs / 3);
    const waiting = (kind: SlotKind) => reqs.filter((r) => r.kind === kind && r.state === 'waiting' && !expired(r));
    let at = 0;
    const where = () => `seed ${seed}, event ${at}, limit ${limit}`;

    const arrive = (kind: SlotKind) => {
      const req: Req = { id: reqs.length, kind, state: 'waiting', sent: false, arrivedAt: Date.now() };
      reqs.push(req);
      if (next() < 0.2) req.abort = new AbortController();
      const timeoutMs = kind === 'user' && next() < 0.7 ? 30 + Math.floor(next() * 400) : undefined;
      req.timeoutMs = timeoutMs;
      void slots.run(() => {
        // Checked at the moment of the start, against the requests running now.
        const run = running();
        expect(req.state, `${where()}: started twice or after it left`).toBe('waiting');
        expect(fits(kind, limit, run), `${where()}: a ${kind} request started that the rules don't allow (${JSON.stringify(run)})`).toBe(true);
        // Rule 6: no earlier request of its kind still waits.
        expect(waiting(kind)[0]?.id, `${where()}: overtook an earlier ${kind} request`).toBe(req.id);
        // Order: a more urgent kind still waiting couldn't have started instead.
        for (const k of ORDER.slice(0, ORDER.indexOf(kind))) {
          if (waiting(k).length) expect(fits(k, limit, run), `${where()}: a waiting ${k} request was passed over`).toBe(false);
        }
        req.state = 'running';
        req.sent = true;
        return new Promise<void>((resolve) => { req.finish = resolve; });
      }, { kind, timeoutMs, signal: req.abort?.signal }).then(
        () => { req.state = 'done'; },
        (error: Error) => {
          expect(req.sent, `${where()}: ${error.name} for a request that was sent`).toBe(false);
          expect(['RequestNotSentError', 'AbortError']).toContain(error.name);
          req.state = 'left';
        },
      );
    };

    const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
    const checkState = () => {
      const run = running();
      // Rule 7 and rule 2: nothing waits that could start now.
      for (const kind of ORDER) {
        if (waiting(kind).length) expect(fits(kind, limit, run), `${where()}: a ${kind} request waits though it could start`).toBe(false);
      }
    };

    for (at = 0; at < steps && !drainOnly; at++) {
      const roll = next();
      if (roll < 0.4) arrive(ORDER[Math.floor(next() * 4)]);
      else if (roll < 0.75) {
        const live = reqs.filter((r) => r.state === 'running');
        if (live.length) live[Math.floor(next() * live.length)].finish!();
      } else if (roll < 0.85) {
        const queued = reqs.filter((r) => r.state === 'waiting' && r.abort);
        if (queued.length) queued[Math.floor(next() * queued.length)].abort!.abort();
      } else if (roll < 0.95) {
        await vi.advanceTimersByTimeAsync(Math.floor(next() * 200));
      } else {
        limit = 1 + Math.floor(next() * 8);
        slots.limitChanged();
      }
      await settle();
      checkState();
    }

    // Liveness: no more arrivals; ends, time and limit changes until all is done.
    for (let i = 0; i < 5000 && reqs.some((r) => r.state === 'waiting' || r.state === 'running'); i++) {
      const live = reqs.filter((r) => r.state === 'running');
      if (live.length) live[Math.floor(next() * live.length)].finish!();
      if (next() < 0.1) {
        limit = 1 + Math.floor(next() * 8);
        slots.limitChanged();
      }
      if (next() < 0.1) await vi.advanceTimersByTimeAsync(50);
      await settle();
      checkState();
    }
    expect(reqs.filter((r) => r.state === 'waiting' || r.state === 'running').length, 'left waiting or running').toBe(0);
    return reqs;
  }

  it(`keeps every rule through ${STEPS} random events on the real class (seed ${SEED})`, async () => {
    const reqs = await drive(SEED, STEPS);
    // The run went through every kind of outcome.
    expect(reqs.some((r) => r.state === 'left' && r.sent === false)).toBe(true);
    expect(new Set(reqs.filter((r) => r.state === 'done').map((r) => r.kind)).size).toBe(4);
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
      for (let i = 0; i < 4; i++) await Promise.resolve();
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
    expect(w.started.at(-1)).toBe('click');
    for (const label of ['bg1', 'bg2', 'busy', 'click', ...Array.from({ length: 20 }, (_, i) => `q${i}`)]) await w.finish(label);
    await Promise.all([...running, ...queued, user, click]);
  });

  it('sends a user request at once while background work holds three of four slots', async () => {
    const slots = new RequestSlots(() => 4);
    const w = wire();
    const work = Array.from({ length: 10 }, (_, i) => slots.run(w.send(`bg${i}`), { kind: 'background' }));
    expect(w.inFlight()).toBe(3);
    const click = slots.run(w.send('click'));
    expect(w.started.at(-1)).toBe('click');
    await w.finish('click');
    await expect(click).resolves.toBe('click');
    for (let i = 0; i < 10; i++) await w.finish(`bg${i}`);
    await Promise.all(work);
  });

  it('keeps one slot for user requests at a limit of 2', async () => {
    const slots = new RequestSlots(() => 2);
    const w = wire();
    const work = Array.from({ length: 3 }, (_, i) => slots.run(w.send(`bg${i}`), { kind: 'background' }));
    expect(w.started).toEqual(['bg0']);
    const click = slots.run(w.send('click'));
    expect(w.started).toEqual(['bg0', 'click']);
    for (const label of ['click', 'bg0', 'bg1', 'bg2']) await w.finish(label);
    await Promise.all([...work, click]);
  });

  it('never lets a new request overtake a waiting one of its kind', async () => {
    const slots = new RequestSlots(() => 1);
    const w = wire();
    const first = slots.run(w.send('first'));
    const second = slots.run(w.send('second'));
    // The slot frees and a third arrives in the same tick: the second goes.
    w.finish('first');
    const third = slots.run(w.send('third'));
    await Promise.resolve();
    await Promise.resolve();
    expect(w.started).toEqual(['first', 'second']);
    await w.finish('second');
    await w.finish('third');
    await Promise.all([first, second, third]);
  });

  it('starts a queued request when one ahead of it leaves the queue', async () => {
    vi.useFakeTimers();
    const slots = new RequestSlots(() => 4);
    const w = wire();
    const uploads = [slots.run(w.send('up0'), { kind: 'upload' }), slots.run(w.send('up1'), { kind: 'upload' })];
    const users = [slots.run(w.send('u0')), slots.run(w.send('u1'))];
    // Full: a user request waits with a deadline, a poll waits behind it.
    const late = slots.run(w.send('late'), { timeoutMs: 30 }).catch((error: Error) => error.name);
    const poll = slots.run(w.send('poll'), { kind: 'background' });
    await w.finish('u0');
    expect(w.started).toEqual(['up0', 'up1', 'u0', 'u1', 'late']);
    await w.finish('u1');
    // The poll may hold a slot only if one stays free for users: 2 uploads + poll = 3 of 4.
    expect(w.started.at(-1)).toBe('poll');
    for (const label of ['up0', 'up1', 'late', 'poll']) await w.finish(label);
    await Promise.all([...uploads, ...users, late, poll]);
  });

  it('starts what fits when the limit grows', async () => {
    let limit = 1;
    const slots = new RequestSlots(() => limit);
    const w = wire();
    const a = slots.run(w.send('a'));
    const b = slots.run(w.send('b'));
    expect(w.started).toEqual(['a']);
    limit = 4;
    slots.limitChanged();
    expect(w.started).toEqual(['a', 'b']);
    await w.finish('a');
    await w.finish('b');
    await Promise.all([a, b]);
  });

  it('fails a request that waited past its deadline as never sent, holding nothing', async () => {
    vi.useFakeTimers();
    const slots = new RequestSlots(() => 1);
    const w = wire();
    const first = slots.run(w.send('first'));
    // 1.5 s in all, and at least a third of it for the wire: it gives up waiting at 1 s.
    const late = slots.run(w.send('late'), { timeoutMs: 1500 }).catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(1000);
    const error = await late;
    expect((error as Error).name).toBe('RequestNotSentError');
    expect(w.started).toEqual(['first']);
    const next = slots.run(w.send('next'));
    expect(w.started).toEqual(['first']);
    await w.finish('first');
    expect(w.started).toEqual(['first', 'next']);
    await w.finish('next');
    await Promise.all([first, next]);
  });

  it('forgets the wait deadline of a request once it is sent', async () => {
    vi.useFakeTimers();
    const slots = new RequestSlots(() => 1);
    const w = wire();
    const first = slots.run(w.send('first'));
    const second = slots.run(w.send('second'), { timeoutMs: 1500 });
    await vi.advanceTimersByTimeAsync(400);
    await w.finish('first');
    // Sent at 400 ms: its wait deadline is gone, and the wire past it doesn't fail it.
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2000);
    await w.finish('second');
    await expect(second).resolves.toBe('second');
    await first;
  });

  it("hands a user request what is left of its deadline, and other kinds their whole deadline", async () => {
    vi.useFakeTimers();
    const slots = new RequestSlots(() => 1);
    const w = wire();
    const first = slots.run(w.send('first'));
    const given: Record<string, number | undefined> = {};
    const take = (label: string) => (ms: number | undefined) => { given[label] = ms; return Promise.resolve(label); };
    const user = slots.run(take('user'), { timeoutMs: 30_000 });
    const upload = slots.run(take('upload'), { kind: 'upload', timeoutMs: 300_000 });
    const poll = slots.run(take('poll'), { kind: 'background', timeoutMs: 30_000 });
    await vi.advanceTimersByTimeAsync(10_000);
    await w.finish('first');
    await Promise.all([user, upload, poll, first]);
    expect(given).toEqual({ user: 20_000, upload: 300_000, poll: 30_000 });
  });

  it('lets an upload wait longer than its deadline and still gives it the whole deadline', async () => {
    vi.useFakeTimers();
    const slots = new RequestSlots(() => 1);
    const w = wire();
    const first = slots.run(w.send('first'), { kind: 'upload', timeoutMs: 300_000 });
    let given: number | undefined;
    const second = slots.run((ms) => { given = ms; return Promise.resolve('second'); }, { kind: 'upload', timeoutMs: 300_000 });
    await vi.advanceTimersByTimeAsync(320_000);
    await w.finish('first');
    await expect(second).resolves.toBe('second');
    expect(given).toBe(300_000);
    await first;
  });

  it('fails a user request as never sent when it would start with too little of its deadline left', async () => {
    vi.useFakeTimers();
    const slots = new RequestSlots(() => 1);
    const w = wire();
    void slots.run(w.send('first'));
    const send = vi.fn(() => Promise.resolve('late'));
    const late = slots.run(send, { timeoutMs: 30_000 }).catch((error: Error) => error.name);
    // The slot frees at 25 s: 5 s left, less than the 10 s a send needs.
    await vi.advanceTimersByTimeAsync(19_000);
    vi.setSystemTime(Date.now() + 6_000);
    await w.finish('first');
    await expect(late).resolves.toBe('RequestNotSentError');
    expect(send).not.toHaveBeenCalled();
  });

  it('judges its waiters by the time that really passed after the page was frozen', async () => {
    vi.useFakeTimers();
    const slots = new RequestSlots(() => 1);
    const w = wire();
    void slots.run(w.send('first'));
    const early = slots.run(w.send('early'), { timeoutMs: 30_000 }).catch((error: Error) => error.name);
    await vi.advanceTimersByTimeAsync(15_000);
    const later = slots.run(w.send('later'), { timeoutMs: 30_000 });
    // Frozen for 12 s: the clock moves, no timer runs. Then the slot frees.
    vi.setSystemTime(Date.now() + 12_000);
    await w.finish('first');
    // 27 s for the first waiter: too late, never sent. 12 s for the second: it goes.
    await expect(early).resolves.toBe('RequestNotSentError');
    expect(w.started).toEqual(['first', 'later']);
    await w.finish('later');
    await later;
  });

  it('attaches no timer and no abort listener to a request that starts at once', async () => {
    vi.useFakeTimers();
    const slots = new RequestSlots(() => 2);
    const w = wire();
    const controller = new AbortController();
    const listen = vi.spyOn(controller.signal, 'addEventListener');
    const now = slots.run(w.send('now'), { timeoutMs: 30_000, signal: controller.signal });
    expect(w.started).toEqual(['now']);
    expect(vi.getTimerCount()).toBe(0);
    expect(listen).not.toHaveBeenCalled();
    await w.finish('now');
    await now;
  });

  it('takes its abort listener off the signal once a queued request starts', async () => {
    const slots = new RequestSlots(() => 1);
    const w = wire();
    void slots.run(w.send('first'));
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, 'addEventListener');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const queued = slots.run(w.send('queued'), { signal: controller.signal });
    expect(add).toHaveBeenCalledWith('abort', expect.any(Function), { once: true });
    await w.finish('first');
    expect(w.started).toEqual(['first', 'queued']);
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0][1]);
    await w.finish('queued');
    await queued;
  });

  it('stays within the limit when a request queues another as it starts', async () => {
    let limit = 1;
    const slots = new RequestSlots(() => limit);
    let inFlight = 0;
    let most = 0;
    const open: Array<() => void> = [];
    const send = (then?: () => void) => () => {
      inFlight++;
      most = Math.max(most, inFlight);
      then?.();
      return new Promise<void>((resolve) => open.push(() => { inFlight--; resolve(); }));
    };
    const all: Promise<unknown>[] = [slots.run(send())];
    // The first waiter queues one more from inside its start.
    all.push(slots.run(send(() => { all.push(slots.run(send())); })));
    all.push(slots.run(send()));
    limit = 3;
    slots.limitChanged();
    expect(most).toBeLessThanOrEqual(3);
    for (let i = 0; i < 20 && open.length; i++) {
      open.shift()!();
      await Promise.resolve();
      await Promise.resolve();
      expect(most).toBeLessThanOrEqual(3);
    }
    await Promise.all(all);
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

  it('schedules by 4 when the limit is unusable', async () => {
    for (const bad of [-1, NaN]) {
      const slots = new RequestSlots(() => bad);
      const w = wire();
      const all = Array.from({ length: 6 }, (_, i) => slots.run(w.send(`r${i}`)));
      expect(w.inFlight()).toBe(4);
      for (let i = 0; i < 6; i++) await w.finish(`r${i}`);
      await Promise.all(all);
    }
  });
});
