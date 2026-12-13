import { afterEach, describe, expect, it, vi } from 'vitest';
import { JmapCore } from '../client';
import type { JmapMethodCall } from '../protocol';
import { isConcurrentRequestRefusal, isLoginRefusal, type ServerQuirks } from '../server-quirks';

const SERVER = 'https://jmap.example.test';
const LIMIT = JSON.stringify({ type: 'urn:ietf:params:jmap:error:limit', limit: 'maxConcurrentRequests', status: 400 });

const session = {
  apiUrl: `${SERVER}/api`,
  downloadUrl: `${SERVER}/download/{accountId}/{blobId}/{name}?type={type}`,
  uploadUrl: `${SERVER}/upload/{accountId}`,
  eventSourceUrl: `${SERVER}/events`,
  username: 'me@example.test',
  state: 's1',
  accounts: { a1: { name: 'me', isPersonal: true, isReadOnly: false, accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } } },
  primaryAccounts: { 'urn:ietf:params:jmap:mail': 'a1' },
  capabilities: { 'urn:ietf:params:jmap:core': { maxConcurrentRequests: 4, maxCallsInRequest: 16, maxObjectsInGet: 500, maxObjectsInSet: 500, maxSizeUpload: 1 } },
};

class Probe extends JmapCore {
  send(calls: JmapMethodCall[]) {
    return this.request(calls);
  }
}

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
    return new Response(JSON.stringify(session), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetch);
  return { apiCalls: () => apiCalls };
}

async function connected(quirks?: Partial<ServerQuirks>) {
  const core = new Probe(SERVER, 'me@example.test', 'secret', { quirks });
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

  it('replays a request refused for concurrency by default', async () => {
    const server = serverRefusingOnce();
    const core = await connected();
    await expect(core.send([['Core/echo', {}, '0']])).resolves.toMatchObject({ methodResponses: [['Core/echo', {}, '0']] });
    expect(server.apiCalls()).toBe(2);
    core.disconnect();
  });

  it('does not replay it with the switch off', async () => {
    const server = serverRefusingOnce();
    const core = await connected({ replayConcurrencyRefusals: false });
    await expect(core.send([['Core/echo', {}, '0']])).rejects.toThrow();
    expect(server.apiCalls()).toBe(1);
    core.disconnect();
  });
});
