"use client";

import { MV_CONVERSATION_WAIT_MS } from "@/components/mail/use-reader-conversation";
import { useRef, useEffect } from "react";
import { Email, Mailbox, type ThreadGroup } from "@/lib/jmap/types";
import { type MailDeepLink, messageLinkFolder, resolveFolderRef, isFolderLinkOpen, parseMailPath } from "@/lib/deep-links";
import { useAccountStore, waitForConnectedAccount } from "@/stores/account-store";
import { severalLogins } from "@/lib/sole-login";
import { toast } from "@/stores/toast-store";
import { useAuthStore } from "@/stores/auth-store";
import { currentStoreEpoch } from "@/lib/store-epoch";
import type { ComposerCloseOutcome } from "@/components/email/email-composer";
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
  isEmbedded: boolean;
  isMobile: boolean;
  mvConversationSettledRef: React.RefObject<{ emailId: string; threadId: string; client: IJMAPClient | null; accountId?: string | undefined; } | null>;
  readerConversationView: boolean;
  selectEmail: (email: Email | null) => void;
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
    beforeLeaveList?: (proceed: () => void | Promise<void>) => Promise<ComposerCloseOutcome>;
    closeComposerThen?: (proceed: () => void | Promise<void>) => Promise<ComposerCloseOutcome>;
    handleLinkedFolderSelect: (mailboxId: string, activeClient?: IJMAPClient) => Promise<void>;
    loadMvConversation: (ref: Email, fallback: IJMAPClient, source?: EmailBlobContext | undefined) => Promise<Email[] | null>;
    showListOnPhone: () => void;
    withLoadedBodies: (emails: Email[], threadId: string) => (prev: { emails: Email[]; source: EmailBlobContext; threadId: string; } | null) => Email[];
  };
}

/**
 * Links to a folder, a message or a conversation (#733): applying one, and the
 * Pro shell's links that arrive while the page is up.
 */
export function useMailDeepLinks({
  conversationOpenSeqRef, cursorOnly, fetchEmailContent, isEmbedded, isMobile,
  mvConversationSettledRef, readerConversationView, selectEmail, setActiveView,
  setFullscreenReading, setLoadingEmail, setMvConversationResult, setPendingNotificationReply,
  showPhoneConversation, switchAccount, t, later,
}: MailDeepLinksInput) {
  const emailStore = useEmailStoreApi();
  const isFolderTab = useIsFolderTab();
  const { beforeLeaveList, closeComposerThen, handleLinkedFolderSelect, loadMvConversation, showListOnPhone, withLoadedBodies } = later;
  // The page's newest, for a link that switched logins on the way: the one of
  // the render it started in still reads through the login before.
  const openFolderRef = useRef(handleLinkedFolderSelect);
  openFolderRef.current = handleLinkedFolderSelect;
  // Deep links (#733). Applies `/mail/folder|message|thread/<id>` - and the
  // legacy `?email=<id>` the push service worker used to emit - once the JMAP
  // session and the mailbox list are up. Runs at most once per mount: after
  // this, the URL is an output of the view (see buildMailUrl), not an input.
  const deepLinkHandledRef = useRef(false);
  // Counts links, so one still loading can tell that another one followed.
  const linkSeqRef = useRef(0);
  const mailAppMountedRef = useRef(false);
  useEffect(() => { mailAppMountedRef.current = true; return () => { mailAppMountedRef.current = false; }; }, []);
  /**
   * The folder to show behind a linked message, so "back" lands somewhere
   * useful: one that holds it, of the message's own JMAP account
   * (`accountId`). With none listed the list stays, unless it is another
   * login's: then the inbox.
   */
  const folderBehind = (activeClient: IJMAPClient, email: Email, accountId: string): string | undefined => {
    const { mailboxes, viewingAccountId } = emailStore.getState();
    const own = activeClient.getAccountId();
    const inAccount = mailboxes.filter((mb) => (mb.accountId ? mb.accountId === accountId : !mb.isShared && accountId === own));
    const holding = Object.keys(email.mailboxIds ?? {}).flatMap((id) => inAccount.find((mb) => mb.id === id || mb.originalId === id) ?? [])[0];
    return (holding ?? (viewingAccountId ? mailboxes.find((mb) => mb.role === 'inbox' && !mb.isShared) : undefined))?.id;
  };
  /** Whether the list shows this plain folder already. */
  const isFolderShown = (mailboxId: string) => {
    const state = emailStore.getState();
    return !state.viewingAccountId && isFolderLinkOpen(mailboxId, {
      selectedMailbox: state.selectedMailbox,
      isUnifiedView: state.isUnifiedView,
      isScheduledView: state.isScheduledView,
      selectedKeyword: state.selectedKeyword,
      hasSearch: !!state.searchQuery || !isFilterEmpty(state.searchFilters),
    });
  };
  /**
   * Opens a linked message and the folder behind it in one go: selecting a
   * folder closes the open message, and its list loads after. A folder
   * already on screen is left as it is.
   */
  const showLinkedMessage = (email: Email, folder: string | undefined, activeClient?: IJMAPClient) => {
    // A phone's conversation would cover the message.
    showListOnPhone();
    if (folder && !isFolderShown(folder)) void openFolderRef.current(folder, activeClient);
    selectEmail(email);
  };
  const applyMailDeepLink = async (link: MailDeepLink, opts?: { onLoad?: boolean; replyText?: string; fromAddress?: boolean }) => {
    // One that opens in a tab of its own takes nothing from the one before.
    const opensTab = isEmbedded && link.kind === 'message' && !link.folderRef;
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
    // Live deep links validate what is already known before closing a composer,
    // so a link to an unavailable login or missing folder says so without
    // disturbing an open draft.
    const switchesAccount = !!linkAccountId && linkAccountId !== useAuthStore.getState().activeAccountId;
    const gate = !opts?.onLoad && !opensTab
      ? (link.kind === 'folder' ? beforeLeaveList : closeComposerThen)
      : undefined;
    if (gate) {
      if (switchesAccount) {
        const startedOn = useAuthStore.getState().activeAccountId;
        const startedIn = captureOpenFolder(emailStore.getState);
        const startedWith = emailStore.getState().selectedEmail?.id ?? null;
        if (!(await waitForConnectedAccount(linkAccountId))) {
          toast.error(t('deep_link.account_unavailable'));
          return;
        }
        if (!mailAppMountedRef.current
          || useAuthStore.getState().activeAccountId !== startedOn
          || !startedIn.ownsLoading()
          || (emailStore.getState().selectedEmail?.id ?? null) !== (startedIn.stillOpen() ? startedWith : null)) return;
      }
      if (link.kind === 'folder') {
        const liveState = emailStore.getState();
        const targetClient = switchesAccount
          ? useAuthStore.getState().getClientForAccount(linkAccountId)
          : useAuthStore.getState().client;
        const targetFolders = switchesAccount
          ? [...(liveState.accountMailboxes[linkAccountId] ?? []), ...(liveState.accountSharedMailboxes[linkAccountId] ?? [])]
          : liveState.mailboxes;
        if (targetClient && targetFolders.length > 0) {
          const ownerId = link.ownerAccountId === targetClient.getAccountId() ? undefined : link.ownerAccountId;
          if (!resolveFolderRef(link.ref, targetFolders, ownerId)) {
            toast.error(t('deep_link.folder_not_found'));
            return;
          }
        }
      }
      const epoch = currentStoreEpoch();
      await gate(async () => {
        if (currentStoreEpoch() !== epoch) return;
        await applyDeepLinkAfterComposer(link, linkAccountId, opensTab, opts);
      });
      return;
    }
    await applyDeepLinkAfterComposer(link, linkAccountId, opensTab, opts);
  };

  const applyDeepLinkAfterComposer = async (
    link: MailDeepLink,
    linkAccountId: string | undefined,
    opensTab: boolean,
    opts?: { onLoad?: boolean; replyText?: string; fromAddress?: boolean },
  ) => {
    // The folder list before an account switch, if one happened: until the
    // new mailbox's folders arrive the store still holds these (or nothing).
    let switchedFrom: Mailbox[] | null = null;
    const linkSeq = opensTab ? linkSeqRef.current : ++linkSeqRef.current;
    const isNewest = () => linkSeq === linkSeqRef.current;
    const switchesAccount = !!linkAccountId && linkAccountId !== useAuthStore.getState().activeAccountId;
    if (switchesAccount) {
      const startedOn = useAuthStore.getState().activeAccountId;
      const startedIn = captureOpenFolder(emailStore.getState);
      const startedWith = emailStore.getState().selectedEmail?.id ?? null;
      // The login may still be reconnecting - a tapped notification reopens
      // the app and the logins come back one at a time - so wait for it
      // rather than calling a late mailbox unavailable.
      if (!(await waitForConnectedAccount(linkAccountId))) {
        toast.error(t('deep_link.account_unavailable'));
        return;
      }
      // The user moved on while the login reconnected: don't pull them away.
      // A folder that went away by itself has closed its message.
      if (!mailAppMountedRef.current || !isNewest()
        || useAuthStore.getState().activeAccountId !== startedOn
        || !startedIn.ownsLoading()
        || (emailStore.getState().selectedEmail?.id ?? null) !== (startedIn.stillOpen() ? startedWith : null)) return;
      switchedFrom = emailStore.getState().mailboxes;
      // A phone's conversation is the login's that is left.
      showListOnPhone();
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
      await openFolderRef.current(mailboxId, activeClient);
      return;
    }

    if (link.kind === 'message') {
      // In the Pro shell a message permalink opens as its own fullscreen
      // email tab - the tab body fetches the message and retitles itself.
      // An address that names a folder is the Mail tab's own view state
      // instead (a reload of it, mailTabPath): the message is restored in
      // the reader beside the list, as in the standard layout (#2239).
      if (opensTab) {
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
      const mailboxesReady = switchedFrom ? freshMailboxes(switchedFrom) : null;
      const folder = link.folderRef
        ? messageLinkFolder(
          link,
          mailboxesReady ? await mailboxesReady : emailStore.getState().mailboxes,
          activeClient.getAccountId(),
        )
        : null;
      if (folder && !isFolderShown(folder)) void openFolderRef.current(folder, activeClient);
      // Left before the message is in, the folder takes it along, unless it went away by itself.
      // A link that names none brings its folder below.
      const opened = captureOpenFolder(emailStore.getState);
      const loginId = useAuthStore.getState().activeAccountId;
      const left = () => !isNewest() || useAuthStore.getState().activeAccountId !== loginId || (!!folder && !opened.ownsLoading());
      setLoadingEmail(true);
      try {
        // With the conversation in the reader, the message waits for it, as on
        // a click: shown alone first, it would move down once it came.
        const withConversation = readerConversationView && !cursorOnly;
        // A link without an owner is to the login's own account: the store
        // is told so, or a listed row with the id from another account is
        // taken for it.
        const owner = link.ownerAccountId ?? activeClient.getAccountId();
        const email = await fetchEmailContent(activeClient, link.id, owner, { select: false });
        if (left()) return;
        if (!email) {
          toast.error(t('deep_link.message_not_found'));
          return;
        }
        if (withConversation) {
          // The conversation of the link's account, not of the folder on screen.
          const source: EmailBlobContext = {
            client: activeClient, clientAccountId: loginId ?? undefined,
            accountId: owner === activeClient.getAccountId() ? undefined : owner,
          };
          const conversation = await Promise.race([
            loadMvConversation(email, activeClient, source),
            new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), MV_CONVERSATION_WAIT_MS)),
          ]);
          if (left()) return;
          if (conversation !== undefined) {
            setMvConversationResult((prev) => conversation ? { emails: withLoadedBodies(conversation, email.threadId)(prev), source, threadId: email.threadId } : null);
            mvConversationSettledRef.current = {
              emailId: email.id, threadId: email.threadId, client: source.client, accountId: source.accountId,
            };
          }
        }
        let behind = folder && opened.stillOpen() ? undefined : folderBehind(activeClient, email, owner);
        if (!folder && mailboxesReady && (!behind || emailStore.getState().mailboxes === switchedFrom)) {
          await mailboxesReady;
          if (left()) return;
          behind = folderBehind(activeClient, email, owner);
        }
        showLinkedMessage(email, behind, activeClient);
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
        if (isNewest() && opened.ownsLoading()) setLoadingEmail(false);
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
    const opened = captureOpenFolder(emailStore.getState);
    const left = () => !isNewest() || openSeq !== conversationOpenSeqRef.current
      || (useAuthStore.getState().activeAccountId ?? undefined) !== source.clientAccountId;
    const mailboxesReady = switchedFrom ? freshMailboxes(switchedFrom) : null;
    setLoadingEmail(true);
    try {
      const threadEmails = await activeClient.getThreadEmails(link.id, link.ownerAccountId);
      if (left()) return;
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
        const email = await fetchEmailContent(activeClient, group.latestEmail.id, owner, { select: false });
        if (left()) return;
        if (email) {
          let behind = folderBehind(activeClient, email, owner);
          if (mailboxesReady && (!behind || emailStore.getState().mailboxes === switchedFrom)) {
            await mailboxesReady;
            if (left()) return;
            behind = folderBehind(activeClient, email, owner);
          }
          showLinkedMessage(email, behind, activeClient);
        }
      }
    } catch (error) {
      if (left()) return;
      console.error('Failed to open the linked conversation:', error);
      toast.error(t('mail_p2_desk.reader_failed'));
    } finally {
      if (isNewest() && opened.ownsLoading()) setLoadingEmail(false);
    }
  };

  // Held in a ref rather than memoised: the handlers it calls (notably
  // handleLinkedFolderSelect) are rebuilt every render and close over the client and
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
