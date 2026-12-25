"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/browser-navigation";
import { IS_LITE } from "@/lib/lite";
import type { AccountEntry } from "@/stores/account-store";

/** One question per signed-in account and page load, however many avatars show its address. */
const asked = new Map<string, Promise<string | null>>();

/** How long after a request that failed the account is asked again. */
export const PICTURE_RETRY_MS = 30_000;

/** The photo's address or null; rejects, and forgets the question, when the server could not answer. */
function askPicture(key: string, slot: number): Promise<string | null> {
  let answer = asked.get(key);
  if (!answer) {
    answer = apiFetch(`/api/auth/token/picture?slot=${slot}`)
      .then((res) => {
        if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
        return res.ok ? res.json() : null;
      })
      .then((body: { picture?: unknown } | null) => (typeof body?.picture === "string" ? body.picture : null));
    asked.set(key, answer);
    answer.catch(() => { asked.delete(key); });
  }
  return answer;
}

/** For tests: forget the answers. */
export function resetAccountPictures(): void {
  asked.clear();
}

/**
 * The profile photo the identity provider gave a signed-in account (the
 * OpenID `picture` claim, #2118), or null: the account signed in with a
 * password or token, the provider sent none, or Bulwark Lite, which has no
 * server to keep the id token.
 */
export function useAccountPicture(account: AccountEntry | undefined, disabled = false): string | null {
  const [picture, setPicture] = useState<{ key: string; url: string | null } | null>(null);
  const slot = account?.cookieSlot ?? 0;
  const key = !IS_LITE && !disabled && account?.authMode === "oauth" ? `${account.id}\0${slot}` : null;

  useEffect(() => {
    if (!key) return;
    let current = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      askPicture(key, slot).then(
        (url) => { if (current) setPicture({ key, url }); },
        () => { if (current) retry = setTimeout(ask, PICTURE_RETRY_MS); },
      );
    };
    ask();
    return () => {
      current = false;
      clearTimeout(retry);
    };
  }, [key, slot]);

  return key && picture?.key === key ? picture.url : null;
}
