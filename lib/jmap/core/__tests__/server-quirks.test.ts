import { afterEach, describe, expect, it, vi } from 'vitest';
import { JmapCore, call, sendBatch } from '../index';
import { isConcurrentRequestRefusal, isLoginRefusal, type ServerQuirks } from '../server-quirks';
import { LIMIT, SERVER, sessionWith } from './fake-session';

/** A server that refuses the first API request for being one too many in parallel. */
function serverRefusingOnce() {
  let apiCalls = 0;
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/api')) {
      apiCalls++;
      if (apiCalls === 1) return new Response(LIMIT, { status: 400, headers: { 'Content-Type': 'application/json' } });
      return new Response(JSON.stringify({ methodResponses: [['Core/echo', {}, '0']], sessionState: 's1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify(sessionWith({ maxConcurrentRequests: 4 })), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetch);
  return { apiCalls: () => apiCalls };
}

async function connected(quirks?: Partial<ServerQuirks>) {
  const core = new JmapCore(SERVER, 'me@example.test', 'secret', { quirks });
  await core.connect();
  return core;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('server quirks', () => {
  it('reads the concurrency refusal and the login refusal document', async () => {
    expect(isConcurrentRequestRefusal(400, LIMIT)).toBe(true);
    expect(isConcurrentRequestRefusal(500, LIMIT)).toBe(false);
    const refusal = new Response(JSON.stringify({ status: 403, detail: 'Account deleted' }), { status: 403, headers: { 'Content-Type': 'application/problem+json' } });
    expect(await isLoginRefusal(refusal)).toBe(true);
    const block = new Response(JSON.stringify({ status: 403, detail: 'Forbidden' }), { status: 403, headers: { 'Content-Type': 'application/problem+json' } });
    expect(await isLoginRefusal(block)).toBe(false);
  });

  it('does not replay it with the switch off', async () => {
    const server = serverRefusingOnce();
    const core = await connected({ replayConcurrencyRefusals: false });
    await expect(sendBatch(core.transport, [call('Core/echo', {})])).rejects.toThrow();
    expect(server.apiCalls()).toBe(1);
    core.disconnect();
  });
});
