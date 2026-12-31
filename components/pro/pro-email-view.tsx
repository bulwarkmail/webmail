"use client";

import { useCallback, useEffect, useLayoutEffect, useState, useMemo, useRef } from "react";
import { useTranslations } from "next-intl";
import { EmailViewer } from "@/components/email/email-viewer";
import { ReaderOpenFailure } from "@/components/email/reader-open-failure";
import { SlowLoadLine } from "@/components/email/slow-load-line";
import { HELD_CONVERSATION_WAIT_MS } from "@/lib/slow-load";
import { MoveToDialog } from "@/components/email/move-to-dialog";
import { ErrorBoundary, EmailViewerErrorFallback } from "@/components/error";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { originSource, resolveEmailBlobContext, sharedMailboxEmailOf, sourceRowMatcher } from "@/stores/email/routing";
import { announceMessageFlags, onMessageFlags, sameFlags } from "@/lib/pro-message-flags";
import { bulkDeleteIsPermanent, currentLeaveView, deleteDestroysIn, folderToLeave, MessageMovedError } from "@/stores/email/deletes";
import { shownMailboxName } from "@/lib/mailbox-label";
import { restoreBatchesFor } from "@/stores/email/restore-points";
import { type EmailActionSource, type EmailBlobContext, type EmailWriteSource } from "@/stores/email/types";
import { useIdentityStore } from "@/stores/identity-store";
import { cachedIdentitiesForAccount, useProMultiAccountIdentities } from "@/hooks/use-pro-multi-account-identities";
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts";
import { useOpenAttachment } from "@/components/mail/use-open-attachment";
import type { DocumentPlaceEntry } from "@/hooks/use-document-places";
import { useIsFocusedProTab } from "@/hooks/use-pane-context";
import { findDraftIdentityIdForLogin } from "@/lib/draft-source";
import { deliveryAddresses } from "@/lib/reply-identity";
import { useSettingsStore } from "@/stores/settings-store";
import { toast } from "@/stores/toast-store";
import { useProTabStore, type ProComposeTabData, type ProReplyContext } from "@/stores/pro-tab-store";
import { emailHooks } from "@/lib/plugin-hooks";
import { composeOptionsFor, runBeforeCompose, type ComposePrefill } from "@/lib/plugin-compose-gate";
import { useGroupReplyAddresses } from "@/hooks/use-group-reply-addresses";
import { ownIdentitiesFor, withoutOpenMailbox, groupReplyAddressesForClients } from "@/lib/group-reply-addresses";
import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { buildReplySubject, buildForwardSubject } from "@/lib/subject-prefix";
import { getQuoteBodies } from "@/lib/email-composer-utils";
import { buildForwardAsAttachmentPayload } from "@/lib/forward-as-attachment";
import { emailKeyFor, tagChanges } from "@/lib/thread-utils";
import { actionKeyFor } from "@/lib/mail-origin";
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
import { MailAskProvider, confirmAt, readerPlace, useMailAskOwner } from '@/components/email/mail-ask';
import { takeTabReply, useNotificationTabReply } from '@/lib/pwa-notify/tab-reply';
import { rescuedQuickReply, saveQuickReplyDraft } from '@/lib/outgoing/quick-reply-envelope';
import { watchMainWindow } from '@/lib/popout/channel';
import { loginClientOf } from '@/lib/login-client';
import { canExport } from '@/lib/device-policy';
import { savedEmailFilenameOptions, useEmailExport, useSourceRequestStore } from '@/hooks/use-message-file-actions';
import { phishingMarkedNow } from '@/hooks/use-phishing-report';
import { senderCheckFailed } from '@/lib/sender-doubt';
import { useOpenEmailInWindow } from '@/hooks/use-popouts-available';
import { isPhishingMarked } from '@/lib/phishing-links';
import { scrollVisibleReaderPane } from '@/components/mail/use-mail-shortcuts';
import { useAccountTags, useEmailTagScope } from '@/hooks/use-account-tags';
import { useDesktopCommands } from '@/lib/desktop/commands';
import { isPopoutWindow } from '@/lib/popout/window-role';
import { offerMoveUndo } from '@/lib/popout/moved-undo';
import { dataIsDear } from '@/hooks/use-prefetch-mail-view';
import { prefetchEmailContent, requestEmailContent } from '@/lib/email-prefetch';
import { loadConversation, useViewConversation, type LoadedConversation } from './use-view-conversation';
import dynamic from 'next/dynamic';
import { mainMailView } from "@/stores/email/store-handle";

// Only needed when the device policy turns downloads off.
const FilePreviewModal = dynamic(() => import('@/components/files/file-preview-modal').then((m) => m.FilePreviewModal), { ssr: false });
// Only a message window opens the shortcuts help from here.
const KeyboardShortcutsModal = dynamic(() => import('@/components/keyboard-shortcuts-modal').then((m) => m.KeyboardShortcutsModal), { ssr: false });

/** A message by where it is read. */
export interface MessagePlace {
  client: IJMAPClient;
  emailId: string;
  accountId?: string;
}

/** The message on screen and what it was read through: every action goes by this, not by the message asked for next. */
interface Shown {
  key: string;
  email: Email;
  source: EmailBlobContext;
  /** The host's login and account it was asked for with (the props of the same name). */
  login: string | undefined;
  accountId: string | undefined;
  conversation: LoadedConversation | undefined;
}

const NO_SOURCE: EmailBlobContext = { client: null };
const NO_NEIGHBOURS: readonly MessagePlace[] = [];

interface ProEmailViewProps {
  emailId: string;
  /**
   * JMAP client to fetch/mutate through; defaults to the active account's.
   * A message of another connected account comes with that account's client.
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
   * selected mailbox, which is unrelated to this message.
   */
  accountId?: string;
  /** Fires once the full message is loaded (tab retitling, sidebar highlight). */
  onLoaded?: (email: Email) => void;
  /** Another message than the one on screen was asked for and did not come: gone from the server, or not to be had now. */
  onLoadFailed?: (reason: 'missing' | 'failed') => void;
  /** The messages one step away, fetched ahead. */
  neighbours?: readonly MessagePlace[];
  /**
   * Opens a reply, forward or draft somewhere else than a Pro tab: a pop-out
   * window (components/popout) has no tabs. Resolves true once it is on screen
   * there: a draft leaves this view only then. `answered` is the message it answers.
   */
  onOpenCompose?: (data: Omit<ProComposeTabData, 'sessionId'>, answered?: Email) => Promise<boolean>;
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
  /** The message after and before this one in the list it came from. Absent at its ends. */
  onNext?: () => void;
  onPrevious?: () => void;
  /** A reply is written under this message: the keys are the composer's. */
  replying?: boolean;
  /**
   * The message left this view: deleted, archived, moved, or reopened in the
   * composer. The host decides what that means: its tab or window closes.
   */
  onClose: () => void;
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
  // Where it was read, when it says so.
  const from = originSource(email, loginId);
  if (from) return { ...email, sourceClientAccountId: from.login, sourceAccountId: from.account };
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

export function buildReplyContext(email: Email, source: EmailWriteSource, mode: 'reply' | 'forward' = 'reply'): ProReplyContext {
  return {
    phishingMarked: phishingMarkedNow(email),
    senderCheckFailed: senderCheckFailed(email),
    from: email.from,
    replyToAddresses: email.replyTo,
    to: email.to,
    cc: email.cc,
    bcc: email.bcc,
    deliveredTo: deliveryAddresses(email.headers),
    sharedMailboxEmail: sharedMailboxEmailOf(useEmailStore.getState(), email, source),
    subject: email.subject,
    ...getQuoteBodies(email, mode),
    receivedAt: email.receivedAt,
    accountId: replyLogin(email, source),
    attachments: email.attachments,
    messageId: email.messageId,
    inReplyTo: email.inReplyTo,
    references: email.references,
    keywords: email.keywords,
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

/** The message's conversation, or undefined when it takes too long to wait for. */
function conversationInTime(source: EmailBlobContext, email: Email): Promise<LoadedConversation | undefined> {
  return Promise.race([
    loadConversation(source, email),
    new Promise<undefined>((resolve) => { setTimeout(() => resolve(undefined), HELD_CONVERSATION_WAIT_MS); }),
  ]);
}

/**
 * Self-sufficient single-message view for Pro surfaces. Fetches the email on
 * mount via `email-store.fetchEmailContent`, so it doesn't depend on what the
 * Mail tab has selected; compose actions open Pro compose tabs directly.
 * Hosted by `ProEmailTabBody` (a dedicated email tab), a message window and the
 * search's preview.
 */
export function ProEmailView({ emailId, client: clientOverride, clientAccountId, accountId, onLoaded, onLoadFailed, neighbours = NO_NEIGHBOURS, onOpenCompose, liveState, onMailChanged, noAutomaticActions, conversation, onNext, onPrevious, replying, onClose, className }: ProEmailViewProps) {
  const t = useTranslations();
  const tNotifications = useTranslations('notifications');
  const tRemove = useTranslations('remove_questions');
  const tActions = useTranslations('reader_actions');
  const { ask, fallback: askFallback } = useMailAskOwner({ ownMessage: true });
  const askConfirm = ask.confirm;
  const archiveActionEnabled = useArchiveActionEnabled();

  const activeClient = useAuthStore((s) => s.client);
  // Another message asked for in this view leaves the one on screen there until it is loaded
  // (the next one in a tab), and may be another login's.
  const [shown, setShown] = useState<Shown | null>(null);
  const email = shown?.email ?? null;
  const setEmail = useCallback((change: (prev: Email) => Email) => {
    setShown((prev) => {
      if (!prev) return prev;
      const next = change(prev.email);
      return next === prev.email ? prev : { ...prev, email: next };
    });
  }, []);
  const askedClient = clientOverride ?? activeClient;
  const askedKey = [clientOverride ? clientAccountId ?? '' : '', accountId ?? '', emailId].join('|');
  const client = clientOverride && shown?.source.client && shown.login !== clientAccountId ? shown.source.client : askedClient;
  // Only a login the host names: without one the message is read through
  // fetchEmailContent, which routes by the main list (the login browsed
  // there, a row with the same id) - not necessarily the active login.
  const localAccountId = clientOverride ? (shown ? shown.login : clientAccountId) : undefined;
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

  const blobSource = shown?.source ?? NO_SOURCE;
  // The login and account the message was read in, for its $answered /
  // $forwarded flag once a reply or forward from here is sent.
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  // Group identities stay in To/Cc on Reply all (#2514).
  const groupReplyEmails = useGroupReplyAddresses(client, localAccountId ?? activeAccountId, ownIdentitiesFor(localAccountId, identities).map((i) => i.email));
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
    key: string;
    clientOverride: typeof clientOverride;
    promise: Promise<Shown | null>;
    applied: boolean;
  } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const composerSessionIdRef = useRef(0);

  // Every compose tab opened from here asks onBeforeCompose first: a plugin
  // may stop it or prefill it. Opens straight away when nobody listens.
  const openComposeTab = useCallback((
    data: Omit<ProComposeTabData, 'sessionId'>,
    fields: Omit<NonNullable<Parameters<typeof composeOptionsFor>[1]>, 'ownEmails' | 'replyPrefix' | 'forwardPrefix' | 'source'> & { source?: Email },
    onOpened?: () => void,
  ) => {
    const open = (prefill: ComposePrefill | null) => {
      if (onOpenCompose) {
        void onOpenCompose({ ...data, prefill }, fields.source).then((shown) => {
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
      ownEmails: ownIdentitiesFor(localAccountId, identities).map((i) => i.email).filter((e): e is string => Boolean(e)),
      groupEmails: withoutOpenMailbox(groupReplyEmails, data.replyTo?.sharedMailboxEmail),
      replyPrefix: t('email_composer.prefix.reply'),
      forwardPrefix: t('email_composer.prefix.forward'),
    })).then((prefill) => {
      if (prefill) open(Object.keys(prefill).length > 0 ? prefill : null);
    });
  }, [identities, localAccountId, groupReplyEmails, onOpenCompose, openComposeTabNow, t]);

  // Held in a ref so a host passing an inline callback doesn't refetch the
  // message on every render.
  const hostRef = useRef({ onLoaded, onLoadFailed, onClose, askedKey });
  hostRef.current = { onLoaded, onLoadFailed, onClose, askedKey };
  const shownRef = useRef(shown);
  shownRef.current = shown;

  // A message window reads the message in its conversation (mail-p2-5).
  const disableThreading = useSettingsStore((s) => s.disableThreading);
  const showConversationInReader = useSettingsStore((s) => s.showConversationInReader);
  const conversationView = !!conversation && !disableThreading && showConversationInReader;
  const conversationViewRef = useRef(conversationView);
  conversationViewRef.current = conversationView;

  // A question about the message on screen is open: the next one waits until it is answered.
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);
  const asking = ask.askingAt !== null || moveDialogOpen;
  const askingRef = useRef(asking);
  askingRef.current = asking;
  const [arrived, setArrived] = useState<Shown | null>(null);
  // Nothing is on screen and the message did not come: the pane says so, with Retry.
  const [firstFailed, setFirstFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retryPane = useMemo(() => (firstFailed ? (
    <ReaderOpenFailure
      offline={!navigator.onLine}
      onRetry={() => {
        loadRef.current = null;
        setAttempt((n) => n + 1);
      }}
    />
  ) : undefined), [firstFailed]);
  const show = useCallback((next: Shown) => {
    setArrived(null);
    setIsLoading(false);
    setShown(next);
    hostRef.current.onLoaded?.(next.email);
  }, []);
  useEffect(() => {
    if (!arrived || asking) return;
    if (arrived.key === hostRef.current.askedKey) show(arrived);
    else setArrived(null);
  }, [arrived, asking, show]);

  useEffect(() => {
    let cancelled = false;
    if (!askedClient) return;
    let load = loadRef.current;
    if (!load || load.key !== askedKey || load.clientOverride !== clientOverride) {
      const onScreen = shownRef.current;
      if (onScreen?.key === askedKey && onScreen.source.client === askedClient) {
        // Back to the message on screen before the other one came.
        loadRef.current = { key: askedKey, clientOverride, promise: Promise.resolve(onScreen), applied: true };
        setIsLoading(false);
        return;
      }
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
            client: askedClient, accountId: accountId ?? askedClient.getAccountId(),
            ...(clientOverride && clientAccountId ? { clientAccountId } : {}),
          }
        : resolveEmailBlobContext(mainMailView(), ref ?? null, askedClient);
      const login = clientOverride ? clientAccountId : undefined;
      const read = accountId || clientOverride
        ? requestEmailContent(askedClient, emailId, source.accountId)
        // Read only: the Mail tab's open message stays as it is.
        : fetchEmailContent(askedClient, emailId, undefined, { select: false });
      // In place of another message this one comes with its conversation; the first one shows at once.
      const withConversation = !!onScreen && conversationViewRef.current;
      load = {
        key: askedKey, clientOverride, applied: false,
        promise: read.then(async (loaded) => (loaded ? {
          key: askedKey, email: stampProSource(loaded, source, login), source, login, accountId,
          conversation: withConversation ? await conversationInTime(source, loaded) : undefined,
        } : null)),
      };
      loadRef.current = load;
    }
    const pending = load;
    if (pending.applied) return;
    setIsLoading(true);
    setFirstFailed(false);
    const failed = (reason: 'missing' | 'failed') => {
      pending.applied = true;
      setIsLoading(false);
      if (!shownRef.current) setFirstFailed(true);
      else if (shownRef.current.key !== pending.key) hostRef.current.onLoadFailed?.(reason);
    };
    pending.promise
      .then((loaded) => {
        if (cancelled) return;
        if (!loaded) {
          failed('missing');
          return;
        }
        pending.applied = true;
        if (askingRef.current && shownRef.current) setArrived(loaded);
        else show(loaded);
      }, (err) => {
        console.error('Failed to fetch email for Pro tab:', err);
        if (!cancelled) failed('failed');
      });
    return () => {
      cancelled = true;
    };
  }, [askedClient, askedKey, clientOverride, clientAccountId, emailId, accountId, fetchEmailContent, show, attempt]);

  const viewRef = useRef<HTMLDivElement>(null);
  const shownKey = shown?.key;

  // The messages a step away, once this one is on screen. Reading them marks nothing: that is
  // for a message on screen. Asked again after this one was marked read, which outdates what was kept.
  const seen = !!email?.keywords?.$seen;
  useEffect(() => {
    if (!shownKey || isLoading || dataIsDear()) return;
    for (const place of neighbours) {
      const account = place.accountId ?? place.client.getAccountId();
      prefetchEmailContent(place.client, place.emailId, account);
    }
  }, [shownKey, isLoading, seen, neighbours]);

  /** After a message left: closes the host, unless that is on its way to another message or there already. */
  const leave = useCallback((key: string | undefined) => {
    if (key === hostRef.current.askedKey) hostRef.current.onClose();
  }, []);

  useEffect(() => {
    if (!liveState) return;
    setEmail((prev) => (prev.id === emailId
      ? { ...prev, keywords: liveState.keywords ?? prev.keywords, mailboxIds: liveState.mailboxIds ?? prev.mailboxIds }
      : prev));
  }, [liveState, emailId, setEmail]);

  // Where the message is, for the copies of it elsewhere: Mail's list and other tabs.
  const messageLogin = actionSource?.clientAccountId;
  const messageAccount = actionSource?.accountId ?? sourceClient?.getAccountId?.();
  const messageId = email?.id;
  const [self] = useState(() => ({}));
  // Its row in Mail was starred, read or tagged, there or on another device: this copy too.
  // Only as the row changes: when this tab opens, the row can be older than what it read.
  useLayoutEffect(() => {
    if (!messageId || !messageLogin || !messageAccount) return;
    // By id first: most lists don't have this message, and every open tab asks.
    const rowIn = (state: ReturnType<typeof useEmailStore.getState>) => (state.emails.some((row) => row.id === messageId)
      ? state.emails.find(sourceRowMatcher(state, messageId, messageLogin, messageAccount))
      : undefined);
    let known = rowIn(useEmailStore.getState())?.keywords;
    return useEmailStore.subscribe((state, prev) => {
      if (state.emails === prev.emails) return;
      const row = rowIn(state);
      if (!row) return;
      if (known && !sameFlags(known, row.keywords)) {
        setEmail((prev) => (prev.id === messageId && !sameFlags(prev.keywords, row.keywords) ? { ...prev, keywords: { ...row.keywords } } : prev));
      }
      known = row.keywords ?? {};
    });
  }, [messageId, messageLogin, messageAccount, setEmail]);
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
    if (from === self || flags.emailId !== messageId || flags.login !== messageLogin || flags.accountId !== messageAccount) return;
    setEmail((prev) => {
      if (prev.id !== flags.emailId || sameFlags(prev.keywords, flags.keywords)) return prev;
      // Heard, not done here: not to be said again.
      toldRef.current = { id: flags.emailId, keywords: flags.keywords };
      return { ...prev, keywords: { ...flags.keywords } };
    });
  }), [messageId, messageLogin, messageAccount, self, setEmail]);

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
    const text = takeTabReply(localAccountId ?? activeAccountId, email.id);
    if (text !== null) handleReply(text);
  }, [email, pendingTabReply, handleReply, localAccountId, activeAccountId]);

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

  const viewConversation = useViewConversation({ enabled: conversationView, email, source: blobSource, loaded: shown?.conversation, onChanged: onMailChanged });

  const forwardMessage = useCallback((target: Email) => {
    openComposeTab({
      mode: 'forward',
      replyTo: {
        ...buildReplyContext(target, writeSource, 'forward'),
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
    const payload = buildForwardAsAttachmentPayload(email, t('email_composer.prefix.forward'), savedEmailFilenameOptions());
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

  // `forGood`: destroyed wherever it is (Shift+Delete), asked first like every destroy.
  const handleDelete = useCallback(async (forGood = false) => {
    if (!client || !email) return;
    if (!actionSource) return;
    const confirm = confirmAt(askConfirm, readerPlace(email));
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
    const permanent = forGood || (destroying && deleteDestroysIn(email, sourceFolders));
    // The folder it leaves instead, as the store decides it (folderToLeave).
    const view = currentLeaveView(useEmailStore.getState, useEmailStore.getState());
    const leaving = permanent ? undefined : folderToLeave(email, sourceFolders, view, () => false);
    if ((permanent || leaving) && !isFullCatalogReady()) await waitForFullCatalog();
    const leftFolder = leaving ? shownMailboxName(leaving, t) : undefined;
    if (permanent) {
      const confirmed = await confirm({
        title: tRemove('delete_forever_title'),
        message: tRemove('delete_forever_message'),
        confirmText: tActions('delete_forever'),
        variant: 'destructive',
      });
      if (!confirmed) return;
    } else if (!(await confirmMailRemoval('delete', 1, confirm, tRemove, leftFolder ? tRemove('leave_line', { count: 1, folder: leftFolder }) : undefined, leftFolder))) {
      return;
    }
    // Where it was, for Undo; a delete for good has none.
    const restore = permanent ? null : restoreBatchesFor(useEmailStore.getState, [email], client, restoreSource);
    try {
      // false: not deleted (a plugin stopped it), so the tab stays open.
      // Asked about deleting it for good, the store finds out whether it is still there; if not, it stays.
      if (await deleteEmail(client, email.id, forGood ? 'anywhere' : permanent, emailKeyFor(email), { ...actionSource, email }, view, permanent && !forGood ? {} : undefined)) {
        await offerMoveUndo('delete', client, restore, t, isPopoutWindow(), leftFolder ? { leftFolder } : undefined);
        leave(shownKey);
      }
    } catch (err) {
      if (err instanceof MessageMovedError) {
        // The next Delete goes by where it is now.
        const { mailboxIds } = err;
        setShown((prev) => (prev && prev.key === shownKey ? { ...prev, email: { ...prev.email, mailboxIds } } : prev));
        toast.info(t('pwaWindows.message_moved'));
        return;
      }
      console.error('Delete failed:', err);
      toast.error(tNotifications('error_deleting'));
    }
  }, [client, email, actionSource, sourceFolders, restoreSource, deleteEmail, leave, shownKey, t, tNotifications, tActions, askConfirm, tRemove]);

  const handleArchive = useCallback(async () => {
    if (!client || !email) return;
    if (!actionSource) return;
    // In Archive the same action brings it back to the Inbox (mail-p3-4).
    // Both in the message's own account.
    const { selectedMailbox } = useEmailStore.getState();
    const current = sourceFolders.find((m) => m.id === selectedMailbox && emailInMailbox(email, m))
      ?? sourceFolders.find((m) => emailInMailbox(email, m));
    const archiveInbox = archiveInboxTarget(sourceFolders, current?.id);
    if (archiveInbox) {
      const restore = restoreBatchesFor(useEmailStore.getState, [email], client, restoreSource);
      try {
        if (!(await moveToMailbox(client, email.id, archiveInbox.id, emailKeyFor(email), { ...actionSource, email }))) return;
        await offerMoveUndo('move', client, restore, t, isPopoutWindow());
        leave(shownKey);
      } catch (err) {
        console.error('Move to Inbox failed:', err);
        toast.error(tNotifications('move_failed'), tNotifications('move_error'));
      }
      return;
    }
    const archiveMb = sourceFolders.find((m) => m.role === 'archive');
    if (!archiveMb) {
      toast.error(t('email_viewer.archive_mailbox_not_found'));
      return;
    }
    if (!(await confirmMailRemoval('archive', 1, confirmAt(askConfirm, readerPlace(email)), tRemove))) return;
    const restore = restoreBatchesFor(useEmailStore.getState, [email], client, restoreSource);
    try {
      if (!(await moveToMailbox(client, email.id, archiveMb.id, emailKeyFor(email), { ...actionSource, email }))) return;
      await offerMoveUndo('archive', client, restore, t, isPopoutWindow());
      leave(shownKey);
    } catch (err) {
      console.error('Archive failed:', err);
      toast.error(tNotifications('move_failed'), tNotifications('move_error'));
    }
  }, [client, email, actionSource, sourceFolders, restoreSource, moveToMailbox, leave, shownKey, t, tNotifications, askConfirm, tRemove]);

  // To Spam, and from there back to the Inbox. The main list's own action looks the message
  // up in the list on screen, where a tab's message need not be.
  const handleSpam = useCallback(async () => {
    if (!client || !email || !actionSource) return;
    const spam = currentMailboxRole !== 'junk';
    const target = sourceFolders.find((m) => m.role === (spam ? 'junk' : 'inbox'));
    if (!target) return;
    if (emailHooks.onBeforeEmailSpamToggle.size > 0
      && !(await emailHooks.onBeforeEmailSpamToggle.intercept({ emailIds: [email.id], spam }))) return;
    const restore = restoreBatchesFor(useEmailStore.getState, [email], client, restoreSource, { spam: true });
    const source = { ...actionSource, email };
    const mark = (junk: boolean, notJunk: boolean) => patchEmailKeywords(client, email.id, { $junk: junk, $notjunk: notJunk }, emailKeyFor(email), source);
    try {
      // The mark first: a message that has moved without it would have no way back.
      if (!(await mark(spam, !spam))) return;
      const moved = await moveToMailbox(client, email.id, target.id, emailKeyFor(email), source).catch(() => null);
      if (!moved) {
        await mark(!!email.keywords?.$junk, !!email.keywords?.$notjunk);
        if (moved === null) throw new Error('not moved');
        return;
      }
      void emailHooks.onEmailSpamToggle.emit({ emailIds: [email.id], spam });
      await offerMoveUndo('move', client, restore, t, isPopoutWindow());
      leave(shownKey);
    } catch (err) {
      console.error('Spam failed:', err);
      toast.error(t(spam ? 'email_viewer.spam.error' : 'email_viewer.spam.error_not_spam'));
    }
  }, [client, email, actionSource, currentMailboxRole, sourceFolders, restoreSource, moveToMailbox, patchEmailKeywords, leave, shownKey, t]);

  const handleToggleStar = useCallback(async () => {
    if (!client || !email || !actionSource) return;
    try {
      if (!(await toggleStar(client, email.id, emailKeyFor(email), { ...actionSource, email }))) return;
      onMailChanged?.();
      // Reflect locally - the viewer re-reads from email-store's selectedEmail
      // shape only for the mail tab; here we update our local copy too, as
      // long as it is still this message (a folder tab's reader may have
      // moved on to another one meanwhile).
      setEmail((prev) => prev.id === email.id ? {
        ...prev,
        keywords: withStar(prev.keywords, !prev.keywords?.$flagged),
      } : prev);
    } catch (err) {
      console.error('Toggle star failed:', err);
      toast.error(tNotifications('error_updating'));
    }
  }, [client, email, actionSource, toggleStar, tNotifications, onMailChanged, setEmail]);

  // The message as shown, for Mark read without a new callback on every
  // change: the reader's delayed mark restarts when its callback changes.
  const shownEmailRef = useRef(email);
  shownEmailRef.current = email;
  const handleMarkAsRead = useCallback(async (emailIdToMark: string, read: boolean, opts?: { automatic?: boolean }) => {
    if (!client || !actionSource) return;
    try {
      const shown = shownEmailRef.current?.id === emailIdToMark ? shownEmailRef.current : undefined;
      if (!(await markAsRead(client, emailIdToMark, read, undefined, { ...actionSource, email: shown }))) return;
      onMailChanged?.();
      setEmail((prev) => prev.id === emailIdToMark ? {
        ...prev,
        keywords: { ...prev.keywords, $seen: read },
      } : prev);
    } catch (err) {
      console.error('Mark as read failed:', err);
      // A refused mark-as-read on opening needs no notice (see EmailViewer).
      if (!opts?.automatic) toast.error(tNotifications('error_updating'));
    }
  }, [client, actionSource, markAsRead, tNotifications, onMailChanged, setEmail]);

  const handleSetTag = useCallback((emailIdToTag: string, tagId: string | null) => {
    if (!client || !email || email.id !== emailIdToTag || !actionSource) return;
    // Toggle one tag, or clear them all, as the mail page does, down to
    // reaching tags this client cannot name. Only the tag keywords change.
    const keywords = email.keywords ?? {};
    const changes = tagChanges(keywords, tagId);
    const tagged = { ...email, keywords: { ...keywords, ...changes } };
    void patchEmailKeywords(client, email.id, changes, emailKeyFor(email), { ...actionSource, email })
      .then((done) => {
        if (!done) return;
        onMailChanged?.();
        setEmail((prev) => (prev.id === tagged.id ? { ...prev, keywords: tagged.keywords } : prev));
      })
      .catch((err) => {
        console.error('Tagging failed:', err);
        toast.error(tNotifications('tag_failed'));
      });
  }, [client, email, actionSource, patchEmailKeywords, onMailChanged, tNotifications, setEmail]);

  // In a pop-out this message is all there is, so the menu bar's Message menu means it.
  const inOwnWindow = typeof window !== 'undefined' && isPopoutWindow();
  // File > Save as…: this message as an .eml, as its ⋮ menu's Save as does.
  const exportEmail = useEmailExport();
  const canSave = !!email?.blobId && canExport(email);
  const saveMessage = useCallback(async () => {
    if (email && canSave) await exportEmail(email, { onArchive: () => void handleArchive(), onDelete: () => void handleDelete(), archiveEnabled: archiveActionEnabled }, blobSource.client ? blobSource : undefined);
  }, [email, canSave, exportEmail, handleArchive, handleDelete, archiveActionEnabled, blobSource]);
  const tags = useAccountTags(useEmailTagScope(email)).definitions;
  useDesktopCommands({
    'file.saveAs': () => void saveMessage(),
    'message.reply': () => handleReply(),
    'message.replyAll': handleReplyAll,
    'message.forward': handleForward,
    'message.markRead': () => { if (email) void handleMarkAsRead(email.id, true); },
    'message.markUnread': () => { if (email) void handleMarkAsRead(email.id, false); },
    'message.star': () => void handleToggleStar(),
    'message.archive': archiveActionEnabled ? () => void handleArchive() : undefined,
    'message.delete': () => void handleDelete(),
    'message.spam': () => void handleSpam(),
    'message.move': () => { if (email) setMoveDialogOpen(true); },
    'go.nextMessage': onNext,
    'go.previousMessage': onPrevious,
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
    'message.spam': !!email,
    'message.move': !!email,
    'go.nextMessage': !!onNext && !replying,
    'go.previousMessage': !!onPrevious && !replying,
  });

  const handleMoveToMailbox = useCallback(async (mailboxId: string) => {
    if (!client || !email) return;
    if (!actionSource) return;
    const restore = restoreBatchesFor(useEmailStore.getState, [email], client, restoreSource);
    try {
      if (await moveToMailbox(client, email.id, mailboxId, emailKeyFor(email), { ...actionSource, email })) {
        await offerMoveUndo('move', client, restore, t, isPopoutWindow());
        leave(shownKey);
      }
    } catch (err) {
      console.error('Move failed:', err);
      toast.error(tNotifications('move_failed'), tNotifications('move_error'));
    }
  }, [client, email, actionSource, restoreSource, moveToMailbox, leave, shownKey, t, tNotifications]);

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
    onToggleSpam: () => void handleSpam(),
    onMarkAsUnread: email ? () => void handleMarkAsRead(email.id, false) : undefined,
    onMarkAsRead: email ? () => void handleMarkAsRead(email.id, true) : undefined,
    // A message window has no mail page behind it to answer ?.
    onShowHelp: inOwnWindow ? () => setShowShortcuts(true) : undefined,
    onNextEmail: onNext,
    onPreviousEmail: onPrevious,
    // Only Thunderbird's keys have these.
    onDeleteForever: () => void handleDelete(true),
    onPageOrUnread: (direction: 1 | -1) => { scrollVisibleReaderPane(direction, viewRef.current ?? document); },
    onViewSource: () => { if (email) useSourceRequestStore.setState({ key: actionKeyFor(email) }); },
    onSaveAs: canSave ? () => void saveMessage() : undefined,
    onTag: (place: number | null) => {
      const tagId = place === null ? null : tags[place - 1]?.id;
      if (email && tagId !== undefined) handleSetTag(email.id, tagId);
    },
  }), [canSave, saveMessage, tags, handleSetTag, onNext, onPrevious, email, handleReply, handleReplyAll, handleForward, handleToggleStar, archiveActionEnabled, handleArchive, handleDelete, handleSpam, handleMarkAsRead, inOwnWindow]);
  // A Pro tab answers while it is the one in front; a message window is
  // always in front of itself (it has no tabs).
  useKeyboardShortcuts({
    enabled: (isFocusedTab || inOwnWindow) && !!email && !showShortcuts && !replying,
    singleKeyShortcuts,
    emails: shortcutEmails,
    selectedEmailId: email?.id,
    handlers: shortcutHandlers,
  });

  const { openAttachment, previewAttachment, setPreviewAttachment, handlePreviewAttachmentDownload, getPreviewAttachmentContent } = useOpenAttachment();
  const handleDownloadAttachment = useCallback((blobId: string, name: string, type?: string, forceDownload?: boolean, source?: EmailBlobContext, place?: DocumentPlaceEntry["options"]) => {
    const messageId = source?.message?.id ?? (email?.attachments?.some((attachment) => attachment.blobId === blobId) ? email.id : undefined);
    return openAttachment({ blobId, name, type, messageId }, { ...(source ?? blobSource), policyAccount: localAccountId ?? email?.sourceClientAccountId ?? null }, {
      forceDownload, linksOff: source?.message?.reported ?? (!!email && isPhishingMarked(email)), place,
    });
  }, [openAttachment, blobSource, localAccountId, email]);

  const openInWindow = useOpenEmailInWindow();

  const handleQuickReply = useCallback(async (body: string) => {
    handleReply(body);
  }, [handleReply]);

  /** The addresses of `login`, the active one's when it names none. */
  const identitiesOf = useCallback((login: string | undefined) => (
    !login || login === activeAccountId ? identities : cachedIdentitiesForAccount(login) ?? []
  ), [activeAccountId, identities]);

  // Before an automatic sign-out, or as its message is left: the typed quick reply is kept as a draft.
  const handleSaveQuickReplyDraft = useCallback(async (body: string, extra?: { identityId?: string; email?: Email; login?: string; draftId?: string }): Promise<string | void> => {
    // A reply left or not gone out names the message it answers (`email`) and that one's
    // login, which by then need not be the active one.
    const answered = extra?.email ?? email;
    const login = extra?.login ?? localAccountId;
    const saveClient = login ? loginClientOf(login) : client;
    if (!saveClient || !answered || !body.trim()) return;
    const saveIdentities = identitiesOf(login);
    const sharedEmail = sharedMailboxEmailOf(useEmailStore.getState(), answered, extra?.email ? { clientAccountId: login } : writeSource);
    // A group identity among them is not self-sent in the personal mailbox (#2699).
    const connected = useAuthStore.getState().getAllConnectedClients?.();
    const groupEmails = groupReplyAddressesForClients(
      [saveClient, ...(connected && typeof connected.values === 'function' ? connected.values() : [])],
      saveIdentities.map((identity) => identity.email),
    );
    return saveQuickReplyDraft({
      client: saveClient, email: answered, identities: saveIdentities, body, replyPrefix: t('email_composer.prefix.reply'),
      pluginIdentityId: extra?.identityId, draftId: extra?.draftId,
      sharedMailboxEmail: sharedEmail,
      groupEmails,
    });
  }, [client, email, writeSource, identitiesOf, localAccountId, t]);

  // A message window closes at once: the main window saves what was typed there.
  const mainWindowRef = useRef<ReturnType<typeof watchMainWindow> | null>(null);
  useEffect(() => {
    if (!inOwnWindow) return;
    const mainWindow = watchMainWindow();
    mainWindowRef.current = mainWindow;
    return () => {
      mainWindowRef.current = null;
      mainWindow.stop();
    };
  }, [inOwnWindow]);
  const handleHandOverQuickReply = useCallback((body: string, extra?: { identityId?: string; draftId?: string }): boolean => {
    const login = localAccountId ?? activeAccountId;
    if (!mainWindowRef.current || !email || !login) return false;
    const sharedEmail = sharedMailboxEmailOf(useEmailStore.getState(), email, writeSource);
    const saveIdentities = identitiesOf(login);
    const connected = useAuthStore.getState().getAllConnectedClients?.();
    const groupEmails = groupReplyAddressesForClients(
      [loginClientOf(login), client, ...(connected && typeof connected.values === 'function' ? connected.values() : [])],
      saveIdentities.map((identity) => identity.email),
    );
    return mainWindowRef.current.rescue(rescuedQuickReply({
      login, client: loginClientOf(login), draftId: extra?.draftId, email, identities: saveIdentities, body, replyPrefix: t('email_composer.prefix.reply'), pluginIdentityId: extra?.identityId,
      sharedMailboxEmail: sharedEmail,
      groupEmails,
    }));
  }, [email, writeSource, identitiesOf, localAccountId, activeAccountId, client, t]);

  const handleEditDraft = useCallback(() => {
    if (!email) return;

    // Where it was read, also when this view names no login: the message says, else the
    // login of the list it came from, or the active one when it was read through its client.
    const from = originSource(email, localAccountId);
    const draftLogin = from?.login ?? localAccountId ?? writeSource.clientAccountId ?? (client && client === activeClient ? activeAccountId ?? undefined : undefined);
    const draftAccount = from?.account || shown?.accountId || writeSource.accountId || (draftLogin ? sourceClient?.getAccountId?.() : undefined);
    const { body, bodyText, plainTextMode } = getDraftComposerBody(email);

    // Preserve the identity the draft was composed with — match name + address
    // against the same list the composer renders, this login's identities
    // first (see findDraftIdentityIdForLogin).
    const composerIdentities = multiAccountIdentities.enabled
      ? multiAccountIdentities.allIdentities
      : identities;
    const matchedIdentityId = findDraftIdentityIdForLogin(composerIdentities, email.from?.[0], draftLogin);

    // Drafts saved before #1189 stored an empty subject as the composer's
    // "(No Subject)" placeholder; reopen those with an empty field.
    const draftSubject = email.subject && email.subject !== t('email_composer.no_subject') ? email.subject : '';
    const addresses = (list: Email['to']) => (list ?? []).map((a) => a.email).filter(Boolean);
    openComposeTab({
      mode: 'compose',
      title: email.subject || t('email_composer.new_message'),
      initialData: {
        to: email.to?.map((a) => a.email).filter(Boolean).join(', ') || '',
        cc: email.cc?.map((a) => a.email).filter(Boolean).join(', ') || '',
        bcc: email.bcc?.map((a) => a.email).filter(Boolean).join(', ') || '',
        subject: draftSubject,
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
        // composer replaces, sends or discards it, through the login it was
        // read with (see ComposerDraftData).
        draftAccountId: draftAccount,
        draftBlobId: email.blobId,
        draftLocalAccountId: draftLogin,
        composerLogin: draftLogin,
        // The draft's already-uploaded parts - the classic path carries them
        // since #849; without this the Pro draft tab still opened the
        // composer without its files and the next save stripped them.
        attachments: email.attachments,
        priority: messagePriorityFromHeaders(email.headers),
        classification: reopenedLabelChoice(email.headers, draftLogin),
      },
    }, { to: addresses(email.to), cc: addresses(email.cc), subject: draftSubject, body: bodyText }, () => leave(shownKey));
  }, [email, shown?.accountId, client, sourceClient, activeClient, activeAccountId, writeSource, localAccountId, identities, multiAccountIdentities, openComposeTab, leave, shownKey, t]);

  return (
    <div ref={viewRef} aria-busy={(isLoading && !!shown) || undefined} className={cn("relative flex h-full flex-col bg-background", className)}>
      {isLoading && shown && <SlowLoadLine />}
      <MailAskProvider value={ask}>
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
          // Only for the first one: a message on screen stays while another loads.
          isLoading={isLoading && !shown}
          emptyPaneContent={retryPane}
          onReply={handleReply}
          onReplyAll={handleReplyAll}
          onForward={handleForward}
          onReplyWithAttachments={handleReplyWithAttachments}
          onForwardAsAttachment={handleForwardAsAttachment}
          // The toolbar hands over its click event, which must not count as "for good".
          onDelete={() => handleDelete()}
          onArchive={archiveActionEnabled ? handleArchive : undefined}
          onMarkAsSpam={() => void handleSpam()}
          onUndoSpam={() => void handleSpam()}
          onToggleStar={handleToggleStar}
          onMarkAsRead={handleMarkAsRead}
          onSetTag={handleSetTag}
          onDownloadAttachment={handleDownloadAttachment}
          attachmentPlaces
          onOpenInWindow={openInWindow && email ? () => openInWindow(email) : undefined}
          onQuickReply={handleQuickReply}
          onSaveQuickReplyDraft={handleSaveQuickReplyDraft}
          onHandOverQuickReply={handleHandOverQuickReply}
          onEditDraft={handleEditDraft}
          onNavigateNext={onNext}
          onNavigatePrev={onPrevious}
          listSteps
          onMoveToMailbox={handleMoveToMailbox}
          currentUserEmail={client?.getUsername()}
          currentUserName={client?.getUsername()?.split('@')[0]}
          currentMailboxRole={currentMailboxRole}
          mailboxes={sourceFolders}
          className="flex-1"
          withListSelection={false}
          replyDocked={replying}
        />
      </ErrorBoundary>
      </MailAskProvider>
      {askFallback}
      {inOwnWindow && showShortcuts && <KeyboardShortcutsModal isOpen={showShortcuts} onClose={() => setShowShortcuts(false)} />}
      {moveDialogOpen && (
        <MoveToDialog
          emails={email ? [email] : []}
          mailboxes={sourceFolders}
          selectedMailbox=""
          onClose={() => setMoveDialogOpen(false)}
          onMove={(mailboxId) => void handleMoveToMailbox(mailboxId)}
        />
      )}
      {previewAttachment && (
        <FilePreviewModal
          name={previewAttachment.name}
          onClose={() => setPreviewAttachment(null)}
          onDownload={handlePreviewAttachmentDownload}
          getFileContent={getPreviewAttachmentContent}
          linksOff={previewAttachment.linksOff}
          policyAccount={previewAttachment.policyAccount ?? null}
        />
      )}
    </div>
  );
}
