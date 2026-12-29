"use client";

import { MV_CONVERSATION_WAIT_MS } from "@/components/mail/use-reader-conversation";
import { useRef, useEffect } from "react";
import { Email, Mailbox, type ThreadGroup } from "@/lib/jmap/types";
import { type MailDeepLink, messageLinkFolder, resolveFolderRef, isFolderLinkOpen, parseMailPath } from "@/lib/deep-links";
import { useAccountStore, waitForConnectedAccount } from "@/stores/account-store";
import { severalLogins } from "@/lib/sole-login";
import { toast } from "@/stores/toast-store";
import { useAuthStore } from "@/stores/auth-store";
import { freshMailboxes } from "@/components/mail/fresh-mailboxes";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { requestTabReply } from "@/lib/pwa-notify/tab-reply";
import { consumePendingReplyText } from "@/lib/pwa-notify/worker-state";
import { requestNoteFocus } from "@/components/team-mailboxes/use-team";
import { teamKey } from "@/lib/team-mailboxes/team";
import { useProTabStore } from "@/stores/pro-tab-store";
import { captureOpenFolder } from "@/stores/email/list-requests";
import { type EmailBlobContext } from "@/stores/email/types";
import { groupEmailsByThread } from "@/lib/thread-utils";
import { subscribePendingDeepLink } from "@/lib/deep-link-handoff";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { type ActiveView } from "@/stores/ui-store";
import { type useTranslations } from "next-intl";
import { useEmailStoreApi, useIsFolderTab } from "@/hooks/use-email-store-api";

export interface MailDeepLinksInput {
  conversationOpenSeqRef: React.RefObject<number>;
  cursorOnly: boolean;
  fetchEmailContent: (client: IJMAPClient, emailId: string, ownerAccountId?: string | undefined, options?: { select?: boolean | undefined; } | undefined) => Promise<Email | null>;
  fetchEmails: (client: IJMAPClient, mailboxId?: string | undefined, opts?: { background?: boolean | undefined; } | undefined) => Promise<void>;
  isEmbedded: boolean;
  isMobile: boolean;
  mvConversationSettledRef: React.RefObject<{ emailId: string; threadId: string; client: IJMAPClient | null; accountId?: string | undefined; } | null>;
  readerConversationView: boolean;
  selectEmail: (email: Email | null) => void;
  selectMailbox: (mailboxId: string) => void;
  setActiveView: (view: ActiveView) => void;
  setFullscreenReading: React.Dispatch<React.SetStateAction<boolean>>;
  setLoadingEmail: (loading: boolean) => void;
  setMvConversationResult: (next: React.SetStateAction<{ emails: Email[]; source: EmailBlobContext; threadId: string; } | null>) => void;
  setPendingNotificationReply: React.Dispatch<React.SetStateAction<{ emailId: string; text: string; } | null>>;
  showPhoneConversation: (thread: ThreadGroup, emails: Email[], source: EmailBlobContext) => void;
  switchAccount: (accountId: string) => Promise<void>;
  t: ReturnType<typeof useTranslations>;
  /** Declared further down the page; called once it has rendered, each as that render's. */
  later: {
    handleMailboxSelect: (mailboxId: string) => Promise<void>;
    loadMvConversation: (ref: Email, fallback: IJMAPClient, source?: EmailBlobContext | undefined) => Promise<Email[] | null>;
    withLoadedBodies: (emails: Email[], threadId: string) => (prev: { emails: Email[]; source: EmailBlobContext; threadId: string; } | null) => Email[];
  };
}

/**
 * Links to a folder, a message or a conversation (#733): applying one, and the
 * Pro shell's links that arrive while the page is up.
 */
export function useMailDeepLinks({
  conversationOpenSeqRef, cursorOnly, fetchEmailContent, fetchEmails, isEmbedded, isMobile,
  mvConversationSettledRef, readerConversationView, selectEmail, selectMailbox, setActiveView,
  setFullscreenReading, setLoadingEmail, setMvConversationResult, setPendingNotificationReply,
  showPhoneConversation, switchAccount, t, later,
}: MailDeepLinksInput) {
  const emailStore = useEmailStoreApi();
  const isFolderTab = useIsFolderTab();
  const { handleMailboxSelect, loadMvConversation, withLoadedBodies } = later;
  // The page's newest, for a link that switched logins on the way: the one of
  // the render it started in still reads through the login before.
  const selectFolderRef = useRef(handleMailboxSelect);
  selectFolderRef.current = handleMailboxSelect;
  // Deep links (#733). Applies `/mail/folder|message|thread/<id>` - and the
  // legacy `?email=<id>` the push service worker used to emit - once the JMAP
  // session and the mailbox list are up. Runs at most once per mount: after
  // this, the URL is an output of the view (see buildMailUrl), not an input.
  const deepLinkHandledRef = useRef(false);
  const mailAppMountedRef = useRef(false);
  useEffect(() => { mailAppMountedRef.current = true; return () => { mailAppMountedRef.current = false; }; }, []);
  // Point the list at a folder that actually holds a linked message, so the
  // pane behind it shows real context and "back" lands somewhere useful.
  // Only a folder of the message's own JMAP account (`accountId`): folder ids
  // repeat across accounts, and the open folder decides the account of what
  // is done to the open message.
  // The folder is selected first and its list loads after, under the list's
  // loading state: the list never shows another folder's mail under the
  // message. The message stays open throughout. A folder already on screen
  // is left as it is.
  const showInOwningFolder = (activeClient: Parameters<typeof fetchEmails>[0], email: Email, accountId: string) => {
    const state = emailStore.getState();
    const own = activeClient.getAccountId();
    const holds = (id: string) => (mb: Mailbox) =>
      (mb.accountId ? mb.accountId === accountId : !mb.isShared && accountId === own)
      && (mb.id === id || mb.originalId === id);
    const owning = Object.keys(email.mailboxIds ?? {}).find((id) => state.mailboxes.some(holds(id)));
    const mailbox = owning ? state.mailboxes.find(holds(owning)) : undefined;
    if (!mailbox || mailbox.id === state.selectedMailbox) return;
    // selectMailbox closes the open message; selected again in the same
    // tick, so the reader draws it throughout.
    selectMailbox(mailbox.id);
    selectEmail(email);
    void fetchEmails(activeClient, mailbox.id);
  };
  /** Whether the list shows this plain folder already. */
  const isFolderShown = (mailboxId: string) => {
    const state = emailStore.getState();
    return isFolderLinkOpen(mailboxId, {
      selectedMailbox: state.selectedMailbox,
      isUnifiedView: state.isUnifiedView,
      isScheduledView: state.isScheduledView,
      selectedKeyword: state.selectedKeyword,
      hasSearch: !!state.searchQuery || !isFilterEmpty(state.searchFilters),
    });
  };
  const applyMailDeepLink = async (link: MailDeepLink, opts?: { onLoad?: boolean; replyText?: string; fromAddress?: boolean }) => {
    // The folder list before an account switch, if one happened: until the
    // new mailbox's folders arrive the store still holds these (or nothing).
    let switchedFrom: Mailbox[] | null = null;
    // A permalink can name the account it belongs to. Ids are only meaningful
    // within their account, so switch first - but only to a login that is
    // actually connected; we can't authenticate on someone's behalf. A push
    // notification names the login by its cookie slot.
    const linkAccountId = link.accountId ?? (link.slot !== undefined
      ? useAccountStore.getState().accounts.find((a) => a.cookieSlot === link.slot)?.id ?? `slot:${link.slot}`
      : undefined);
    // An address names the login of its message or conversation, and the
    // account it is in. One that names no login (written before addresses
    // did, copied from a single login's standard layout, or by hand) opens
    // nothing while several logins are signed in, in the Pro shell and in the
    // standard layout: through the active login its id can name another
    // message or conversation. With a single login it opens, as that login's.
    if (opts?.fromAddress && (link.kind === 'message' || link.kind === 'thread') && !linkAccountId
      && severalLogins()) {
      toast.error(t('account_routing.link_names_no_account'));
      return;
    }
    const switchesAccount = !!linkAccountId && linkAccountId !== useAuthStore.getState().activeAccountId;
    if (switchesAccount) {
      const startedOn = useAuthStore.getState().activeAccountId;
      const startedIn = emailStore.getState().selectedMailbox;
      const startedWith = emailStore.getState().selectedEmail?.id ?? null;
      // The login may still be reconnecting - a tapped notification reopens
      // the app and the logins come back one at a time - so wait for it
      // rather than calling a late mailbox unavailable.
      if (!(await waitForConnectedAccount(linkAccountId))) {
        toast.error(t('deep_link.account_unavailable'));
        return;
      }
      // The user moved on while the login reconnected: don't pull them away.
      if (!mailAppMountedRef.current
        || useAuthStore.getState().activeAccountId !== startedOn
        || emailStore.getState().selectedMailbox !== startedIn
        || (emailStore.getState().selectedEmail?.id ?? null) !== startedWith) return;
      switchedFrom = emailStore.getState().mailboxes;
      await switchAccount(linkAccountId);
      // Overtaken or failed: the folders on screen are not the link's account's.
      if (useAuthStore.getState().activeAccountId !== linkAccountId) return;
    }

    const activeClient = useAuthStore.getState().client;
    if (!activeClient) return;

    if (link.kind === 'folder') {
      const mailboxes = switchedFrom
        ? await freshMailboxes(switchedFrom)
        : emailStore.getState().mailboxes;
      const mailboxId = resolveFolderRef(
        link.ref,
        mailboxes,
        link.ownerAccountId === activeClient.getAccountId() ? undefined : link.ownerAccountId,
      );
      if (!mailboxId) {
        toast.error(t('deep_link.folder_not_found'));
        return;
      }
      // Reloading the page lands here with the folder the boot fetch has just
      // loaded; selecting it again re-fetched it under the loading overlay,
      // so the list flashed right after it appeared.
      if (opts?.onLoad && !switchesAccount && isFolderShown(mailboxId)) return;
      await selectFolderRef.current(mailboxId);
      return;
    }

    if (link.kind === 'message') {
      // In the Pro shell a message permalink opens as its own fullscreen
      // email tab - the tab body fetches the message and retitles itself.
      // An address that names a folder is the Mail tab's own view state
      // instead (a reload of it, mailTabPath): the message is restored in
      // the reader beside the list, as in the standard layout (#2239).
      if (isEmbedded && !link.folderRef) {
        // Through the active login, from the account the link names (#1351),
        // else the login's own: the tab names the login, or it reads the id
        // through the mail list, which may hold another account's message
        // with that id.
        const loginId = useAuthStore.getState().activeAccountId ?? undefined;
        // A notification's Reply: the tab opens its composer once it has the message.
        if (link.reply) requestTabReply(loginId ?? null, link.id, opts?.replyText ?? await consumePendingReplyText(link.id));
        // A mention's notification: the conversation shows that note.
        if (link.note && link.ownerAccountId) requestNoteFocus(teamKey(loginId ?? '', link.ownerAccountId), link.id, link.note);
        useProTabStore.getState().openEmailTab({
          accountId: link.ownerAccountId ?? '',
          ...(loginId ? { clientAccountId: loginId } : {}),
          emailId: link.id,
          mailboxId: null,
          title: t('common.loading'),
        });
        return;
      }
      // The folder the message was open in goes first, with its list loading:
      // selecting a folder closes the open message.
      const folder = link.folderRef
        ? messageLinkFolder(
          link,
          switchedFrom ? await freshMailboxes(switchedFrom) : emailStore.getState().mailboxes,
          activeClient.getAccountId(),
        )
        : null;
      if (folder && !isFolderShown(folder)) void selectFolderRef.current(folder);
      // Left before the message is in, the folder takes it along. A link that names none brings its folder below.
      const opened = captureOpenFolder(emailStore.getState);
      const folderLeft = () => !!folder && !opened.stillOpen();
      setLoadingEmail(true);
      try {
        // With the conversation in the reader, the message waits for it, as on
        // a click: shown alone first, it would move down once it came.
        const withConversation = readerConversationView && !cursorOnly;
        // A link without an owner is to the login's own account: the store
        // is told so, or a listed row with the id from another account is
        // taken for it.
        const owner = link.ownerAccountId ?? activeClient.getAccountId();
        const email = withConversation || folder
          ? await fetchEmailContent(activeClient, link.id, owner, { select: false })
          : await fetchEmailContent(activeClient, link.id, owner);
        if (folderLeft()) return;
        if (!email) {
          toast.error(t('deep_link.message_not_found'));
          return;
        }
        if (withConversation) {
          // The conversation of the link's account, not of the folder on screen.
          const source: EmailBlobContext = {
            client: activeClient, clientAccountId: useAuthStore.getState().activeAccountId ?? undefined,
            accountId: owner === activeClient.getAccountId() ? undefined : owner,
          };
          const conversation = await Promise.race([
            loadMvConversation(email, activeClient, source),
            new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), MV_CONVERSATION_WAIT_MS)),
          ]);
          if (folderLeft()) return;
          if (conversation !== undefined) {
            setMvConversationResult((prev) => conversation ? { emails: withLoadedBodies(conversation, email.threadId)(prev), source, threadId: email.threadId } : null);
            mvConversationSettledRef.current = {
              emailId: email.id, threadId: email.threadId, client: source.client, accountId: source.accountId,
            };
          }
        }
        if (withConversation || folder) emailStore.setState({ selectedEmail: email });
        if (!folder) showInOwningFolder(activeClient, email, owner);
        // A mention's notification: the conversation shows that note.
        if (link.note) requestNoteFocus(teamKey(useAuthStore.getState().activeAccountId ?? '', owner), email.id, link.note);
        if (link.fullscreen && !isMobile) {
          // The owning-folder branch above may have skipped selecting (the
          // folder was already current) - fullscreen needs the message open.
          selectEmail(email);
          setFullscreenReading(true);
        }
        if (isMobile) setActiveView('viewer');
        if (link.reply) {
          // A notification's Reply. The branch above may have skipped
          // selecting, and the reply has to wait for the message to be open.
          selectEmail(email);
          setPendingNotificationReply({ emailId: email.id, text: opts?.replyText ?? await consumePendingReplyText(email.id) });
        }
      } finally {
        if (opened.ownsLoading()) setLoadingEmail(false);
      }
      return;
    }

    // Conversation. One fetch serves both layouts: mobile opens the dedicated
    // conversation view, desktop opens the newest message of the thread (which
    // is what clicking a thread in the list does there).
    const openSeq = ++conversationOpenSeqRef.current;
    const source: EmailBlobContext = {
      client: activeClient, clientAccountId: useAuthStore.getState().activeAccountId ?? undefined,
      accountId: link.ownerAccountId,
    };
    setLoadingEmail(true);
    try {
      const threadEmails = await activeClient.getThreadEmails(link.id, link.ownerAccountId);
      if (openSeq !== conversationOpenSeqRef.current) return;
      const [group] = groupEmailsByThread(threadEmails);
      if (!group) {
        toast.error(t('deep_link.thread_not_found'));
        return;
      }
      if (isMobile) {
        showPhoneConversation(group, threadEmails, source);
      } else {
        // The own account when the link names none (as for a message).
        const owner = link.ownerAccountId ?? activeClient.getAccountId();
        const email = await fetchEmailContent(activeClient, group.latestEmail.id, owner);
        // The conversation needs a folder of its account open: the open
        // message is acted on in the account of the folder on screen.
        if (email) showInOwningFolder(activeClient, email, owner);
      }
    } catch (error) {
      if (openSeq !== conversationOpenSeqRef.current) return;
      console.error('Failed to open the linked conversation:', error);
      toast.error(t('mail_p2_desk.reader_failed'));
    } finally {
      setLoadingEmail(false);
    }
  };

  // Held in a ref rather than memoised: the handlers it calls (notably
  // handleMailboxSelect) are rebuilt every render and close over the client and
  // mailbox list, so a memoised copy would still be holding the empty
  // first-render ones by the time the session is up and the link is applied.
  const applyMailDeepLinkRef = useRef(applyMailDeepLink);
  applyMailDeepLinkRef.current = applyMailDeepLink;

  // Pro shell only: this MailApp stays mounted for the whole session, so the
  // mount-time consume below never sees a link that arrives later (an in-app
  // navigation ProInterfaceRedirect intercepts). Subscribe for live delivery.
  // Embedded-only: during a cold-load redirect the standard instance renders
  // briefly and must not steal the link parked for the Pro one.
  useEffect(() => {
    if (!isEmbedded || isFolderTab) return;
    return subscribePendingDeepLink('mail', (segments, search) => {
      const link = parseMailPath(segments, new URLSearchParams(search ?? window.location.search));
      if (link) void applyMailDeepLinkRef.current(link, { fromAddress: true });
    });
  }, [isEmbedded, isFolderTab]);
  return { deepLinkHandledRef, applyMailDeepLinkRef };
}
