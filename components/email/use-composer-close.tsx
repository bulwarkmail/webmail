'use client';

import { useState, useRef, useEffect, type RefObject } from 'react';
import { useTranslations } from 'next-intl';
import { discardWithUndo, openKeptDraft, showDraftSavedToast } from '@/lib/compose/draft-close-toast';
import { watchUserEdits } from '@/lib/compose/user-edits';
import { pluginWriteRunning } from '@/lib/plugin-sandbox/composer-registry';
import { onSendQuestion } from '@/lib/outgoing/send-pipeline';
import { subscribe as subscribeHostDialogs } from '@/lib/plugin-sandbox/host-dialog';
import { waitForPendingUploads } from '@/lib/email-composer-utils';
import { getDesktopBridge } from '@/lib/desktop/bridge';
import { askInWindow } from '@/lib/desktop/dialog-window';
import { toast } from '@/stores/toast-store';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Save } from '@/components/icons';
import type { EmailComposerProps } from './email-composer';
import type { ComposerAttachment } from './composer-attachments';
import type { useDraftSession, useDraftVersion } from './use-draft-saving';

export type ComposerCloseOutcome = 'closed' | 'stayed' | 'overtaken';

export interface ComposerCloseOptions {
  /** Keep an in-flight Send running and wait for it instead of cancelling it. */
  waitForSend?: boolean;
  /** Called when the close does not run: user stayed or a later request took its place. */
  onAbort?: (outcome: 'stayed' | 'overtaken') => void;
}

export type ComposerRequestClose = (
  afterClose?: () => void,
  options?: ComposerCloseOptions,
) => void;

interface CloseOptions extends Pick<EmailComposerProps,
  'onClose' | 'onDiscardDraft' | 'onRestoreDiscarded' | 'onDiscardStarted' | 'requestCloseRef'> {
  attachmentsRef: RefObject<ComposerAttachment[]>;
  composerRootRef?: RefObject<HTMLElement | null>;
  cancelSendAttempt: () => void;
  clearStateSnapshot: () => void;
  finishEdits: () => void;
  hasDraftContent: () => boolean;
  isSendActive?: () => boolean;
  /** The "Draft saved" toast this composer showed on closing, if any. */
  keptDraftToastRef: { current: string | null };
}

export function useComposerClose(
  version: ReturnType<typeof useDraftVersion>, session: ReturnType<typeof useDraftSession>, options: CloseOptions,
) {
  const {
    onClose, onDiscardDraft, onRestoreDiscarded, onDiscardStarted, requestCloseRef, attachmentsRef,
    composerRootRef, cancelSendAttempt, clearStateSnapshot, finishEdits, hasDraftContent, isSendActive,
    keptDraftToastRef,
  } = options;
  const {
    draftIdRef, draftAccountIdRef, draftBlobIdRef, draftLocalAccountIdRef, saveCloseAttemptRef,
    saveTimeoutRef, saveFailedRef, pluginSaveFailedRef, saveDraftRef,
  } = version;
  const {
    closedRef, explicitCloseRef, ownWindowRef, isDirtyRef, snapshotStateRef, sentRef,
    uneditedRef, changeVersionRef, savedVersionRef,
  } = session;
  const t = useTranslations('email_composer');
  const tUx = useTranslations('compose_ux');
  const tDock = useTranslations('compose_dock');
  const [isSavingAndClosing, setIsSavingAndClosing] = useState(false);
  const [isWaitingToSave, setIsWaitingToSave] = useState(false);
  // A host can hand a follow-up to requestCloseRef - "close this session, then
  // do that". It runs only once the composer really closes, never when the
  // guard dialog is cancelled, and never before onClose has had its say.
  const pendingCloseRef = useRef<{
    afterClose?: () => void;
    onAbort?: (outcome: 'stayed' | 'overtaken') => void;
  } | null>(null);
  const stopWatchingPendingRef = useRef<(() => void) | null>(null);

  const stopWatchingPending = () => {
    stopWatchingPendingRef.current?.();
    stopWatchingPendingRef.current = null;
  };

  const settlePending = (outcome: ComposerCloseOutcome) => {
    stopWatchingPending();
    const pending = pendingCloseRef.current;
    pendingCloseRef.current = null;
    if (!pending) return;
    if (outcome === 'closed') pending.afterClose?.();
    else pending.onAbort?.(outcome);
  };
  const settlePendingRef = useRef(settlePending);
  settlePendingRef.current = settlePending;

  // A waiting navigation target only counts while it stays the user's last
  // action: editing the composer or being asked / answering a sending question
  // drops it immediately.
  const watchPendingClose = () => {
    stopWatchingPending();
    if (!pendingCloseRef.current) return;
    const root = composerRootRef?.current ?? null;
    const isOwnClose = (e: Event) => e.target instanceof Element && !!e.target.closest('[data-testid="composer-close"]');
    const unwatchEdits = watchUserEdits(root, (event) => {
      if (!isOwnClose(event)) settlePending('stayed');
    });
    const onFieldChange = (event: Event) => {
      if (pluginWriteRunning() || isOwnClose(event)) return;
      if (event.target instanceof Element && root?.contains(event.target)) settlePending('stayed');
    };
    document.addEventListener('change', onFieldChange, true);
    const dropOnQuestion = () => {
      if (isSendActive?.()) settlePending('stayed');
    };
    const unwatchQuestions = onSendQuestion(dropOnQuestion);
    const unwatchDialogs = subscribeHostDialogs(dropOnQuestion);
    stopWatchingPendingRef.current = () => {
      unwatchEdits();
      document.removeEventListener('change', onFieldChange, true);
      unwatchQuestions();
      unwatchDialogs();
    };
  };

  // Only the close attempt is cancelled here; uploads keep their existing
  // removal/teardown behavior. A replaced composer must not save or close later.
  // If unmount happened because Send handed the message over, run the waiting step.
  useEffect(() => {
    const attempts = saveCloseAttemptRef;
    const sent = sentRef;
    return () => {
      if (attempts.current) attempts.current.cancelled = true;
      settlePendingRef.current(sent.current ? 'closed' : 'stayed');
    };
  }, [saveCloseAttemptRef, sentRef]);
  const [showCloseDialog, setShowCloseDialog] = useState(false);

  const emitClose = () => {
    closedRef.current = true;
    onClose?.();
    // A save that the server refused resets explicitCloseRef so the unmount
    // stash hands the text back to the host's continue-draft slot (#702). The
    // draft is still alive in that case, so a follow-up that would replace it
    // must not run - the rescue outranks the request that triggered it.
    settlePending(explicitCloseRef.current ? 'closed' : 'stayed');
  };

  const dismissCloseDialog = () => {
    settlePending('stayed');
    setShowCloseDialog(false);
  };

  const cleanClose = () => {
    if (!sentRef.current) cancelSendAttempt();
    explicitCloseRef.current = true;
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
    clearStateSnapshot();
    emitClose();
  };

  const cancelSaveAndClose = () => {
    const attempt = saveCloseAttemptRef.current;
    if (!attempt || attempt.saving) return;
    attempt.cancelled = true;
    saveCloseAttemptRef.current = null;
    setIsWaitingToSave(false);
    setIsSavingAndClosing(false);
  };

  // "Draft saved" with Open and Discard, once the composer closed and kept
  // its draft. Read before the close resets the refs; the Discard runs after
  // unmount, through the host's own discard, as the composer's Discard does.
  // Open goes the way of a draft opened from the list (openKeptDraft).
  const announceKeptDraft = () => {
    const draftId = draftIdRef.current;
    if (!draftId) return;
    const where = { accountId: draftAccountIdRef.current, localAccountId: draftLocalAccountIdRef.current, ...(draftBlobIdRef.current ? { blobId: draftBlobIdRef.current } : {}) };
    const ownWindowKept = ownWindowRef.current?.onDraftKept;
    if (ownWindowKept) {
      ownWindowKept(draftId, where);
      return;
    }
    const discard = onDiscardDraft;
    keptDraftToastRef.current = showDraftSavedToast(() => discard?.(draftId, where), {
      saved: t('draft_saved'),
      discard: t('discard'),
      open: tDock('open_draft'),
      discarded: tUx('draft_discarded'),
      undo: tUx('undo'),
    }, () => openKeptDraft(draftId, where));
  };

  const handleSaveDraftAndClose = async () => {
    if (saveCloseAttemptRef.current) return;
    const attempt = { cancelled: false, saving: false };
    saveCloseAttemptRef.current = attempt;
    cancelSendAttempt();
    setIsSavingAndClosing(true);
    setShowCloseDialog(false);
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
    try {
      setIsWaitingToSave(attachmentsRef.current.some(att => att.uploading));
      // Queued files also have uploading:true. Removed files leave the list,
      // so intentional cancellation does not become an upload failure.
      const result = await waitForPendingUploads(
        () => attachmentsRef.current,
        () => attempt.cancelled,
      );
      // The helper can finish its loop just as the user cancels the wait.
      if (attempt.cancelled) return;
      setIsWaitingToSave(false);
      if (result === 'failed') {
        showSaveFailure();
        return;
      }

      attempt.saving = true;
      // Read the latest text/identity as well as the confirmed attachment IDs:
      // the user can keep editing or remove files while uploads are pending.
      const savedId = await saveDraftRef.current({ announce: true });
      if (attempt.cancelled) return;
      if (saveFailedRef.current || !savedId) {
        // Nothing to save (no recipient, subject, text or file) isn't a failure.
        if (!saveFailedRef.current && !draftIdRef.current && !hasDraftContent()) {
          cleanClose();
          return;
        }
        showSaveFailure(pluginSaveFailedRef.current);
        return;
      }
      announceKeptDraft();
      explicitCloseRef.current = true;
      clearStateSnapshot();
      emitClose();
    } finally {
      if (saveCloseAttemptRef.current === attempt) {
        saveCloseAttemptRef.current = null;
        setIsWaitingToSave(false);
        setIsSavingAndClosing(false);
      }
    }
  };

  // Drops what the server doesn't have. A saved draft stays in Drafts as it
  // is; the bin deletes it once its Undo is over (handleDiscardClick).
  const handleDiscardAndClose = () => {
    cancelSaveAndClose();
    cancelSendAttempt();
    explicitCloseRef.current = true;
    // Discard owns the whole pending batch. Abort queued controllers too so
    // the serial upload loop skips them after the active upload settles.
    for (const attachment of attachmentsRef.current) {
      attachment.abortController?.abort();
    }
    setShowCloseDialog(false);
    finishEdits();
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
    clearStateSnapshot();
    emitClose();
  };

  // What Discard would leave: the draft saved before, if there is one.
  const saveFailureQuestion = () => tUx(draftIdRef.current ? 'save_failed_close_kept' : 'save_failed_close');

  // A desktop window, the older shell's OS dialog, or the in-page prompt.
  const showSaveFailure = (alreadyReported = false) => {
    if (!alreadyReported) toast.error(t('save_failed'));
    const question = saveFailureQuestion();
    const inPage = () => setShowCloseDialog(true);
    const asked = askInWindow({
      title: t('close_draft_title'),
      message: question,
      buttons: [{ label: t('cancel'), variant: 'secondary' }, { label: t('discard'), variant: 'destructive' }, { label: tUx('try_again') }],
      defaultIndex: 2,
    });
    if (asked) {
      void asked.answer.then((answer) => {
        const button = answer && answer !== 'failed' && 'button' in answer ? answer.button : -1;
        if (answer === 'failed') inPage();
        else if (button === 1) handleDiscardAndClose();
        else if (button === 2) void handleSaveDraftAndClose();
        else settlePending('stayed');
      });
      return;
    }
    const dialogs = getDesktopBridge()?.dialogs;
    if (!dialogs) {
      inPage();
      return;
    }
    const buttons = [tUx('try_again'), t('discard'), t('cancel')];
    void dialogs.confirm({
      type: 'warning',
      message: t('close_draft_title'),
      detail: question,
      buttons,
      defaultId: 0,
    }).then((choice) => {
      if (buttons[choice] === t('discard')) handleDiscardAndClose();
      else if (choice === 0) void handleSaveDraftAndClose();
      else settlePending('stayed');
    });
  };

  // Discard deletes the draft, also one that has no unsaved changes, such as
  // a scheduled message reopened with "Cancel and edit". Closing with X keeps it.
  // It asks nothing (compose-p2-10): the composer goes at once with "Draft
  // discarded · Undo", as Discard on the "Draft saved" toast does, and the
  // draft is deleted once Undo is no longer offered. Undo brings the composer
  // back with its text where the host can; elsewhere the last saved draft
  // stays in Drafts. A window of its own has the main window say it.
  const handleDiscardClick = () => {
    if (saveCloseAttemptRef.current?.saving || sentRef.current) return;
    cancelSaveAndClose();
    if (!isDirtyRef.current && !draftIdRef.current) {
      settlePending('stayed');
      cleanClose();
      return;
    }
    settlePending('stayed');
    const draftId = draftIdRef.current;
    // The login the draft was saved with, not the one the current From belongs
    // to: the same id names another message on another server.
    const where = { accountId: draftAccountIdRef.current, localAccountId: draftLocalAccountIdRef.current, ...(draftBlobIdRef.current ? { blobId: draftBlobIdRef.current } : {}) };
    const snapshot = snapshotStateRef.current();
    const discard = onDiscardDraft;
    const restore = onRestoreDiscarded;
    const windowDiscarded = ownWindowRef.current?.onDraftDiscarded;
    if (draftId && !windowDiscarded) onDiscardStarted?.(draftId);
    handleDiscardAndClose();
    // Also before the first save: the text must not go without an Undo (desktop-p3-1).
    if (windowDiscarded) {
      windowDiscarded(draftId, where, snapshot);
      return;
    }
    discardWithUndo(
      () => { if (draftId) discard?.(draftId, where); },
      { discarded: tUx('draft_discarded'), undo: tUx('undo') },
      restore ? () => restore(snapshot) : undefined,
    );
  };

  // X, Escape, another message, a host's tab: one rule, as drafts save
  // themselves. Closing keeps the draft and says so, with Discard on the
  // toast; it asks only when the save fails. A message the user hasn't
  // touched (a reply opened and closed again) leaves nothing behind.
  // When a close save or a Send is already running, a new request replaces
  // only the waiting follow-up so the last click wins without saving twice.
  const handleClose: ComposerRequestClose = (afterClose, closeOptions) => {
    settlePending('overtaken');
    if (afterClose || closeOptions?.onAbort) {
      pendingCloseRef.current = { afterClose, onAbort: closeOptions?.onAbort };
    }
    if (closeOptions?.waitForSend && isSendActive?.() && !sentRef.current) {
      watchPendingClose();
      return;
    }
    if (saveCloseAttemptRef.current) {
      watchPendingClose();
      return;
    }
    if (sentRef.current || uneditedRef.current || (!isDirtyRef.current && !draftIdRef.current)) {
      cleanClose();
      return;
    }
    const savedAlready = draftIdRef.current !== null
      && changeVersionRef.current === savedVersionRef.current
      && !saveFailedRef.current
      && !attachmentsRef.current.some(att => att.uploading || att.error);
    if (!isDirtyRef.current || savedAlready) {
      announceKeptDraft();
      cleanClose();
      return;
    }
    watchPendingClose();
    void handleSaveDraftAndClose();
  };

  // Called when an in-flight Send attempt ends while the composer is still mounted.
  const onSendAttemptSettled = (sent: boolean) => {
    if (!pendingCloseRef.current) return;
    if (sent) cleanClose();
    else settlePending('stayed');
  };

  // Expose the dirty-aware close handler so external hosts (e.g. the Pro tab
  // bar) can trigger the same "Save or discard draft?" guard. Re-assigned on
  // every render to capture the latest closure over the live refs/state.
  useEffect(() => {
    if (!requestCloseRef) return;
    requestCloseRef.current = handleClose;
    return () => {
      requestCloseRef.current = null;
    };
  });

  const saveFailureDialog = (
    <Dialog
      isOpen={showCloseDialog}
      onClose={() => dismissCloseDialog()}
      role="alertdialog"
      showClose={false}
      title={t('close_draft_title')}
      description={saveFailureQuestion()}
      footer={
        <>
          <Button variant="outline" onClick={() => dismissCloseDialog()}>
            {t('cancel')}
          </Button>
          <Button variant="destructive" onClick={() => handleDiscardAndClose()}>
            {t('discard')}
          </Button>
          <Button onClick={() => void handleSaveDraftAndClose()}>
            <Save className="w-4 h-4 me-2" />
            {tUx('try_again')}
          </Button>
        </>
      }
    />
  );
  const uploadWait = isWaitingToSave && (
    <div className="flex items-center justify-between gap-2 px-4 py-2 border-t shrink-0" data-testid="composer-save-upload-wait">
      <span role="status" className="text-sm text-muted-foreground">{t('attachment_uploading')}</span>
      <Button variant="outline" size="sm" onClick={() => {
        cancelSaveAndClose();
        settlePending('stayed');
      }}>{t('cancel')}</Button>
    </div>
  );
  return {
    cleanClose, emitClose, handleClose, handleDiscardClick, onSendAttemptSettled, showCloseDialog,
    isSavingAndClosing, saveFailureDialog, uploadWait,
  };
}
