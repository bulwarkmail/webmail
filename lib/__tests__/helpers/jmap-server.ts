/**
 * What the JMAP server of the client tests (https://mail.example.com) answers: the session a
 * sign-in reads, and JSON answers to requests.
 */
import { vi } from 'vitest';

/**
 * A session with one account, `acct-1`: the user's own, with `accountCapabilities`. The server
 * offers only the core capability. `over` replaces whole keys of the session.
 */
export function jmapSession(accountCapabilities: Record<string, unknown> = {}, over: Record<string, unknown> = {}) {
  return {
    capabilities: { 'urn:ietf:params:jmap:core': {} } as Record<string, unknown>,
    accounts: { 'acct-1': { name: 'test', isPersonal: true, accountCapabilities } } as Record<string, unknown>,
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' },
    apiUrl: 'https://mail.example.com/jmap/api',
    downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
    uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
    eventSourceUrl: 'https://mail.example.com/jmap/eventsource',
    ...over,
  };
}

export function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/** Every request gets this answer. */
export function mockFetch(body: object) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(body));
}

/** The next request `spy` sees gets this answer. */
export function mockFetchOnce(spy: ReturnType<typeof vi.spyOn>, body: object) {
  spy.mockResolvedValueOnce(jsonResponse(body));
}
