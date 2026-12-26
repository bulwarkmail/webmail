import { vi } from 'vitest';

/**
 * The server's policy endpoint, for `vi.mock`:
 *
 *   vi.mock('@/lib/browser-navigation', async () => (await import('./helpers/policy-server')).policyServer());
 *
 * Import nothing here that loads browser-navigation (the draft hook does): the factory would wait for itself.
 */
type Policy = Record<string, unknown>;

/** The policy the server holds: what storePolicy set, then what was saved last. */
export let stored: Policy = {};
/** The bodies of the saves, oldest first. */
export const puts: Policy[] = [];

export function storePolicy(policy: Policy) {
  puts.length = 0;
  stored = structuredClone(policy);
}

/** `answers` are for the other addresses a section reads. */
export function policyServer(answers: Record<string, () => unknown> = {}) {
  return {
    apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
      if (answers[url]) return new Response(JSON.stringify(answers[url]()));
      if (init?.method === 'PUT') {
        stored = JSON.parse(String(init.body));
        puts.push(stored);
        return new Response('{"ok":true}');
      }
      return new Response(JSON.stringify(stored));
    }),
    withBasePath: (p: string) => p,
    getPathPrefix: () => '',
  };
}
