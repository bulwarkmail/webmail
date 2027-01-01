import { coalesceRefresh } from "@/stores/email/refresh-coalescing";
import { isClientOnScreen } from "@/stores/email/routing";
import { setForThisLogin } from "@/stores/email/list-requests";
import { RescheduleDroppedError, RescheduleRestoredError } from "@/lib/jmap/reschedule-error";
import type { ScheduledEmail, SendEmailResult } from "@/lib/jmap/types";
import { useSettingsStore } from "@/stores/settings-store";
import { DEFAULT_SEARCH_FILTERS } from "@/lib/jmap/search-utils";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useAuthStore } from "@/stores/auth-store";
import type { Email } from "@/lib/jmap/types";
import { SendCancelledCleanupError } from "@/lib/send-failure-message";
import { SendUnconfirmedError } from "@/lib/jmap/email-submission";
import { pauseHeldSend, replaceHeldSend, takeHeldSend } from "@/lib/outgoing/held-registry";
import { cancelHeldSubmission, confirmUndo, CancelledCopyError } from "@/lib/outgoing/undo";
import { dropFromSelection } from "@/stores/email/row-patches";
import { UNDO_HOLD_RECHECK_MS, VIRTUAL_SCHEDULED_MAILBOX_ID, annotateScheduledEmails, isPendingSend, isSameScheduledSend, prepareScheduledRows, restoreSentToDraft, scheduledSubmissionMap, shouldClearPendingUndoSend, undoHoldKey, withoutUndoHolds } from "@/stores/email/scheduled";
import type { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

export function createScheduledSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'noteUndoHold' | 'setScheduledView' | 'clearPendingUndoSend' | 'fetchScheduledEmails' | 'loadMoreScheduledEmails' | 'refreshScheduledMetadata' | 'cancelScheduledEmailForEdit' | 'rescheduleScheduledEmail' | 'cancelUndoSend'> {
  /** The send that can be taken back, when it is this one. */
  const pendingFor = (client: IJMAPClient, submissionId: string, accountId?: string) => {
    const pending = get().pendingUndoSend;
    return isPendingSend(pending, client, submissionId, accountId) ? pending : null;
  };

  async function cancel(client: IJMAPClient, submissionId: string, accountId?: string, emailId?: string) {
    const setHere = setForThisLogin(set);
    // Settled before the server answers: another login can be the active one by then.
    const pending = pendingFor(client, submissionId, accountId);
    await cancelHeldSubmission(client, submissionId, accountId);
    const primary = client.getAccountId?.();
    const targetAccount = accountId ?? primary;
    const matchesAccount = (id?: string) => {
      const resolved = id ?? primary;
      if (targetAccount && resolved) return resolved === targetAccount;
      return !id || !accountId || id === accountId;
    };
    if (pending && get().pendingUndoSend === pending) {
      set({ pendingUndoSend: null });
    }
    if (!emailId || !isClientOnScreen(get, client)) return;
    const matches = (e: Email) => e.id === emailId
      && matchesAccount(e.scheduledAccountId ?? e.sourceAccountId)
      && (!e.emailSubmissionId || e.emailSubmissionId === submissionId);
    setHere(state => ({
      selectedEmail: state.selectedEmail && matches(state.selectedEmail) ? null : state.selectedEmail,
      selectedEmailKeys: dropFromSelection(state, matches),
    }));
  }

  async function recoverCopy(client: IJMAPClient, id: string, accountId: string | undefined, remove: boolean) {
    // The folder list here is the active login's. Another login's folders are asked for, as ids repeat.
    const known = client === (useAuthStore.getState().client ?? client) ? get().mailboxes.filter(box => !box.isShared) : [];
    try {
      if (remove) await client.deleteEmail(id, accountId);
      else await restoreSentToDraft(client, known, id, accountId);
    } catch (error) {
      // A lost restore response may already have put the copy in Drafts.
      const copy = await client.getEmail(id, accountId).catch(() => null);
      const boxes = accountId && accountId !== client.getAccountId()
        ? await client.getMailboxes(accountId).catch(() => [])
        : known.length > 0 ? known : (await client.getMailboxes().catch(() => [])).filter(box => !box.isShared);
      const folders = boxes.filter(box => copy?.mailboxIds?.[box.originalId || box.id]);
      if (!remove && copy?.keywords?.$draft && folders.some(box => box.role === 'drafts')) return copy;
      if (!folders.some(box => box.role === 'sent')) {
        throw new CancelledCopyError(remove ? 'remove' : 'restore', error, folders.map(box => box.name));
      }
      throw new SendCancelledCleanupError(remove ? 'remove' : 'restore', error);
    }
    if (remove) return null;
    return client.getEmail(id, accountId).catch((error) => {
      console.error('Failed to load the restored draft:', error);
      return null;
    });
  }

  return {
    noteUndoHold: (client, submissionId, sendAt, accountId) => {
      const releasesAt = Date.parse(sendAt);
      const key = undoHoldKey(client, submissionId, accountId);
      if (!Number.isFinite(releasesAt) || get().undoHolds.has(key)) return;
      set((state) => ({ undoHolds: new Map(state.undoHolds).set(key, releasesAt) }));
      // A refresh may have counted it already: count again without it.
      void get().refreshScheduledMetadata(client, { skipPrune: true });
      const forget = () => set((state) => {
        if (!state.undoHolds.has(key)) return {};
        const next = new Map(state.undoHolds);
        next.delete(key);
        return { undoHolds: next };
      });
      // Nothing reports the release: ask again a moment after it, and again
      // while the server still lists it as waiting.
      const ask = async (attempt: number) => {
        await get().refreshScheduledMetadata(client);
        const stillListed = get().lastScheduledSubmissionIds.has(key);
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
      // Scheduled is the active login's, whichever login's folder is open.
      if (!isClientOnScreen(get, client, null)) return;
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      set({ isLoadingScheduled: true, error: null, listError: null });
      try {
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;
        const result = await client.getScheduledEmails(emailsPerPage, 0, { batch: true });
        result.emails = await prepareScheduledRows(result.emails);
        const listed = withoutUndoHolds(get().undoHolds, result.emails, result.total, result.totalByAccount ?? {}, client);
        const scheduledSubmissionByEmailId = scheduledSubmissionMap(client, listed.emails);
        const pendingUndoSend = get().pendingUndoSend;
        setHere({
          scheduledEmails: listed.emails,
          scheduledSubmissionByEmailId,
          emails: annotateScheduledEmails(get, get().emails, scheduledSubmissionByEmailId),
          scheduledTotal: listed.total,
          scheduledTotalByAccount: listed.totalByAccount,
          scheduledHasMore: result.hasMore,
          scheduledNextPosition: result.nextPosition,
          isLoadingScheduled: false,
          listError: null,
          pendingUndoSend: shouldClearPendingUndoSend(pendingUndoSend, result.emails, client) ? null : pendingUndoSend,
        });
      } catch (error) {
        console.error('Failed to fetch scheduled emails:', error);
        const message = error instanceof Error ? error.message : 'Failed to fetch scheduled emails';
        setHere({
          error: message,
          listError: message,
          scheduledEmails: [],
          scheduledSubmissionByEmailId: new Map(),
          scheduledTotal: 0,
          scheduledHasMore: false,
          scheduledNextPosition: 0,
          isLoadingScheduled: false,
        });
      }
    },

    loadMoreScheduledEmails: async (client) => {
      // Scheduled is the active login's, whichever login's folder is open.
      if (!isClientOnScreen(get, client, null)) return;
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      const { isLoadingScheduled, scheduledHasMore, scheduledEmails, scheduledNextPosition } = get();
      if (isLoadingScheduled || !scheduledHasMore) return;
      set({ isLoadingScheduled: true, error: null });
      try {
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;
        const result = await client.getScheduledEmails(emailsPerPage, scheduledNextPosition, { batch: true });
        result.emails = await prepareScheduledRows(result.emails);
        // With sends in their Undo time the counts go on from the ones shown:
        // the server's still hold those an earlier page left out.
        const { undoHolds, scheduledTotal, scheduledTotalByAccount } = get();
        const counted = undoHolds.size > 0
          ? { total: scheduledTotal, byAccount: scheduledTotalByAccount }
          : { total: result.total, byAccount: result.totalByAccount ?? {} };
        const listed = withoutUndoHolds(undoHolds, result.emails, counted.total, counted.byAccount, client);
        const merged = [...scheduledEmails, ...listed.emails.filter(email => !scheduledEmails.some(existing => isSameScheduledSend(existing, email)))];
        const pendingUndoSend = get().pendingUndoSend;
        setHere({
          scheduledEmails: merged,
          scheduledSubmissionByEmailId: scheduledSubmissionMap(client, merged),
          scheduledTotal: listed.total,
          scheduledTotalByAccount: listed.totalByAccount,
          scheduledHasMore: result.hasMore,
          scheduledNextPosition: result.nextPosition,
          isLoadingScheduled: false,
          pendingUndoSend: shouldClearPendingUndoSend(pendingUndoSend, merged, client) ? null : pendingUndoSend,
        });
      } catch (error) {
        setHere({ error: error instanceof Error ? error.message : 'Failed to load scheduled emails', isLoadingScheduled: false });
      }
    },

    refreshScheduledMetadata: (client, options) => {
      // Scheduled is the active login's, whichever login's folder is open.
      if (!isClientOnScreen(get, client, null)) return Promise.resolve();
      // This runs at startup, after scheduled sends and undo, and whenever
      // EmailSubmission state changes - the moments submission records pile up
      // or turn prunable. Skip on initial mail mount so cold start doesn't
      // fire extra EmailSubmission/query+get round trips; subsequent sends and
      // submission pushes still prune.
      if (!options?.skipPrune) void client.pruneEmailSubmissions();
      return coalesceRefresh(client, 'scheduledMetadata', async () => {
        if (!isClientOnScreen(get, client, null)) return;
        // The answer is about this login: after an account switch it touches nothing.
        const setHere = setForThisLogin(set);
        try {
        const emailsPerPage = useSettingsStore.getState().emailsPerPage;
        const allEmails: ScheduledEmail[] = [];
        let position = 0;
        let hasMore = true;
        let total = 0;
        let totalByAccount: Record<string, number> = {};
        while (hasMore) {
          const page = await client.getScheduledEmails(emailsPerPage, position, { batch: true });
          allEmails.push(...page.emails.filter(email => !allEmails.some(existing => isSameScheduledSend(existing, email))));
          total = page.total;
          totalByAccount = page.totalByAccount ?? totalByAccount;
          hasMore = page.hasMore && page.nextPosition > position;
          position = page.nextPosition;
        }
        const pendingUndoSend = get().pendingUndoSend;
        const listed = withoutUndoHolds(get().undoHolds, allEmails, total, totalByAccount, client);
        const scheduledSubmissionByEmailId = scheduledSubmissionMap(client, listed.emails);
        setHere({
          lastScheduledSubmissionIds: new Set(allEmails.map(email => undoHoldKey(client, email.emailSubmissionId, email.scheduledAccountId))),
          scheduledEmails: get().isScheduledView ? listed.emails : get().scheduledEmails,
          scheduledSubmissionByEmailId,
          // Re-annotate the visible list: this refresh runs concurrently with
          // the initial fetchEmails, so rows fetched before the metadata landed
          // still get their scheduled badges.
          emails: annotateScheduledEmails(get, get().emails, scheduledSubmissionByEmailId),
          scheduledTotal: listed.total,
          scheduledTotalByAccount: listed.totalByAccount,
          scheduledHasMore: false,
          scheduledNextPosition: position,
          pendingUndoSend: shouldClearPendingUndoSend(pendingUndoSend, allEmails, client) ? null : pendingUndoSend,
        });
      } catch (error) {
        console.error('Failed to refresh scheduled metadata:', error);
      }
      }, { joinInFlight: options?.joinInFlight });
    },

    cancelScheduledEmailForEdit: async (client, email) => {
      if (!email.emailSubmissionId) return null;
      if (email.sourceAccountId && email.scheduledAccountId && email.sourceAccountId !== email.scheduledAccountId) {
        throw new Error('Scheduled submission does not belong to this message');
      }
      const accountId = email.scheduledAccountId ?? email.sourceAccountId;
      await cancel(client, email.emailSubmissionId, accountId, email.id);
      try {
        return await recoverCopy(client, email.id, accountId, !!email.isSmimeScheduled);
      } finally {
        await get().fetchScheduledEmails(client);
      }
    },

    rescheduleScheduledEmail: async (client, submissionId, emailId, identityId, delayedUntil, accountId) => {
      // The answer is about this login: after an account switch it touches nothing.
      const setHere = setForThisLogin(set);
      let result: SendEmailResult | undefined;
      const inAccount = (candidate: string | undefined) => !accountId || !candidate || candidate === accountId;
      const owner = get().scheduledEmails.find(email => email.emailSubmissionId === submissionId && inAccount(email.scheduledAccountId));
      const send = { submissionId, submissionAccountId: accountId ?? owner?.scheduledAccountId };
      const pending = pendingFor(client, submissionId, send.submissionAccountId);
      const isPending = () => !!pending && get().pendingUndoSend === pending;
      pauseHeldSend(client, send, true);
      try {
        result = await client.rescheduleEmailSubmission(submissionId, emailId, identityId, delayedUntil, accountId ?? owner?.scheduledAccountId);
        replaceHeldSend(client, send, result.emailSubmissionId || submissionId, result.sendAt || delayedUntil, true);
        // The send in its Undo time outlives an account switch: Undo must cancel
        // the submission that exists now, also after one.
        if (pending && isPending()) {
          set({ pendingUndoSend: {
            ...pending, scheduledByUser: true, countsBefore: undefined,
            submissionId: result.emailSubmissionId || submissionId, sendAt: result.sendAt || delayedUntil,
          } });
        }
        return { ...result, scheduledByUser: true };
      } catch (error) {
        // The original was put back under a new id; Undo has to cancel that one.
        if (error instanceof RescheduleRestoredError) {
          replaceHeldSend(client, send, error.restoredSubmissionId, error.restoredSendAt || pending?.sendAt || delayedUntil);
          if (pending && isPending()) {
            set({ pendingUndoSend: { ...pending, submissionId: error.restoredSubmissionId, sendAt: error.restoredSendAt || pending.sendAt } });
          }
        } else if (error instanceof SendUnconfirmedError || error instanceof RescheduleDroppedError) {
          // Nothing is held any more, or nobody knows what is: no flag, archive
          // or "sent" notice may follow.
          takeHeldSend(client, send);
          if (isPending()) set({ pendingUndoSend: null });
        } else {
          pauseHeldSend(client, send, false);
        }
        throw error;
      } finally {
        await get().fetchScheduledEmails(client);
        if (result && get().selectedEmail?.id === emailId) {
          const primary = client.getAccountId?.();
          const targetAccount = send.submissionAccountId ?? primary;
          const matchesSelected = (selected: Email) => {
            if (selected.id !== emailId) return false;
            const selectedAccount = selected.scheduledAccountId ?? selected.sourceAccountId ?? primary;
            if (targetAccount && selectedAccount) return selectedAccount === targetAccount;
            return inAccount(selected.scheduledAccountId ?? selected.sourceAccountId);
          };
          if (matchesSelected(get().selectedEmail!)) {
            const refreshed = get().scheduledEmails.find(email => email.id === emailId && inAccount(email.scheduledAccountId));
            setHere(state => (state.selectedEmail && matchesSelected(state.selectedEmail) ? {
              selectedEmail: refreshed || {
                ...state.selectedEmail,
                emailSubmissionId: result?.emailSubmissionId || submissionId,
                scheduledSendAt: result?.sendAt || delayedUntil,
                scheduledIdentityId: identityId,
                scheduledUndoStatus: 'pending' as const,
                isScheduled: true,
              },
            } : state));
          }
        }
      }
    },

    cancelUndoSend: async (client, pending) => {
      // A submission refers to an Email of its own account, so the message is
      // where the submission is: in the group or shared account when it was
      // sent from that account's identity.
      const accountId = pending.submissionAccountId;
      await cancel(client, pending.submissionId, accountId, pending.emailId);
      confirmUndo(pending);
      try {
        return pending.emailId ? await recoverCopy(client, pending.emailId, accountId, pending.isSmime) : null;
      } finally {
        // The scheduled mail on screen is the active login's, whichever login sent this one.
        await get().refreshScheduledMetadata(useAuthStore.getState().client ?? client);
      }
    },
  };
}
