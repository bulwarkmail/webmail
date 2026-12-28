"use client";

import { useSyncExternalStore } from "react";
import { remoteContentHeldBack } from "@/hooks/use-third-party-mode";
import type { Email } from "@/lib/jmap/types";
import { useAccountSubjects } from "@/lib/org/account-subjects";
import { senderCheckFailed } from "@/lib/sender-doubt";
import { subscribeThirdPartyMode } from "@/lib/third-party-mode";
import { useAuthStore } from "@/stores/auth-store";
import { useContactStore } from "@/stores/contact-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useSettingsStore } from "@/stores/settings-store";

type CheckedEmail = Pick<Email, "from" | "authenticationResults" | "sourceClientAccountId"> & Partial<Pick<Email, "keywords">>;

/**
 * Whether a message's remote content loads without asking, as the reader and
 * a conversation decide it: the policy allows everyone's, or the sender is
 * trusted and no check speaks against the address, and the organisation
 * doesn't hold it back. A load the user asked for in the open message is that
 * view's to know.
 */
export function remoteContentMayLoad(email: CheckedEmail): boolean {
  const settings = useSettingsStore.getState();
  if (settings.externalContentPolicy !== "allow") {
    const sender = email.from?.[0]?.email?.toLowerCase();
    const trusted = !!sender && (settings.isSenderTrusted(sender)
      || (settings.trustedSendersAddressBook && useContactStore.getState().isTrustedAddressBookSender(sender)));
    if (!trusted || senderCheckFailed(email)) return false;
  }
  return !remoteContentHeldBack(email.sourceClientAccountId);
}

/** Everything the decision reads. */
function subscribe(listener: () => void): () => void {
  const stops = [
    subscribeThirdPartyMode(listener),
    useSettingsStore.subscribe(listener),
    useContactStore.subscribe(listener),
    usePolicyStore.subscribe(listener),
    useAccountSubjects.subscribe(listener),
    useAuthStore.subscribe(listener),
  ];
  return () => { for (const stop of stops) stop(); };
}
const NOTHING = () => () => {};

/** remoteContentMayLoad as React state. With `wanted` off it is false and follows nothing, so a list pays only for the rows that need it. */
export function useRemoteContentMayLoad(email: CheckedEmail | null | undefined, wanted = true): boolean {
  const active = wanted && !!email;
  return useSyncExternalStore(
    active ? subscribe : NOTHING,
    () => active && remoteContentMayLoad(email),
    () => false,
  );
}
