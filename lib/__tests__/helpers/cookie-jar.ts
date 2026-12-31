/**
 * The browser's cookies behind next/headers, for `vi.mock`:
 *
 *   vi.mock('next/headers', async () => (await import('./helpers/cookie-jar')).nextHeaders());
 */
export let jar = new Map<string, string>();

/** The options each cookie was last set with. */
export const cookieOptions = new Map<string, { maxAge?: number }>();

/** Goes on with these cookies, as another browser or as the same one earlier. */
export function swapJar(cookies: Map<string, string>): void {
  jar = cookies;
}

export function nextHeaders() {
  return {
    cookies: async () => ({
      get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
      set: (name: string, value: string, options?: { maxAge?: number }) => { if (options?.maxAge === 0) jar.delete(name); else jar.set(name, value); cookieOptions.set(name, options ?? {}); },
      delete: (name: string | { name: string }) => { jar.delete(typeof name === 'string' ? name : name.name); },
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    }),
  };
}
