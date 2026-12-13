import { isClientOnScreen } from "@/stores/email/routing";
import { setForThisLogin } from "@/stores/email/list-requests";
import { RescheduleRestoredError } from "@/lib/jmap/reschedule-error";
import type { ScheduledEmail, SendEmailResult } from "@/lib/jmap/types";
import { useSettingsStore } from "@/stores/settings-store";
import { DEFAULT_SEARCH_FILTERS } from "@/lib/jmap/search-utils";
import { emailHooks } from "@/lib/plugin-hooks";
import { SendCancelledCleanupError } from "@/lib/send-failure-message";
import { dropFromSelection } from "@/stores/email/row-patches";
import { UNDO_HOLD_RECHECK_MS, VIRTUAL_SCHEDULED_MAILBOX_ID, annotateScheduledEmails, isSameScheduledSend, restoreSentToDraft, scheduledSubmissionMap, shouldClearPendingUndoSend, withoutUndoHolds } from "@/stores/email/scheduled";
import type { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

export function createScheduledSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'noteUndoHold' | 'setScheduledView' | 'clearPendingUndoSend' | 'fetchScheduledEmails' | 'loadMoreScheduledEmails' | 'refreshScheduledMetadata' | 'cancelScheduledEmail' | 'cancelScheduledEmailForEdit' | 'rescheduleScheduledEmail' | 'cancelUndoSend'> {
  return {
    noteUndoHold: (client, submissionId, sendAt) => {
      const releasesAt = Date.parse(sendAt);
      if (!Number.isFinite(releasesAt) || get().undoHolds.has(submissionId)) return;
      set((state) => ({ undoHolds: new Map(state.undoHolds).set(submissionId, releasesAt) }));
      // A refresh may have counted it already: count again without it.
      void get().refreshScheduledMetadata(client);
      const forget = () => set((state) => {
        if (!state.undoHolds.has(submissionId)) return {};
        const next = new Map(state.undoHolds);
        next.delete(submissionId);
        return { undoHolds: next };
      });
      // Nothing reports the release: ask again a moment after it, and again
      // while the server still lists it as waiting.
      const ask = async (attempt: number) => {
        await get().refreshScheduledMetadata(client);
        const stillListed = get().lastScheduledSubmissionIds.has(submissionId);
        if (!stillListed || attempt >= UNDO_HOLD_RECHECK_MS.length - 1) {
          forget();
          if (stillListed) void get().refreshScheduledMetadata(client);
          return;
        }
        setTimeout(() => void ask(attempt + 1), UNDO_HOLD_RECHECK_MS[attempt + 1]);
      };
      setTimeout(() => void ask(0), Math.max(0, releasesAt - Date.now()) + UNDO_HOLD_RECHECK_MS[0]);
    },

    setScheduledView: (isScheduledView, accountScope = null) => set(state => {
      const leavingScheduled = !isScheduledView && state.selectedMailbox === VIRTUAL_SCHEDULED_MAILBOX_ID;
      return {
        isScheduledView,
        listError: null,
        scheduledAccountScope: isScheduledView ? accountScope : null,
        selectedMailbox: isScheduledView ? VIRTUAL_SCHEDULED_MAILBOX_ID : leavingScheduled ? "" : state.selectedMailbox,
        selectedEmail: leavingScheduled ? null : state.selectedEmail,
        selectedEmailKeys: leavingScheduled ? new Set<string>() : state.selectedEmailKeys,
        // Search is unavailable in the scheduled view (the input is disabled there).
        // Reset any active search when entering it so a stale query can't linger or
        // re-run when the user leaves again.
        searchQuery: isScheduledView ? "" : state.searchQuery,
        searchFilters: isScheduledView ? { ...DEFAULT_SEARCH_FILTERS } : state.searchFilters,
        searchMailboxId: isScheduledView ? "" : state.searchMailboxId,
        searchScopeFollowsFolder: isScheduledView ? false : state.searchScopeFollowsFolder,
      };
    }),

    clearPendingUndoSend: () => set({ pendingUndoSend: null }),

    fetchScheduledEmails: async (client) => {
      // A fetch through a login not on screen has nothing to show here (isClientOnScreen).
      if (!isClientOnScreen(client)) return;
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      set({ isLoadingScheduled: true, error: null, listError: null });
      try {
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;
        const result = await client.getScheduledEmails(emailsPerPage, 0);
        result.emails = await emailHooks.onEmailsFetched.transform(result.emails);
        const listed = withoutUndoHolds(get().undoHolds, result.emails, result.total, result.totalByAccount ?? {}, client.getAccountId());
        const scheduledEmailIds = new Set(listed.emails.map(email => email.id));
        const scheduledSubmissionByEmailId = scheduledSubmissionMap(client, listed.emails);
        const pendingUndoSend = get().pendingUndoSend;
        setHere({
          scheduledEmails: listed.emails,
          scheduledEmailIds,
          scheduledSubmissionByEmailId,
          emails: annotateScheduledEmails(get().emails, scheduledSubmissionByEmailId),
          scheduledTotal: listed.total,
          scheduledTotalByAccount: listed.totalByAccount,
          scheduledHasMore: result.hasMore,
          scheduledNextPosition: result.nextPosition,
          isLoadingScheduled: false,
          listError: null,
          pendingUndoSend: shouldClearPendingUndoSend(pendingUndoSend, result.emails) ? null : pendingUndoSend,
        });
      } catch (error) {
        console.error('Failed to fetch scheduled emails:', error);
        const message = error instanceof Error ? error.message : 'Failed to fetch scheduled emails';
        setHere({
          error: message,
          listError: message,
          scheduledEmails: [],
          scheduledEmailIds: new Set(),
          scheduledSubmissionByEmailId: new Map(),
          scheduledTotal: 0,
          scheduledHasMore: false,
          scheduledNextPosition: 0,
          isLoadingScheduled: false,
        });
      }
    },

    loadMoreScheduledEmails: async (client) => {
      // A fetch through a login not on screen has nothing to show here (isClientOnScreen).
      if (!isClientOnScreen(client)) return;
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const { isLoadingScheduled, scheduledHasMore, scheduledEmails, scheduledNextPosition } = get();
      if (isLoadingScheduled || !scheduledHasMore) return;
      set({ isLoadingScheduled: true, error: null });
      try {
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;
        const result = await client.getScheduledEmails(emailsPerPage, scheduledNextPosition);
        result.emails = await emailHooks.onEmailsFetched.transform(result.emails);
        const merged = [...scheduledEmails, ...result.emails.filter(email => !scheduledEmails.some(existing => isSameScheduledSend(existing, email)))];
        const pendingUndoSend = get().pendingUndoSend;
        setHere({
          scheduledEmails: merged,
          scheduledEmailIds: new Set(merged.map(email => email.id)),
          scheduledSubmissionByEmailId: scheduledSubmissionMap(client, merged),
          scheduledTotal: result.total,
          scheduledTotalByAccount: result.totalByAccount ?? {},
          scheduledHasMore: result.hasMore,
          scheduledNextPosition: result.nextPosition,
          isLoadingScheduled: false,
          pendingUndoSend: shouldClearPendingUndoSend(pendingUndoSend, merged) ? null : pendingUndoSend,
        });
      } catch (error) {
        setHere({ error: error instanceof Error ? error.message : 'Failed to load scheduled emails', isLoadingScheduled: false });
      }
    },

    refreshScheduledMetadata: async (client) => {
      // A fetch through a login not on screen has nothing to show here (isClientOnScreen).
      if (!isClientOnScreen(client)) return;
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      // This runs at startup, after scheduled sends and undo, and whenever
      // EmailSubmission state changes - the moments submission records pile up
      // or turn prunable. The client throttles the prune per account; the list
      // doesn't depend on it, so it isn't awaited.
      void client.pruneEmailSubmissions();
      try {
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;
        const allEmails: ScheduledEmail[] = [];
        let position = 0;
        let hasMore = true;
        let total = 0;
        let totalByAccount: Record<string, number> = {};
        while (hasMore) {
          const page = await client.getScheduledEmails(emailsPerPage, position);
          allEmails.push(...page.emails.filter(email => !allEmails.some(existing => isSameScheduledSend(existing, email))));
          total = page.total;
          totalByAccount = page.totalByAccount ?? totalByAccount;
          hasMore = page.hasMore && page.nextPosition > position;
          position = page.nextPosition;
        }
        const pendingUndoSend = get().pendingUndoSend;
        const listed = withoutUndoHolds(get().undoHolds, allEmails, total, totalByAccount, client.getAccountId());
        const scheduledSubmissionByEmailId = scheduledSubmissionMap(client, listed.emails);
        setHere({
          lastScheduledSubmissionIds: new Set(allEmails.map(email => email.emailSubmissionId)),
          scheduledEmails: get().isScheduledView ? listed.emails : get().scheduledEmails,
          scheduledEmailIds: new Set(listed.emails.map(email => email.id)),
          scheduledSubmissionByEmailId,
          // Re-annotate the visible list: this refresh runs concurrently with
          // the initial fetchEmails, so rows fetched before the metadata landed
          // still get their scheduled badges.
          emails: annotateScheduledEmails(get().emails, scheduledSubmissionByEmailId),
          scheduledTotal: listed.total,
          scheduledTotalByAccount: listed.totalByAccount,
          scheduledHasMore: false,
          scheduledNextPosition: position,
          pendingUndoSend: shouldClearPendingUndoSend(pendingUndoSend, allEmails) ? null : pendingUndoSend,
        });
      } catch (error) {
        console.error('Failed to refresh scheduled metadata:', error);
      }
    },

    cancelScheduledEmail: async (client, submissionId, emailId) => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const owner = get().scheduledEmails.find(email => email.emailSubmissionId === submissionId);
      await client.cancelEmailSubmission(submissionId, owner?.scheduledAccountId);
      if (emailId) {
        // The message lives beside its submission, not always in the own account.
        await client.deleteEmail(emailId, owner?.scheduledAccountId);
        setHere(state => ({
          selectedEmail: state.selectedEmail?.id === emailId ? null : state.selectedEmail,
          selectedEmailKeys: dropFromSelection(state, e => e.id === emailId),
        }));
      }
      // The send in its Undo time outlives an account switch: it is gone either way.
      if (get().pendingUndoSend?.submissionId === submissionId) {
        set({ pendingUndoSend: null });
      }
      await get().fetchScheduledEmails(client);
    },

    cancelScheduledEmailForEdit: async (client, email) => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const submissionId = email.emailSubmissionId;
      if (!submissionId) return null;
      // The message lives beside its submission (see getScheduledEmails).
      const accountId = email.scheduledAccountId;
      await client.cancelEmailSubmission(submissionId, accountId);
      // The send in its Undo time outlives an account switch: it is gone either way.
      if (get().pendingUndoSend?.submissionId === submissionId) {
        set({ pendingUndoSend: null });
      }
      // Nothing goes out any more; a failure from here on is not a failed cancel.
      try {
        if (email.isSmimeScheduled) {
          await client.deleteEmail(email.id, accountId);
        } else {
          await restoreSentToDraft(client, get().mailboxes, email.id, accountId);
        }
        // Gone from Scheduled either way: the reader must not keep showing it
        // with the Scheduled banner and its buttons.
        setHere(state => ({
          selectedEmail: state.selectedEmail?.id === email.id ? null : state.selectedEmail,
          selectedEmailKeys: dropFromSelection(state, e => e.id === email.id),
        }));
      } catch (error) {
        void get().fetchScheduledEmails(client);
        throw new SendCancelledCleanupError(email.isSmimeScheduled ? 'remove' : 'restore', error);
      }
      await get().fetchScheduledEmails(client);
      if (email.isSmimeScheduled) return null;
      // Back in Drafts either way; the caller opens it when it can.
      return client.getEmail(email.id, accountId).catch((error) => {
        console.error('Failed to load the restored draft:', error);
        return null;
      });
    },

    rescheduleScheduledEmail: async (client, submissionId, emailId, identityId, delayedUntil, accountId) => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      let result: SendEmailResult | undefined;
      const inAccount = (candidate: string | undefined) => !accountId || !candidate || candidate === accountId;
      try {
        const owner = get().scheduledEmails.find(email => email.emailSubmissionId === submissionId && inAccount(email.scheduledAccountId));
        result = await client.rescheduleEmailSubmission(submissionId, emailId, identityId, delayedUntil, accountId ?? owner?.scheduledAccountId);
        const pendingUndoSend = get().pendingUndoSend;
        // The send in its Undo time outlives an account switch: Undo must cancel
        // the submission that exists now, also after one.
        if (pendingUndoSend?.submissionId === submissionId && inAccount(pendingUndoSend.submissionAccountId)) {
          set({ pendingUndoSend: { ...pendingUndoSend, submissionId: result.emailSubmissionId || submissionId, sendAt: result.sendAt || delayedUntil } });
        }
        return result;
      } catch (error) {
        // The original was put back under a new id; Undo has to cancel that one.
        if (error instanceof RescheduleRestoredError) {
          const pendingUndoSend = get().pendingUndoSend;
          if (pendingUndoSend?.submissionId === submissionId && inAccount(pendingUndoSend.submissionAccountId)) {
            set({ pendingUndoSend: { ...pendingUndoSend, submissionId: error.restoredSubmissionId, sendAt: error.restoredSendAt || pendingUndoSend.sendAt } });
          }
        }
        throw error;
      } finally {
        await get().fetchScheduledEmails(client);
        if (result && get().selectedEmail?.id === emailId) {
          const refreshed = get().scheduledEmails.find(email => email.id === emailId && inAccount(email.scheduledAccountId));
          setHere(state => ({
            selectedEmail: refreshed || (state.selectedEmail ? {
              ...state.selectedEmail,
              emailSubmissionId: result?.emailSubmissionId || submissionId,
              scheduledSendAt: result?.sendAt || delayedUntil,
              scheduledIdentityId: identityId,
              scheduledUndoStatus: 'pending' as const,
              isScheduled: true,
            } : state.selectedEmail),
          }));
        }
      }
    },

    cancelUndoSend: async (client, pending) => {
      // A submission refers to an Email of its own account, so the message is
      // where the submission is: in the group or shared account when it was
      // sent from that account's identity.
      const accountId = pending.submissionAccountId;
      await client.cancelEmailSubmission(pending.submissionId, accountId);
      // Nothing goes out any more. A failure from here on must not read as a
      // failed undo, which would tell the user the mail may still leave.
      set({ pendingUndoSend: null });
      try {
        if (pending.emailId && pending.isSmime) {
          await client.deleteEmail(pending.emailId, accountId);
          set(state => ({
            selectedEmail: state.selectedEmail?.id === pending.emailId ? null : state.selectedEmail,
            selectedEmailKeys: dropFromSelection(state, e => e.id === pending.emailId),
          }));
        } else if (pending.emailId) {
          await restoreSentToDraft(client, get().mailboxes, pending.emailId, accountId);
        }
      } catch (error) {
        void get().refreshScheduledMetadata(client);
        throw new SendCancelledCleanupError(pending.isSmime ? 'remove' : 'restore', error);
      }
      await get().refreshScheduledMetadata(client);
      if (!pending.emailId || pending.isSmime) return null;
      // Back in Drafts either way; the caller opens it when it can.
      return client.getEmail(pending.emailId, accountId).catch((error) => {
        console.error('Failed to load the restored draft:', error);
        return null;
      });
    },
  };
}
