"use client";

import { useEffect, useRef, useCallback, useState } from "react";
import { emailKeyFor } from "@/lib/thread-utils";
import { type NavSnapshot, useBrowserNavigation } from "@/hooks/use-browser-navigation";
import { useAuthStore } from "@/stores/auth-store";
import { registerProMailRestore, useProMailPlaceStore } from "@/stores/pro-mail-place-store";
import { soleLogin, severalLogins } from "@/lib/sole-login";
import { SCHEDULED_MAILBOX_ID, appPath, buildMailPath } from "@/lib/deep-links";
import { debug } from "@/lib/debug";
import { captureOpenFolder, noList } from "@/stores/email/list-requests";
import { resolveEmailBlobContext, emailLinkSource } from "@/stores/email/routing";
import { useProInterfaceActive } from "@/components/pro/pro-interface-redirect";
import { crossViewForId, UNIFIED_ROLE_BY_ID, type Email, type ThreadGroup, type Mailbox } from "@/lib/jmap/types";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { type ActiveView } from "@/stores/ui-store";
import { type ComposerRequestClose } from "@/components/email/email-composer";
import { useEmailStoreApi, useIsFolderTab } from "@/hooks/use-email-store-api";

export interface MailHistoryInput {
  activeAccountId: string | null;
  activeEmails: Email[];
  client: IJMAPClient | null;
  closePhoneConversation: () => void;
  /** The open composer's own close: it keeps the draft and says so. */
  composerRequestCloseRef: { current: ComposerRequestClose | null };
  conversationThread: ThreadGroup | null;
  cursorOnly: boolean;
  delayedSendSupported: boolean;
  emails: Email[];
  fetchEmails: (client: IJMAPClient, mailboxId?: string | undefined, opts?: { background?: boolean | undefined; } | undefined) => Promise<void>;
  fetchScheduledEmails: (client: IJMAPClient) => Promise<void>;
  isAuthenticated: boolean;
  isEmbedded: boolean;
  /** Going back to the list leaves the message's row marked. */
  keepsRow: boolean;
  setCursorOnly: (cursorOnly: boolean) => void;
  /** What shows may change again at once: nothing is noted yet. */
  settling: boolean;
  mailboxes: Mailbox[];
  selectEmail: (email: Email | null) => void;
  selectMailbox: (mailboxId: string) => void;
  selectedEmail: Email | null;
  selectedMailbox: string;
  setActiveView: (view: ActiveView) => void;
  setScheduledView: (isScheduledView: boolean, accountScope?: string | null | undefined) => void;
  setShowComposer: React.Dispatch<React.SetStateAction<boolean>>;
  setSidebarOpen: (open: boolean) => void;
  showComposer: boolean;
  sidebarOpen: boolean;
  /** The page is still applying the link it was loaded on: the address stays as loaded. */
  startLinkPending: boolean;
  viewingAccountId: string | null;
}

/**
 * The address and the browser's history: what a Back or Forward restores, the
 * address of the view, and fullscreen reading.
 */
export function useMailHistory({
  activeAccountId, activeEmails, client, closePhoneConversation, conversationThread, cursorOnly, delayedSendSupported, emails,
  fetchEmails, fetchScheduledEmails, isAuthenticated, isEmbedded, keepsRow, setCursorOnly, settling, mailboxes, selectEmail,
  selectMailbox, selectedEmail, selectedMailbox, setActiveView, setScheduledView, setShowComposer,
  composerRequestCloseRef, setSidebarOpen, showComposer, sidebarOpen, startLinkPending, viewingAccountId,
}: MailHistoryInput) {
  const emailStore = useEmailStoreApi();
  // The shell's history goes to the Mail tab. A folder's own tab only comes to the front.
  const isFolderTab = useIsFolderTab();
  const isMailTab = isEmbedded && !isFolderTab;
  // Browser back / forward integration. The restore handler reads the
  // latest values from a ref so we don't have to recreate the callback on
  // every render (and so the popstate listener is never stale).
  const navRestoreStateRef = useRef({
    client,
    delayedSendSupported,
    emails,
    selectedMailbox,
    keepsRow,
    // The open message: a row that is only marked is none.
    selectedEmailId: null as string | null,
    selectedEmailKey: null as string | null,
    conversationThreadId: null as string | null,
  });
  navRestoreStateRef.current.client = client;
  navRestoreStateRef.current.delayedSendSupported = delayedSendSupported;
  navRestoreStateRef.current.emails = activeEmails;
  navRestoreStateRef.current.selectedMailbox = selectedMailbox;
  navRestoreStateRef.current.keepsRow = keepsRow;
  navRestoreStateRef.current.selectedEmailId = selectedEmail && !cursorOnly ? selectedEmail.id : null;
  navRestoreStateRef.current.selectedEmailKey = selectedEmail && !cursorOnly ? emailKeyFor(selectedEmail) : null;
  navRestoreStateRef.current.conversationThreadId = conversationThread?.threadId ?? null;

  const navRestoreSeqRef = useRef(0);
  const handleNavRestore = useCallback(async (state: NavSnapshot) => {
    const ctx = navRestoreStateRef.current;
    let restoredEmails = ctx.emails;
    // A restore waits for its folder and message. Another Back or Forward,
    // or a folder or message picked meanwhile, is what the user wants now:
    // the restore stops there instead of overriding it when its answer comes.
    const restoreSeq = ++navRestoreSeqRef.current;
    const openNow = () => {
      const { selectedEmail: email } = emailStore.getState();
      return email ? emailKeyFor(email) : null;
    };
    const shownNow = () => ({ folder: captureOpenFolder(emailStore.getState), email: openNow() });
    const stillWanted = (before: ReturnType<typeof shownNow>) =>
      restoreSeq === navRestoreSeqRef.current && before.folder.stillOpen() && openNow() === before.email;

    // Restore sidebar overlay state.
    setSidebarOpen(state.sidebarOpen);

    // Close the composer the way its X does: it keeps the draft and says so.
    // The entry's view comes only once it has closed: it stays open when its
    // draft can't be saved, and a phone would have it out of sight.
    let entryView: "list" | "viewer" | null = null;
    let composerClosed = true;
    const showEntryView = () => { if (composerClosed && entryView && restoreSeq === navRestoreSeqRef.current) setActiveView(entryView); };
    if (!state.composerOpen) {
      const requestClose = composerRequestCloseRef.current;
      if (requestClose) {
        composerClosed = false;
        requestClose(() => {
          composerClosed = true;
          showEntryView();
        });
      } else setShowComposer(false);
    }

    // An entry's folder, message and conversation belong to the login it was
    // taken in: through any other login the same ids are other things. One
    // taken in another login than the one on screen (the login was switched
    // since) brings back none of them, and one that names no login only
    // where a single login can own it.
    const shownLogin = emailStore.getState().viewingAccountId ?? useAuthStore.getState().activeAccountId ?? null;
    const entryIsShownLogins = state.login !== undefined
      ? (state.login ?? null) === shownLogin
      : !shownLogin || soleLogin() === shownLogin;
    if (!entryIsShownLogins) return;
    if (state.fullscreen) setFullscreenReading(true);

    // Derive the mobile view from the saved snapshot. The view is a
    // function of which content the user is looking at: an email, a
    // thread, the composer, or the bare list.
    const derivedView: "list" | "viewer" =
      state.emailId || state.threadId || state.composerOpen ? "viewer" : "list";
    entryView = derivedView;
    showEntryView();

    // Restore mailbox selection. selectMailbox clears the current email,
    // which is fine because we re-apply the saved email below.
    if (state.mailboxId === SCHEDULED_MAILBOX_ID) {
      if (!ctx.client || !ctx.delayedSendSupported) {
        setScheduledView(false);
        selectEmail(null);
        return;
      }
      setScheduledView(true);
      selectMailbox(SCHEDULED_MAILBOX_ID);
      selectEmail(null);
      if (ctx.client) {
        const before = shownNow();
        try {
          await fetchScheduledEmails(ctx.client);
          restoredEmails = emailStore.getState().scheduledEmails;
        } catch (error) {
          debug.error('Failed to fetch scheduled emails on history restore:', error);
        }
        if (!stillWanted(before)) return;
      }
    } else if (state.mailboxId && state.mailboxId !== ctx.selectedMailbox) {
      setScheduledView(false);
      selectMailbox(state.mailboxId);
      // selectMailbox clears both virtual scopes. Resolve the saved one
      // before fetching or the aggregate loader keeps the previous list.
      const crossView = crossViewForId(state.mailboxId) ?? null;
      const unifiedRole = Object.hasOwn(UNIFIED_ROLE_BY_ID, state.mailboxId)
        ? UNIFIED_ROLE_BY_ID[state.mailboxId] : null;
      if (crossView || unifiedRole) {
        emailStore.setState({
          isUnifiedView: true, crossView, unifiedRole,
          ...noList(),
        });
        restoredEmails = [];
      }
      if (ctx.client) {
        const before = shownNow();
        try {
          await fetchEmails(ctx.client, state.mailboxId);
        } catch (error) {
          debug.error('Failed to fetch emails on history restore:', error);
        }
        if (!stillWanted(before)) return;
        // A plain folder's message is asked for below, in its account: the rows held are the folder's before.
        restoredEmails = crossView || unifiedRole ? emailStore.getState().emails : [];
      }
    }

    // Restore conversation thread (mobile only). We can clear it directly,
    // but reopening requires the thread group; if the user pressed forward
    // to return to a thread, we silently skip - back navigation always works.
    if ((state.threadId ?? null) !== ctx.conversationThreadId) {
      if (state.threadId === null) closePhoneConversation();
    }

    // Restore email selection. By the row's key where the entry has one: in
    // a list that mixes accounts the id alone can be another account's row.
    const entryKey = state.emailKey ?? null;
    const alreadyOpen = entryKey !== null ? entryKey === ctx.selectedEmailKey : state.emailId === ctx.selectedEmailId;
    if (!alreadyOpen) {
      const open = (email: Email) => {
        const marked = emailStore.getState().selectedEmail;
        if (!marked || emailKeyFor(marked) !== emailKeyFor(email)) selectEmail(email);
        setCursorOnly(false);
      };
      if (state.emailId === null) {
        if (ctx.keepsRow && emailStore.getState().selectedEmail) setCursorOnly(true);
        else selectEmail(null);
      } else {
        // Try the in-memory list first; the existing useEffect will fetch
        // body content if it's missing.
        const found = restoredEmails.find(e => (entryKey !== null ? emailKeyFor(e) === entryKey : e.id === state.emailId));
        if (found) {
          open(found);
        } else if (ctx.client && !emailStore.getState().isUnifiedView && (entryKey === null || entryKey === state.emailId)) {
          // Email isn't in the current list (e.g. mailbox just changed).
          // Fetch it directly, where the list is read: through the login
          // browsed, in the account of the folder restored above. A row of
          // a list that mixes accounts is not asked for by its id alone.
          try {
            const { client: source, accountId } = resolveEmailBlobContext(emailStore.getState, null, ctx.client);
            const before = shownNow();
            const fullEmail = source ? await source.getEmail(state.emailId, accountId) : null;
            if (fullEmail && stillWanted(before)) open(fullEmail);
          } catch (error) {
            debug.error('Failed to fetch email on history restore:', error);
          }
        }
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Permalink for a nav snapshot (#733), so the address bar always points at
  // what the user is looking at. Suppressed inside the Pro shell: there the
  // route is /pro and the tab strip owns the URL.
  const proInterfaceActive = useProInterfaceActive();
  // Fullscreen reading (#733): a `?view=fullscreen` message permalink - what a
  // mail dragged out into a new browser tab opens as - shows the message
  // alone, with the folder sidebar and list panes hidden. Cleared when the
  // message is closed, which reveals the normal layout.
  const [fullscreenReading, setFullscreenReading] = useState(false);

  const buildMailUrl = useCallback((state: NavSnapshot) => {
    if (isEmbedded || proInterfaceActive) return null;
    const open = emailStore.getState().selectedEmail;
    const shown = open && (open.id === state.emailId || (!!state.threadId && open.threadId === state.threadId)) ? open : null;
    // The shared account of the open message, so a reload opens it again
    // (#1351). A message of another login is left out: a reload must not
    // switch the login, and through the active one its id names another
    // message.
    const source = shown ? emailLinkSource(emailStore.getState, shown) : null;
    const activeLogin = useAuthStore.getState().activeAccountId;
    // The login the message or conversation is read through: the open
    // message's, else the login browsed.
    const linkLogin = source?.loginId ?? emailStore.getState().viewingAccountId ?? activeLogin;
    const otherLogin = !!linkLogin && linkLogin !== activeLogin;
    // With several logins signed in the address says whose message it is, as
    // a reload opens nothing from one that does not. A single login's
    // address stays as short as it was.
    const namesLogin = severalLogins() && !otherLogin && !!(state.emailId || state.threadId);
    return appPath(
      buildMailPath(
        {
          mailboxId: state.mailboxId,
          emailId: otherLogin ? null : state.emailId,
          threadId: otherLogin ? null : state.threadId,
          loginId: namesLogin ? linkLogin : null,
          ownerAccountId: source && !otherLogin ? source.ownerAccountId : null,
          // Keep the marker while fullscreen is active, so reloading the dragged-out
          // tab reopens the message fullscreen instead of in the normal layout.
          fullscreen: fullscreenReading,
        },
        emailStore.getState().mailboxes,
      ),
    );
  }, [emailStore, isEmbedded, proInterfaceActive, fullscreenReading]);

  // Not before the link the page was loaded on is applied: the folder and
  // message on screen until then are not the link's yet, and the address
  // would show them in between. Turned on with the linked message open, the
  // first entry is its folder's list and the message is pushed on top.
  const placeKnown = isAuthenticated && mailboxes.length > 0 && !startLinkPending;
  const place = {
    mailboxId: selectedMailbox,
    emailId: cursorOnly ? null : (selectedEmail?.id ?? null),
    // Whose folder and message the entry names (see handleNavRestore).
    login: viewingAccountId ?? activeAccountId ?? null,
    emailKey: selectedEmail && !cursorOnly ? emailKeyFor(selectedEmail) : null,
  };
  // In the Pro shell the shell has the history (hooks/use-pro-history.ts): this tab
  // says where it is, and goes where it is sent.
  const { mailboxId, emailId, login, emailKey } = place;
  useEffect(() => {
    if (!isMailTab || !placeKnown || settling) return;
    useProMailPlaceStore.getState().setPlace({ mailboxId, emailId, login, emailKey });
  }, [isMailTab, placeKnown, settling, mailboxId, emailId, login, emailKey]);
  useEffect(() => {
    if (!isMailTab) return;
    const stop = registerProMailRestore(handleNavRestore);
    return () => {
      stop();
      useProMailPlaceStore.getState().setPlace(null);
    };
  }, [isMailTab, handleNavRestore]);
  useBrowserNavigation({
    ...place,
    threadId: conversationThread?.threadId ?? null,
    composerOpen: showComposer,
    sidebarOpen,
    onRestore: handleNavRestore,
    enabled: placeKnown && !settling,
    owner: !isEmbedded,
    buildUrl: buildMailUrl,
  });
  return { proInterfaceActive, fullscreenReading, setFullscreenReading };
}
