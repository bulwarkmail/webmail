import { readFile } from 'node:fs/promises';
import { parseHttpUrl, withoutTrailingSlashes } from '@/lib/http-url';
import { readTextCapped } from '@/lib/security/capped-body';
import type { ProxyUnavailable } from './types';

/**
 * Bulwark's server calling the legacy proxy's admin API. The address and the
 * token come from the environment only, never from a request, and the token
 * never reaches the browser.
 */

const API = '/api/admin/v1';
const MAX_ANSWER = 256 * 1024;
const MIN_TOKEN = 32;
/** The slow ones wait for the mail server; everything else answers at once. */
const TIMEOUT_MS = { test: 45_000, suggest: 45_000, check: 15_000, other: 5_000 };

export class MailProxyUnavailable extends Error {
  constructor(readonly reason: ProxyUnavailable) {
    super(`the mail proxy can't be used: ${reason}`);
    this.name = 'MailProxyUnavailable';
  }
}

export interface ProxyAnswer {
  status: number;
  body: unknown;
  retryAfter?: number;
}

/** LEGACY_PROXY_URL without a trailing slash, or null when none is set. */
export function mailProxyUrl(): string | null {
  const url = parseHttpUrl(process.env.LEGACY_PROXY_URL?.trim() ?? '');
  if (!url || url.username || url.password) return null;
  return withoutTrailingSlashes(`${url.origin}${url.pathname}`);
}

/** Whether `url` is the address of the mail proxy. */
export function isMailProxyUrl(url: string | undefined | null): boolean {
  const proxy = mailProxyUrl();
  return proxy !== null && withoutTrailingSlashes((url ?? '').trim()) === proxy;
}

/** Read at each use: the proxy writes the file at its first start, which may be after ours. */
async function mailProxyToken(): Promise<string | null> {
  const file = process.env.LEGACY_PROXY_TOKEN_FILE?.trim();
  if (!file) return null;
  try {
    const token = (await readFile(file, 'utf8')).trim();
    return token.length >= MIN_TOKEN && /^[\x21-\x7e]+$/.test(token) ? token : null;
  } catch {
    return null;
  }
}

export async function callMailProxy(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  { body, kind = 'other' }: { body?: unknown; kind?: keyof typeof TIMEOUT_MS } = {},
): Promise<ProxyAnswer> {
  const base = mailProxyUrl();
  const token = base ? await mailProxyToken() : null;
  if (!base || !token) throw new MailProxyUnavailable('not_set_up');

  let status: number;
  let text: string;
  let retryAfter: number;
  try {
    const response = await fetch(`${base}${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // The token goes to the proxy and nowhere it might point to.
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS[kind]),
    });
    status = response.status;
    retryAfter = Number(response.headers.get('retry-after'));
    text = status === 204 ? '' : await readTextCapped(response, MAX_ANSWER);
  } catch {
    throw new MailProxyUnavailable('no_answer');
  }
  if (status === 401) throw new MailProxyUnavailable('refused');
  let answer: unknown = null;
  try {
    answer = text ? JSON.parse(text) : null;
  } catch {
    // Something else answers at that address.
    throw new MailProxyUnavailable('no_answer');
  }
  // The admin API switched off, or a proxy from before it.
  if (status === 404 && path === '/state') throw new MailProxyUnavailable('refused');
  return { status, body: answer, ...(retryAfter > 0 ? { retryAfter } : {}) };
}
