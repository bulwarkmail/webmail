"use client";

import { useShallow } from "zustand/react/shallow";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useEffect, useState, useRef } from "react";
import { Email, Mailbox } from "@/lib/jmap/types";
import type { UnifiedAccountClient } from "@/lib/unified-mailbox";
import { connectedAccountsGrew } from "@/lib/unified-mailbox";
import { useSettingsStore } from "@/stores/settings-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useEmailStore } from "@/stores/email-store";
import { pendingInitialData } from "@/stores/email/folder-list";
import { invalidateUnifiedMailboxes } from "@/stores/email/account-clients";
import { captureViewToken } from "@/stores/email/list-requests";
import { subscribePushStateChanges } from "@/lib/push-events";
import { createMailPushListener } from "@/lib/mail-push-listener";
import { useAuthStore } from '@/stores/auth-store';
import { debug } from "@/lib/debug";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { preloadEmailViewer } from "@/components/mail/mail-reader";
import { useEmailStoreApi, useIsFolderTab } from "@/hooks/use-email-store-api";
import { mailboxesInView } from "@/stores/email/routing";

/** The unified views list every login's mail, so a background login's push reaches the list (#1350). */
const UNIFIED_LIST_PUSH = {
  isUnifiedView: () => useEmailStore.getState().isUnifiedView,
  refreshList: () => {
    const active = useAuthStore.getState().client;
    return active ? useEmailStore.getState().refreshCurrentMailbox(active) : undefined;
  },
};

interface UseMailDataSyncOptions {
  activeAccountId: string | null;
  buildPopulatedUnifiedAccounts: () => Promise<UnifiedAccountClient[]>;
  client: IJMAPClient | null;
  /** The connected logins' ids, sorted and joined: changes when one joins or leaves. */
  connectedAccountsSignature: string;
  emails: Email[];
  enableUnifiedMailbox: boolean;
  includeGroupInUnified: boolean;
  isAuthenticated: boolean;
  isEmbedded: boolean;
  mailboxes: Mailbox[];
  showCrossAll: boolean;
  showCrossStarred: boolean;
  showCrossUnread: boolean;
  unifiedCrossAccount: boolean;
  /** This view loads the folders and follows the pushes for the page (useMailDuty). Without it, only its own list. */
  onDuty: boolean;
  /** The shared accounts left out of the unified mailbox, as JSON. */
  unifiedExclusions: string;
}

/**
 * Keeping the mail on screen loaded: the first fetch for a client (folders,
 * quota, the open folder's list, tag counts), warming the reader's and
 * composer's code once the rows are drawn, the push changes the page handles
 * while it is mounted, and the unified views' counts and lists as logins
 * join. The effects run in this order, as they always did.
 */
export function useMailDataSync(page: UseMailDataSyncOptions) {
  const emailStore = useEmailStoreApi();
  const {
    activeAccountId, buildPopulatedUnifiedAccounts, client, connectedAccountsSignature, emails, enableUnifiedMailbox, includeGroupInUnified, isAuthenticated, isEmbedded, mailboxes, onDuty, showCrossAll, showCrossStarred, showCrossUnread, unifiedCrossAccount, unifiedExclusions,
  } = page;
  const isFolderTab = useIsFolderTab();
  const {
    fetchMailboxes, fetchEmails, fetchQuota, fetchTagCounts, refreshScheduledMetadata, handleStateChange,
    refreshUnifiedCounts, refreshCrossCounts, fetchUnifiedEmails: fetchUnifiedEmailsAction,
    fetchCrossView: fetchCrossViewAction,
  } = useEmailStore(useShallow((state) => ({
    fetchMailboxes: state.fetchMailboxes, fetchEmails: state.fetchEmails, fetchQuota: state.fetchQuota,
    fetchTagCounts: state.fetchTagCounts, refreshScheduledMetadata: state.refreshScheduledMetadata,
    handleStateChange: state.handleStateChange, refreshUnifiedCounts: state.refreshUnifiedCounts,
    refreshCrossCounts: state.refreshCrossCounts, fetchUnifiedEmails: state.fetchUnifiedEmails,
    fetchCrossView: state.fetchCrossView,
  })));

  const initialMailLoadClientRef = useRef<object | null>(null);
  // Whether the bootstrap fetch for the default mailbox has landed. Deep links
  // wait for it so their folder switch isn't overwritten (#733).
  const [initialMailLoadDone, setInitialMailLoadDone] = useState(false);
  // Fallback fetch for paths that didn't go through login()'s prefetch
  // (notably checkAuth on page refresh). Settings pages can also prefill
  // mailboxes without emails, so bootstrap emails once per client when the
  // mail route mounts even if mailbox data is already present.
  useEffect(() => {
    if (!isAuthenticated || !client) {
      initialMailLoadClientRef.current = null;
      setInitialMailLoadDone(false);
      return;
    }

    if (!onDuty || initialMailLoadClientRef.current === client) return;
    initialMailLoadClientRef.current = client;

    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const loadData = async (attempt = 1) => {
      try {
        // login() is already loading mailboxes, quota, this folder's page and
        // the tag counts for this client: wait for that instead of asking for
        // all of it again.
        const inFlight = attempt === 1 ? pendingInitialData(client) : undefined;
        if (inFlight) {
          if (inFlight !== 'done') await inFlight.catch(() => {});
          if (cancelled) return;
          if (emailStore.getState().mailboxes.length > 0) {
            void refreshScheduledMetadata(client, { skipPrune: true });
            setInitialMailLoadDone(true);
            return;
          }
        }
        const beforeState = emailStore.getState();
        const accountId = client.getAccountId?.();
        const streamLive = !!client.isPushStreamLive?.();
        const mailboxUnchanged = streamLive
          && beforeState.mailboxes.length > 0
          && !!accountId
          && !!beforeState.mailboxSyncStates[accountId]
          && beforeState.mailboxSyncStates[accountId] === client.getKnownState?.('Mailbox');
        const needsMailboxes = beforeState.mailboxes.length === 0;
        if (!mailboxUnchanged) {
          // Quota only feeds the sidebar meter - never gate the list on it.
          void fetchQuota(client);
          if (needsMailboxes) {
            await fetchMailboxes(client);
          } else {
            // Mailboxes came from the boot snapshot (or a settings page
            // prefill): refresh names/counts in the background instead of
            // gating first paint on the round trip.
            void fetchMailboxes(client);
          }
        }

        const state = emailStore.getState();
        const selectedMailboxId = state.selectedMailbox;

        if (state.mailboxes.length === 0 && attempt <= 5 && !cancelled) {
          const delay = Math.min(1000 * attempt, 5000);
          debug.log('jmap', `[Mailbox] No mailboxes returned (attempt ${attempt}), retrying in ${delay}ms`);
          retryTimer = setTimeout(() => loadData(attempt + 1), delay);
          return;
        }

        // Scheduled-send metadata only annotates rows and re-annotates the
        // live list when it lands, so it must not gate the first mail fetch
        // with its own serial round trips.
        void refreshScheduledMetadata(client, { skipPrune: true });

        // A folder's own tab loads its list below, once its login's folders are there.
        if (isFolderTab) {
          fetchTagCounts(client);
          return;
        }

        const selectedMb = state.mailboxes.find((mb) => mb.id === selectedMailboxId);
        const emailUnchanged = streamLive
          && state.emails.length > 0
          && !!accountId
          && !selectedMb?.isShared
          && !!state.emailListSync
          && (!selectedMailboxId || state.emailListSync.mailboxId === selectedMailboxId)
          && (!state.emailListSync.accountId || state.emailListSync.accountId === accountId)
          && state.emailListSync.state === client.getKnownState?.('Email', accountId);

        if (!(mailboxUnchanged && emailUnchanged)) {
          // Fetch emails for the selected mailbox. If the list is already
          // populated (an account switch
          // restored a cached snapshot, or login prefetched it), refresh in the
          // background so the visible mail doesn't flash a loading overlay; only
          // a genuine empty first load shows the skeleton.
          const background = state.emails.length > 0;
          if (!emailUnchanged) {
            if (selectedMailboxId) {
              await fetchEmails(client, selectedMailboxId, { background });
            } else {
              await fetchEmails(client, undefined, { background });
            }
          }

          fetchTagCounts(client);
        }
        // The list for the default mailbox has landed. A deep link that needs
        // to switch folders waits for this: fetchEmails replaces the list
        // wholesale, so a link applied mid-bootstrap would be overwritten by
        // this fetch a moment later (#733).
        setInitialMailLoadDone(true);
      } catch (error) {
        console.error('Error loading email data:', error);
        initialMailLoadClientRef.current = null;
        // Still release the deep link - it does its own fetching, and is the
        // user's actual destination.
        setInitialMailLoadDone(true);
      }
    };
    loadData();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [isAuthenticated, client, onDuty, isFolderTab, emailStore, fetchMailboxes, fetchEmails, fetchQuota, fetchTagCounts, refreshScheduledMetadata]);

  // A folder's own tab: the folder's list, when its login has its folders. A shared one is
  // only known by them. Another active login changes nothing here (createTabEmailStore).
  const foldersKnown = useEmailStore((state) => isFolderTab && mailboxesInView(state).length > 0);
  const hasClient = !!client;
  useEffect(() => {
    if (!isFolderTab || !foldersKnown || !hasClient) return;
    const { client: activeClient } = useAuthStore.getState();
    if (!activeClient) return;
    void fetchEmails(activeClient, emailStore.getState().selectedMailbox).finally(() => setInitialMailLoadDone(true));
    // Once: from then on the pushes keep it current.
  }, [isFolderTab, foldersKnown, hasClient, emailStore, fetchEmails]);

  // Warm the code-split viewer/composer chunks once the browser is idle so the
  // first message open or compose click doesn't wait on a chunk fetch. Only
  // once signed in: a visitor on the way to the login form would otherwise
  // download and run the whole editor while that form renders. And only once
  // the first rows are drawn: the wait for the list is idle too, and the
  // viewer's code landing then held the rows up. An empty folder warms later.
  const hasRows = emails.length > 0;
  useEffect(() => {
    if (!isAuthenticated) return;
    const warm = () => {
      preloadEmailViewer().catch(() => { /* tried again when the reader mounts */ });
    };
    if (!hasRows) {
      const id = setTimeout(warm, 5000);
      return () => clearTimeout(id);
    }
    let idle = 0;
    // After the frame that shows the rows.
    const frame = requestAnimationFrame(() => {
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(warm);
      else idle = window.setTimeout(warm, 1500);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle);
      else clearTimeout(idle);
    };
  }, [isAuthenticated, hasRows]);

  // Push notifications: the bindings live at the app level
  // (components/providers/push-bindings-host.tsx) so other pages get changes
  // too (#1349). The mail view handles them while it is mounted.
  // Handlers are read at event time, so the subscription never holds a stale
  // closure and never has to be re-created because a callback changed identity.
  const pushHandlersRef = useRef({ handleStateChange, invalidateUnifiedMailboxes, buildPopulatedUnifiedAccounts, refreshCrossCounts, refreshUnifiedCounts, ...UNIFIED_LIST_PUSH });
  pushHandlersRef.current = { handleStateChange, invalidateUnifiedMailboxes, buildPopulatedUnifiedAccounts, refreshCrossCounts, refreshUnifiedCounts, ...UNIFIED_LIST_PUSH };
  useEffect(() => (onDuty ? subscribePushStateChanges(createMailPushListener(() => pushHandlersRef.current)) : undefined), [onDuty]);

  // Refresh the automatic folder list even when the optional All mail row is off.
  const hideUnsubscribed = useSettingsStore(s => s.hideUnsubscribedFolders);
  const allowFolders = usePolicyStore(s => s.isFeatureEnabled('unifiedCrossAccountEnabled') && s.isFeatureEnabled('crossAllViewEnabled'));

  // Keep unified mailbox counts in sync when the feature is enabled and more
  // than one account is connected. Runs whenever the set of connected accounts
  // or the primary account's mailboxes change (a proxy for "something worth
  // recounting happened"). The Pro shell always renders the unified mailbox
  // regardless of the user setting, so refresh when embedded too.
  useEffect(() => {
    const anyCross = showCrossUnread || showCrossStarred || showCrossAll;
    if (!onDuty || (!enableUnifiedMailbox && !isEmbedded && !anyCross)) return;
    if (!isAuthenticated || !client) return;
    buildPopulatedUnifiedAccounts().then((built) => {
      const hasGroupEntry = built.some((b) => b.isShared);
      if (anyCross) refreshCrossCounts(built);
      if (built.length < 2 && !hasGroupEntry && !isEmbedded) return;
      refreshUnifiedCounts(built);
    });
  }, [onDuty, hideUnsubscribed, allowFolders, enableUnifiedMailbox, includeGroupInUnified, unifiedExclusions, unifiedCrossAccount, activeAccountId, isEmbedded, isAuthenticated, client, mailboxes, connectedAccountsSignature, buildPopulatedUnifiedAccounts, refreshUnifiedCounts, refreshCrossCounts, showCrossUnread, showCrossStarred, showCrossAll]);

  // Refetch the open unified/cross list whenever an account joins the connected
  // set. Only growth matters - a shrink (sign-out, disconnect) is already
  // handled by the flows that cause it, and refetching there would fight them.
  // A shared account left out of the unified mailbox or taken back in reloads
  // the list too.
  const previousConnectedAccountsRef = useRef<string | null>(null);
  const previousExclusionsRef = useRef(unifiedExclusions);
  useEffect(() => {
    const previous = previousConnectedAccountsRef.current;
    previousConnectedAccountsRef.current = connectedAccountsSignature;
    const exclusionsChanged = previousExclusionsRef.current !== unifiedExclusions;
    previousExclusionsRef.current = unifiedExclusions;
    if (!connectedAccountsGrew(previous, connectedAccountsSignature) && !exclusionsChanged) return;
    if (!isAuthenticated || !client) return;

    // Read the view at fire time: this effect is keyed on the account set, not
    // on the view, so the deps stay free of fast-changing state.
    const state = emailStore.getState();
    if (!state.isUnifiedView) return;
    const { unifiedRole, crossView } = state;
    if (!unifiedRole && !crossView) return;
    // An active search owns the list; re-running a browse fetch under it would
    // replace the user's results with the folder contents.
    if (state.searchQuery || !isFilterEmpty(state.searchFilters)) return;

    const isSameView = captureViewToken(emailStore.getState);
    void buildPopulatedUnifiedAccounts()
      .then((populated) => {
        // The user left the view while the accounts loaded (#1102).
        if (!isSameView()) return;
        return unifiedRole
          ? fetchUnifiedEmailsAction(populated, unifiedRole)
          : fetchCrossViewAction(populated, crossView!);
      })
      .catch(() => { /* per-account failures surface through unifiedErrors */ });
  }, [emailStore, connectedAccountsSignature, unifiedExclusions, isAuthenticated, client, buildPopulatedUnifiedAccounts, fetchUnifiedEmailsAction, fetchCrossViewAction]);

  return {
    initialMailLoadDone,
  };
}
