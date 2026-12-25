import { useTranslations } from 'next-intl';
import { apiFetch } from '@/lib/browser-navigation';
import type { MailProxyError, MailProxyOverview, MailService, ProblemParams, ProxyUnavailable } from '@/lib/mail-proxy/types';

/** The pages' side of the mail proxy: calls to Bulwark's own server and the texts for its answers. */

export type MailProxyT = ReturnType<typeof useTranslations<'mail_proxy'>>;

/** Which of the two routes a page may use: the wizard's during setup, the admin's after it. */
export type MailProxyRoute = '/api/setup/mail-proxy' | '/api/admin/mail-proxy';

export class MailProxyCallError extends Error {
  constructor(readonly error: MailProxyError) {
    super(error.code);
    this.name = 'MailProxyCallError';
  }
}

/** Why the proxy can't be used although one is set up. */
export function missingText(reason: ProxyUnavailable) {
  return reason === 'refused' ? 'missing_refused' : reason === 'too_new' ? 'missing_too_new' : 'missing_no_answer';
}

export async function loadMailProxy(route: MailProxyRoute): Promise<MailProxyOverview> {
  const res = await apiFetch(route, { cache: 'no-store' });
  if (!res.ok) throw new MailProxyCallError({ code: res.status === 401 ? 'signed_out' : 'unavailable' });
  return res.json();
}

export async function callMailProxyRoute<T>(route: MailProxyRoute, body: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await apiFetch(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new MailProxyCallError({ code: 'unavailable' });
  }
  const data = await res.json().catch(() => null);
  if (res.ok) return data as T;
  const error = data?.error;
  // The wizard's and the admin's own refusals are plain texts.
  throw new MailProxyCallError(error && typeof error === 'object' ? error : { code: res.status === 401 ? 'signed_out' : 'failed' });
}

const PROBLEMS = [
  'dns', 'refused', 'timeout', 'tls_name', 'tls_untrusted', 'tls_expired', 'tls_wrong_mode', 'tls_failed', 'starttls_missing',
  'wrong_service', 'wrong_password', 'login_refused', 'login_not_offered', 'try_later', 'not_offered', 'moved', 'address_blocked',
] as const;
const NOTES = ['gmail_app_password', 'microsoft_no_password'] as const;
const ERRORS = ['read_only', 'domain_taken', 'everyone_taken', 'too_many_requests', 'unavailable', 'signed_out'] as const;
const FIELDS = ['host', 'port', 'path', 'domain', 'address_blocked'] as const;

function values(params: ProblemParams | undefined): Record<string, string> {
  const out: Record<string, string> = { host: '', port: '', names: '', to: '', path: '' };
  for (const [key, value] of Object.entries(params ?? {})) out[key] = Array.isArray(value) ? value.join(', ') : String(value);
  return out;
}

/** What is wrong with a service, and what to do about it. */
export function problemText(t: MailProxyT, code: string | undefined, params?: ProblemParams): string {
  const known = PROBLEMS.find((p) => p === code);
  return t(`problem_${known ?? 'failed'}`, values(params));
}

/** What a suggestion wants the admin to know, or null for one without a text. */
export function noteText(t: MailProxyT, code: string, params?: ProblemParams): string | null {
  if (code === 'certificate_name') return problemText(t, 'tls_name', params);
  if (code === 'certificate_untrusted') return problemText(t, 'tls_untrusted', params);
  const known = NOTES.find((n) => n === code);
  return known ? t(`note_${known}`) : null;
}

export function fieldText(t: MailProxyT, code: string): string {
  const known = FIELDS.find((f) => f === code);
  return t(`field_${known ?? 'required'}`);
}

export function errorText(t: MailProxyT, error: unknown): string {
  const code = error instanceof MailProxyCallError ? error.error.code : '';
  const known = ERRORS.find((e) => e === code);
  if (!known) return t('error_failed');
  return t(`error_${known}`, { path: (error as MailProxyCallError).error.path ?? '' });
}

export function serviceName(t: MailProxyT, service: MailService): string {
  return t(`service_${service}`);
}
