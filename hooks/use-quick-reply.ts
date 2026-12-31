"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { Email, Identity } from "@/lib/jmap/types";
import type { ComposerMetadata } from "@/lib/plugin-sandbox/composer-registry";
import { quickReplyEnvelope, quickReplyRecipients, removeQuickReplyDraft } from "@/lib/outgoing/quick-reply-envelope";
import { DraftPreparationError, hasDraftHooks } from "@/lib/plugin-draft-save";
import { toast } from "@/stores/toast-store";
import { askReplyIdentity, hasReplyIdentityPlugins } from "@/lib/plugin-reply-identity";
import { loginClientOf } from "@/lib/login-client";
import { deliveryAddresses } from "@/lib/reply-identity";
import { isAppLockedNow } from "@/lib/app-lock/state";
import { registerComposeFlush } from "@/lib/compose-flush-registry";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import { sendFailureMessage, sendMayHaveGone } from "@/lib/send-failure-message";
import { generateUUID } from "@/lib/uuid";
import { useComposingSurface } from "@/hooks/use-composing-surface";
import { useQuietState } from "@/hooks/use-quiet-state";
import { useExternalRecipientConfirmStore } from "@/stores/external-recipient-confirm-store";
import { useAuthStore } from "@/stores/auth-store";
import { useSettingsStore } from "@/stores/settings-store";
import { sameAddress, shownSenderName } from "@/lib/sender-name";
import { messageIdentity, messageKeyOf, type MessageIdentity } from "@/lib/message-identity";
import { registerQuickReplyBox, takeQuickReply } from "@/lib/quick-reply-boxes";
import { keepUnsentQuickReply, saveUnsentQuickReply, type UnsentQuickReplyLabels, type UnsentReason } from "@/lib/outgoing/unsent-quick-reply";
import type { EmailBlobContext } from "@/stores/email/types";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import type { ReplyAnswer } from "@/lib/outgoing/composer-send-options";

/** The draft of a box's text: what it holds, its id, and the save under way. */
interface KeptDraft {
  key: string;
  text: string | null;
  id?: string;
  saving: Promise<string | null>;
}

/** The draft of the box under the message of `key`, one with nothing saved yet for another message. */
function keptOf(ref: { current: KeptDraft | null }, key: string): KeptDraft {
  if (ref.current?.key !== key) ref.current = { key, text: null, saving: Promise.resolve(null) };
  return ref.current;
}

/** Saves `text` in place of what the draft holds, once the save under way is over. Its id, null when it could not go anywhere. */
function saveKept(kept: KeptDraft, text: string, save: (draftId?: string) => Promise<string | null | void>): Promise<string | null> {
  const run = async () => {
    await kept.saving.catch(() => null);
    if (kept.id && kept.text === text) return kept.id;
    const id = await save(kept.id);
    if (!id) return null;
    kept.id = id;
    kept.text = text;
    return id;
  };
  kept.saving = run();
  return kept.saving;
}

export interface QuickReplyExtras {
  composerId?: string;
  identityId?: string;
  quickReplyKey?: string;
  /** Stops outstanding picture downloads when the reader moves on. */
  signal?: AbortSignal;
}

export interface QuickReplyDraftExtras {
  composerId?: string;
  identityId?: string;
  email?: Email;
  login?: string;
  draftId?: string;
}

interface QuickReplyInput {
  email: Email | null | undefined;
  /** A separate reply in the full editor arrived while the box was open. */
  hasReplyDraft?: boolean;
  /** Where the message is, when the view hands that in (a Pro tab, a link): see messageIdentity. */
  source?: EmailBlobContext | null;
  /** The active login's identities. */
  identities: Identity[];
  activeAccountId: string | null;
  /** Owner email of the shared/group mailbox holding `email`, when applicable (#2194). */
  sharedMailboxEmail?: string;
  /** Sends the reply. True once it went out, false when the user stepped back from a pre-send question, nothing when it goes on in the composer. */
  onQuickReply?: (body: string, extra?: QuickReplyExtras) => Promise<boolean | void>;
  /**
   * Saves text as a reply draft and resolves to the draft's id: the box's
   * text on an automatic sign-out or as its message is left, or a reply whose
   * send failed after the reader moved on (`email` and `login`: the message it answers, when it is
   * not the one shown). `draftId`: the draft it takes the place of.
   */
  onSaveQuickReplyDraft?: (body: string, extra?: QuickReplyDraftExtras) => Promise<string | void>;
  /**
   * This window is closing with text in the box: hands it to another window
   * that saves it as a reply draft. False when none can, and the browser asks.
   */
  onHandOverQuickReply?: (body: string, extra?: { identityId?: string; draftId?: string }) => boolean;
  /** Opens a saved reply draft in the composer. */
  onOpenQuickReplyDraft?: (draftId: string, login: string, answers: ReplyAnswer) => void;
}

// While a full draft exists, keep the box separate on navigation. It still
// needs the same protection on sign-out or window close as an open box.
interface InterruptedReply {
  text: string;
  kept: KeptDraft;
  stop: () => void;
}
const interrupted = new WeakMap<object, Map<string, InterruptedReply[]>>();

function holdInterruptedReply(client: object, login: string, kept: KeptDraft, text: string, save: () => Promise<string | null>) {
  const replies = interrupted.get(client) ?? new Map<string, InterruptedReply[]>();
  const { key } = kept;
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (kept.text !== text && !isAppLockedNow() && !getDesktopBridge()?.lifecycle) event.preventDefault();
  };
  const stop = () => {
    const remaining = replies.get(key)?.filter(item => item.stop !== stop);
    if (remaining?.length) replies.set(key, remaining);
    else replies.delete(key);
    window.removeEventListener('beforeunload', onBeforeUnload);
    stopFlush();
    stopWatching();
  };
  const stopFlush = registerComposeFlush(async () => {
    if (!await save()) throw new Error('The quick reply was not saved');
    stop();
  });
  const stopWatching = useAuthStore.subscribe(() => {
    if (loginClientOf(login) !== client || !useAuthStore.getState().isAuthenticated) stop();
  });
  replies.set(key, [...(replies.get(key) ?? []), { text, kept, stop }]);
  interrupted.set(client, replies);
  window.addEventListener('beforeunload', onBeforeUnload);
}

/**
 * The quick reply under an open message: its text and focus, who it goes to
 * and from (a plugin may pick the identity, onSelectReplyIdentity), the id
 * plugins know it by, sending it, and its draft when the user is signed out
 * while typing or leaves the message.
 */
export function useQuickReply({ email, source, identities, activeAccountId, sharedMailboxEmail, hasReplyDraft, onQuickReply, onSaveQuickReplyDraft, onHandOverQuickReply, onOpenQuickReplyDraft }: QuickReplyInput) {
  const emailStore = useEmailStoreApi();
  const t = useTranslations('email_viewer');
  const tComposer = useTranslations('email_composer');
  const tNotes = useTranslations('offlineConflicts');
  const tWords = useTranslations('compose_words');
  const tDock = useTranslations('compose_dock');
  const tNotifications = useTranslations('notifications');
  const quickReplyEnabled = useSettingsStore((state) => state.quickReplyEnabled);
  const [quickReplyText, setQuickReplyText] = useQuietState("");
  const quickReplyRef = useRef<HTMLTextAreaElement>(null);
  const [isQuickReplyFocused, setIsQuickReplyFocused] = useQuietState(false);
  const quickReplyBoxRef = useRef<HTMLDivElement>(null);
  // Focused, the box grows by its buttons: bring them up, they'd sit below the fold.
  useEffect(() => {
    if (isQuickReplyFocused) quickReplyBoxRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [isQuickReplyFocused]);
  const selfSentEmails = useMemo(
    () => (sharedMailboxEmail ? [sharedMailboxEmail] : undefined),
    [sharedMailboxEmail],
  );
  // "Reply to Ben Carter…": who the quick reply goes to, by name.
  const quickReplyTo = email ? quickReplyRecipients(email, identities, selfSentEmails).map((r) => ({ ...r, name: shownSenderName(r.name, r.email) || undefined })) : [];
  const quickReplyNames = quickReplyTo.map((r) => r.name || r.email).join(', ');
  // Not the sender of the message, or not only: a Reply-To can name anyone,
  // under any name, so the box shows the addresses.
  const quickReplySender = email?.from?.[0]?.email;
  const quickReplyGoesElsewhere = quickReplyTo.some((r) => !quickReplySender || !sameAddress(r.email, quickReplySender));
  const quickReplyPlaceholder = quickReplyNames
    ? tWords('quick_reply_to', { names: quickReplyNames })
    : t('quick_reply_placeholder');
  // What the open message is (login, account, id), read once when it opens
  // and kept while it stays open: for a row without stamps the browsed folder
  // decides the account, and a search started under the open message must
  // not turn it into another message. A new message (another id, other
  // stamps, another source handed in) reads it again. The box, its sending
  // state, the plugin pick below and the plugin actions' id follow it.
  const openedAs = email
    ? JSON.stringify([email.id, email.sourceClientAccountId ?? null, email.sourceAccountId ?? null, source?.clientAccountId ?? null, source?.accountId ?? null])
    : '';
  const openedRef = useRef<{ as: string; identity: MessageIdentity | null } | null>(null);
  if (!openedRef.current || openedRef.current.as !== openedAs) {
    openedRef.current = { as: openedAs, identity: email ? messageIdentity(emailStore.getState, email, source) : null };
  }
  const identity = openedRef.current.identity;
  const quickReplyKey = email ? messageKeyOf(identity, email) : '';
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
      identityId: quickReplyEnvelope(email, identities, undefined, selfSentEmails).sendingIdentity?.id ?? null,
    }).then((id) => setQuickReplyPluginIdentity({ key, id })).catch(() => {});
  }, [quickReplyStarted, quickReplyKey, email, identities, selfSentEmails]);
  /** The recipients and identity the quick reply would be sent with. */
  const quickMetadata = (): ComposerMetadata => {
    if (!email) return { subject: '', to: [], attachments: [] };
    const envelope = quickReplyEnvelope(email, identities, quickReplyPluginIdentityId, selfSentEmails);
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
    ? quickReplyEnvelope(email, identities, quickReplyPluginIdentityId, selfSentEmails).sendingIdentity
    : undefined;
  // An automatic sign-out keeps typed quick-reply text as a draft; text on
  // its way out as a reply needs none. A reply still waiting on the
  // "Send outside your organisation?" question hasn't gone out: the question
  // is answered with Back and the text kept as a draft.
  const quickReplyDraftRef = useRef({ text: quickReplyText, sending: isSendingQuickReply, save: onSaveQuickReplyDraft, identityId: quickReplyPluginIdentityId });
  quickReplyDraftRef.current = { text: quickReplyText, sending: isSendingQuickReply, save: onSaveQuickReplyDraft, identityId: quickReplyPluginIdentityId };
  // The draft the box's text is in already, once a sign-out saved it.
  const keptRef = useRef<KeptDraft | null>(null);
  // How a reply that did not go out is saved as a draft reply to the message
  // it answers: through that message's login, with the plugin's pick for it.
  // Taken when the reply is sent or held, never read later from a reader
  // that has moved on.
  // Each label is read when a notice shows it, not while the reader draws:
  // none of them is in the first screen's catalog, and the reader draws
  // before the rest of the catalog has arrived.
  const unsentLabels: UnsentQuickReplyLabels = {
    get pluginSaveFailed() { return tComposer('plugin_save_failed'); },
    get savedToDrafts() { return t('quick_reply_saved_to_drafts'); },
    get copyInDrafts() { return t('quick_reply_copy_in_drafts'); },
    get open() { return tDock('open_draft'); },
    get copy() { return t('copy'); },
    get copied() { return tNotifications('copied_to_clipboard'); },
    get copyFailed() { return tNotifications('copy_failed'); },
  };
  const shownRef = useRef({ email, identity, composerId: quickReplyComposerId, pluginIdentityId: quickReplyPluginIdentityId, save: onSaveQuickReplyDraft, openDraft: onOpenQuickReplyDraft, labels: unsentLabels });
  shownRef.current = { email, identity, composerId: quickReplyComposerId, pluginIdentityId: quickReplyPluginIdentityId, save: onSaveQuickReplyDraft, openDraft: onOpenQuickReplyDraft, labels: unsentLabels };
  const draftOf = (now: typeof shownRef.current) => {
    const { email: sentFor, save, openDraft, pluginIdentityId } = now;
    const login = now.identity?.login;
    const client = login ? loginClientOf(login) : undefined;
    return {
      client,
      save: async (text: string, replaces?: string) => {
        if (!save || !sentFor || !login) return null;
        const draftId = await save(text, { email: sentFor, login, ...(hasDraftHooks() ? { composerId: now.composerId } : {}), ...(pluginIdentityId ? { identityId: pluginIdentityId } : {}), ...(replaces ? { draftId: replaces } : {}) });
        return draftId || null;
      },
      ...(openDraft && login ? { openDraft: (draftId: string) => openDraft(draftId, login, {
        emailId: now.identity!.id, keyword: '$answered', login,
        ...(now.identity!.account !== client?.getAccountId?.() ? { accountId: now.identity!.account } : {}),
      }) } : {}),
    };
  };
  // The message on screen as last drawn, for the moment it is left: by then the
  // next one has been drawn already.
  const hereRef = useRef<{ key: string; login: string | undefined; sending: boolean; hasReplyDraft?: boolean; draft: ReturnType<typeof draftOf>; labels: UnsentQuickReplyLabels; left: { saved: string; failed: string } } | null>(null);
  useEffect(() => {
    hereRef.current = {
      key: quickReplyKey, login: identity?.login, sending: isSendingQuickReply, hasReplyDraft, draft: draftOf(shownRef.current), labels: unsentLabels,
      left: {
        get saved() { return tComposer('draft_saved'); },
        get failed() { return tComposer('save_failed'); },
      },
    };
  });
  // An automatic sign-out keeps typed quick-reply text as a draft (see
  // quickReplyDraftRef), through the login of the message it answers.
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
      const kept = keptOf(keptRef, shownKeyRef.current);
      if (kept.text === text) return;
      const here = hereRef.current?.key === kept.key ? hereRef.current : null;
      const id = await saveKept(kept, text, (draftId) => {
        if (here?.login) return here.draft.save(text, draftId);
        const extra = { ...(hasDraftHooks() ? { composerId: quickReplyComposerId } : {}), ...(identityId ? { identityId } : {}), ...(draftId ? { draftId } : {}) };
        return Object.keys(extra).length > 0 ? save(text, extra) : save(text);
      }).catch(error => {
        if (error instanceof DraftPreparationError) toast.error(tComposer('plugin_save_failed'));
        throw error;
      });
      if (here?.login && !id) throw new Error('The quick reply was not saved');
    });
  }, [hasQuickReplyDraft, quickReplyComposerId, tComposer]);
  // A window closing or loading again with text in the box. A save started now
  // is dropped with the page, so another window makes it, or the browser asks.
  // The desktop app waits for the save above by itself.
  const handOverRef = useRef(onHandOverQuickReply);
  handOverRef.current = onHandOverQuickReply;
  useEffect(() => {
    if (!hasQuickReplyDraft) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const { text, sending, identityId } = quickReplyDraftRef.current;
      const kept = keptOf(keptRef, shownKeyRef.current);
      if (!text.trim() || sending || kept.text === text) return;
      if (!useAuthStore.getState().isAuthenticated || isAppLockedNow() || getDesktopBridge()?.lifecycle) return;
      const extra = identityId || kept.id ? { ...(identityId ? { identityId } : {}), ...(kept.id ? { draftId: kept.id } : {}) } : undefined;
      if (!hasDraftHooks() && handOverRef.current?.(text, extra)) kept.text = text;
      else event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasQuickReplyDraft]);
  // Leaving a message (another message, the reader closing) saves what its box
  // then holds as a draft reply, so the text never ends up nowhere. Not a reply
  // on its way: that one is kept when its send fails (handleSendQuickReply).
  // `unsentRef`: a reply that did not go out, held in this box (keep), whose
  // notice says why.
  const goneRef = useRef(false);
  useEffect(() => {
    goneRef.current = false;
    return () => { goneRef.current = true; };
  }, []);
  const unsentRef = useRef<{ key: string; reason: UnsentReason | null; draft: ReturnType<typeof draftOf>; labels: UnsentQuickReplyLabels } | null>(null);
  useEffect(() => {
    const key = quickReplyKey;
    return () => {
      const unsent = unsentRef.current?.key === key ? unsentRef.current : null;
      const here = hereRef.current?.key === key ? hereRef.current : null;
      const kept = keptOf(keptRef, key);
      if (unsent) unsentRef.current = null;
      keptRef.current = null;
      // The text of the message being left: the reset to the next message's
      // empty box comes after this.
      const text = quickReplyDraftRef.current.text;
      const from = unsent ?? here;
      if (!from || !text.trim() || (!unsent && here?.sending) || isAppLockedNow() || kept.text === text) return;
      const { draft } = from;
      const save = () => saveKept(kept, text, (draftId) => draft.save(text, draftId));
      if (here?.hasReplyDraft && here.login && draft.client && useAuthStore.getState().isAuthenticated) {
        holdInterruptedReply(draft.client, here.login, kept, text, save);
        return;
      }
      const saving = saveUnsentQuickReply({
        key, client: draft.client, text, reason: unsent?.reason ?? null, labels: from.labels,
        ...(!unsent && here ? { left: here.left } : {}),
        save,
        // With the reader gone its page may be too, and nothing left to open the draft in.
        ...(draft.openDraft && (unsent || !goneRef.current) ? { openDraft: draft.openDraft } : {}),
      });
      // A sign-out right after waits for it.
      const stop = registerComposeFlush(async () => {
        if (await saving === 'copy') throw new Error('The quick reply was not saved');
      });
      void saving.finally(stop);
    };
  }, [quickReplyKey]);
  // A refused save belongs to the login, mailbox owner and message that
  // were on screen when the reply was written.
  const restoredKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (restoredKeyRef.current === quickReplyKey) return;
    restoredKeyRef.current = quickReplyKey;
    const client = hereRef.current?.draft.client;
    const held = client && interrupted.get(client)?.get(quickReplyKey)?.at(-1);
    if (held) {
      held.stop();
      keptRef.current = held.kept;
    }
    setQuickReplyText(held?.text ?? takeQuickReply(client, quickReplyKey));
    setIsQuickReplyFocused(false);
  }, [quickReplyKey, setQuickReplyText, setIsQuickReplyFocused]);

  // The box, for a send or an Undo that ends after the user moved on: it
  // finds the box of the message it answers here, if that is still open.
  useEffect(() => registerQuickReplyBox({
    key: () => shownKeyRef.current,
    client: () => hereRef.current?.draft.client,
    text: () => quickReplyDraftRef.current.text,
    keep: (text, reason) => {
      unsentRef.current = { key: shownKeyRef.current, reason, draft: draftOf(shownRef.current), labels: shownRef.current.labels };
      setQuickReplyText(text);
      setIsQuickReplyFocused(true);
      requestAnimationFrame(() => {
        const box = quickReplyRef.current;
        if (!box) return;
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      });
    },
  }), [setIsQuickReplyFocused, setQuickReplyText]);
  const pendingPictures = useRef<AbortController | null>(null);
  useEffect(() => () => { pendingPictures.current?.abort(); }, [quickReplyKey]);
  const handleSendQuickReply = async () => {
    if (!quickReplyText.trim() || !onQuickReply || isSendingQuickReply) return;
    const key = quickReplyKey;
    // Taken now: what the reply answers, from which login, and the plugin's
    // pick for it, for a draft of it saved later.
    const draft = draftOf(shownRef.current);
    const labels = shownRef.current.labels;
    const login = shownRef.current.identity?.login;
    const kept = keptOf(keptRef, key);
    const save = () => saveKept(kept, text, (draftId) => draft.save(text, draftId));
    const text = quickReplyText;
    // Sent again: no longer a reply that did not go out.
    if (unsentRef.current?.key === key) unsentRef.current = null;
    const controller = new AbortController();
    pendingPictures.current = controller;
    setSendingFor(key);
    try {
      const sent = await onQuickReply(quickReplyText, {
        signal: controller.signal,
        composerId: quickReplyComposerId,
        quickReplyKey: key,
        ...(quickReplyPluginIdentityId ? { identityId: quickReplyPluginIdentityId } : {}),
      });
      // Back on a pre-send question keeps what the user typed, also when the
      // message was left meanwhile.
      if (sent !== false) {
        // The reply is out: the draft a sign-out made of it goes.
        await kept.saving.catch(() => null);
        const sentClient = sent && kept.id && login ? loginClientOf(login) : undefined;
        if (sentClient && kept.id) void removeQuickReplyDraft(sentClient, kept.id);
        if (sent) Object.assign(kept, { id: undefined, text: null });
        if (shownKeyRef.current === key) {
          setQuickReplyText("");
          setIsQuickReplyFocused(false);
        }
      } else if (goneRef.current || shownKeyRef.current !== key) {
        await keepUnsentQuickReply({
          key, client: draft.client, text, labels, reason: null, save,
          ...(draft.openDraft ? { openDraft: draft.openDraft } : {}),
        });
      }
    } catch (error) {
      console.error("Failed to send quick reply:", error);
      // In its box when that is still open, else a draft reply: never only
      // in memory (keepUnsentQuickReply).
      await keepUnsentQuickReply({
        key, client: draft.client, text, labels,
        reason: { text: sendFailureMessage(error, tComposer, tNotes), mayHaveGone: sendMayHaveGone(error) },
        save,
        ...(draft.openDraft ? { openDraft: draft.openDraft } : {}),
      });
    } finally {
      if (pendingPictures.current === controller) pendingPictures.current = null;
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
    /** Whom the reply goes to, when that isn't the message's sender alone. */
    to: quickReplyGoesElsewhere ? quickReplyTo : [],
    metadata: quickMetadata,
    inputRef: quickReplyRef,
    boxRef: quickReplyBoxRef,
  };
}
