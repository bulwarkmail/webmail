import { createHmac } from 'node:crypto';
import { openEnvelope, sealEnvelope, sessionKey } from '@/lib/auth/envelope';
import { getStore } from '@/lib/shared-store';

// A short second chance for a paired phone that lost the answer to a refresh
// that rotated its refresh token (#1960). The provider has spent the old
// token by then and the only copy of the new one was in the lost answer, so
// the phone's retry with the old token would sign the account out.
//
// After a rotation the pair token proxy keeps its answer for GRACE_MS, and
// hands it out once to a request that presents the exact spent token. The
// record is keyed and sealed with keys derived from SESSION_SECRET and the
// spent token together: the store (memory, or Redis with several replicas)
// holds neither the tokens nor anything that finds or opens them without the
// spent token. Taking the record deletes it, so of several retries exactly
// one gets the tokens.

export const PAIR_REFRESH_GRACE_MS = 2 * 60_000;

const KEY_PREFIX = 'pair-refresh-grace:';
const AAD = Buffer.from('pair-refresh-grace', 'utf8');

export interface RotatedAnswer {
  access_token: string;
  token_type: string;
  expires_in?: number;
  refresh_token: string;
}

/** The sealed token as the phone holds it, whichever base64 alphabet it arrived in. */
function canonical(presented: string): string {
  return presented.replace(/[ +]/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function derive(label: string, presented: string): Buffer {
  return createHmac('sha256', sessionKey()).update(label).update('\0').update(canonical(presented)).digest();
}

function storeKey(presented: string): string {
  return KEY_PREFIX + derive('id', presented).toString('base64url');
}

/** Keep the answer to a rotation for a retry with the token it spent. */
export async function rememberRotation(spent: string, answer: RotatedAnswer, now = Date.now()): Promise<void> {
  const sealed = sealEnvelope(derive('key', spent), JSON.stringify({ answer, at: now }), AAD);
  await getStore().kv.set(storeKey(spent), sealed.toString('base64'), { ttlMs: PAIR_REFRESH_GRACE_MS });
}

/**
 * The answer to the rotation that spent `presented`, once, within
 * PAIR_REFRESH_GRACE_MS of it; null otherwise. `expires_in` counts down
 * from the original answer.
 */
export async function takeRotation(presented: string, now = Date.now()): Promise<RotatedAnswer | null> {
  const value = await getStore().kv.take(storeKey(presented));
  if (!value) return null;
  let record: { answer?: RotatedAnswer; at?: number };
  try {
    record = JSON.parse(openEnvelope(derive('key', presented), Buffer.from(value, 'base64'), AAD));
  } catch {
    return null;
  }
  const { answer, at } = record;
  if (!answer || typeof at !== 'number' || now - at >= PAIR_REFRESH_GRACE_MS) return null;
  if (typeof answer.access_token !== 'string' || typeof answer.refresh_token !== 'string') return null;
  if (typeof answer.expires_in !== 'number') return answer;
  return { ...answer, expires_in: Math.max(0, answer.expires_in - Math.floor((now - at) / 1000)) };
}
