"use client";

import { useEffect, useMemo, useState } from 'react';
import { debug } from '@/lib/debug';
import type { Email } from '@/lib/jmap/types';
import { findOwnResponseDates, type OwnResponseCandidate, type OwnResponseDates } from '@/lib/own-responses';
import { messageIdsOf } from '@/lib/reply-drafts';
import { ownReplyAddresses } from '@/lib/reply-recipients';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { resolveEmailBlobContext } from '@/stores/email/routing';
import type { EmailBlobContext } from '@/stores/email/types';
import { useIdentityStore } from '@/stores/identity-store';
import { useEmailStoreApi } from '@/hooks/use-email-store-api';

export interface OwnResponses extends OwnResponseDates {
  replied: boolean;
  forwarded: boolean;
}

const NO_CANDIDATES: OwnResponseCandidate[] = [];

/**
 * Whether the user replied to or forwarded `email` ($answered, $forwarded),
 * and when (lib/own-responses.ts). Null when it has neither keyword, and
 * while the dates are looked up, so the line shows once, with its date.
 */
export function useOwnResponses(email: Email, blobSource?: EmailBlobContext): OwnResponses | null {
  const emailStore = useEmailStoreApi();
  const replied: boolean = !!email.keywords?.$answered;
  const forwarded: boolean = !!email.keywords?.$forwarded;
  const messageId: string | undefined = messageIdsOf(email)[0];
  const lookupKey: string | null = (replied || forwarded) && messageId ? `${email.id}|${messageId}|${replied}|${forwarded}` : null;
  const client = useAuthStore((state) => state.client);
  const [found, setFound] = useState<{ key: string; candidates: OwnResponseCandidate[] } | null>(null);

  const identities = useIdentityStore((state) => state.identities);
  const activeAccountId = useAuthStore((state) => state.activeAccountId);
  const account = useAccountStore((state) => (activeAccountId ? state.getAccountById(activeAccountId) : undefined));
  const ownEmails: string[] = useMemo(
    () => ownReplyAddresses(identities.map((identity) => identity.email), [account?.email, account?.username]),
    [identities, account?.email, account?.username],
  );

  useEffect(() => {
    if (!lookupKey || !messageId) return;
    const source: EmailBlobContext = blobSource ?? resolveEmailBlobContext(emailStore.getState, email, client);
    if (!source.client) return;
    let current = true;
    source.client.queryResponsesTo(messageId, source.accountId)
      // Without the answer the line still says "You replied", only without
      // its date, as for a reply sent from another program.
      .catch((error: unknown) => {
        debug.error('Failed to look up the replies to', messageId, error);
        return NO_CANDIDATES;
      })
      .then((candidates) => {
        if (current) setFound({ key: lookupKey, candidates });
      });
    return () => { current = false; };
    // lookupKey names the message and its keywords; the email and source objects change identity freely.
  }, [lookupKey, client]); // eslint-disable-line react-hooks/exhaustive-deps

  const candidates: OwnResponseCandidate[] | null = !messageId ? NO_CANDIDATES : found?.key === lookupKey ? found.candidates : null;
  const dates: OwnResponseDates | null = useMemo(
    () => (candidates ? findOwnResponseDates(email, candidates, ownEmails) : null),
    // The message's ids are all findOwnResponseDates reads of `email`.
    [candidates, messageId, ownEmails], // eslint-disable-line react-hooks/exhaustive-deps
  );

  if ((!replied && !forwarded) || !dates) return null;
  return { replied, forwarded, ...dates };
}
