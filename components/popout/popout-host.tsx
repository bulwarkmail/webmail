"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { usePathname, useRouter } from "@/i18n/navigation";
import { isAppLockedNow } from "@/lib/app-lock/state";
import { usePopoutsAvailable } from "@/hooks/use-popouts-available";
import { useAccountStore } from "@/stores/account-store";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { loginClient } from "@/stores/email/routing";
import { toast } from "@/stores/toast-store";
import { discardWithUndo, openKeptDraft, showDraftSavedToast } from "@/lib/compose/draft-close-toast";
import { noteDraftsDeleted } from "@/lib/compose/deleted-drafts";
import { discardSavedDraft } from "@/lib/compose/discard-saved-draft";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import { keepDiscarded, notifyDiscarded, reopenDiscarded, trashDiscardedDraft } from "@/lib/popout/discarded-undo";
import { openPopoutChannel, type PopoutChannel, type PopoutMessage, type PopoutSentNotice, type RescuedDraft, type SavedRescue, type SharedAccountSession } from "@/lib/popout/channel";
import { holdPopoutReply, cancelPopoutReply } from "@/lib/outgoing/popout-reply";
import { takeOverMoved } from "@/lib/popout/moved-undo";
import { DraftPreparationError, prepareDraftSave } from "@/lib/plugin-draft-save";
import { keepRescuedDraft } from "@/lib/popout/rescued-drafts";
import { commitReturnedComposer, dropReturnedComposer, offerReturnedComposer } from "@/lib/popout/return-to-main";
import { credentialFingerprint, sealFor } from "@/lib/popout/sealed";
import { changesAnyType, subscribePushStateChanges } from "@/lib/push-events";
import { generateUUID } from "@/lib/uuid";

/** At most this often: a pop-out's autosave reports every few seconds. */
const REFRESH_THROTTLE_MS = 1500;
/** What the list changing in this window waits for, so a burst tells pop-outs once. */
const LIST_CHANGE_DEBOUNCE_MS = 400;
/** How long the claim on a one-off job stays held: longer than a message takes to reach every window. */
const CLAIM_HOLD_MS = 15_000;
/** How long a window remembers which draft id a rescue became, for a reload of the pop-out. */
const RESCUE_MEMORY_MS = 60_000;
/** The Scheduled count is asked again this long after the server let a held send go. */
const RELEASE_REFRESH_MS = 3000;
/** Longer holds are messages scheduled for later, which stay in the count. */
const UNDO_HOLD_MS = 120_000;

/** The sessions this window can lend. Empty until it is signed in, and in the demo. */
function shareableSessions(): SharedAccountSession[] {
  const auth = useAuthStore.getState();
  if (!auth.isAuthenticated || auth.isDemoMode) return [];
  const sessions: SharedAccountSession[] = [];
  for (const [accountId, client] of auth.getAllConnectedClients()) {
    const account = useAccountStore.getState().getAccountById(accountId);
    // A login whose password the server refused has none to lend.
    if (!account || !client.getAuthHeader()) continue;
    sessions.push({
      accountId,
      serverUrl: client.getServerUrl(),
      username: account.username,
      authMode: account.authMode,
      authHeader: client.getAuthHeader(),
      ...(client.isOfflineOnly() ? { offlineOnly: true } : {}),
    });
  }
  return sessions;
}

/**
 * Runs `work` in one of the main windows, the first to claim `name`. Held on
 * for a while afterwards, or a slower window would find it free. A browser
 * releases it with the window, so no window keeps a lock for long (one held for
 * life keeps a page out of the back/forward cache).
 */
function claimOnce(name: string, work: () => void | Promise<void>): void {
  void navigator.locks?.request(name, { ifAvailable: true }, async (lock) => {
    if (!lock) return;
    await work();
    await new Promise((resolve) => setTimeout(resolve, CLAIM_HOLD_MS));
  }).catch(() => {});
}

/**
 * The main window's side of pop-outs: lends them its session and renews it
 * for them, passes on that mail changed, and takes over what a pop-out can't
 * say any more once it has closed. Only where pop-outs are on offer: a
 * browser tab on a computer runs it for composers popped out of it, one on a
 * phone or tablet runs none of this.
 */
export function PopoutHost() {
  const available = usePopoutsAvailable();
  const t = useTranslations();
  const tRef = useRef(t);
  tRef.current = t;
  // "Open" on a closed pop-out's "Draft saved" goes to the mail page when
  // this window shows something else; the mail page then opens the draft.
  const router = useRouter();
  const pathname = usePathname();
  const navRef = useRef({ router, pathname });
  navRef.current = { router, pathname };

  useEffect(() => {
    if (!available) return;
    let channel: PopoutChannel | null = null;
    const windowId = generateUUID();
    let closing = false;
    const rescues = new Map<string, Promise<SavedRescue | null>>();

    const answerSessionRequest = async (message: Extract<PopoutMessage, { type: "session-request" }>) => {
      const { accountId, rejectedFingerprint } = message;
      // Locked: nobody gets a credential, whatever they ask.
      if (isAppLockedNow()) return;
      const auth = useAuthStore.getState();
      // Only a window holding the login answers: the first answer has to be usable.
      if (accountId && !shareableSessions().some((session) => session.accountId === accountId)) return;
      // The server refused what the pop-out holds. If that is what this window
      // holds too, renew it here, where the timers and the sign-out live.
      if (accountId && rejectedFingerprint) {
        const current = auth.getClientForAccount(accountId)?.getAuthHeader();
        if (current && await credentialFingerprint(current) === rejectedFingerprint) await auth.refreshAccessToken({ accountId });
      }
      const sessions = shareableSessions();
      if (sessions.length === 0 || isAppLockedNow()) return;
      const sealed = await sealFor(message.publicKey, { activeAccountId: useAuthStore.getState().activeAccountId, sessions });
      // A request whose key seals nothing gets no answer.
      if (!sealed) return;
      channel?.post({ type: "session-answer", requestId: message.requestId, sealed });
    };

    // List and counts, so read state and Drafts follow what a pop-out did.
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const refreshList = () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        const client = useAuthStore.getState().client;
        if (!client) return;
        const emails = useEmailStore.getState();
        void emails.refreshCurrentMailbox(client);
        void emails.fetchMailboxes(client);
      }, REFRESH_THROTTLE_MS);
    };

    // The Scheduled count holds a send while the server holds it. Nothing
    // reports the release (compose-p2-13): ask again once it is out.
    const releaseTimers = new Set<ReturnType<typeof setTimeout>>();
    const refreshScheduled = () => {
      const client = useAuthStore.getState().client;
      if (client) void useEmailStore.getState().refreshScheduledMetadata(client);
    };
    const refreshScheduledAfter = (releasesAt: string) => {
      const wait = Date.parse(releasesAt) - Date.now();
      if (!Number.isFinite(wait) || wait > UNDO_HOLD_MS) return;
      const timer = setTimeout(() => {
        releaseTimers.delete(timer);
        refreshScheduled();
      }, Math.max(0, wait) + RELEASE_REFRESH_MS);
      releaseTimers.add(timer);
    };

    // True when this window writes the answered flag once the hold is over.
    const takeOverSent = (notice: PopoutSentNotice): boolean => {
      let flagged = false;
      const translate = tRef.current;
      // Its Undo time runs in the pop-out: Scheduled here leaves it out and
      // asks again once it went (compose-p3-9). It said "Scheduled 2" for
      // minutes in the desktop app.
      const holdClient = useAuthStore.getState().client;
      if (notice.releasesAt && notice.heldSubmissionId && holdClient) {
        flagged = holdPopoutReply(notice, holdClient);
        const sender = notice.accountId ? loginClient(notice.accountId) : holdClient;
        if (sender) useEmailStore.getState().noteUndoHold(sender, notice.heldSubmissionId, notice.releasesAt, notice.heldSubmissionAccountId);
      } else if (notice.releasesAt) refreshScheduledAfter(notice.releasesAt);
      if (notice.offlineSignedImages) toast.warning(translate("email_composer.signature_images_offline_signed"));
      if (notice.linkedSignatureImages?.length) {
        toast.warning(translate("email_composer.signature_images_not_embedded", { count: notice.linkedSignatureImages.length }),
          notice.linkedSignatureImages.join('\n'));
      }
      if (notice.filingError) toast.warning(translate("email_composer.send_filing_warning"));
      if (notice.rejectedRecipients) {
        toast.warning(translate("email_composer.send_some_recipients_rejected"), { message: notice.rejectedRecipients, duration: 15000 });
      }
      // Undo lives here now: the window that sent it is closing.
      if (notice.pendingUndoSend) useEmailStore.setState({ pendingUndoSend: notice.pendingUndoSend });
      else if (!notice.queued && !notice.scheduled && !notice.filingError && !notice.rejectedRecipients && !notice.linkedSignatureImages?.length && !notice.offlineSignedImages) toast.success(translate("notifications.email_sent"));
      refreshList();
      return flagged;
    };

    const saveRescuedDraft = async (draft: RescuedDraft): Promise<SavedRescue | null> => {
      const auth = useAuthStore.getState();
      const client = draft.localAccountId ? auth.getClientForAccount(draft.localAccountId) : auth.client;
      try {
        if (!client) throw new Error("No login to save through");
        const { to, subject, body, cc, bcc, identityId, fromEmail, attachments, fromName, htmlBody } = draft;
        const saved = await prepareDraftSave(client, {
          to, subject, body, cc, bcc, identityId, fromEmail, draftId: draft.draftId, attachments, fromName, htmlBody,
        });
        if (!saved) throw new DraftPreparationError();
        const { accountId } = saved;
        // Which version this one replaces is the composer's to say, not a plugin's.
        const draftId = await client.createDraft(
          saved.to, saved.subject, saved.body, saved.cc, saved.bcc, saved.identityId, saved.fromEmail,
          draft.draftId, saved.attachments, saved.fromName,
          saved.htmlBody, draft.inReplyTo, draft.references, { ...draft.options, accountId },
        );
        refreshList();
        if (draft.quickReply) toast.success(tRef.current("email_composer.draft_saved"));
        return { draftId, localAccountId: draft.localAccountId ?? auth.activeAccountId ?? undefined, accountId, blobId: await client.draftBlobIdOf(draftId, accountId) };
      } catch (error) {
        // The text exists nowhere else now.
        keepRescuedDraft(draft.state);
        if (error instanceof DraftPreparationError) toast.error(tRef.current("email_composer.plugin_save_failed"));
        else {
          console.error("Failed to save a closing window's draft:", error);
          toast.error(tRef.current("email_composer.save_failed"));
        }
        return null;
      }
    };

    const startRescue = (draft: RescuedDraft) => {
      const claim = draft.rescueKey ?? generateUUID();
      claimOnce(`bulwark-popout-rescue:${claim}`, async () => {
        const saved = saveRescuedDraft(draft);
        if (draft.rescueKey) {
          rescues.set(draft.rescueKey, saved);
          setTimeout(() => rescues.delete(claim), RESCUE_MEMORY_MS);
        }
        await saved;
      });
    };

    channel = openPopoutChannel((message) => {
      switch (message.type) {
        case "session-request":
          void answerSessionRequest(message);
          break;
        case "sent":
          claimOnce(`bulwark-popout-sent:${message.requestId}`, () => {
            // The answer says whether the flag is taken on too, so it comes
            // after the hold is registered.
            let flagged = false;
            try {
              flagged = takeOverSent(message.notice);
            } finally {
              channel?.post({ type: "sent-ack", requestId: message.requestId, flagged });
            }
          });
          break;
        case "moved":
          // Undo for what a message window archived, deleted or moved: it has closed.
          claimOnce(`bulwark-popout-moved:${message.requestId}`, () => {
            channel?.post({ type: "moved-ack", requestId: message.requestId });
            takeOverMoved(message.notice, (key, values) => tRef.current(key, values));
            refreshList();
          });
          break;
        case "draft-rescue":
          startRescue(message.draft);
          break;
        case "draft-kept": {
          // Said here, as the pop-out closes with its Escape or X.
          const { draftId, accountId, blobId, localAccountId, discarded, restore } = message.notice;
          claimOnce(`bulwark-popout-kept:${message.requestId}`, () => {
            const tr = tRef.current;
            const discard = () => {
              if (!draftId) return;
              void discardSavedDraft(draftId, { accountId, localAccountId, blobId }, () => toast.error(tr("email_composer.discard_signed_out")), () => toast.info(tr("email_viewer.quick_reply_copy_in_drafts")));
            };
            const labels = {
              saved: tr("email_composer.draft_saved"),
              discard: tr("email_composer.discard"),
              open: tr("compose_dock.open_draft"),
              discarded: tr("compose_ux.draft_discarded"),
              undo: tr("compose_ux.undo"),
            };
            const open = () => {
              if (!draftId) return;
              openKeptDraft(draftId, { accountId, localAccountId });
              const { router: nav, pathname: path } = navRef.current;
              if (!(path === "/" || path.startsWith("/mail") || path.startsWith("/pro"))) nav.push("/");
            };
            // The desktop app's window, quick compose above all, is used with this one in
            // the tray: Undo comes from the OS, and opens that window again with what was
            // in it, also before its first save. The draft goes now (desktop-p3-1).
            if (discarded && restore && getDesktopBridge()?.os?.notify) {
              const login = localAccountId ?? useAuthStore.getState().activeAccountId ?? null;
              void (async () => {
                // A saved draft goes to Trash, where its attachments stay for Undo (lib/popout/discarded-undo.ts).
                const trashed = draftId && await trashDiscardedDraft(login, { draftId, accountId, blobId }) ? { draftId, accountId, blobId } : undefined;
                if (trashed) noteDraftsDeleted({ ids: [trashed.draftId], accountId, localAccountId });
                const stays = !!draftId && !trashed;
                if (stays) toast.info(tr("email_viewer.quick_reply_copy_in_drafts"));
                const token = keepDiscarded(restore, login, trashed);
                const shown = await notifyDiscarded(token, restore.initialData?.subject ?? "", labels);
                // No word from the OS: the Undo has to be here, or the text is gone unsaid.
                if (!shown) toast.success(labels.discarded, { action: { label: labels.undo, onClick: () => { void reopenDiscarded(token); } } });
                else if (!stays) toast.success(labels.discarded);
              })();
              return;
            }
            // The window's bin: Undo leaves the draft in Drafts.
            if (discarded) {
              if (draftId) discardWithUndo(discard, labels);
            } else showDraftSavedToast(discard, labels, draftId ? open : undefined);
          });
          break;
        }
        case "rescue-query": {
          const rescue = rescues.get(message.rescueKey);
          if (rescue) void rescue.then((saved) => channel?.post({ type: "rescue-answer", rescueKey: message.rescueKey, ...(saved ?? { draftId: null }) }));
          break;
        }
        case "composer-return": {
          const { returnId, accountId, payload } = message;
          if (closing || isAppLockedNow()) break;
          if (accountId && !shareableSessions().some((session) => session.accountId === accountId)) break;
          // Several main windows: one takes it, and only that one answers.
          claimOnce(`bulwark-popout-return:${returnId}`, () => {
            offerReturnedComposer({
              returnId,
              payload,
              answer: (status) => channel?.post({ type: "composer-return-answer", returnId, status }),
              sendReady: () => channel?.post({ type: "composer-return-ready", returnId }),
            });
          });
          break;
        }
        case "composer-return-commit":
          commitReturnedComposer(message.returnId);
          break;
        case "composer-return-cancel":
          dropReturnedComposer(message.returnId);
          break;
        case "main-ping":
          if (!closing) channel?.post({ type: "main-pong", windowId, accountIds: shareableSessions().map((session) => session.accountId) });
          break;
        case "mail-changed":
          cancelPopoutReply(message);
          refreshList();
          break;
      }
    });
    if (!channel) return;

    const stopPush = subscribePushStateChanges((change) => {
      if (changesAnyType(change, ["Email", "Mailbox"])) channel?.post({ type: "state-change" });
    });
    // This window's own changes reach no push stream on the way to a pop-out.
    let listTimer: ReturnType<typeof setTimeout> | null = null;
    const stopList = useEmailStore.subscribe((state, prev) => {
      if (state.emails === prev.emails && state.selectedEmail === prev.selectedEmail) return;
      if (listTimer) clearTimeout(listTimer);
      listTimer = setTimeout(() => channel?.post({ type: "state-change" }), LIST_CHANGE_DEBOUNCE_MS);
    });
    const stopAccounts = useAccountStore.subscribe((state, prev) => {
      if (state.accounts === prev.accounts) return;
      const ids = new Set(state.accounts.map((account) => account.id));
      for (const account of prev.accounts) {
        if (!ids.has(account.id)) channel?.post({ type: "account-removed", accountId: account.id });
      }
    });
    // Hearing a ping late in closing, this window must not answer: a draft
    // handed to it now would be lost.
    const onPageHide = () => {
      closing = true;
      channel?.post({ type: "main-gone", windowId });
    };
    const onPageShow = () => {
      closing = false;
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      stopPush();
      stopList();
      stopAccounts();
      if (refreshTimer) clearTimeout(refreshTimer);
      if (listTimer) clearTimeout(listTimer);
      for (const timer of releaseTimers) clearTimeout(timer);
      channel?.close();
    };
  }, [available]);

  return null;
}
