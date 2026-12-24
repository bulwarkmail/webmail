"use client";

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import type { Email, Identity } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { EmailBlobContext } from "@/stores/email/types";
import { useSettingsStore } from "@/stores/settings-store";
import { toast } from "@/stores/toast-store";
import { useQuietState } from "@/hooks/use-quiet-state";
import { useIsTabInFront } from "@/hooks/use-pane-context";
import { cachedIdentitiesForAccount, stripCrossAccountIdentityPrefix } from "@/hooks/use-pro-multi-account-identities";
import { sendFailureMessage } from "@/lib/send-failure-message";
import { senderInDoubt } from "@/lib/sender-doubt";
import { sameAddress } from "@/lib/sender-name";

import { MDN_UNCONFIRMED_KEYWORD } from "@/lib/read-receipt-keywords";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

export { MDN_UNCONFIRMED_KEYWORD };

/** With $mdnsent, an unconfirmed receipt no longer stands: its mark goes in the same write (#2125). */
function settledMarks(email: { keywords?: Record<string, boolean> }): string[] | undefined {
  return email.keywords?.[MDN_UNCONFIRMED_KEYWORD] === true ? [MDN_UNCONFIRMED_KEYWORD] : undefined;
}

// A receipt on its way, or unconfirmed until the keyword above reaches the
// message, per login, account and message (receiptKey): across viewer mounts
// and a new client object for the login, in this tab.
type ReceiptState = 'sending' | 'unconfirmed';
const receipts = new Map<string, ReceiptState>();
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}
function recordReceipt(key: string, state?: ReceiptState) {
  if (state) receipts.set(key, state);
  else receipts.delete(key);
  for (const notify of listeners) notify();
}

interface ReadReceiptInput {
  email: Email | null | undefined;
  /** The login and account the message is in. */
  messageSource: EmailBlobContext | null;
  /** The active login. */
  client: IJMAPClient | null;
  /** The active login's identities. */
  identities: readonly Identity[];
  currentMailboxRole?: string | null;
  isDraft: boolean;
  /** No receipt goes out on its own (a message opened for another purpose). */
  noAutomaticActions: boolean;
}

/**
 * A message's read-receipt request (Disposition-Notification-To): whether
 * to offer it, and sending or ignoring it from the identity that received
 * the message. "Always send" sends it once when the message is opened.
 */
export function useReadReceipt({ email, messageSource, client, identities, currentMailboxRole, isDraft, noAutomaticActions }: ReadReceiptInput) {
  const emailStore = useEmailStoreApi();
  const t = useTranslations('email_viewer');
  const tComposer = useTranslations('email_composer');
  const tNotes = useTranslations('offlineConflicts');
  const tNotifications = useTranslations('notifications');
  const readReceiptResponse = useSettingsStore((state) => state.readReceiptResponse);
  const messageSourceRef = useRef(messageSource);
  messageSourceRef.current = messageSource;

  // Detect a Disposition-Notification-To request on the open message. The
  // header is parsed into email.headers by the client; look it up
  // case-insensitively and extract the bare address.
  const readReceiptRequestedBy = useMemo(() => {
    const headers = email?.headers as Record<string, string | string[]> | undefined;
    if (!headers) return null;
    let raw: string | undefined;
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'disposition-notification-to') {
        const v = headers[key];
        raw = Array.isArray(v) ? v[0] : v;
        break;
      }
    }
    if (!raw) return null;
    // A header is a line: cap it, and give up an unclosed `<` at the next
    // `<` rather than rescanning to the end once per `<` (sender-controlled).
    const line = raw.slice(0, 1000);
    // One address, the first: a receipt goes to one person.
    const m = line.match(/<([^<>]+)>/);
    const addr = m ? m[1].trim() : line.split(/[\s,;]+/).find((word) => word.includes('@')) ?? line.trim();
    return addr || null;
  }, [email?.headers]);

  // A receipt belongs to the login and account the message is in
  // (messageSource): it goes out through that login, from one of its
  // identities, and is noted on that message. No client there: no receipt.
  const receiptClient = messageSource?.client ?? null;
  const receiptKey = JSON.stringify([messageSource?.clientAccountId, messageSource?.accountId, email?.id]);
  const recordedState = useSyncExternalStore(subscribe, () => receipts.get(receiptKey), () => undefined);
  const receiptState: ReceiptState | undefined = recordedState
    ?? (email?.keywords?.[MDN_UNCONFIRMED_KEYWORD] === true ? 'unconfirmed' : undefined);
  const receiptFromActiveLogin = !!receiptClient && receiptClient === client;

  // The identity whose address received the original message — the MDN is sent
  // "from" that address. Falls back to that login's primary identity.
  const pickReceiptIdentity = useCallback((list: readonly Identity[] | null | undefined): Identity | null => {
    if (!list?.length) return null;
    const recipients = [...(email?.to || []), ...(email?.cc || [])]
      .map(r => r.email?.toLowerCase())
      .filter(Boolean);
    return list.find(i => recipients.includes(i.email?.toLowerCase())) || list[0];
  }, [email?.to, email?.cc]);
  // The auth store holds the active login's identities only.
  const receiptIdentity = useMemo(
    () => (receiptFromActiveLogin ? pickReceiptIdentity(identities) : null),
    [receiptFromActiveLogin, pickReceiptIdentity, identities],
  );

  const mdnAlreadyHandled = email?.keywords?.['$mdnsent'] === true;
  const [mdnHandledLocally, setMdnHandledLocally] = useQuietState(false);
  useEffect(() => { setMdnHandledLocally(false); }, [receiptKey, receiptClient, setMdnHandledLocally]);

  // Only offer the receipt for mail you're actually reading in a "received"
  // location. Suppress your own copies (sent/drafts), discarded mail (trash),
  // and spam (junk) - never confirm your address to spammers. Inbox, Archive
  // and user folders all qualify.
  const inReceiptEligibleFolder = !['sent', 'drafts', 'trash', 'junk'].includes(currentMailboxRole || '');

  const shouldOfferReadReceipt =
    !!readReceiptRequestedBy &&
    !mdnAlreadyHandled &&
    !mdnHandledLocally &&
    readReceiptResponse !== 'never' &&
    inReceiptEligibleFolder &&
    !isDraft &&
    // Another login's identities are read when the receipt is sent.
    (receiptFromActiveLogin ? !!receiptIdentity : !!receiptClient);
  // "Always send" answers the sender. A receipt asked for at another address,
  // or by a sender the server's checks don't back, would tell someone else, so
  // that is asked, with the address (RFC 8098, 2.1).
  const senderEmail = email?.from?.[0]?.email;
  const receiptGoesToSender = !!email && !!senderEmail && !!readReceiptRequestedBy
    && sameAddress(readReceiptRequestedBy, senderEmail) && !senderInDoubt(email);
  // It is also the active login's setting. A message of another login asks instead.
  const askForReadReceipt = receiptState === 'unconfirmed' || readReceiptResponse === 'ask'
    || (readReceiptResponse === 'always' && (!receiptFromActiveLogin || !receiptGoesToSender));

  const warned = useRef<string | null>(null);
  useEffect(() => {
    if (!shouldOfferReadReceipt || receiptState !== 'unconfirmed') {
      warned.current = null;
    } else if (warned.current !== receiptKey) {
      warned.current = receiptKey;
      toast.warning(tComposer('send_timeout'));
    }
  }, [shouldOfferReadReceipt, receiptState, receiptKey, tComposer]);

  const sendReadReceiptNow = useCallback(async (automatic: boolean) => {
    // Taken now: another folder may be open once the receipt is out.
    const source = messageSourceRef.current;
    const sendClient = source?.client;
    if (!sendClient || !source || !email || !readReceiptRequestedBy) return;
    let identity = receiptIdentity;
    if (sendClient !== client) {
      // The message's own login: its identities as last read, else asked now.
      let ofLogin: Identity[] | undefined = source.clientAccountId
        ? cachedIdentitiesForAccount(source.clientAccountId)
        : undefined;
      if (!ofLogin && typeof sendClient.getIdentities === 'function') {
        ofLogin = await sendClient.getIdentities().catch(() => undefined);
      }
      identity = pickReceiptIdentity(ofLogin);
    }
    if (!identity) {
      // No address of that login to send it from: nothing goes out, and never
      // from another login's address.
      if (!automatic) toast.error(t('read_receipt.send_failed'), { message: tNotifications('not_connected') });
      throw new Error('No identity to send the read receipt from');
    }
    const { rawId } = stripCrossAccountIdentityPrefix(identity.id);
    const previous = receipts.get(receiptKey) ?? (email.keywords?.[MDN_UNCONFIRMED_KEYWORD] === true ? 'unconfirmed' : undefined);
    if (previous === 'sending' || (automatic && previous)) return;
    recordReceipt(receiptKey, 'sending');
    try {
      await sendClient.sendReadReceipt({
        to: readReceiptRequestedBy,
        fromEmail: identity.email,
        fromName: identity.name,
        identityId: rawId ?? identity.id,
        originalMessageId: email.messageId,
        originalSubject: email.subject,
        originalRecipient: identity.email,
        automatic,
        subject: t('read_receipt.mdn_subject', { subject: email.subject || '' }),
        humanText: t('read_receipt.mdn_body', { recipient: identity.email }),
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'SendUnconfirmedError') {
        recordReceipt(receiptKey, 'unconfirmed');
        try {
          await emailStore.getState().markEmailKeyword(sendClient, email.id, MDN_UNCONFIRMED_KEYWORD, source);
        } catch (markError) {
          console.error('Read receipt unconfirmed, and marking the message failed:', markError);
        }
        throw err;
      }
      recordReceipt(receiptKey, previous === 'unconfirmed' ? previous : undefined);
      // Surface the failure instead of silently resetting the banner so we can
      // see which step (upload / import / submission) failed.
      console.error('Read-receipt (MDN) send failed:', err);
      toast.error(t('read_receipt.send_failed'), {
        message: sendFailureMessage(err, tComposer, tNotes),
      });
      throw err;
    }
    // The receipt is out. Failing to flag that must not read as a failed
    // send, nor let the "always" mode send it again.
    try {
      await emailStore.getState().markEmailKeyword(sendClient, email.id, '$mdnsent', source, settledMarks(email));
    } catch (err) {
      console.error('Read receipt sent, but setting $MDNSent failed:', err);
      setMdnHandledLocally(true);
    } finally {
      recordReceipt(receiptKey);
    }
  }, [emailStore, client, email, receiptKey, readReceiptRequestedBy, receiptIdentity, pickReceiptIdentity, t, tComposer, tNotes, tNotifications, setMdnHandledLocally]);

  const ignoreReadReceipt = useCallback(async () => {
    setMdnHandledLocally(true);
    const source = messageSourceRef.current;
    if (source?.client && email) {
      // $MDNSent is the RFC 3503 flag every IMAP/JMAP client honours, so the
      // request is suppressed everywhere - not just locally.
      try { await emailStore.getState().markEmailKeyword(source.client, email.id, '$mdnsent', source, settledMarks(email)); } catch { /* best effort */ }
    }
  }, [emailStore, email, setMdnHandledLocally]);

  // "always" mode: auto-send the MDN once when the message is opened. A
  // failure is not retried while the message stays open: the attempt itself
  // changes Sent (the receipt is imported, then taken back out), every change
  // hands the viewer a new `email`, and clearing the guard on failure made
  // that one more attempt and error toast per refresh - without end once the
  // submission quota is full. Opening the message again retries.
  // Not from a Pro tab behind another one: nobody has seen that message yet.
  const tabInFront = useIsTabInFront();
  const autoMdnRef = useRef<string | null>(null);
  useEffect(() => {
    autoMdnRef.current = null;
  }, [receiptKey, receiptClient]);
  useEffect(() => {
    if (readReceiptResponse !== 'always' || noAutomaticActions || askForReadReceipt || !tabInFront) return;
    if (!shouldOfferReadReceipt || !email) return;
    if (autoMdnRef.current === receiptKey) return;
    autoMdnRef.current = receiptKey;
    sendReadReceiptNow(true).catch(() => { /* reported by sendReadReceiptNow */ });
    // email is already captured via email?.id and sendReadReceiptNow (which
    // depends on `email`); the autoMdnRef guard prevents a double send.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readReceiptResponse, receiptKey, askForReadReceipt, shouldOfferReadReceipt, email?.id, sendReadReceiptNow, tabInFront]);

  return {
    requestedBy: readReceiptRequestedBy,
    shouldOffer: shouldOfferReadReceipt,
    ask: askForReadReceipt,
    send: sendReadReceiptNow,
    ignore: ignoreReadReceipt,
  };
}
