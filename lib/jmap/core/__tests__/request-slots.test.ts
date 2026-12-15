import { afterEach, describe, expect, it, vi } from 'vitest';
import { JmapCore, call, sendBatch } from '../index';
import { RequestSlots, SLOT_KINDS, decide, keptSlots, uploadCap, usableLimit, type SlotCounts, type SlotKind } from '../request-slots';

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
    expect([-1, 0, NaN, '8', 'x', undefined, Infinity].map(usableLimit)).toEqual([4, 4, 4, 8, 4, 4, 4]);
  });
});

/**
 * The model: random events at limits 1 to 8, the rules checked after each.
 * A small seeded generator, so a failure names the step it happened at.
 */
describe('the scheduler against the rules', () => {
  const SEED = 20261215;
  const STEPS = 5000;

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

  /** Arrival order per kind, as ids, and what runs. */
  interface Model { limit: number; running: Map<number, SlotKind>; queues: Record<SlotKind, number[]>; nextId: number }

  function step(model: Model) {
    const waiting = counts(Object.fromEntries(SLOT_KINDS.map((k) => [k, model.queues[k].length])));
    const inFlight = counts();
    for (const kind of model.running.values()) inFlight[kind]++;
    const starts = decide(model.limit, inFlight, waiting);
    for (const kind of starts) model.running.set(model.queues[kind].shift()!, kind);
    return starts;
  }

  /** Rules 1 to 5 restated from the file's comment, apart from the code under test. */
  function allowed(kind: SlotKind, L: number, inFlight: SlotCounts, waiting: SlotCounts): boolean {
    const total = inFlight.user + inFlight.download + inFlight.upload + inFlight.background;
    if (total >= L) return false;
    if (kind === 'user') return true;
    const kept = L > 1 ? 1 : 0;
    if (total - inFlight.user >= L - kept) return false;
    if (kind === 'upload') return inFlight.upload < Math.max(1, Math.floor(L / 2));
    if (kind === 'background') return waiting.user === 0 && waiting.download === 0;
    return true;
  }

  function checkRules(model: Model, at: number) {
    const inFlight = counts();
    for (const kind of model.running.values()) inFlight[kind]++;
    const waiting = counts(Object.fromEntries(SLOT_KINDS.map((k) => [k, model.queues[k].length])));
    const total = SLOT_KINDS.reduce((sum, k) => sum + inFlight[k], 0);
    const others = total - inFlight.user;
    const L = model.limit;
    const where = `step ${at}, limit ${L}, in flight ${JSON.stringify(inFlight)}, waiting ${JSON.stringify(waiting)}`;
    // Rules 1, 3 and 4 hold for what started under the current limit; a
    // lower limit lets the surplus end without starting more (checked by the
    // shrink below), so they are checked against the decision instead.
    // Rule 2: a user request waits only when every slot is in use.
    if (waiting.user > 0) expect(total, where).toBeGreaterThanOrEqual(L);
    // Rule 7: nothing waits that the rules, as written above, would start.
    for (const kind of SLOT_KINDS) {
      if (waiting[kind] > 0) expect(allowed(kind, L, inFlight, waiting), `${where}: a ${kind} request could start`).toBe(false);
    }
    // Rule 5: background starts only when no user request and no download waits.
    if (waiting.user > 0 || waiting.download > 0) {
      expect(decide(L, inFlight, counts({ ...waiting, background: waiting.background + 1 })).includes('background'), where).toBe(false);
    }
    return { inFlight, total, others };
  }

  it(`keeps every rule through ${STEPS} random events (seed ${SEED})`, () => {
    const next = random(SEED);
    const model: Model = { limit: 4, running: new Map(), queues: { user: [], download: [], upload: [], background: [] }, nextId: 1 };
    for (let i = 0; i < STEPS; i++) {
      const roll = next();
      if (roll < 0.45) {
        const kind = SLOT_KINDS[Math.floor(next() * 4)];
        model.queues[kind].push(model.nextId++);
      } else if (roll < 0.8) {
        const ids = [...model.running.keys()];
        if (ids.length) model.running.delete(ids[Math.floor(next() * ids.length)]);
      } else if (roll < 0.95) {
        // A waiter leaves: aborted or past its deadline.
        const kind = SLOT_KINDS[Math.floor(next() * 4)];
        const queue = model.queues[kind];
        if (queue.length) queue.splice(Math.floor(next() * queue.length), 1);
      } else {
        model.limit = 1 + Math.floor(next() * 8);
      }
      const before = { ...model.queues };
      const order = Object.fromEntries(SLOT_KINDS.map((k) => [k, [...before[k]]])) as Record<SlotKind, number[]>;
      const starts = step(model);
      // Rule 6: within a kind, the earliest waiters start.
      for (const kind of SLOT_KINDS) {
        const started = starts.filter((k) => k === kind).length;
        expect(order[kind].slice(started), `step ${i}`).toEqual(model.queues[kind]);
      }
      const { inFlight, total, others } = checkRules(model, i);
      // Rules 1, 3 and 4 for every request started now.
      if (starts.length) {
        expect(total, `step ${i}`).toBeLessThanOrEqual(model.limit);
        if (starts.some((k) => k !== 'user')) expect(others, `step ${i}`).toBeLessThanOrEqual(model.limit - (model.limit > 1 ? 1 : 0));
        if (starts.includes('upload')) expect(inFlight.upload, `step ${i}`).toBeLessThanOrEqual(Math.max(1, Math.floor(model.limit / 2)));
      }
    }
  });

  it('starts everything that waits once arrivals stop and slots free up', () => {
    const next = random(SEED + 1);
    for (let limit = 1; limit <= 8; limit++) {
      const model: Model = { limit, running: new Map(), queues: { user: [], download: [], upload: [], background: [] }, nextId: 1 };
      for (let i = 0; i < 200; i++) model.queues[SLOT_KINDS[Math.floor(next() * 4)]].push(model.nextId++);
      step(model);
      for (let i = 0; i < 1000 && (model.running.size || SLOT_KINDS.some((k) => model.queues[k].length)); i++) {
        const ids = [...model.running.keys()];
        model.running.delete(ids[Math.floor(next() * ids.length)]);
        step(model);
      }
      expect(SLOT_KINDS.map((k) => model.queues[k].length), `limit ${limit}`).toEqual([0, 0, 0, 0]);
    }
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
    const late = slots.run(w.send('late'), { waitDeadlineMs: 20 }).catch((error: Error) => error.name);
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
    const late = slots.run(w.send('late'), { waitDeadlineMs: 1000 }).catch((error: Error) => error);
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
    const second = slots.run(w.send('second'), { waitDeadlineMs: 1000 });
    await vi.advanceTimersByTimeAsync(400);
    await w.finish('first');
    // Sent at 400 ms: its wait deadline is gone, and the wire past it doesn't fail it.
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2000);
    await w.finish('second');
    await expect(second).resolves.toBe('second');
    await first;
  });

  it('tells a request how long it waited', async () => {
    vi.useFakeTimers();
    const slots = new RequestSlots(() => 1);
    const w = wire();
    const first = slots.run(w.send('first'));
    let waited: number | undefined;
    const second = slots.run((ms) => { waited = ms; return Promise.resolve('second'); });
    await vi.advanceTimersByTimeAsync(400);
    await w.finish('first');
    await expect(second).resolves.toBe('second');
    expect(waited).toBe(400);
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
