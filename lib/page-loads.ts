const PROBE_MS = 2_000;

/**
 * Whether going to `url`, or reloading it, would land on a page of the app. The service worker
 * answers this as it would answer the navigation (public/sw.js), from its copy of the shell when
 * offline.
 */
export async function pageLoads(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      headers: { 'x-bulwark-reload-probe': '1' },
      signal: AbortSignal.timeout(PROBE_MS),
    });
    void response.body?.cancel().catch(() => {});
    return response.status < 500;
  } catch {
    return false;
  }
}
