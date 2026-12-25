"use client";

import { useCallback, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { Email } from "@/lib/jmap/types";
import { useSettingsStore } from "@/stores/settings-store";
import { useContactStore } from "@/stores/contact-store";
import { useAuthStore } from "@/stores/auth-store";
import { useRemoteContentChecks } from "@/hooks/use-third-party-mode";
import { senderCheckFailed, senderInDoubt } from "@/lib/sender-doubt";
import { emailKeyFor } from "@/lib/thread-utils";

/**
 * Whether a conversation message may load remote content: the user's policy,
 * a trusted sender, or a one-off "load" for that message.
 */
export function useConversationExternalContent() {
  const externalContentPolicy = useSettingsStore((state) => state.externalContentPolicy);
  const addTrustedSender = useSettingsStore((state) => state.addTrustedSender);
  const isSenderTrusted = useSettingsStore((state) => state.isSenderTrusted);
  const trustedSendersAddressBook = useSettingsStore((state) => state.trustedSendersAddressBook);
  const isTrustedAddressBookSender = useContactStore((state) => state.isTrustedAddressBookSender);
  const addToTrustedSendersBook = useContactStore((state) => state.addToTrustedSendersBook);
  const { client } = useAuthStore(useShallow((state) => ({ client: state.client })));
  // By emailKeyFor: the same id in another account is another message.
  const [allowedKeys, setAllowedKeys] = useState<Set<string>>(new Set());
  // No third-party traffic (#903), or the organisation locked "block" for
  // the message's own account: nothing remote loads and nothing offers to.
  // Also held back until that account's policy is known.
  const remoteContent = useRemoteContentChecks();

  const allow = useCallback((emailKey: string) => {
    setAllowedKeys(prev => new Set(prev).add(emailKey));
  }, []);

  const isTrusted = (email: Email) => {
    const senderEmail = email.from?.[0]?.email?.toLowerCase();
    return !!senderEmail && (isSenderTrusted(senderEmail) || (trustedSendersAddressBook && isTrustedAddressBookSender(senderEmail)));
  };

  // As in the reader: trust counts while no check speaks against the address.
  // When one does, the message asks, under "block" too.
  const trustHeldBack = (email: Email) => isTrusted(email) && senderCheckFailed(email);

  const isAllowed = (email: Email) => {
    if (remoteContent.heldBack(email.sourceClientAccountId)) return false;
    return externalContentPolicy === 'allow' || (isTrusted(email) && !senderCheckFailed(email)) || allowedKeys.has(emailKeyFor(email));
  };

  // A winmail.dat's or an attached message's body: its From line is text the
  // message brings along, so no sender's trust covers it.
  const isAllowedUntrusted = (email: Email) => {
    if (remoteContent.heldBack(email.sourceClientAccountId)) return false;
    // As in the reader: a load for this message counts only under "ask";
    // "block" offers none, and trusting the sender doesn't cover this body.
    return externalContentPolicy === 'allow' || (externalContentPolicy === 'ask' && allowedKeys.has(emailKeyFor(email)));
  };

  const trustSender = (email: Email) => {
    const senderEmail = email.from?.[0]?.email?.toLowerCase();
    if (!senderEmail || remoteContent.blockedByOrg(email.sourceClientAccountId)) return undefined;
    // As in the reader: a From address the server's checks don't back is not
    // the one to put on the trusted list.
    if (senderInDoubt(email)) return undefined;
    return () => {
      if (trustedSendersAddressBook && client) {
        addToTrustedSendersBook(client, senderEmail).catch(console.error);
      } else {
        addTrustedSender(senderEmail);
      }
      allow(emailKeyFor(email));
    };
  };

  // #2328: trust the whole domain of the sender, from local settings (an
  // address book can only hold individual addresses). The authentication
  // safeguard is the same as for a single trusted sender: isTrusted above
  // goes through isSenderTrusted, and senderCheckFailed still holds it back.
  const trustDomain = (email: Email) => {
    const domain = email.from?.[0]?.email?.toLowerCase().split('@')[1];
    if (!domain || remoteContent.blockedByOrg(email.sourceClientAccountId)) return undefined;
    if (senderInDoubt(email)) return undefined;
    return () => {
      addTrustedSender(`@${domain}`);
      allow(emailKeyFor(email));
    };
  };

  return { isAllowed, isAllowedUntrusted, trustHeldBack, allow, trustSender, trustDomain };
}
