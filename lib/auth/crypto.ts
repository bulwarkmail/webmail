import { logger } from '@/lib/logger';
import { ENVELOPE_MIN_LENGTH, openEnvelope, sealEnvelope, sessionKey } from '@/lib/auth/envelope';

/**
 * A remembered sign-in: the account's password (Basic auth), or the access
 * token the user signed in with (Bearer auth, e.g. a Fastmail API token).
 * `signedInAt`: when the user signed in (ms), for the organisation's maximum
 * session length (lib/auth/session-age.ts); absent in cookies written
 * before it was recorded. `accountName`: the account the mail server
 * resolved the credential to at sign-in, also when it equals `username`, so
 * a restored context keys per-user data on it as the sign-in did (a token
 * login may claim a bare local part); absent in cookies written before it
 * was kept, and in sign-ins that resolved none. `address`: the account's
 * address as the mail server reported it at sign-in, for the organisation's
 * domain rules (StoredLogin in lib/auth/policy-address.ts). `remember`: whether the
 * sign-in asked to be remembered (the cookie's 30 days); absent in cookies
 * written before it was kept, which count as not remembered wherever the
 * cookie is written again.
 */
export type SessionCredentials =
  | { serverUrl: string; username: string; password: string; token?: undefined; signedInAt?: number; accountName?: string; address?: string; remember?: boolean }
  | { serverUrl: string; username: string; token: string; password?: undefined; signedInAt?: number; accountName?: string; address?: string; remember?: boolean };

/**
 * What a remembered session is, in its `p` field, as encryptPayload's
 * payloads restate theirs. Synced settings are sealed with the same key and
 * without associated data either (lib/settings-sync.ts), and a user picks
 * what they hold, so each says which it is and neither is read as the other.
 * The field sits in the plaintext, so instances of older versions on the same
 * store, which don't know it, read both as before.
 */
const SESSION_PURPOSE = 'mail-session';

/** The fields a remembered session holds, with the type of each. */
const SESSION_FIELDS: Readonly<Record<string, string>> = {
  v: 'number', serverUrl: 'string', username: 'string', password: 'string', token: 'string',
  signedInAt: 'number', accountName: 'string', remember: 'boolean',
};

/**
 * Whether an opened value is a remembered session. One sealed before
 * sessions named their purpose counts when it holds a session's own fields
 * and nothing else.
 */
export function isSessionPayload(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { p, ...fields } = value as Record<string, unknown>;
  if (fields.v !== 1 || !fields.serverUrl || !fields.username) return false;
  if (p !== undefined) return p === SESSION_PURPOSE;
  return (!!fields.password || !!fields.token)
    && Object.entries(fields).every(([name, field]) => Object.hasOwn(SESSION_FIELDS, name) && typeof field === SESSION_FIELDS[name]);
}

/** The Authorization header remembered credentials sign in with. */
export function sessionAuthHeader(credentials: SessionCredentials): string {
  if (credentials.token !== undefined) return `Bearer ${credentials.token}`;
  return `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}`;
}

export function encryptSession(
  serverUrl: string,
  username: string,
  secret: string | { token: string },
  signedInAt: number = Date.now(),
  accountName?: string,
  remember?: boolean,
  address?: string,
): string {
  const key = sessionKey();
  const credential = typeof secret === 'string' ? { password: secret } : { token: secret.token };
  const account = { ...(accountName ? { accountName } : {}), ...(address !== undefined ? { address } : {}) };
  const remembered = remember !== undefined ? { remember } : {};
  const payload = JSON.stringify({ v: 1, serverUrl, username, ...credential, signedInAt, ...account, ...remembered, p: SESSION_PURPOSE });
  return sealEnvelope(key, payload).toString('base64');
}

export function decryptSession(token: string): SessionCredentials | null {
  try {
    const key = sessionKey();
    const data = Buffer.from(token, 'base64');
    if (data.length < ENVELOPE_MIN_LENGTH) return null;

    const opened: unknown = JSON.parse(openEnvelope(key, data));
    if (!isSessionPayload(opened)) return null;
    const parsed = opened as { serverUrl: string; username: string } & Record<string, unknown>;
    const signedInAt = typeof parsed.signedInAt === 'number' && Number.isFinite(parsed.signedInAt) && parsed.signedInAt > 0
      ? { signedInAt: parsed.signedInAt as number }
      : {};
    const account = {
      ...(typeof parsed.accountName === 'string' && parsed.accountName ? { accountName: parsed.accountName } : {}),
      ...(typeof parsed.address === 'string' ? { address: parsed.address } : {}),
    };
    const remembered = typeof parsed.remember === 'boolean' ? { remember: parsed.remember as boolean } : {};
    if (typeof parsed.password === 'string' && parsed.password) {
      return { serverUrl: parsed.serverUrl, username: parsed.username, password: parsed.password, ...signedInAt, ...account, ...remembered };
    }
    if (typeof parsed.token === 'string' && parsed.token) {
      return { serverUrl: parsed.serverUrl, username: parsed.username, token: parsed.token, ...signedInAt, ...account, ...remembered };
    }
    return null;
  } catch (error) {
    logger.warn('Session decryption failed', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return null;
  }
}

/**
 * The purpose an encrypted payload was minted for.
 *
 * Several unrelated things travel as AES-256-GCM blobs under the same
 * SESSION_SECRET-derived key: the session context cookie, the OAuth pending
 * state, the pairing step-up proof, the office editor token. The purpose is
 * bound into the GCM tag as additional authenticated data, so a blob minted
 * for one of them cannot be opened on the path of another - the confusion
 * fails as a decryption error rather than as a validation check somebody has
 * to remember to write (GHSA-cqqx-mjcf-mh55).
 */
export type PayloadPurpose =
  /** jmap_stalwart_ctx - the signed-in user's Stalwart credentials. */
  | 'session-context'
  /** OAuth state + PKCE verifier, held between /sso/start and /sso/complete. */
  | 'sso-pending'
  /** Fresh-IdP-login proof required before a device pairing code is issued. */
  | 'pair-reauth'
  /** A paired phone's refresh token, renewed through the webmail's token proxy. */
  | 'pair-refresh'
  /** WOPI access token, scoped to one file node and a six-hour expiry. */
  | 'wopi-token'
  /** The app password an impersonation handoff minted, kept for revocation. */
  | 'impersonation-grant'
  /** A session parked by an impersonation handoff for "Return to my account" (lib/impersonation/restore.ts). */
  | 'impersonation-restore'
  /** A user's plugin credentials (lib/plugin-secrets/vault.ts). */
  | 'plugin-secrets'
  /** When a token sign-in happened, for the maximum session length (lib/auth/session-age.ts). */
  | 'session-age'
  /** A pairing grant or code record in the shared store (lib/auth/pairing-store.ts). */
  | 'pairing-store'
  /** A parked mobile hand-off sign-in in the shared store (lib/auth/handoff-store.ts). */
  | 'handoff-store'
  /** Which server a desktop account's refresh token belongs to (lib/oauth/custom-upstream.ts). */
  | 'custom-upstream'
  /** Proof of an earlier session, for wiping a dropped account's plugin secrets (lib/plugin-secrets/wipe-proof.ts). */
  | 'plugin-wipe-proof'
  | 'web-app-handoff';

export function encryptPayload(payload: Record<string, unknown>, purpose: PayloadPurpose): string {
  const key = sessionKey();
  // `p` restates the bound purpose in the plaintext. The GCM tag is what
  // actually confines the blob; this is the readable copy, checked on the way
  // back out so a mismatch surfaces even if a future caller opens the
  // envelope by hand.
  const json = JSON.stringify({ ...payload, p: purpose });
  return sealEnvelope(key, json, Buffer.from(purpose, 'utf8')).toString('base64');
}

function openPayload(data: Buffer, purpose: PayloadPurpose): Record<string, unknown> | null {
  if (data.length < ENVELOPE_MIN_LENGTH) return null;

  const key = sessionKey();
  const parsed: unknown = JSON.parse(openEnvelope(key, data, Buffer.from(purpose, 'utf8')));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

/**
 * Decrypt a payload minted for `purpose`. A blob minted for any other purpose
 * returns null, even though it is authentic under the same key, and so does
 * one minted before 1.10.0 bound purposes in: the caller sees no value and
 * the user signs in again.
 */
export function decryptPayload(token: string, purpose: PayloadPurpose): Record<string, unknown> | null {
  const data = Buffer.from(token, 'base64');

  try {
    const bound = openPayload(data, purpose);
    if (bound) return bound.p === purpose ? bound : null;
  } catch (error) {
    // Minted for another purpose, before purposes were bound, or forged.
    logger.warn('Payload decryption failed', {
      purpose,
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return null;
  }

  logger.warn('Payload rejected: not minted for this purpose', { purpose });
  return null;
}
