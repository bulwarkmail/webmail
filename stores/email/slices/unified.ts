import { setForThisLogin } from "@/stores/email/list-requests";
import { captureEmailListQuery } from "@/stores/email/list-requests";
import { withNewRows } from "@/stores/email/row-patches";
import { emailKeyFor } from "@/lib/thread-utils";
import { IncompleteDeleteError } from "@/lib/jmap/delete-error";
import type { Email, Mailbox, UnifiedMailboxRole } from "@/lib/jmap/types";
import { useSettingsStore, getMessageListOrderFor } from "@/stores/settings-store";
import { emailHooks } from "@/lib/plugin-hooks";
import { positionsByAccount, fetchUnifiedEmails, fetchCrossViewEmails, resolveJmapTarget, unifiedEmptyTargets, type UnifiedAccountClient } from "@/lib/unified-mailbox";
import { useAuthStore } from "@/stores/auth-store";
import { beginEmailListRequest } from "@/stores/email/list-requests";
import { prepareFetchedRows } from "@/stores/email/scheduled";
import { cancelEmailSearch } from "@/stores/email/search-results";
import type { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";
import { projectUnifiedCounts } from "@/stores/email/unified-projection";
import { loginClient } from "@/stores/email/routing";
import { unifiedTeamFilterFor } from "@/stores/email/folder-list";
import { errorMessage } from "@/lib/error-message";

/**
 * The Trash (or Junk) folders an unified empty clears: the user's own
 * logins, and the group and delegated accounts in the unified scope whose
 * folder they may delete from (#1738), less those a plugin keeps as they are
 * (the same gate as emptying one folder). Asked one account at a time, so a
 * plugin that asks the user doesn't stack its prompts.
 */
async function allowedEmptyTargets(accounts: UnifiedAccountClient[], role: UnifiedMailboxRole): Promise<{ account: UnifiedAccountClient; mailbox: Mailbox }[]> {
  const targets: { account: UnifiedAccountClient; mailbox: Mailbox }[] = [];
  for (const { account, mailbox } of unifiedEmptyTargets(accounts, role).targets) {
    if (emailHooks.onBeforeMailboxEmpty.size > 0
      && !(await emailHooks.onBeforeMailboxEmpty.intercept({ mailboxId: mailbox.id, role: mailbox.role ?? null }))) {
      continue;
    }
    targets.push({ account, mailbox });
  }
  return targets;
}

/**
 * An emptied folder's counters at zero, under the login the folder is in,
 * routed when written: the active login's folders live in `mailboxes`, every
 * other's in `accountMailboxes[clientAccountId]` (as liveListForAccount and
 * applyMailboxCounterUpdate route), so after an account switch that login's
 * list is one of `accountMailboxes`. A login with no published list keeps
 * having none.
 */
function zeroedFolderPatch(state: EmailStore, clientAccountId: string, mailboxId: string): Partial<EmailStore> {
  const zeroed = (mb: Mailbox) =>
    mb.id === mailboxId
      ? { ...mb, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0 }
      : mb;
  if (clientAccountId === useAuthStore.getState().activeAccountId) {
    return { mailboxes: state.mailboxes.map(zeroed) };
  }
  const list = state.accountMailboxes[clientAccountId];
  if (!list) return {};
  return {
    accountMailboxes: {
      ...state.accountMailboxes,
      [clientAccountId]: list.map(zeroed),
    },
  };
}

/** The open unified list without the deleted rows (`isGone`), `total` fewer in all. */
function withoutEmptiedRows(state: EmailStore, isGone: (email: Email) => boolean, total: number): Partial<EmailStore> {
  const totalEmails = Math.max(0, state.totalEmails - total);
  return {
    emails: state.emails.filter((email) => !isGone(email)),
    selectedEmail: state.selectedEmail && isGone(state.selectedEmail) ? null : state.selectedEmail,
    totalEmails,
    hasMoreEmails: totalEmails > 0 && state.hasMoreEmails,
  };
}

/**
 * Whether every account of a unified scope is still reached through its
 * login's client. A scope built before a sign-out holds the signed-out
 * logins' clients and counts, which the next session must not get.
 */
function isScopeConnected(accounts: UnifiedAccountClient[]): boolean {
  return accounts.every((account) => loginClient(account.clientAccountId) === account.client);
}

export function createUnifiedSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'fetchUnifiedEmails' | 'loadMoreUnifiedEmails' | 'refreshUnifiedCounts' | 'emptyUnifiedMailbox' | 'fetchCrossView' | 'refreshCrossCounts' | 'exitUnifiedView'> {
  return {
    // Unified mailbox operations
    fetchUnifiedEmails: async (accounts, role) => {
      const cancelledSearch = cancelEmailSearch(get, get());
      const token = get().viewToken + 1;
      set({
        ...cancelledSearch,
        isLoadingMore: false,
        isLoading: true,
        error: null,
        listError: null,
        isUnifiedView: true,
        unifiedRole: role,
        // Several accounts: no folder page brings drafts along (#1798).
        draftThreads: new Map(),
        crossView: null,
        selectedKeyword: null,
        selectedKeywordAccountId: null,
        retainedInViewIds: new Set(),
        listHold: null,
        viewToken: token,
      });
      const isCurrentView = beginEmailListRequest(get);
      try {
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;
        const order = getMessageListOrderFor(role);
        const teamFilter = unifiedTeamFilterFor();
        const result = teamFilter
          ? await fetchUnifiedEmails(accounts, role, emailsPerPage, 0, order, teamFilter)
          : await fetchUnifiedEmails(accounts, role, emailsPerPage, 0, order);
        const emails = await prepareFetchedRows(result.emails, get);
        // The user may have navigated to a different mailbox/keyword/unified view
        // while this was in flight — don't let a stale response overwrite it.
        if (!isCurrentView()) return;
        set({
          emails,
          hasMoreEmails: result.hasMore,
          totalEmails: result.total,
          listOrder: order,
          listKeepsServerTextOrder: false,
          isLoading: false,
          listError: null,
          unifiedErrors: result.errors,
        });
      } catch (error) {
        if (!isCurrentView()) return;
        console.error('Failed to fetch unified emails:', error);
        const message = error instanceof Error ? error.message : "Failed to fetch unified emails";
        set({
          error: message,
          listError: message,
          isLoading: false,
          emails: [],
          hasMoreEmails: false,
          totalEmails: 0,
        });
      }
    },

    loadMoreUnifiedEmails: async (accounts) => {
      const { isLoadingMore, hasMoreEmails, emails, unifiedRole } = get();
      if (isLoadingMore || !hasMoreEmails || !unifiedRole) return;
      // A page of a view the user has left belongs to no list (loadMoreEmails).
      const isCurrentView = captureEmailListQuery(get);

      set({ isLoadingMore: true, error: null });
      try {
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;
        const position = positionsByAccount(emails);
        const order = getMessageListOrderFor(unifiedRole);
        const teamFilter = unifiedTeamFilterFor();
        const result = teamFilter
          ? await fetchUnifiedEmails(accounts, unifiedRole, emailsPerPage, position, order, teamFilter)
          : await fetchUnifiedEmails(accounts, unifiedRole, emailsPerPage, position, order);

        // By row key: ids repeat across accounts, and another account's
        // message with a listed id is a row of its own.
        const listedKeys = new Set(get().emails.map(emailKeyFor));
        const newEmails = await prepareFetchedRows(result.emails.filter(e => !listedKeys.has(emailKeyFor(e))), get);
        if (!isCurrentView()) return;

        set({
          // Against the list as it is now: a refresh may have listed some meanwhile.
          emails: withNewRows(get().emails, newEmails),
          hasMoreEmails: result.hasMore,
          totalEmails: result.total,
          isLoadingMore: false,
          unifiedErrors: result.errors,
        });
      } catch (error) {
        if (!isCurrentView()) return;
        console.error('Failed to load more unified emails:', error);
        set({
          error: error instanceof Error ? error.message : "Failed to load more unified emails",
          isLoadingMore: false,
        });
      }
    },

    refreshUnifiedCounts: async (accounts) => {
      if (!isScopeConnected(accounts)) return;
      try {
        // Store the scope and project live counters over it. The badges then track
        // the live mailbox lists via the store subscription (below), so subsequent
        // optimistic mutations update them without another build/fetch.
        set((state) => {
          const next = { ...state, unifiedScope: accounts };
          return { unifiedScope: accounts, ...projectUnifiedCounts(next) };
        });
      } catch (error) {
        console.error('Failed to refresh unified counts:', error);
      }
    },

    emptyUnifiedMailbox: async (accounts, role) => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const errors = new Map<string, string>();

      const targets = await allowedEmptyTargets(accounts, role);

      // Each account's count is collected into `counts` rather than accumulated
      // into a shared `total` inline: `total += await x` reads `total` BEFORE
      // awaiting, so concurrent iterations racing on the same closure variable
      // clobber each other's contribution instead of adding to it.
      const emptied: UnifiedAccountClient[] = [];
      const sourceKey = (clientAccountId?: string, jmapAccountId?: string) => `${clientAccountId}\u0000${jmapAccountId}`;
      const partlyEmptied = new Map<string, Set<string>>();
      const counts = await Promise.all(targets.map(async ({ account, mailbox }): Promise<number> => {
        try {
          const { jmapMailboxId, jmapAccountId } = resolveJmapTarget(account, mailbox);
          const count = await account.client.emptyMailbox(jmapMailboxId, jmapAccountId);
          void emailHooks.onMailboxEmpty.emit({ mailboxId: mailbox.id, role: mailbox.role ?? null, count: mailbox.totalEmails });
          set((state) => zeroedFolderPatch(state, account.clientAccountId, mailbox.id));
          emptied.push(account);
          return count;
        } catch (err) {
          errors.set(account.accountId, errorMessage(err));
          // The server deleted part of this Trash before it refused the rest.
          if (err instanceof IncompleteDeleteError) {
            partlyEmptied.set(sourceKey(account.clientAccountId, account.jmapAccountId), new Set(err.destroyedIds));
            return err.destroyedIds.length;
          }
          return 0;
        }
      }));
      const total = counts.reduce((sum, n) => sum + n, 0);

      // Take out of the open list only what was deleted. A failed or vetoed
      // account's messages, and a shared owner's, are still on the server.
      const { isUnifiedView, unifiedRole } = get();
      if (isUnifiedView && unifiedRole === role && (emptied.length > 0 || partlyEmptied.size > 0)) {
        const gone = new Set(emptied.map((a) => sourceKey(a.clientAccountId, a.jmapAccountId)));
        const isGone = (email: Email) => {
          const key = sourceKey(email.sourceClientAccountId, email.sourceAccountId);
          return gone.has(key) || partlyEmptied.get(key)?.has(email.id) === true;
        };
        setHere((state) => withoutEmptiedRows(state, isGone, total));
      }

      return { total, errors, emptied: emptied.map((a) => a.accountId) };
    },

    fetchCrossView: async (accounts, view) => {
      const cancelledSearch = cancelEmailSearch(get, get());
      const token = get().viewToken + 1;
      set({
        ...cancelledSearch,
        isLoadingMore: false,
        isLoading: true,
        error: null,
        listError: null,
        isUnifiedView: true,
        unifiedRole: null,
        crossView: view,
        // Several accounts: no folder page brings drafts along (#1798).
        draftThreads: new Map(),
        selectedKeyword: null,
        selectedKeywordAccountId: null,
        retainedInViewIds: new Set(),
        listHold: null,
        viewToken: token,
      });
      const isCurrentView = beginEmailListRequest(get);
      try {
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;
        const teamFilter = unifiedTeamFilterFor();
        const result = teamFilter
          ? await fetchCrossViewEmails(accounts, view, emailsPerPage, 0, teamFilter)
          : await fetchCrossViewEmails(accounts, view, emailsPerPage, 0);
        const emails = await prepareFetchedRows(result.emails, get);
        // The user may have navigated to a different mailbox/keyword/unified view
        // while this was in flight — don't let a stale response overwrite it.
        if (!isCurrentView()) return;
        set({
          emails,
          hasMoreEmails: result.hasMore,
          totalEmails: result.total,
          isLoading: false,
          listError: null,
          unifiedErrors: result.errors,
        });
      } catch (error) {
        if (!isCurrentView()) return;
        console.error('Failed to fetch cross-account view:', error);
        const message = error instanceof Error ? error.message : "Failed to fetch cross-account view";
        set({
          error: message,
          listError: message,
          isLoading: false,
          emails: [],
          hasMoreEmails: false,
          totalEmails: 0,
        });
      }
    },

    refreshCrossCounts: (accounts) => {
      if (!isScopeConnected(accounts)) return;
      try {
        set((state) => {
          const next = { ...state, unifiedScope: accounts };
          return { unifiedScope: accounts, ...projectUnifiedCounts(next) };
        });
      } catch (error) {
        console.error('Failed to refresh cross-account counts:', error);
      }
    },

    exitUnifiedView: () => {
      set(state => ({
        isUnifiedView: false,
        unifiedRole: null,
        crossView: null,
        listError: null,
        unifiedErrors: new Map(),
        retainedInViewIds: new Set(),
        listHold: null,
        viewToken: state.viewToken + 1,
      }));
    },
  };
}
