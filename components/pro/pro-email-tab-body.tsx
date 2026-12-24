"use client";

import { useCallback, useEffect, useState, useMemo, useRef } from "react";
import { useTranslations } from "next-intl";
import { EmailViewer } from "@/components/email/email-viewer";
import { MoveToDialog } from "@/components/email/move-to-dialog";
import { ErrorBoundary, EmailViewerErrorFallback } from "@/components/error";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { resolveEmailBlobContext, sourceRowMatcher } from "@/stores/email/routing";
import { announceMessageFlags, onMessageFlags, sameFlags } from "@/lib/pro-message-flags";
import { bulkDeleteIsPermanent, currentLeaveView, deleteDestroysIn, folderToLeave } from "@/stores/email/deletes";
import { shownMailboxName } from "@/lib/mailbox-label";
import { displayText } from "@/lib/bidi";
import { restoreBatchesFor } from "@/stores/email/restore-points";
import { type EmailActionSource, type EmailBlobContext, type EmailWriteSource } from "@/stores/email/types";
import { useIdentityStore } from "@/stores/identity-store";
import { useProMultiAccountIdentities } from "@/hooks/use-pro-multi-account-identities";
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts";
import { useIsFocusedProTab } from "@/hooks/use-pane-context";
import { findDraftIdentityIdForLogin } from "@/lib/draft-source";
import { deliveryAddresses, resolveSharedMailboxEmail } from "@/lib/reply-identity";
import { useSettingsStore } from "@/stores/settings-store";
import { toast } from "@/stores/toast-store";
import { useProTabStore, type ProComposeTabData, type ProEmailTabData, type ProReplyContext } from "@/stores/pro-tab-store";
import { useTabLogin } from "@/components/pro/pro-tab-login";
import { emailHooks } from "@/lib/plugin-hooks";
import { composeOptionsFor, runBeforeCompose, type ComposePrefill } from "@/lib/plugin-compose-gate";
import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { buildReplySubject, buildForwardSubject } from "@/lib/subject-prefix";
import { getQuoteBodies } from "@/lib/email-composer-utils";
import { buildForwardAsAttachmentPayload } from "@/lib/forward-as-attachment";
import { KEYWORD_PREFIX, KEYWORD_PREFIX_LEGACY, emailKeyFor } from "@/lib/thread-utils";
import { withStar } from "@/lib/flag-colors";
import { emailInMailbox } from "@/lib/move-targets";
import { archiveInboxTarget } from "@/lib/archive-inbox";
import { cn } from "@/lib/cn";
import { getDraftComposerBody } from '@/lib/email-body-selection';
import { messagePriorityFromHeaders } from '@/lib/message-priority';
import { labelSourceHeaders, reopenedLabelChoice } from '@/lib/outgoing/classification';
import { draftSignatureAtEnd } from '@/lib/compose/draft-signature';
import { useArchiveActionEnabled } from '@/lib/archive-gate';
import { confirmMailRemoval } from '@/lib/mail-removal-confirm';
import { isFullCatalogReady, waitForFullCatalog } from '@/i18n/catalog-ready';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { takeTabReply, useNotificationTabReply } from '@/lib/pwa-notify/tab-reply';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { saveQuickReplyDraft } from '@/lib/outgoing/quick-reply-envelope';
import { canDownload, canExport } from '@/lib/device-policy';
import { useEmailExport } from '@/hooks/use-message-file-actions';
import { phishingMarkedNow } from '@/hooks/use-phishing-report';
import { senderCheckFailed } from '@/lib/sender-doubt';
import { useOpenEmailInWindow } from '@/hooks/use-popouts-available';
import { isFilePreviewable } from '@/lib/file-preview';
import { useDesktopCommands } from '@/lib/desktop/commands';
import { isPopoutWindow } from '@/lib/popout/window-role';
import { offerMoveUndo } from '@/lib/popout/moved-undo';
import { useViewConversation } from './use-view-conversation';
import dynamic from 'next/dynamic';

// Only needed when the device policy turns downloads off.
const FilePreviewModal = dynamic(() => import('@/components/files/file-preview-modal').then((m) => m.FilePreviewModal), { ssr: false });
// Only a message window opens the shortcuts help from here.
const KeyboardShortcutsModal = dynamic(() => import('@/components/keyboard-shortcuts-modal').then((m) => m.KeyboardShortcutsModal), { ssr: false });

interface ProEmailTabBodyProps {
  tabId: string;
  data: ProEmailTabData;
}

interface ProEmailViewProps {
  emailId: string;
  /**
   * JMAP client to fetch/mutate through; defaults to the active account's.
   * Folder tabs of another connected account pass that account's client.
   */
  client?: IJMAPClient | null;
  /**
   * The connected account `client` belongs to. Given, the message is read
   * through `client` and a draft reopened from here is saved over and removed
   * through that login. Absent, nothing says which login the message came
   * through, and the composer goes by the draft's From.
   */
  clientAccountId?: string;
  /**
   * Owner JMAP accountId for messages in shared/group folders. When set, the
   * message is fetched via `getEmail(emailId, accountId)` directly -
   * `fetchEmailContent`'s fallback derives the owner from the *globally*
   * selected mailbox, which is unrelated to a folder tab's mailbox.
   */
  accountId?: string;
  /** Fires once the full message is loaded (tab retitling, sidebar highlight). */
  onLoaded?: (email: Email) => void;
  /**
   * Opens a reply, forward or draft somewhere else than a Pro tab: a pop-out
   * window (components/popout) has no tabs. Resolves true once it is on screen
   * there: a draft leaves this view only then.
   */
  onOpenCompose?: (data: Omit<ProComposeTabData, 'sessionId'>) => Promise<boolean>;
  /** Flags and folders as the server has them now, when the host tracks them (a pop-out). */
  liveState?: Pick<Email, 'keywords' | 'mailboxIds'> | null;
  /** This view changed the message's flags, for a host other windows should hear from. */
  onMailChanged?: () => void;
  /** See EmailViewer. */
  noAutomaticActions?: boolean;
  /**
   * Show the message inside its conversation, as the mail page's reading
   * pane does (a message window). "Show emails as individual messages" keeps one.
   */
  conversation?: boolean;
  /**
   * The message left this view: deleted, archived, moved, or reopened in the
   * composer. The host decides what that means (close the tab / clear the
   * folder tab's selection).
   */
  onClose: () => void;
  /** A folder host archives its own rows, outside the Mail tab's global list. */
  onArchiveEmail?: (email: Email) => Promise<void>;
  /** A folder host moves its own message, outside Mail's global list. */
  onMoveEmail?: (email: Email, mailboxId: string) => Promise<void>;
  /** Destinations reachable within that folder message's owning account. */
  moveMailboxes?: Mailbox[];
  /** Ordinary Trash is owned by a folder host, independently of the Mail list. */
  onTrashEmail?: (email: Email) => Promise<void>;
  className?: string;
}

/**
 * A message the tab read carries where it came from (sourceClientAccountId,
 * sourceAccountId), as rows of the unified inbox do, the active login's own
 * messages too: every action that routes by the message (Report phishing,
 * the remote-content lock of that account) reaches its own login and
 * account, whatever the Mail tab lists.
 */
export function stampProSource(email: Email, source: EmailBlobContext, loginId: string | undefined): Email {
  if (email.sourceClientAccountId && email.sourceAccountId) return email;
  const activeLogin = useAuthStore.getState().activeAccountId ?? undefined;
  const login = loginId ?? source.clientAccountId ?? activeLogin;
  const account = source.accountId ?? source.client?.getAccountId?.();
  if (!login || !account) return email;
  return { ...email, sourceClientAccountId: login, sourceAccountId: account };
}

/**
 * The login holding the message, for ProReplyContext.accountId: the composer
 * defaults its From to that account and copies the original's parts from it
 * (#1104, #1511). email.accountId can't say: it is for display, and a message
 * read through client.getEmail() has none.
 */
function replyLogin(email: Email, source: EmailWriteSource): string | undefined {
  return email.sourceClientAccountId ?? source.clientAccountId;
}

export function buildReplyContext(email: Email, source: EmailWriteSource): ProReplyContext {
  const emailStore = useEmailStore.getState();
  const knownMailboxes = [
    ...emailStore.mailboxes,
    ...Object.values(emailStore.accountMailboxes).flat(),
    ...Object.values(emailStore.accountSharedMailboxes).flat(),
  ];
  return {
    phishingMarked: phishingMarkedNow(email),
    senderCheckFailed: senderCheckFailed(email),
    from: email.from,
    replyToAddresses: email.replyTo,
    to: email.to,
    cc: email.cc,
    bcc: email.bcc,
    deliveredTo: deliveryAddresses(email.headers),
    sharedMailboxEmail: resolveSharedMailboxEmail(knownMailboxes, {
      ownerAccountId: source.accountId ?? email.sourceAccountId,
      email,
    }),
    subject: email.subject,
    ...getQuoteBodies(email),
    receivedAt: email.receivedAt,
    accountId: replyLogin(email, source),
    attachments: email.attachments,
    messageId: email.messageId,
    inReplyTo: email.inReplyTo,
    references: email.references,
    headers: labelSourceHeaders(email.headers),
  };
}

/** Where the parts live a forward or a reply with attachments takes over. */
function partsSource(target: Email, source: EmailWriteSource) {
  return {
    sourceAccountId: target.sourceAccountId ?? source.accountId,
    sourceClientAccountId: replyLogin(target, source),
  };
}

/**
 * Self-sufficient single-message view for Pro surfaces. Fetches the email on
 * mount via `email-store.fetchEmailContent`, so it doesn't depend on what the
 * Mail tab has selected; compose actions open Pro compose tabs directly.
 * Hosted by `ProEmailTabBody` (a dedicated email tab) and by the folder tab's
 * reading pane.
 */
export function ProEmailView({ emailId, client: clientOverride, clientAccountId, accountId, onLoaded, onOpenCompose, liveState, onMailChanged, noAutomaticActions, conversation, onClose, onArchiveEmail, onMoveEmail, moveMailboxes, onTrashEmail, className }: ProEmailViewProps) {
  const t = useTranslations();
  const tNotifications = useTranslations('notifications');
  const tRemove = useTranslations('remove_questions');
  const tActions = useTranslations('reader_actions');
  const { dialogProps: confirmDialogProps, confirm: confirmDialog } = useConfirmDialog();
  const archiveActionEnabled = useArchiveActionEnabled();

  const activeClient = useAuthStore((s) => s.client);
  const client = clientOverride ?? activeClient;
  // Only a login the host names: without one the message is read through
  // fetchEmailContent, which routes by the main list (the login browsed
  // there, a row with the same id) - not necessarily the active login.
  const localAccountId = clientOverride ? clientAccountId : undefined;
  const fetchEmailContent = useEmailStore((s) => s.fetchEmailContent);
  const deleteEmail = useEmailStore((s) => s.deleteEmail);
  const markAsRead = useEmailStore((s) => s.markAsRead);
  const toggleStar = useEmailStore((s) => s.toggleStar);
  const moveToMailbox = useEmailStore((s) => s.moveToMailbox);
  const patchEmailKeywords = useEmailStore((s) => s.patchEmailKeywords);
  const mailboxes = useEmailStore((s) => s.mailboxes);
  const identities = useIdentityStore((s) => s.identities);
  const multiAccountIdentities = useProMultiAccountIdentities();

  const openComposeTabNow = useProTabStore((s) => s.openComposeTab);

  const [email, setEmail] = useState<Email | null>(null);
  const [blobSource, setBlobSource] = useState<EmailBlobContext>({ client: null });
  // The login and account the message was read in, for its $answered /
  // $forwarded flag once a reply or forward from here is sent.
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const writeSource = useMemo<EmailWriteSource>(() => ({
    clientAccountId: blobSource.clientAccountId ?? (clientOverride ? localAccountId : activeAccountId ?? undefined),
    accountId: blobSource.accountId,
  }), [blobSource, clientOverride, localAccountId, activeAccountId]);
  // Delete, Archive, Move, Star, Mark read and tags go to that login and
  // account too, whatever the Mail tab lists: ids repeat across accounts, and
  // the folder open there says nothing about this message.
  const actionSource = useMemo<Omit<EmailActionSource, 'email'> | null>(() => (writeSource.clientAccountId
    ? { clientAccountId: writeSource.clientAccountId, accountId: writeSource.accountId }
    : null), [writeSource]);
  const accountMailboxes = useEmailStore((s) => s.accountMailboxes);
  const sourceClient = blobSource.client ?? client;
  // That account's folders, as its login lists them: where Delete, Archive
  // and Move take the message, and the folder it is in now.
  const sourceFolders = useMemo<Mailbox[]>(() => {
    if (!actionSource) return [];
    const own = sourceClient?.getAccountId?.();
    const account = actionSource.accountId ?? own;
    const cached = accountMailboxes?.[`${actionSource.clientAccountId}|${account}`];
    if (cached) return cached;
    const list = actionSource.clientAccountId === activeAccountId ? mailboxes : accountMailboxes?.[actionSource.clientAccountId];
    return (list ?? []).filter((mb) => (mb.accountId ? mb.accountId === account : !mb.isShared && account === own));
  }, [actionSource, sourceClient, accountMailboxes, mailboxes, activeAccountId]);
  // Undo puts the message back in that account.
  const restoreSource = useMemo(() => {
    if (!sourceClient) return undefined;
    const account = actionSource?.accountId;
    return { client: sourceClient, accountId: account && account !== sourceClient.getAccountId?.() ? account : undefined };
  }, [sourceClient, actionSource]);
  // A reader owns its load, including an in-flight one across account switches.
  // Only a different message or explicit tab context starts a new load.
  const loadRef = useRef<{
    emailId: string;
    clientOverride: typeof clientOverride;
    accountId: typeof accountId;
    blobSource: EmailBlobContext;
    promise: Promise<Email | null>;
    applied: boolean;
  } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const composerSessionIdRef = useRef(0);

  // Every compose tab opened from here asks onBeforeCompose first: a plugin
  // may stop it or prefill it. Opens straight away when nobody listens.
  const openComposeTab = useCallback((
    data: Omit<ProComposeTabData, 'sessionId'>,
    fields: Omit<NonNullable<Parameters<typeof composeOptionsFor>[1]>, 'ownEmails' | 'replyPrefix' | 'forwardPrefix'>,
    onOpened?: () => void,
  ) => {
    const open = (prefill: ComposePrefill | null) => {
      if (onOpenCompose) {
        void onOpenCompose({ ...data, prefill }).then((shown) => {
          if (shown) onOpened?.();
        });
        return;
      }
      composerSessionIdRef.current += 1;
      openComposeTabNow({ ...data, sessionId: composerSessionIdRef.current, prefill });
      onOpened?.();
    };
    if (emailHooks.onBeforeCompose.size === 0) {
      open(null);
      return;
    }
    void runBeforeCompose(composeOptionsFor(data.mode, {
      ...fields,
      ownEmails: identities.map((i) => i.email).filter((e): e is string => Boolean(e)),
      replyPrefix: t('email_composer.prefix.reply'),
      forwardPrefix: t('email_composer.prefix.forward'),
    })).then((prefill) => {
      if (prefill) open(Object.keys(prefill).length > 0 ? prefill : null);
    });
  }, [identities, onOpenCompose, openComposeTabNow, t]);

  // Held in a ref so a host passing an inline callback doesn't refetch the
  // message on every render.
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  useEffect(() => {
    let cancelled = false;
    if (!client) return;
    let load = loadRef.current;
    if (!load || load.emailId !== emailId || load.clientOverride !== clientOverride || load.accountId !== accountId) {
      const state = useEmailStore.getState();
      const ref = state.selectedEmail?.id === emailId
        ? state.selectedEmail
        : state.emails.find((e) => e.id === emailId);
      // Folder/search panes supply their own context. A primary folder must
      // not inherit an unrelated globally selected shared folder's owner.
      // The source names the host's login: what the reader routes by it (a
      // read receipt and its flag) goes to that login, not to the Mail tab's
      // row with the same id.
      const source: EmailBlobContext = accountId || clientOverride
        ? {
            client, accountId: accountId ?? client.getAccountId(),
            ...(clientOverride && clientAccountId ? { clientAccountId } : {}),
          }
        : resolveEmailBlobContext(ref ?? null, client);
      load = {
        emailId, clientOverride, accountId, blobSource: source, applied: false,
        promise: accountId || clientOverride
          ? client.getEmail(emailId, source.accountId)
          // Read only: the Mail tab's open message stays as it is.
          : fetchEmailContent(client, emailId, undefined, { select: false }),
      };
      loadRef.current = load;
    }
    const pending = load;
    if (pending.applied) return;
    setIsLoading(true);
    pending.promise
      .then((loaded) => {
        if (cancelled) return;
        pending.applied = true;
        setEmail(loaded ? stampProSource(loaded, pending.blobSource, clientOverride ? clientAccountId : undefined) : loaded);
        setBlobSource(pending.blobSource);
        if (loaded) onLoadedRef.current?.(loaded);
      })
      .catch((err) => {
        console.error('Failed to fetch email for Pro tab:', err);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, clientOverride, clientAccountId, emailId, accountId, fetchEmailContent]);

  useEffect(() => {
    if (!liveState) return;
    setEmail((prev) => (prev && prev.id === emailId
      ? { ...prev, keywords: liveState.keywords ?? prev.keywords, mailboxIds: liveState.mailboxIds ?? prev.mailboxIds }
      : prev));
  }, [liveState, emailId]);

  // Where the message is, for the copies of it elsewhere: Mail's list and other tabs.
  const messageLogin = actionSource?.clientAccountId;
  const messageAccount = actionSource?.accountId ?? sourceClient?.getAccountId?.();
  const [self] = useState(() => ({}));
  // Its row in Mail was starred, read or tagged, there or on another device: this copy too.
  // Only as the row changes: when this tab opens, the row can be older than what it read.
  useEffect(() => {
    if (!messageLogin || !messageAccount) return;
    // By id first: most lists don't have this message, and every open tab asks.
    const rowIn = (state: ReturnType<typeof useEmailStore.getState>) => (state.emails.some((row) => row.id === emailId)
      ? state.emails.find(sourceRowMatcher(state, emailId, messageLogin, messageAccount))
      : undefined);
    let known = rowIn(useEmailStore.getState())?.keywords;
    return useEmailStore.subscribe((state, prev) => {
      if (state.emails === prev.emails) return;
      const row = rowIn(state);
      if (!row) return;
      if (known && !sameFlags(known, row.keywords)) {
        setEmail((shown) => (shown?.id === emailId && !sameFlags(shown.keywords, row.keywords) ? { ...shown, keywords: { ...row.keywords } } : shown));
      }
      known = row.keywords ?? {};
    });
  }, [emailId, messageLogin, messageAccount]);
  // And the other way round: what changes here goes to the other tabs that show it.
  const toldRef = useRef<{ id: string; keywords: Email['keywords'] } | null>(null);
  useEffect(() => {
    if (!email || !messageLogin || !messageAccount) return;
    const told = toldRef.current;
    toldRef.current = { id: email.id, keywords: email.keywords };
    if (told?.id !== email.id || sameFlags(told.keywords, email.keywords)) return;
    announceMessageFlags({ login: messageLogin, accountId: messageAccount, emailId: email.id, keywords: { ...email.keywords } }, self);
  }, [email, messageLogin, messageAccount, self]);
  useEffect(() => onMessageFlags((flags, from) => {
    if (from === self || flags.emailId !== emailId || flags.login !== messageLogin || flags.accountId !== messageAccount) return;
    setEmail((shown) => {
      if (shown?.id !== emailId || sameFlags(shown.keywords, flags.keywords)) return shown;
      // Heard, not done here: not to be said again.
      toldRef.current = { id: emailId, keywords: flags.keywords };
      return { ...shown, keywords: { ...flags.keywords } };
    });
  }), [emailId, messageLogin, messageAccount, self]);

  const currentMailboxRole = useMemo(() => {
    if (!email) return undefined;
    return sourceFolders.find((m) => emailInMailbox(email, m))?.role;
  }, [email, sourceFolders]);

  const replyToMessage = useCallback((target: Email, draftText?: string) => {
    openComposeTab({
      mode: 'reply',
      replyTo: buildReplyContext(target, writeSource),
      sourceEmailId: target.id,
      sourceEmailSource: writeSource,
      initialDraftText: draftText,
      title: buildReplySubject(target.subject || t('email_composer.new_message'), t('email_composer.prefix.reply')),
    }, { source: target, body: draftText ?? '' });
  }, [openComposeTab, t, writeSource]);

  const handleReply = useCallback((draftText?: string) => {
    if (!email) return;
    replyToMessage(email, draftText);
  }, [email, replyToMessage]);

  // A notification's Reply, once this tab has the message (mail-app.tsx).
  const pendingTabReply = useNotificationTabReply((s) => s.pending);
  useEffect(() => {
    if (!email || pendingTabReply?.emailId !== email.id) return;
    const text = takeTabReply(email.id);
    if (text !== null) handleReply(text);
  }, [email, pendingTabReply, handleReply]);

  const replyAllToMessage = useCallback((target: Email) => {
    openComposeTab({
      mode: 'replyAll',
      replyTo: buildReplyContext(target, writeSource),
      sourceEmailId: target.id,
      sourceEmailSource: writeSource,
      title: buildReplySubject(target.subject || t('email_composer.new_message'), t('email_composer.prefix.reply')),
    }, { source: target });
  }, [openComposeTab, t, writeSource]);

  const handleReplyAll = useCallback(() => {
    if (!email) return;
    replyAllToMessage(email);
  }, [email, replyAllToMessage]);

  const handleReplyWithAttachments = useCallback((all: boolean) => {
    if (!email) return;
    openComposeTab({
      mode: all ? 'replyAll' : 'reply',
      replyTo: { ...buildReplyContext(email, writeSource), ...partsSource(email, writeSource), attachOriginals: true },
      sourceEmailId: email.id,
      sourceEmailSource: writeSource,
      title: buildReplySubject(email.subject || t('email_composer.new_message'), t('email_composer.prefix.reply')),
    }, { source: email });
  }, [email, openComposeTab, t, writeSource]);

  // A message window reads the message in its conversation (mail-p2-5).
  const disableThreading = useSettingsStore((s) => s.disableThreading);
  const showConversationInReader = useSettingsStore((s) => s.showConversationInReader);
  const conversationView = !!conversation && !disableThreading && showConversationInReader;
  const viewConversation = useViewConversation({ enabled: conversationView, email, source: blobSource, onChanged: onMailChanged });

  const forwardMessage = useCallback((target: Email) => {
    openComposeTab({
      mode: 'forward',
      replyTo: {
        ...buildReplyContext(target, writeSource),
        ...partsSource(target, writeSource),
      },
      sourceEmailId: target.id,
      sourceEmailSource: writeSource,
      title: buildForwardSubject(target.subject || t('email_composer.new_message'), t('email_composer.prefix.forward')),
    }, { source: target });
  }, [openComposeTab, t, writeSource]);

  const handleForward = useCallback(() => {
    if (!email) return;
    forwardMessage(email);
  }, [email, forwardMessage]);

  // Mirrors handleForward, but attaches the original as a message/rfc822
  // file instead of quoting it inline - see lib/forward-as-attachment.ts.
  // This is a separate, self-contained render path from the main Mail
  // tab's EmailViewer (page.tsx) - Pro tabs fetch their own `email` and
  // open compose tabs directly via useProTabStore, not through
  // page.tsx's pendingDraft/selectedEmail plumbing - so it needed its own
  // wiring rather than falling out of the page.tsx fix automatically.
  const handleForwardAsAttachment = useCallback(() => {
    if (!email) return;
    const {
      emailDownloadTemplate,
      filenameSpaceReplacement,
      filenameLowercase,
      filenameStripDiacritics,
      filenameCollapseSeparators,
    } = useSettingsStore.getState();
    const payload = buildForwardAsAttachmentPayload(email, t('email_composer.prefix.forward'), {
      template: emailDownloadTemplate,
      spaceReplacement: filenameSpaceReplacement,
      lowercase: filenameLowercase,
      stripDiacritics: filenameStripDiacritics,
      collapseSeparators: filenameCollapseSeparators,
    });
    if (!payload) return;

    openComposeTab({
      mode: 'forward',
      replyTo: {
        subject: email.subject,
        attachments: [payload.attachment],
        headers: labelSourceHeaders(email.headers),
        originalFrom: email.from,
        accountId: replyLogin(email, writeSource),
      },
      sourceEmailId: email.id,
      sourceEmailSource: writeSource,
      // payload.subject is intentionally blank for a subject-less email (to
      // match normal Forward's *composer* subject behavior - see
      // buildForwardAsAttachmentPayload). The Pro tab *title* is a separate
      // UI label that still needs a sensible fallback, same as handleForward
      // above uses - reusing payload.subject here would give the tab an
      // empty title instead of e.g. "Fwd: New message".
      title: buildForwardSubject(email.subject || t('email_composer.new_message'), t('email_composer.prefix.forward')),
    }, { subject: payload.subject });
  }, [email, openComposeTab, t, writeSource]);

  const handleDelete = useCallback(async () => {
    if (!client || !email) return;
    if (onTrashEmail) {
      await onTrashEmail(email);
      return;
    }
    if (!actionSource) return;
    // The folder the message is in: the one browsed when it is there, else
    // its own (a message window has no list, mail-p3-1). Only a folder of
    // the message's own account.
    const { selectedMailbox } = useEmailStore.getState();
    const current = sourceFolders.find((m) => m.id === selectedMailbox && emailInMailbox(email, m))
      ?? sourceFolders.find((m) => emailInMailbox(email, m));
    // In Trash (and wherever deleting destroys mail) this is a delete for
    // good: ask the main window's question first, and tell the store so, or
    // it "moves" the message to the Trash it is already in.
    // A copy in another folder too is taken out of the folder on screen, not destroyed.
    const destroying = bulkDeleteIsPermanent(current);
    const permanent = destroying && deleteDestroysIn(email, sourceFolders);
    // The folder it leaves instead, as the store decides it (folderToLeave).
    const leaving = permanent ? undefined : folderToLeave(email, sourceFolders, currentLeaveView(useEmailStore.getState()), () => false);
    if ((permanent || leaving) && !isFullCatalogReady()) await waitForFullCatalog();
    const leftFolder = leaving ? shownMailboxName(leaving, t) : undefined;
    if (permanent) {
      const confirmed = await confirmDialog({
        title: tRemove('delete_forever_title'),
        message: tRemove('delete_forever_message'),
        confirmText: tActions('delete_forever'),
        variant: 'destructive',
      });
      if (!confirmed) return;
    } else if (!(await confirmMailRemoval('delete', 1, confirmDialog, tRemove, leftFolder ? tRemove('leave_line', { count: 1, folder: leftFolder }) : undefined, leftFolder))) {
      return;
    }
    // Where it was, for Undo; a delete for good has none.
    const restore = permanent ? null : restoreBatchesFor([email], client, restoreSource);
    try {
      // false: not deleted (a plugin stopped it), so the tab stays open.
      if (await deleteEmail(client, email.id, destroying, emailKeyFor(email), { ...actionSource, email })) {
        await offerMoveUndo('delete', client, restore, t, isPopoutWindow(), leftFolder ? { leftFolder } : undefined);
        onClose();
      }
    } catch (err) {
      console.error('Delete failed:', err);
      toast.error(tNotifications('error_deleting'));
    }
  }, [client, email, actionSource, sourceFolders, restoreSource, deleteEmail, onClose, onTrashEmail, t, tNotifications, tActions, confirmDialog, tRemove]);

  const handleArchive = useCallback(async () => {
    if (!client || !email) return;
    if (onArchiveEmail) {
      await onArchiveEmail(email);
      return;
    }
    if (!actionSource) return;
    // In Archive the same action brings it back to the Inbox (mail-p3-4).
    // Both in the message's own account.
    const { selectedMailbox } = useEmailStore.getState();
    const current = sourceFolders.find((m) => m.id === selectedMailbox && emailInMailbox(email, m))
      ?? sourceFolders.find((m) => emailInMailbox(email, m));
    const archiveInbox = archiveInboxTarget(sourceFolders, current?.id);
    if (archiveInbox) {
      const restore = restoreBatchesFor([email], client, restoreSource);
      try {
        if (!(await moveToMailbox(client, email.id, archiveInbox.id, emailKeyFor(email), { ...actionSource, email }))) return;
        await offerMoveUndo('move', client, restore, t, isPopoutWindow());
        onClose();
      } catch (err) {
        console.error('Move to Inbox failed:', err);
      }
      return;
    }
    const archiveMb = sourceFolders.find((m) => m.role === 'archive');
    if (!archiveMb) return;
    if (!(await confirmMailRemoval('archive', 1, confirmDialog, tRemove))) return;
    const restore = restoreBatchesFor([email], client, restoreSource);
    try {
      if (!(await moveToMailbox(client, email.id, archiveMb.id, emailKeyFor(email), { ...actionSource, email }))) return;
      await offerMoveUndo('archive', client, restore, t, isPopoutWindow());
      onClose();
    } catch (err) {
      console.error('Archive failed:', err);
    }
  }, [client, email, actionSource, sourceFolders, restoreSource, moveToMailbox, onClose, onArchiveEmail, t, confirmDialog, tRemove]);

  const handleToggleStar = useCallback(async () => {
    if (!client || !email || !actionSource) return;
    try {
      if (!(await toggleStar(client, email.id, emailKeyFor(email), { ...actionSource, email }))) return;
      onMailChanged?.();
      // Reflect locally - the viewer re-reads from email-store's selectedEmail
      // shape only for the mail tab; here we update our local copy too, as
      // long as it is still this message (a folder tab's reader may have
      // moved on to another one meanwhile).
      setEmail((prev) => prev && prev.id === email.id ? {
        ...prev,
        keywords: withStar(prev.keywords, !prev.keywords?.$flagged),
      } : prev);
    } catch (err) {
      console.error('Toggle star failed:', err);
      toast.error(tNotifications('error_updating'));
    }
  }, [client, email, actionSource, toggleStar, tNotifications, onMailChanged]);

  // The message as shown, for Mark read without a new callback on every
  // change: the reader's delayed mark restarts when its callback changes.
  const shownEmailRef = useRef(email);
  shownEmailRef.current = email;
  const handleMarkAsRead = useCallback(async (emailIdToMark: string, read: boolean, opts?: { automatic?: boolean }) => {
    if (!client || !actionSource) return;
    // A folder host marks the row it shows read itself, on the same delay:
    // its automatic mark from here only keeps a Mail tab row of this message
    // in step.
    const listedOnly = !!opts?.automatic && !!onMoveEmail;
    try {
      const shown = shownEmailRef.current?.id === emailIdToMark ? shownEmailRef.current : undefined;
      if (!(await markAsRead(client, emailIdToMark, read, undefined, { ...actionSource, email: shown, listedOnly }))) return;
      onMailChanged?.();
      setEmail((prev) => prev && prev.id === emailIdToMark ? {
        ...prev,
        keywords: { ...prev.keywords, $seen: read },
      } : prev);
    } catch (err) {
      console.error('Mark as read failed:', err);
      // A refused mark-as-read on opening needs no notice (see EmailViewer).
      if (!opts?.automatic) toast.error(tNotifications('error_updating'));
    }
  }, [client, actionSource, onMoveEmail, markAsRead, tNotifications, onMailChanged]);

  const handleSetTag = useCallback((emailIdToTag: string, tagId: string | null) => {
    if (!client || !email || email.id !== emailIdToTag || !actionSource) return;
    // Toggle one tag, or clear them all, as the mail page does, down to
    // reaching tags this client cannot name. Only the tag keywords change.
    const keywords = email.keywords ?? {};
    const changes: Record<string, boolean> = {};
    if (tagId === null) {
      for (const key of Object.keys(keywords)) {
        if (keywords[key] && (key.startsWith(KEYWORD_PREFIX) || key.startsWith(KEYWORD_PREFIX_LEGACY))) {
          changes[key] = false;
        }
      }
    } else {
      const activeKeys = [KEYWORD_PREFIX + tagId, KEYWORD_PREFIX_LEGACY + tagId]
        .filter(key => keywords[key]);
      if (activeKeys.length > 0) {
        for (const key of activeKeys) {
          changes[key] = false;
        }
      } else {
        changes[KEYWORD_PREFIX + tagId] = true;
      }
    }
    const tagged = { ...email, keywords: { ...keywords, ...changes } };
    void patchEmailKeywords(client, email.id, changes, emailKeyFor(email), { ...actionSource, email })
      .then((done) => {
        if (!done) return;
        onMailChanged?.();
        setEmail((prev) => (prev && prev.id === tagged.id ? { ...prev, keywords: tagged.keywords } : prev));
      })
      .catch((err) => {
        console.error('Tagging failed:', err);
        toast.error(tNotifications('tag_failed'));
      });
  }, [client, email, actionSource, patchEmailKeywords, onMailChanged, tNotifications]);

  // In a pop-out this message is all there is, so the menu bar's Message menu means it.
  const inOwnWindow = typeof window !== 'undefined' && isPopoutWindow();
  const seen = !!email?.keywords?.$seen;
  // Message > Move to… in a pop-out: the same folder list the command palette opens.
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);
  // File > Save as…: this message as an .eml, as its ⋮ menu's Save as does.
  const exportEmail = useEmailExport();
  const canSave = !!email?.blobId && canExport(email);
  useDesktopCommands({
    'file.saveAs': () => {
      if (email && canSave) void exportEmail(email, { onArchive: () => void handleArchive(), onDelete: () => void handleDelete(), archiveEnabled: archiveActionEnabled }, blobSource.client ? blobSource : undefined);
    },
    'message.reply': () => handleReply(),
    'message.replyAll': handleReplyAll,
    'message.forward': handleForward,
    'message.markRead': () => { if (email) void handleMarkAsRead(email.id, true); },
    'message.markUnread': () => { if (email) void handleMarkAsRead(email.id, false); },
    'message.star': () => void handleToggleStar(),
    'message.archive': archiveActionEnabled ? () => void handleArchive() : undefined,
    'message.delete': () => void handleDelete(),
    'message.move': () => { if (email) setMoveDialogOpen(true); },
  }, {
    'file.saveAs': canSave,
    'message.reply': !!email,
    'message.replyAll': !!email,
    'message.forward': !!email,
    'message.markRead': !!email && !seen,
    'message.markUnread': !!email && seen,
    'message.star': !!email,
    'message.archive': !!email && archiveActionEnabled,
    'message.delete': !!email,
    'message.move': !!email,
  });

  const handleMoveToMailbox = useCallback(async (mailboxId: string) => {
    if (!client || !email) return;
    if (onMoveEmail) {
      await onMoveEmail(email, mailboxId);
      return;
    }
    if (!actionSource) return;
    const restore = restoreBatchesFor([email], client, restoreSource);
    try {
      if (await moveToMailbox(client, email.id, mailboxId, emailKeyFor(email), { ...actionSource, email })) {
        await offerMoveUndo('move', client, restore, t, isPopoutWindow());
        onClose();
      }
    } catch (err) {
      console.error('Move failed:', err);
    }
  }, [client, email, actionSource, restoreSource, moveToMailbox, onClose, onMoveEmail, t]);

  // This view's message answers the same keys as a message in the mail tab,
  // while its tab is the one in front. c comes from the mail page, as on any tab.
  const isFocusedTab = useIsFocusedProTab();
  const [showShortcuts, setShowShortcuts] = useState(false);
  const singleKeyShortcuts = useSettingsStore((s) => s.singleKeyShortcuts);
  const shortcutEmails = useMemo(() => (email ? [email] : []), [email]);
  const shortcutHandlers = useMemo(() => ({
    onReply: () => handleReply(),
    onReplyAll: handleReplyAll,
    onForward: handleForward,
    onToggleStar: () => void handleToggleStar(),
    onArchive: archiveActionEnabled ? () => void handleArchive() : undefined,
    onDelete: () => void handleDelete(),
    onMarkAsUnread: email ? () => void handleMarkAsRead(email.id, false) : undefined,
    onMarkAsRead: email ? () => void handleMarkAsRead(email.id, true) : undefined,
    // A message window has no mail page behind it to answer ?.
    onShowHelp: inOwnWindow ? () => setShowShortcuts(true) : undefined,
  }), [email, handleReply, handleReplyAll, handleForward, handleToggleStar, archiveActionEnabled, handleArchive, handleDelete, handleMarkAsRead, inOwnWindow]);
  // A Pro tab answers while it is the one in front; a message window is
  // always in front of itself (it has no tabs).
  useKeyboardShortcuts({
    enabled: (isFocusedTab || inOwnWindow) && !!email && !showShortcuts,
    singleKeyShortcuts,
    emails: shortcutEmails,
    selectedEmailId: email?.id,
    handlers: shortcutHandlers,
  });

  // An attachment shown in the preview because the message's account turned
  // downloads off (Organisation > Devices); the tab downloads otherwise.
  const [preview, setPreview] = useState<{ blobId: string; name: string; type?: string; context: EmailBlobContext; policyAccount: string | null } | null>(null);
  const handleDownloadAttachment = useCallback(async (blobId: string, name: string, type?: string, forceDownload?: boolean, source?: EmailBlobContext) => {
    const context = source ?? blobSource;
    if (!context.client) return;
    const policyAccount = context.clientAccountId ?? localAccountId ?? email?.sourceClientAccountId ?? null;
    if (!forceDownload && !canDownload(policyAccount ?? { client: context.client }) && isFilePreviewable(name, type)) {
      setPreview({ blobId, name, type, context, policyAccount });
      return;
    }
    try {
      // Refused (and said so) by the device policy when downloads are off.
      await context.client.downloadBlob(blobId, name, type, context.accountId);
    } catch (err) {
      console.error('Download failed:', err);
    }
  }, [blobSource, localAccountId, email?.sourceClientAccountId]);
  const getPreviewContent = useCallback(async () => {
    if (!preview?.context.client) throw new Error('No attachment selected');
    const blob = await preview.context.client.fetchBlob(preview.blobId, preview.name, preview.type, preview.context.accountId);
    return { blob, contentType: preview.type || blob.type };
  }, [preview]);

  const openInWindow = useOpenEmailInWindow();

  const handleQuickReply = useCallback(async (body: string) => {
    handleReply(body);
  }, [handleReply]);

  // Before an automatic sign-out: the typed quick reply is kept as a draft.
  const handleSaveQuickReplyDraft = useCallback(async (body: string, extra?: { identityId?: string; email?: Email; login?: string }): Promise<string | void> => {
    // A reply that did not go out names the message it answers (`email`).
    const answered = extra?.email ?? email;
    if (!client || !answered || !body.trim()) return;
    return saveQuickReplyDraft({
      client, email: answered, identities, body, replyPrefix: t('email_composer.prefix.reply'),
      pluginIdentityId: extra?.identityId,
    });
  }, [client, email, identities, t]);

  const handleEditDraft = useCallback(() => {
    if (!email) return;

    const { body, bodyText, plainTextMode } = getDraftComposerBody(email);

    // Preserve the identity the draft was composed with — match name + address
    // against the same list the composer renders, this login's identities
    // first (see findDraftIdentityIdForLogin).
    const composerIdentities = multiAccountIdentities.enabled
      ? multiAccountIdentities.allIdentities
      : identities;
    const matchedIdentityId = findDraftIdentityIdForLogin(composerIdentities, email.from?.[0], localAccountId);

    const draftSubject = email.subject && email.subject !== t('email_composer.no_subject') ? email.subject : '';
    const addresses = (list: Email['to']) => (list ?? []).map((a) => a.email).filter(Boolean);
    openComposeTab({
      mode: 'compose',
      title: email.subject || t('email_composer.new_message'),
      initialData: {
        to: email.to?.map((a) => a.email).filter(Boolean).join(', ') || '',
        cc: email.cc?.map((a) => a.email).filter(Boolean).join(', ') || '',
        bcc: email.bcc?.map((a) => a.email).filter(Boolean).join(', ') || '',
        // Drafts saved before #1189 stored an empty subject as the composer's
        // "(No Subject)" placeholder; reopen those with an empty field.
        subject: email.subject && email.subject !== t('email_composer.no_subject') ? email.subject : '',
        body,
        // Re-open in the format the draft was written in, as the classic
        // view does: without it the composer's setting decided.
        plainTextMode,
        signatureAtEnd: draftSignatureAtEnd(email.headers),
        showCc: (email.cc?.length || 0) > 0,
        showBcc: (email.bcc?.length || 0) > 0,
        selectedIdentityId: matchedIdentityId,
        subAddressTag: '',
        mode: 'compose',
        draftId: email.id,
        // A draft in a shared or group folder is removed there when the
        // composer replaces, sends or discards it, through the login this
        // view names (see ComposerDraftData).
        draftAccountId: accountId,
        draftLocalAccountId: localAccountId,
        composerLogin: localAccountId,
        // The draft's already-uploaded parts - the classic path carries them
        // since #849; without this the Pro draft tab still opened the
        // composer without its files and the next save stripped them.
        attachments: email.attachments,
        priority: messagePriorityFromHeaders(email.headers),
        classification: reopenedLabelChoice(email.headers, localAccountId),
      },
    }, { to: addresses(email.to), cc: addresses(email.cc), subject: draftSubject, body: bodyText }, onClose);
  }, [email, accountId, localAccountId, identities, multiAccountIdentities, openComposeTab, onClose, t]);

  return (
    <div className={cn("flex h-full flex-col bg-background", className)}>
      <ErrorBoundary fallback={EmailViewerErrorFallback}>
        <EmailViewer
          noAutomaticActions={noAutomaticActions}
          email={email}
          mvConversation={conversationView ? viewConversation.emails : undefined}
          conversationPane={conversationView}
          mvConversationPending={conversationView && viewConversation.pending}
          onLoadConversationEmail={conversationView ? (e) => void viewConversation.loadBody(e) : undefined}
          onMarkConversationEmailRead={conversationView ? (e) => void viewConversation.markRead(e) : undefined}
          onReplyConversationEmail={conversationView ? async (e) => {
            // The reply quotes the message, so it needs the body.
            const full = e.bodyValues ? e : await viewConversation.loadBody(e);
            replyToMessage(full ?? e);
          } : undefined}
          onReplyAllConversationEmail={conversationView ? async (e) => {
            const full = e.bodyValues ? e : await viewConversation.loadBody(e);
            replyAllToMessage(full ?? e);
          } : undefined}
          onForwardConversationEmail={conversationView ? async (e) => {
            const full = e.bodyValues ? e : await viewConversation.loadBody(e);
            forwardMessage(full ?? e);
          } : undefined}
          blobSource={blobSource}
          isLoading={isLoading}
          onReply={handleReply}
          onReplyAll={handleReplyAll}
          onForward={handleForward}
          onReplyWithAttachments={handleReplyWithAttachments}
          onForwardAsAttachment={handleForwardAsAttachment}
          onDelete={handleDelete}
          onArchive={archiveActionEnabled ? handleArchive : undefined}
          onToggleStar={handleToggleStar}
          onMarkAsRead={handleMarkAsRead}
          onSetTag={handleSetTag}
          onDownloadAttachment={handleDownloadAttachment}
          onOpenInWindow={openInWindow && email ? () => openInWindow(email) : undefined}
          onQuickReply={handleQuickReply}
          onSaveQuickReplyDraft={handleSaveQuickReplyDraft}
          onEditDraft={handleEditDraft}
          onMoveToMailbox={handleMoveToMailbox}
          currentUserEmail={client?.getUsername()}
          currentUserName={client?.getUsername()?.split('@')[0]}
          currentMailboxRole={currentMailboxRole}
          mailboxes={moveMailboxes ?? sourceFolders}
          className="flex-1"
          withListSelection={false}
        />
      </ErrorBoundary>
      <ConfirmDialog {...confirmDialogProps} />
      {inOwnWindow && showShortcuts && <KeyboardShortcutsModal isOpen={showShortcuts} onClose={() => setShowShortcuts(false)} />}
      {inOwnWindow && (
        <MoveToDialog
          emails={moveDialogOpen && email ? [email] : []}
          mailboxes={moveMailboxes ?? sourceFolders}
          selectedMailbox=""
          onClose={() => setMoveDialogOpen(false)}
          onMove={(mailboxId) => void handleMoveToMailbox(mailboxId)}
        />
      )}
      {preview && (
        <FilePreviewModal
          name={preview.name}
          onClose={() => setPreview(null)}
          onDownload={() => void handleDownloadAttachment(preview.blobId, preview.name, preview.type, true, preview.context)}
          getFileContent={getPreviewContent}
          policyAccount={preview.policyAccount}
        />
      )}
    </div>
  );
}

/**
 * Renders a single email in its own Pro tab: a fullscreen mail view - just
 * the message, no folder sidebar and no list pane.
 */
export function ProEmailTabBody({ tabId, data }: ProEmailTabBodyProps) {
  const closeTab = useProTabStore((s) => s.closeTab);
  const updateTabTitle = useProTabStore((s) => s.updateTabTitle);
  const mailboxes = useEmailStore((s) => s.mailboxes);
  const getClientForAccount = useAuthStore((s) => s.getClientForAccount);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const tNotifications = useTranslations('notifications');
  const tRouting = useTranslations('account_routing');

  const handleLoaded = useCallback((email: Email) => {
    if (email.subject) updateTabTitle(tabId, displayText(email.subject));
  }, [tabId, updateTabTitle]);

  const handleClose = useCallback(() => closeTab(tabId), [closeTab, tabId]);

  // A tab that came without a login and account: the owner of the shared or
  // group folder it was opened from, by that folder (not the folder the Mail
  // tab has selected, which is unrelated to this tab).
  const ownerAccountId = useMemo(() => {
    if (!data.mailboxId) return undefined;
    const mb = mailboxes.find((m) => m.id === data.mailboxId);
    return mb?.isShared ? mb.accountId : undefined;
  }, [mailboxes, data.mailboxId]);

  // A message tab names its login: the one it was opened with (a list row,
  // a search hit, a link, #847). Its message is read and written through
  // that login only, in the account the tab names (the login's own when
  // none), and never looked up by its id in the Mail tab's list. It never
  // follows the active login. A tab that names none (kept from before tabs
  // did) is the only login's, or nobody's (useTabLogin).
  useAuthStore((s) => s.connectedAccountsRevision);
  const activeClient = useAuthStore((s) => s.client);
  const login = useTabLogin(tabId, data.clientAccountId);
  const loginClient = login
    ? getClientForAccount(login) ?? (login === activeAccountId ? activeClient : null)
    : null;
  // No login, or that login without a client, shows nothing: through any
  // other login the same id is another message.
  if (!login || !loginClient) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-background p-6">
        <p className="text-sm text-muted-foreground text-center" data-tab-without-login={login ? undefined : ''}>
          {login ? tNotifications('not_connected') : tRouting('tab_names_no_account')}
        </p>
      </div>
    );
  }

  return (
    <ProEmailView
      emailId={data.emailId}
      client={loginClient}
      clientAccountId={login}
      accountId={data.accountId || (data.clientAccountId ? undefined : ownerAccountId)}
      onLoaded={handleLoaded}
      onClose={handleClose}
      className="w-full"
    />
  );
}
