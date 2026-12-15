"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { Email, Identity } from "@/lib/jmap/types";
import type { ComposerMetadata } from "@/lib/plugin-sandbox/composer-registry";
import { quickReplyEnvelope, quickReplyRecipients } from "@/lib/outgoing/quick-reply-envelope";
import { askReplyIdentity, hasReplyIdentityPlugins } from "@/lib/plugin-reply-identity";
import { deliveryAddresses } from "@/lib/reply-identity";
import { registerComposeFlush } from "@/lib/compose-flush-registry";
import { sendFailureMessage } from "@/lib/send-failure-message";
import { generateUUID } from "@/lib/uuid";
import { useComposingSurface } from "@/hooks/use-composing-surface";
import { useQuietState } from "@/hooks/use-quiet-state";
import { useExternalRecipientConfirmStore } from "@/stores/external-recipient-confirm-store";
import { useSettingsStore } from "@/stores/settings-store";
import { toast } from "@/stores/toast-store";

interface QuickReplyInput {
  email: Email | null | undefined;
  /** The active login's identities. */
  identities: Identity[];
  activeAccountId: string | null;
  /** Sends the reply; false when the user stepped back from a pre-send question. */
  onQuickReply?: (body: string, extra?: { composerId?: string; identityId?: string }) => Promise<boolean | void>;
  /** Keeps typed text as a draft on an automatic sign-out. */
  onSaveQuickReplyDraft?: (body: string, extra?: { identityId?: string }) => Promise<void>;
}

/**
 * The quick reply under an open message: its text and focus, who it goes to
 * and from (a plugin may pick the identity, onSelectReplyIdentity), the id
 * plugins know it by, sending it, and its draft when the user is signed out
 * while typing.
 */
export function useQuickReply({ email, identities, activeAccountId, onQuickReply, onSaveQuickReplyDraft }: QuickReplyInput) {
  const t = useTranslations('email_viewer');
  const tComposer = useTranslations('email_composer');
  const tNotes = useTranslations('offlineConflicts');
  const tWords = useTranslations('compose_words');
  const quickReplyEnabled = useSettingsStore((state) => state.quickReplyEnabled);
  const [quickReplyText, setQuickReplyText] = useState("");
  const quickReplyRef = useRef<HTMLTextAreaElement>(null);
  const [isQuickReplyFocused, setIsQuickReplyFocused] = useQuietState(false);
  const quickReplyBoxRef = useRef<HTMLDivElement>(null);
  // Focused, the box grows by its buttons: bring them up, they'd sit below the fold.
  useEffect(() => {
    if (isQuickReplyFocused) quickReplyBoxRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [isQuickReplyFocused]);
  // "Reply to Ben Carter…": who the quick reply goes to, by name.
  const quickReplyNames = email
    ? quickReplyRecipients(email, identities).map((r) => r.name || r.email).join(', ')
    : '';
  const quickReplyPlaceholder = quickReplyNames
    ? tWords('quick_reply_to', { names: quickReplyNames })
    : t('quick_reply_placeholder');
  // The quick reply's message and account, for the plugin pick below and
  // the plugin actions' id.
  const quickReplyKey = email ? JSON.stringify([email.id, activeAccountId, email.sourceClientAccountId, email.sourceAccountId]) : '';
  // The reader stays mounted from message to message: a quick reply on its
  // way belongs to the message it was written under. It shows as sending
  // there only, and when it is done it clears that message's box, not the
  // text typed under the next one meanwhile.
  const [sendingFor, setSendingFor] = useState<string | null>(null);
  const isSendingQuickReply = sendingFor !== null && sendingFor === quickReplyKey;
  const shownKeyRef = useRef(quickReplyKey);
  useLayoutEffect(() => { shownKeyRef.current = quickReplyKey; });
  // The identity a plugin picked for this quick reply (onSelectReplyIdentity),
  // asked once the user starts on it, once per message and account.
  const [quickReplyPluginIdentity, setQuickReplyPluginIdentity] = useState<{ key: string; id: string | null } | null>(null);
  const quickReplyPluginIdentityId = quickReplyPluginIdentity?.key === quickReplyKey ? quickReplyPluginIdentity.id : null;
  const quickReplyStarted = quickReplyEnabled && (isQuickReplyFocused || quickReplyText.length > 0);
  const quickReplyAskedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!quickReplyStarted || !email || quickReplyAskedRef.current === quickReplyKey) return;
    if (!hasReplyIdentityPlugins()) return;
    quickReplyAskedRef.current = quickReplyKey;
    const key = quickReplyKey;
    const deliveredTo = deliveryAddresses(email.headers);
    void askReplyIdentity({
      mode: 'quick-reply',
      source: { ...email, deliveredTo },
      identities,
      identityId: quickReplyEnvelope(email, identities).sendingIdentity?.id ?? null,
    }).then((id) => setQuickReplyPluginIdentity({ key, id })).catch(() => {});
  }, [quickReplyStarted, quickReplyKey, email, identities]);
  /** The recipients and identity the quick reply would be sent with. */
  const quickMetadata = (): ComposerMetadata => {
    if (!email) return { subject: '', to: [], attachments: [] };
    const envelope = quickReplyEnvelope(email, identities, quickReplyPluginIdentityId);
    return {
      subject: email.subject ?? '', to: envelope.recipients, attachments: [],
      identityId: envelope.sendingIdentity?.id,
      accountKey: JSON.stringify([activeAccountId, email.sourceClientAccountId, email.sourceAccountId]),
      pending: isSendingQuickReply,
    };
  };
  // The id plugins know the quick reply by: its actions' clicks and its send
  // checks (OutgoingEmail.composerId) carry the same one. A new one per
  // message and account, as the actions' key below.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new id per message and account
  const quickReplyComposerId = useMemo(() => generateUUID(), [quickReplyKey]);
  // The quick reply's Send button shows once it is focused or has text.
  useComposingSurface(quickReplyStarted);
  // The address the quick reply goes out from, shown under the box when
  // there is more than one to choose from.
  const quickReplyFrom = email && identities.length > 1
    ? quickReplyEnvelope(email, identities, quickReplyPluginIdentityId).sendingIdentity
    : undefined;
  // An automatic sign-out keeps typed quick-reply text as a draft; text on
  // its way out as a reply needs none. A reply still waiting on the
  // "Send outside your organisation?" question hasn't gone out: the question
  // is answered with Back and the text kept as a draft.
  const quickReplyDraftRef = useRef({ text: quickReplyText, sending: isSendingQuickReply, save: onSaveQuickReplyDraft, identityId: quickReplyPluginIdentityId });
  quickReplyDraftRef.current = { text: quickReplyText, sending: isSendingQuickReply, save: onSaveQuickReplyDraft, identityId: quickReplyPluginIdentityId };
  const hasQuickReplyDraft = quickReplyText.trim().length > 0 && !!onSaveQuickReplyDraft;
  useEffect(() => {
    if (!hasQuickReplyDraft) return;
    return registerComposeFlush(async () => {
      const { text, sending, save, identityId } = quickReplyDraftRef.current;
      if (!text.trim() || !save) return;
      if (sending) {
        const confirm = useExternalRecipientConfirmStore.getState();
        if (!confirm.pending) return;
        confirm.cancelAll();
      }
      await (identityId ? save(text, { identityId }) : save(text));
    });
  }, [hasQuickReplyDraft]);
  const handleSendQuickReply = async () => {
    if (!quickReplyText.trim() || !onQuickReply || isSendingQuickReply) return;
    const key = quickReplyKey;
    setSendingFor(key);
    try {
      const sent = await onQuickReply(quickReplyText, {
        composerId: quickReplyComposerId,
        ...(quickReplyPluginIdentityId ? { identityId: quickReplyPluginIdentityId } : {}),
      });
      // Back on a pre-send question keeps what the user typed.
      if (sent !== false && shownKeyRef.current === key) {
        setQuickReplyText("");
        setIsQuickReplyFocused(false);
      }
    } catch (error) {
      console.error("Failed to send quick reply:", error);
      // The text stays in the box, so say why it did not go out.
      toast.error(sendFailureMessage(error, tComposer, tNotes));
    } finally {
      setSendingFor((now) => (now === key ? null : now));
    }
  };

  return {
    text: quickReplyText,
    setText: setQuickReplyText,
    focused: isQuickReplyFocused,
    setFocused: setIsQuickReplyFocused,
    started: quickReplyStarted,
    sending: isSendingQuickReply,
    send: handleSendQuickReply,
    placeholder: quickReplyPlaceholder,
    key: quickReplyKey,
    composerId: quickReplyComposerId,
    from: quickReplyFrom,
    metadata: quickMetadata,
    inputRef: quickReplyRef,
    boxRef: quickReplyBoxRef,
  };
}
