/**
 * Proof that this browser had a session for an account, for the desktop app.
 *
 * An account the app dropped has no session cookie left, and its plugin secrets
 * still sit on this device until a wipe. So when a signed-in account stores or lists
 * them, it also gets this sealed cookie, and a wipe by name needs the one for that
 * name. Nobody can then clear an account's secrets by knowing its address.
 *
 * It opens nothing else, and only the desktop build writes or reads it.
 */

import type { NextRequest, NextResponse } from 'next/server';
import { decryptPayload, encryptPayload } from '@/lib/auth/crypto';
import { getCookieOptions } from '@/lib/oauth/cookie-config';
import { userKey, type VaultUser } from './vault';

/** Chromium's upper limit. A dropped account can stay dropped for a long time. */
const MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

function cookieName(key: string): string {
  return `jmap_psp_${key.slice(0, 16)}`;
}

/** `user`: the account as the app knows it. `filedAs`: the name its secrets lie under (storedName). */
export function setWipeProof(response: NextResponse, user: VaultUser, filedAs: string = user.username): void {
  const key = userKey(user);
  response.cookies.set(cookieName(key), encryptPayload({ u: key, n: filedAs }, 'plugin-wipe-proof'), { ...getCookieOptions(), maxAge: MAX_AGE_SECONDS });
}

export function clearWipeProof(response: NextResponse, user: VaultUser): void {
  response.cookies.set(cookieName(userKey(user)), '', { ...getCookieOptions(), maxAge: 0 });
}

/** The names this browser may remove the secrets of for `user`; none without a proof. */
export function provenNames(request: NextRequest, user: VaultUser): string[] {
  const key = userKey(user);
  const value = request.cookies.get(cookieName(key))?.value;
  if (!value) return [];
  try {
    const proof = decryptPayload(value, 'plugin-wipe-proof');
    if (proof?.u !== key) return [];
    return [...new Set([user.username, typeof proof.n === 'string' ? proof.n : user.username])];
  } catch {
    return [];
  }
}
