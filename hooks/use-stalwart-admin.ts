"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/browser-navigation";
import { IS_LITE } from "@/lib/lite";
import { endAdminSession, signInAsStalwartAdmin } from "@/lib/admin/stalwart-sign-in";
import { stalwartAdminAnswered, stalwartAdminAsked } from "@/lib/admin/stalwart-admin-settled";
import { useAccountStore } from "@/stores/account-store";
import { useAuthStore } from "@/stores/auth-store";

/**
 * Whether one of the signed-in accounts may open the Stalwart admin console.
 * In "auto" mode the admin session is minted here as well, so /admin works
 * even after a full page navigation; in "password" mode the console asks for
 * it (#870).
 *
 * Every connected login is asked, each once it has connected. Asking only the
 * open account, once at mount, hid the console whenever the admin login was
 * not the open one: after a restart the other logins are restored in the
 * background, after the shell has rendered (#1532).
 *
 * `ask` false leaves the logins unasked, for a caller that needs the answer
 * only some of the time.
 */
export function useStalwartAdmin(ask = true): boolean {
  const [isStalwartAdmin, setIsStalwartAdmin] = useState(false);
  // The cookie slots of the connected logins, as a string the effect can key on.
  const connectedSlots = useAccountStore((s) => s.accounts
    .filter((a) => a.isConnected && typeof a.cookieSlot === 'number')
    .map((a) => a.cookieSlot)
    .sort((a, b) => a - b)
    .join(','));
  // Bumped when the background restore is done. A login asked before its
  // sign-in context was written answers "no", so every login is asked again.
  const revision = useAuthStore((s) => s.connectedAccountsRevision);
  const asked = useRef(new Set<number>());
  const askedAtRevision = useRef(revision);
  // The login that answered "admin", and whether it signs this browser in to
  // the console by itself ("auto" mode).
  const admin = useRef<{ slot: number; autoLogin: boolean } | null>(null);
  // Every login that answered "admin", by slot: the next one takes over when
  // the first signs out.
  const admins = useRef(new Map<number, boolean>());

  useEffect(() => {
    // No admin console in the static Lite build.
    if (IS_LITE || !ask) return;
    const slots = connectedSlots ? connectedSlots.split(',').map(Number) : [];
    // A login that signed out is asked again should it, or another login in
    // its slot, sign in.
    for (const slot of [...asked.current]) {
      if (slots.includes(slot)) continue;
      asked.current.delete(slot);
      admins.current.delete(slot);
    }
    // The admin login signed out: no console button, unless another login is
    // an admin too. In "auto" mode the console session came with that login,
    // so it ends with it, and the other login opens one of its own.
    if (admin.current && !slots.includes(admin.current.slot)) {
      const ended = admin.current.autoLogin ? endAdminSession().catch(() => {}) : Promise.resolve();
      const [next] = admins.current;
      admin.current = next ? { slot: next[0], autoLogin: next[1] } : null;
      if (next?.[1]) void ended.then(() => signInAsStalwartAdmin(next[0])).catch(() => {});
      setIsStalwartAdmin(!!next);
    }
    if (admin.current) return;
    if (askedAtRevision.current !== revision) {
      askedAtRevision.current = revision;
      asked.current.clear();
    }
    for (const slot of slots) {
      if (asked.current.has(slot)) continue;
      asked.current.add(slot);
      const headers = { 'X-JMAP-Cookie-Slot': String(slot) };
      // Whoever reserves the console's entry meanwhile learns when the
      // answer is in (lib/admin/stalwart-admin-settled.ts).
      stalwartAdminAsked();
      let saidAdmin = false;
      apiFetch('/api/admin/auth', { headers })
        .then(res => res.json())
        .then(data => {
          if (!data.stalwartAdmin) return;
          // Signed out while the answer was on its way.
          if (!asked.current.has(slot)) return;
          admins.current.set(slot, data.stalwartAutoLogin === true);
          if (admin.current) return;
          saidAdmin = true;
          admin.current = { slot, autoLogin: data.stalwartAutoLogin === true };
          setIsStalwartAdmin(true);
          // Shared with whoever else on the page asks for it (the admin
          // pages' layout, the other bar), so one session is opened.
          if (!data.authenticated && data.stalwartAutoLogin === true) {
            signInAsStalwartAdmin(slot).catch(() => {});
          }
        })
        // Unanswered: ask this login again the next time the set changes.
        .catch(() => { asked.current.delete(slot); })
        .finally(() => stalwartAdminAnswered(saidAdmin));
    }
  }, [connectedSlots, revision, ask]);

  return isStalwartAdmin;
}
