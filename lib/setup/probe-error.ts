/**
 * Why the wizard's connection test couldn't reach the mail server. Node's
 * fetch only says "fetch failed" or "This operation was aborted"; the reason
 * sits in the error's cause. The wizard turns each reason into a message
 * that says what to fix.
 */
export type ProbeFailure = 'dns' | 'refused' | 'refused_local' | 'timeout' | 'tls' | 'port' | 'redirect' | 'other';

const TLS_CODES = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|ERR_TLS|ERR_SSL|EPROTO/i;

function causeMessages(error: unknown): string[] {
  const out: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const message = (current as { message?: unknown }).message;
    if (typeof message === 'string') out.push(message);
    current = (current as { cause?: unknown }).cause;
  }
  return out;
}

function causeCode(error: unknown): string {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && code) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return '';
}

/** Loopback addresses: inside a container these point at Bulwark itself. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127(\.\d+){3}$/.test(host);
}

export function classifyProbeError(error: unknown, hostname: string): ProbeFailure {
  if (error instanceof Error && /redirected to a different host|too many redirects/i.test(error.message)) {
    return 'redirect';
  }
  const name = error instanceof Error ? error.name : '';
  if (name === 'AbortError' || name === 'TimeoutError') return 'timeout';
  // fetch refuses ports of other protocols (IMAP 143/993, SMTP 25/465/587, ...).
  if (causeMessages(error).some((m) => m === 'bad port')) return 'port';
  const code = causeCode(error);
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NONAME') return 'dns';
  if (code === 'ECONNREFUSED') return isLoopbackHost(hostname) ? 'refused_local' : 'refused';
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return 'timeout';
  }
  if (TLS_CODES.test(code)) return 'tls';
  return 'other';
}
