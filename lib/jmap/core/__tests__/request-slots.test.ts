import { afterEach, describe, expect, it, vi } from 'vitest';
import { JmapCore, call, sendBatch } from '../index';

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
