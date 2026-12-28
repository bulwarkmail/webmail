"use client";

import { useEffect, useSyncExternalStore } from "react";
import { avatarHooks } from "@/lib/plugin-hooks";
import { pluginAvatarFor, setAvatarAsker, subscribeAvatars, watchAvatar } from "@/lib/plugin-sandbox/avatar-resolve";
import { useAuthStore } from "@/stores/auth-store";

setAvatarAsker(async (email, name) => {
  const { value, failed } = await avatarHooks.onAvatarResolve.transformOutcome(null as string | null, { email, name });
  // The plugin that failed may have had one.
  if (!value && failed.length > 0) throw new Error(`No answer about a picture from ${failed.join(', ')}`);
  return value;
});

/**
 * The picture a plugin (onAvatarResolve) gives for this address, or null.
 * The remembered one at once, from the first render; the address is asked
 * for while the avatar is shown and nothing fresh is remembered. Draws the
 * avatar again only when its own picture changes, so a list renders no more
 * without an avatar plugin than before.
 */
export function usePluginAvatar(email: string | undefined, name: string | undefined, disabled = false): string | null {
  const account = useAuthStore((s) => s.activeAccountId) ?? "";
  const address = disabled ? undefined : email;
  const url = useSyncExternalStore(
    subscribeAvatars,
    () => pluginAvatarFor(account, address),
    () => null,
  );
  useEffect(() => {
    if (!address) return;
    return watchAvatar(account, address, name);
  }, [account, address, name]);
  return url;
}
