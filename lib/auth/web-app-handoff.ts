import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { decryptPayload, encryptPayload } from '@/lib/auth/crypto';
import { generateStateServer } from '@/lib/oauth/pkce-server';
import { getStore } from '@/lib/shared-store';
import { createFailureBudget, type BudgetRefund } from '@/lib/auth/verify-budget';
import { WEB_APP_STATE_PREFIX, isWebAppCode, isWebAppState } from '@/lib/auth/web-app-state';

export { isWebAppCode, isWebAppState };

export const WEB_APP_TTL_MS = 5 * 60 * 1000;
export const WEB_APP_DEADLINE_MS = 2 * WEB_APP_TTL_MS;
export const WEB_APP_CODE_TRIES = 3;
export const WEB_APP_STARTS_PER_CLIENT = 10;
export const WEB_APP_STARTS_IN_ALL = 1000;

const startBudget = createFailureBudget({ name: 'web-app-start', clientMax: WEB_APP_STARTS_PER_CLIENT, globalMax: WEB_APP_STARTS_IN_ALL });
const redeemBudget = createFailureBudget({ name: 'web-app-redeem', clientMax: 10, globalMax: Infinity });

export async function reserveWebAppStart(client: string, now = Date.now()): Promise<boolean> {
  return (await startBudget.reserve(client, now)) !== null;
}

export function reserveWebAppRedeem(client: string, now = Date.now()): Promise<BudgetRefund | null> {
  return redeemBudget.reserve(client, now);
}

export interface WebAppSignIn {
  server_url: string;
  server_id: string | null;
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  expires_in: number;
  signed_in_at: number;
  remember: boolean;
}

type WebAppRecord =
  | { phase: 'pending'; pending: Record<string, unknown>; challenge: string; expiresAt: number; deadline: number }
  | { phase: 'exchanging'; challenge: string; expiresAt: number; deadline: number }
  | { phase: 'parked'; signIn: WebAppSignIn; challenge: string; code: string; tries: number; issuedAt: number; expiresAt: number };

export type WebAppRedeemResult =
  | { ok: true; signIn: WebAppSignIn }
  | { ok: false; reason: 'invalid' | 'not_ready' | 'verifier_mismatch' }
  | { ok: false; reason: 'wrong_code'; triesLeft: number };

export function newWebAppState(): string {
  return `${WEB_APP_STATE_PREFIX}${generateStateServer()}`;
}

const recordKey = (state: string) => `web-app-sign-in:${createHash('sha256').update(state).digest('hex')}`;

function seal(record: WebAppRecord): string {
  return encryptPayload({ r: record }, 'web-app-handoff');
}

function open(sealed: string | null, now: number): WebAppRecord | null {
  if (sealed === null) return null;
  const payload = decryptPayload(sealed, 'web-app-handoff');
  const record = payload && typeof payload.r === 'object' && payload.r !== null ? (payload.r as WebAppRecord) : null;
  return record && record.expiresAt > now ? record : null;
}

function sameText(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

const s256 = (verifier: string) => createHash('sha256').update(verifier, 'ascii').digest('base64url');

export async function holdWebAppSignIn(
  state: string,
  pending: Record<string, unknown>,
  challenge: string,
  now = Date.now(),
): Promise<void> {
  const record: WebAppRecord = { phase: 'pending', pending, challenge, expiresAt: now + WEB_APP_TTL_MS, deadline: now + WEB_APP_DEADLINE_MS };
  await getStore().kv.set(recordKey(state), seal(record), { ttlMs: WEB_APP_TTL_MS });
}

export async function takeWebAppSignIn(
  state: string,
  now = Date.now(),
): Promise<{ pending: Record<string, unknown>; challenge: string; deadline: number } | null> {
  let taken: { pending: Record<string, unknown>; challenge: string; deadline: number } | null = null;
  await getStore().kv.update(recordKey(state), (current) => {
    taken = null;
    const record = open(current, now);
    if (!record) return current === null ? undefined : null;
    if (record.phase !== 'pending') return undefined;
    taken = { pending: record.pending, challenge: record.challenge, deadline: record.deadline };
    return seal({ phase: 'exchanging', challenge: record.challenge, expiresAt: Math.min(now + WEB_APP_TTL_MS, record.deadline), deadline: record.deadline });
  }, { ttlMs: WEB_APP_TTL_MS });
  return taken;
}

export async function dropWebAppSignIn(state: string, now = Date.now()): Promise<void> {
  await getStore().kv.update(recordKey(state), (current) => {
    const record = open(current, now);
    if (!record) return current === null ? undefined : null;
    return record.phase === 'exchanging' ? null : undefined;
  });
}

export async function parkWebAppSignIn(
  state: string,
  challenge: string,
  signIn: WebAppSignIn,
  deadline: number,
  now = Date.now(),
): Promise<string> {
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const record: WebAppRecord = {
    phase: 'parked',
    signIn,
    challenge,
    code,
    tries: 0,
    issuedAt: now,
    expiresAt: Math.min(now + WEB_APP_TTL_MS, deadline),
  };
  await getStore().kv.set(recordKey(state), seal(record), { ttlMs: WEB_APP_TTL_MS });
  return code;
}

export async function redeemWebAppSignIn(
  state: string,
  verifier: string,
  code: string,
  now = Date.now(),
): Promise<WebAppRedeemResult> {
  let result: WebAppRedeemResult = { ok: false, reason: 'invalid' };
  await getStore().kv.update(recordKey(state), (current) => {
    result = { ok: false, reason: 'invalid' };
    const record = open(current, now);
    if (!record) return current === null ? undefined : null;
    if (record.phase === 'pending' || record.phase === 'exchanging') {
      result = { ok: false, reason: 'not_ready' };
      return undefined;
    }
    if (!sameText(record.challenge, s256(verifier))) {
      result = { ok: false, reason: 'verifier_mismatch' };
      return undefined;
    }
    if (!sameText(record.code, code)) {
      const tries = record.tries + 1;
      if (tries >= WEB_APP_CODE_TRIES) return null;
      result = { ok: false, reason: 'wrong_code', triesLeft: WEB_APP_CODE_TRIES - tries };
      return seal({ ...record, tries });
    }
    const elapsed = Math.floor((now - record.issuedAt) / 1000);
    result = { ok: true, signIn: { ...record.signIn, expires_in: Math.max(0, record.signIn.expires_in - elapsed) } };
    return null;
  }, { ttlMs: WEB_APP_TTL_MS });
  return result;
}
