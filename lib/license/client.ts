import { logger } from '@/lib/logger';
import { readTextCapped, UpstreamBodyTooLargeError } from '@/lib/security/capped-body';
import { bwl1Cutoff, trustedKeyIds } from './key';
import { licenseServerUrl } from './state';
import type { LicenseNotice, LicenseReport, LicenseSummary } from './types';
import { errorMessage } from '@/lib/error-message';

// The three calls an instance makes to the licence server. All are POSTs
// with a JSON body to a host only the environment can change, never follow
// a redirect, and take nothing from the answer on trust: a licence in it is
// verified like an uploaded one, and notices are checked field by field
// before they are stored or shown. Activation and sync name the keys this
// instance verifies licences with (`license_keys`) and its BWL1 cut-off
// (`bwl1_accepted_until`, a date or null), so the licence server hands out
// a licence this version accepts.

const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_NOTICES = 10;

export type ClientFailure = {
  ok: false;
  /** The HTTP status, when the server answered. */
  status?: number;
  /** A short reason for the admin page: the server's `error` string or what went wrong on the way. */
  error: string;
};

type PostResult = { ok: true; data: Record<string, unknown> } | ClientFailure;

async function post(path: string, body: unknown): Promise<PostResult> {
  let url: URL;
  try {
    url = new URL(`${licenseServerUrl()}${path}`);
  } catch {
    return { ok: false, error: 'the licence server URL is not a URL' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, error: 'the licence server URL is not http(s)' };
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    let text: string;
    try {
      text = await readTextCapped(res, MAX_RESPONSE_BYTES);
    } catch (error) {
      if (!(error instanceof UpstreamBodyTooLargeError)) throw error;
      return { ok: false, status: res.status, error: 'answer too large' };
    }
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    const record = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
    if (!res.ok) {
      const reason = record && typeof record.error === 'string' ? record.error.slice(0, 200) : `HTTP ${res.status}`;
      return { ok: false, status: res.status, error: reason };
    }
    if (!record) return { ok: false, status: res.status, error: 'malformed answer' };
    return { ok: true, data: record };
  } catch (err) {
    const message = errorMessage(err);
    logger.warn('license: request failed', { path, error: message });
    return { ok: false, error: message };
  }
}

const NOTICE_KINDS = new Set(['security-release', 'info']);

/** The notices of an answer that are well-formed; anything else is dropped. */
export function parseNotices(raw: unknown): LicenseNotice[] {
  if (!Array.isArray(raw)) return [];
  const notices: LicenseNotice[] = [];
  for (const item of raw) {
    if (notices.length >= MAX_NOTICES) break;
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(r.id)) continue;
    if (typeof r.kind !== 'string' || !NOTICE_KINDS.has(r.kind)) continue;
    if (typeof r.text !== 'string' || !r.text.trim() || r.text.length > 500) continue;
    const date = typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : null;
    // Rendered as a link: https only, so no javascript: URL reaches the page.
    const url = typeof r.url === 'string' && r.url.length <= 500 && /^https:\/\//i.test(r.url) ? r.url : null;
    notices.push({ id: r.id, kind: r.kind as LicenseNotice['kind'], text: r.text.trim(), date, url });
  }
  return notices;
}

/** What this version accepts, for the licence server. */
function accepted(): { license_keys: string[]; bwl1_accepted_until: string | null } {
  return { license_keys: trustedKeyIds(), bwl1_accepted_until: bwl1Cutoff() };
}

/** The five fields of a look at a code, or null when one of them isn't what a licence can hold. */
function parseSummary(raw: unknown): LicenseSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const { id, customer, plan, hosts, validUntil } = raw as Record<string, unknown>;
  if (typeof id !== 'string' || !/^lic_[A-Za-z0-9]{8,40}$/.test(id)) return null;
  if (typeof customer !== 'string' || !customer.trim() || customer.length > 200) return null;
  if (typeof plan !== 'string' || !/^[a-z0-9-]{1,40}$/.test(plan)) return null;
  if (!Array.isArray(hosts) || hosts.length > 50 || !hosts.every((h) => typeof h === 'string' && h.length <= 253)) return null;
  if (typeof validUntil !== 'string' || validUntil.length > 40 || Number.isNaN(Date.parse(validUntil))) return null;
  return { id, customer, plan, hosts: hosts as string[], validUntil };
}

/**
 * Swap a one-time activation code from the shop for the licence. With
 * `preview` the licence server is asked whose licence the code is for, without
 * using it up: the answer then holds those facts and no licence. A server that
 * doesn't know this swaps the code as usual and answers with the licence.
 */
export async function requestActivation(
  code: string,
  installationId: string,
  opts: { preview?: boolean } = {},
): Promise<{ ok: true; license: string } | { ok: true; preview: LicenseSummary } | ClientFailure> {
  const res = await post('/v1/activate', { code, installation_id: installationId, ...(opts.preview ? { preview: true } : {}), ...accepted() });
  if (!res.ok) return res;
  if (typeof res.data.license === 'string') return { ok: true, license: res.data.license };
  const preview = opts.preview ? parseSummary(res.data.preview) : null;
  return preview ? { ok: true, preview } : { ok: false, status: 200, error: 'malformed answer' };
}

export interface SyncAnswer {
  ok: true;
  /** The current licence for this licence id; the same text when nothing changed. */
  license: string | null;
  notices: LicenseNotice[];
  /** The subscription ended and won't renew. */
  cancelled: boolean;
  /** The subscription pays for its next period by itself. */
  renews: boolean;
  /** Why the server offered BWL1 to this version, which reads BWL2: its key can't be used, or it no longer signs with one this version trusts. */
  bwl1Reason: 'degraded' | 'key-retired' | null;
}

/** The daily exchange: hand in the current licence (and the report), get the current one back. */
export async function requestSync(
  license: string,
  installationId: string,
  report: LicenseReport | null,
): Promise<SyncAnswer | ClientFailure> {
  const res = await post('/v1/sync', { license, installation_id: installationId, report, ...accepted() });
  if (!res.ok) return res;
  return {
    ok: true,
    license: typeof res.data.license === 'string' ? res.data.license : null,
    notices: parseNotices(res.data.notices),
    cancelled: res.data.cancelled === true,
    renews: res.data.renews === true,
    bwl1Reason: res.data.bwl1_reason === 'degraded' || res.data.bwl1_reason === 'key-retired' ? res.data.bwl1_reason : null,
  };
}

export interface SupportRequest {
  subject: string;
  message: string;
  /** Where the answer should go. */
  replyTo: string;
  /** Sent only when the admin left the box ticked. */
  diagnostics: LicenseReport | null;
}

/** A support request under the licence. The server answers with the reference it filed it under. */
export async function requestSupport(
  license: string,
  installationId: string,
  request: SupportRequest,
): Promise<{ ok: true; reference: string } | ClientFailure> {
  const res = await post('/v1/support', {
    license,
    installation_id: installationId,
    subject: request.subject,
    message: request.message,
    reply_to: request.replyTo,
    diagnostics: request.diagnostics,
  });
  if (!res.ok) return res;
  const reference = typeof res.data.reference === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(res.data.reference)
    ? res.data.reference
    : null;
  if (!reference) return { ok: false, error: 'malformed answer' };
  return { ok: true, reference };
}
