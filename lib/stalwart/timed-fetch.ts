import { fetchJmapServer, type JmapServerFetchOptions, type ServerFetchInit } from '@/lib/stalwart/server-fetch';

/**
 * fetchJmapServer, aborted when no response has come within `timeoutMs`.
 * Only the wait for the response counts; reading its body has no limit.
 */
export async function fetchJmapServerWithin(
  timeoutMs: number,
  url: string,
  init: ServerFetchInit,
  trusted: boolean | undefined,
  options: JmapServerFetchOptions = {},
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchJmapServer(url, { ...init, signal: controller.signal }, trusted, options);
  } finally {
    clearTimeout(timer);
  }
}
