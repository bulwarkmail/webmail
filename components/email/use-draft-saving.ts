'use client';

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction, type RefObject } from 'react';
import { useTranslations } from 'next-intl';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { emailStoreIfCreated } from '@/stores/email/store-handle';
import { isAppLockedNow } from '@/lib/app-lock/state';
import { registerComposeFlush, registerComposeSnapshot } from '@/lib/compose-flush-registry';
import { getDesktopBridge } from '@/lib/desktop/bridge';
import { noteOpenDraft, type OpenDraft } from '@/lib/desktop/window-restore';
import { loginIsHere } from '@/lib/login-client';
import { isStandInId } from '@/lib/jmap/stand-in-ids';
import { noteDraftReplacedElsewhere } from '@/lib/offline/queue';
import { draftSaved } from '@/lib/plugin-composer-hooks';
import { emailHooks } from '@/lib/plugin-hooks';
import { debug } from '@/lib/debug';
import { announce as announceStatus } from '@/lib/announce';
import { unnamedAttachmentName } from '@/lib/attachment-name';
import { keepRescuedDraft } from '@/lib/popout/rescued-drafts';
import { holdDraft } from '@/lib/tab-claim';
import { generateUUID } from '@/lib/uuid';
import { useTimeoutWhileMounted } from '@/hooks/use-timeout-while-mounted';
import { toast } from '@/stores/toast-store';
import { KEYWORD_PREFIX } from '@/lib/thread-utils';
import { appendPlainTextSignature } from '@/lib/signature-utils';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { AlmostSavedDraft } from '@/lib/plugin-types';
import type { RescuedDraft } from '@/lib/popout/channel';
import type { ReplyThreadingHeaders } from '@/lib/email-threading';
import type { MessagePriority } from '@/lib/message-priority';
import { attachmentBlobKey, attachmentIdentity, type ComposerAttachment } from './composer-attachments';
import { buildEmbeddedSignatureHtml, composerTextPart, type SignatureIdentityLike } from './compose-format';
import type { ComposerDraftData, EmailComposerProps } from './email-composer';

/** How often an automatic sign-out looks whether a send in flight has finished. */
const SEND_WAIT_POLL_MS = 100;

/** How long a plugin may take over onBeforeDraftAutoSave before the save goes on without it. */
const DRAFT_HOOK_TIMEOUT_MS = 5000;

export function useDraftVersion(initialData: ComposerDraftData | null | undefined) {
  const [draftId, setDraftId] = useState<string | null>(initialData?.draftId ?? null);
  // Mirror of draftId for synchronous reads inside chained saves; React's
  // setDraftId is async, so a queued saveDraft would otherwise see the old
  // value and try to destroy a draft that was just replaced.
  const draftIdRef = useRef<string | null>(initialData?.draftId ?? null);
  // Where draftId lives, when not in the own account; kept in step with it.
  const [draftAccountId, setDraftAccountId] = useState<string | undefined>(initialData?.draftAccountId);
  const draftAccountIdRef = useRef<string | undefined>(initialData?.draftAccountId);
  // What draftId looked like when it was opened or saved; kept in step with it.
  const draftBlobIdRef = useRef<string | undefined>(initialData?.draftBlobId);
  // The login draftId was saved through (see ComposerDraftData); kept in step with it.
  const draftLocalAccountIdRef = useRef<string | undefined>(initialData?.draftLocalAccountId);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  // The last save stayed on this device: the server wasn't there.
  const [savedOnDevice, setSavedOnDevice] = useState(false);
  const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const lastSavedDataRef = useRef<string>("");
  // Tracks the currently-running saveDraft so concurrent callers (autosave
  // timer + send button) serialize instead of issuing parallel destroy/create
  // requests with the same draftId. See bug #303.
  const inflightSaveRef = useRef<Promise<string | null> | null>(null);
  // Whether the most recent save attempt failed. saveDraftOnce swallows its
  // errors and returns null - the same value it returns for an empty draft -
  // so this is the only way to distinguish the two.
  const saveFailedRef = useRef(false);
  // Ref to latest saveDraft for use in event handlers with stale closures
  const saveDraftRef = useRef<(opts?: { auto?: boolean; announce?: boolean }) => Promise<string | null>>(() => Promise.resolve(null));

  const lastDraftIdRef = useRef<string | null>(initialData?.draftId ?? null);
  const rescueRequestRef = useRef<() => RescuedDraft | null>(() => null);
  const isSendingRef = useRef(false);
  const saveCloseAttemptRef = useRef<{ cancelled: boolean; saving: boolean } | null>(null);
  return {
    draftIdRef, draftAccountIdRef, draftBlobIdRef, draftLocalAccountIdRef, saveTimeoutRef, lastSavedDataRef,
    inflightSaveRef, saveFailedRef, saveDraftRef, lastDraftIdRef, rescueRequestRef, isSendingRef,
    saveCloseAttemptRef, draftId, setDraftId, draftAccountId, setDraftAccountId,
    saveStatus, setSaveStatus, savedOnDevice,
    setSavedOnDevice,
  };
}

type Version = ReturnType<typeof useDraftVersion>;

interface Session {
  effectiveSessionKey: string;
  ownWindow: EmailComposerProps['ownWindow'];
  onSaveState: EmailComposerProps['onSaveState'];
  hostGone: EmailComposerProps['hostGone'];
  onOpenDraft: EmailComposerProps['onOpenDraft'];
  initialData: EmailComposerProps['initialData'];
  explicitCloseRef: RefObject<boolean>;
  hasEditsRef: RefObject<boolean>;
  uneditedRef: RefObject<boolean>;
  sentRef: RefObject<boolean>;
  closedRef: RefObject<boolean>;
  isDirtyRef: RefObject<boolean>;
  snapshotStateRef: RefObject<() => ComposerDraftData>;
  changeVersionRef: RefObject<number>;
  savedVersionRef: RefObject<number>;
  attachmentsRef: RefObject<ComposerAttachment[]>;
  onClose: EmailComposerProps['onClose'];
  /** The login the composer was opened in. */
  login: string | null;
}

export function useDraftSession(version: Version, session: Session) {
  const {
    draftIdRef, draftAccountIdRef, draftLocalAccountIdRef, saveTimeoutRef, inflightSaveRef,
    saveFailedRef, saveDraftRef, rescueRequestRef, isSendingRef,
  } = version;
  const {
    effectiveSessionKey, ownWindow, onSaveState, hostGone, onOpenDraft, initialData, explicitCloseRef, hasEditsRef,
    uneditedRef, sentRef, closedRef, isDirtyRef, snapshotStateRef, changeVersionRef, savedVersionRef,
    attachmentsRef, onClose, login,
  } = session;
  const t = useTranslations('email_composer');
  // Saves what the server doesn't have yet, with the same save the close and
  // send paths use, and says whether there was anything to save. A send in
  // flight goes first: a message that went out needs no draft. Throws when the
  // server refused.
  const saveUnsaved = useCallback(async (): Promise<boolean> => {
    while (isSendingRef.current) await new Promise((resolve) => setTimeout(resolve, SEND_WAIT_POLL_MS));
    if (sentRef.current || uneditedRef.current) return false;
    const unsaved = changeVersionRef.current !== savedVersionRef.current || saveFailedRef.current;
    if (!unsaved) return false;
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
    // Typing goes on while a save runs: until the server has the newest text. The caller
    // limits how long that may take.
    for (;;) {
      const before = savedVersionRef.current;
      await saveDraftRef.current();
      if (saveFailedRef.current) throw new Error('The draft was not saved');
      // Nothing newer, or nothing worth a draft.
      if (changeVersionRef.current === savedVersionRef.current) return true;
      if (savedVersionRef.current === before) return false;
    }
  }, [
    changeVersionRef, isSendingRef, saveDraftRef, saveFailedRef, savedVersionRef, saveTimeoutRef, sentRef, uneditedRef,
  ]);

  // The page that holds this composer goes with it (another app, another
  // page): the draft is saved on the way out, as closing it does. One that
  // can't be saved waits for the mail page, and for its login should that be gone.
  const saveOnLeaving = async () => {
    if (!useAuthStore.getState().isAuthenticated || isAppLockedNow()) return;
    // The draft goes without the files still on their way up, so it says which.
    const missing = uneditedRef.current ? [] : attachmentsRef.current.filter((att) => att.uploading);
    for (const att of missing) att.abortController?.abort();
    if (missing.length > 0) toast.error(t('upload_failed', { filename: missing.map((att) => att.name).join(', ') }));
    try {
      if (await saveUnsaved()) toast.success(t('draft_saved'));
    } catch {
      const state = snapshotStateRef.current();
      const auth = useAuthStore.getState();
      if (!auth.isAuthenticated || isAppLockedNow()) return;
      keepRescuedDraft(state);
      toast.error(t('save_failed'));
    }
  };
  // The composer's own login was signed out, removed or refused: the message is
  // no other login's. It closes, and what the server doesn't have waits under
  // "Continue draft" until that login is back. A window of its own is closed by
  // its shell. An empty account list says nothing (demo mode has none).
  const ownLoginGone = () => !!login && !ownWindow && useAuthStore.getState().isAuthenticated
    && useAccountStore.getState().accounts.length > 0 && !loginIsHere(login);
  const giveBackRef = useRef<() => boolean>(() => false);
  giveBackRef.current = () => {
    if (explicitCloseRef.current || sentRef.current || !ownLoginGone()) return false;
    explicitCloseRef.current = true;
    const waiting = rescueRequestRef.current()?.state;
    if (waiting?.unsaved) keepRescuedDraft(waiting);
    onClose?.();
    return true;
  };
  // The composer draws again with every change of the account list.
  const loginGone = ownLoginGone();
  useEffect(() => { if (loginGone) giveBackRef.current(); }, [loginGone]);
  const goneRef = useRef(false);
  const leavingRef = useRef<Promise<void> | null>(null);
  // Keep the latest edits or a newly assigned draft id in the host's
  // memory across a remount. Without a host left to keep them, save them.
  const handOffOnUnmount = () => {
    goneRef.current = true;
    // Its login went with it, such as with its tab.
    if (explicitCloseRef.current || giveBackRef.current()) return;
    if (onSaveState && (hasEditsRef.current || uneditedRef.current || draftIdRef.current !== (initialData?.draftId ?? null))) {
      onSaveState(snapshotStateRef.current());
    }
    if (hostGone?.()) leavingRef.current = saveOnLeaving();
  };
  // The host and the opening draft belong to this mount. Read edits at teardown.
  useEffect(() => {
    goneRef.current = false;
    return handOffOnUnmount;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A composer that comes back with the app: a draft it opened on counts from the start.
  // Gone with the composer: sent, discarded or closed.
  const onOpenDraftRef = useRef(onOpenDraft);
  onOpenDraftRef.current = onOpenDraft;
  // Each draft comes back in one place: with the host that asked for it, else with the app.
  // And no other window opens it meanwhile (lib/tab-claim.ts).
  const heldRef = useRef<{ key: string; release: () => void } | null>(null);
  const noteDraftRef = useRef((draft: OpenDraft) => {
    // Saved after the composer went: it is open nowhere any more.
    if (goneRef.current) return;
    const key = `${draft.localAccountId ?? ''} ${draft.draftId}`;
    if (heldRef.current?.key !== key) {
      const before = heldRef.current;
      heldRef.current = { key, release: holdDraft(draft) };
      before?.release();
    }
    if (onOpenDraftRef.current) onOpenDraftRef.current(draft);
    else noteOpenDraft(effectiveSessionKey, draft);
  });
  useEffect(() => {
    // Only with its login: after a restart it is read by that and its id.
    if (draftIdRef.current && draftLocalAccountIdRef.current) noteDraftRef.current({ draftId: draftIdRef.current, localAccountId: draftLocalAccountIdRef.current, ownerAccountId: draftAccountIdRef.current });
    return () => {
      noteOpenDraft(effectiveSessionKey, null);
      heldRef.current?.release();
      heldRef.current = null;
    };
  }, [effectiveSessionKey, draftIdRef, draftLocalAccountIdRef, draftAccountIdRef]);

  // Auto-save draft to server on page close (best-effort)
  const ownWindowRef = useRef(ownWindow);
  ownWindowRef.current = ownWindow;
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      // The lock saved what it could and is on its way to the lock screen: no prompt, and no copy of the text.
      if (isAppLockedNow()) return;
      const own = ownWindowRef.current;
      if (!own) {
        if (!isDirtyRef.current || explicitCloseRef.current || sentRef.current) return;
        const unsaved = changeVersionRef.current !== savedVersionRef.current || saveFailedRef.current;
        if (!unsaved) return;
        // A request started now is dropped with the page. The browser's question keeps
        // the page there while the save runs; the desktop app waits for it by itself.
        void saveDraftRef.current();
        if (!getDesktopBridge()?.lifecycle) event.preventDefault();
        return;
      }
      // This composer closed itself: nothing left to keep.
      if (closedRef.current) return;
      // Closing now could stop a send halfway.
      if (isSendingRef.current) {
        event.preventDefault();
        return;
      }
      // Sent, discarded or saved and closed.
      if (explicitCloseRef.current || sentRef.current) return;
      if (!isDirtyRef.current) return;
      const state = snapshotStateRef.current();
      own.onUnloadState?.(state);
      if (!state.unsaved) return;
      // A request started while a window closes is dropped, so another window
      // saves it, but not when:
      // - a plugin may change or stop what is saved, as it only runs here (and
      //   rescueDraft says no while plugins haven't started);
      // - the last save failed or the browser is offline, so that window's
      //   would likely fail too, with nobody looking;
      // - a save is running: its new id is unknown, and two saves make two drafts.
      const canHandOver = own.rescueDraft
        && emailHooks.onBeforeDraftAutoSave.size === 0
        && !saveFailedRef.current
        && navigator.onLine !== false
        && !inflightSaveRef.current;
      if (canHandOver) {
        const draft = rescueRequestRef.current();
        if (!draft || own.rescueDraft?.(draft)) return;
      }
      // Nobody can take it. The prompt keeps the window open: "stay" lets the
      // save run, and "leave" is the user's own choice.
      saveDraftRef.current();
      event.preventDefault();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [
    changeVersionRef, closedRef, explicitCloseRef, inflightSaveRef, isDirtyRef, isSendingRef, rescueRequestRef,
    saveDraftRef, saveFailedRef, savedVersionRef, sentRef, snapshotStateRef,
  ]);

  // An automatic sign-out saves what the server doesn't have yet (saveUnsaved).
  // It waits for a send in flight within its own time limit. A save the server
  // refused throws, so the login page can say a draft wasn't saved. A save on
  // the way out stays registered until it is done.
  useEffect(() => {
    const stop = registerComposeFlush(async () => { await saveUnsaved(); });
    return () => {
      if (leavingRef.current) void leavingRef.current.finally(stop);
      else stop();
    };
  }, [saveUnsaved]);

  // Where this composer's text is, for the app lock.
  useEffect(() => registerComposeSnapshot({
    ownWindow: !!ownWindowRef.current,
    state: () => (sentRef.current || uneditedRef.current ? null : snapshotStateRef.current()),
    draft: () => (draftIdRef.current && !sentRef.current
      ? { draftId: draftIdRef.current, localAccountId: draftLocalAccountIdRef.current, ownerAccountId: draftAccountIdRef.current }
      : null),
  }), [draftAccountIdRef, draftIdRef, draftLocalAccountIdRef, sentRef, snapshotStateRef, uneditedRef]);

  return { ...session, ownWindowRef, noteDraftRef };
}

interface DraftFields {
  client: IJMAPClient | null | undefined;
  sender: { fromEmail?: string; fromName?: string };
  draftRecipients: () => { toAddresses: string[]; ccAddresses: string[]; bccAddresses: string[] };
  draftHasContent: (to: string[]) => boolean;
  login: string | undefined;
  currentIdentityRawId: string | undefined;
  selectedIdentityId: string | null;
  subAddressTag: string;
  subject: string;
  body: string;
  plainTextMode: boolean;
  signature: SignatureIdentityLike;
  /** Plain text: whether the body ends with the composer's own signature (ComposerDraftData.signatureAtEnd). */
  signatureAtEnd: boolean | undefined;
  signatureSeparatorEnabled: boolean;
  imageAltText: (alt: string) => string;
  priority: MessagePriority;
  selectedTagIds: string[];
  replyThreadingHeaders: ReplyThreadingHeaders | null;
  classification: string | null | undefined;
  attachments: ComposerAttachment[];
  attachmentsRef: RefObject<ComposerAttachment[]>;
  setAttachments: Dispatch<SetStateAction<ComposerAttachment[]>>;
  rehomeForeignBlobs: (accountId?: string, cids?: ReadonlySet<string>, copied?: Map<string, string>) => Promise<void>;
  removeDraftVersion: (id: string, localAccountId?: string, accountId?: string, blobId?: string) => Promise<void>;
  toStr: string;
  ccStr: string;
  bccStr: string;
  firstEditSeen: boolean;
  onDraftChange: () => void;
  /** The id plugins know this composer by (onBeforeDraftAutoSave's `composerId`). */
  composerId?: string | null;
}

export function useDraftSaving(version: Version, session: ReturnType<typeof useDraftSession>, fields: DraftFields) {
  const t = useTranslations('email_composer');
  const {
    draftIdRef, draftAccountIdRef, draftBlobIdRef, draftLocalAccountIdRef, saveTimeoutRef, lastSavedDataRef,
    inflightSaveRef, saveFailedRef, saveDraftRef, lastDraftIdRef, rescueRequestRef,
    saveCloseAttemptRef, setDraftId, setDraftAccountId, setSaveStatus,
    setSavedOnDevice,
  } = version;
  const {
    changeVersionRef, savedVersionRef, snapshotStateRef, ownWindowRef, isDirtyRef, noteDraftRef,
  } = session;
  const {
    client: composerClient, sender, draftRecipients, draftHasContent, currentIdentityRawId, selectedIdentityId,
    subAddressTag, subject, body, plainTextMode, signature: signatureIdentity, signatureAtEnd, signatureSeparatorEnabled,
    imageAltText, priority, selectedTagIds, classification, replyThreadingHeaders, attachments, attachmentsRef, setAttachments,
    rehomeForeignBlobs, removeDraftVersion, toStr, ccStr, bccStr, firstEditSeen, onDraftChange,
  } = fields;

  const draftAttachmentSources = () => attachmentsRef.current
    .filter((att): att is ComposerAttachment & { blobId: string } => !!att.blobId && !att.uploading);

  // cid/disposition keep restored inline parts matched to the body's references.
  const draftAttachments = (sources = draftAttachmentSources()) => sources
    .map(att => ({
      blobId: att.blobId,
      name: att.name,
      type: att.type,
      size: att.size,
      ...(att.cid ? { cid: att.cid } : {}),
      ...(att.disposition ? { disposition: att.disposition } : {}),
    }));

  // What a saved draft holds, as of now. No awaits: a closing window has none to spare.
  const draftContent = (attachmentSources = draftAttachmentSources()) => {
    // A draft has to carry the signature just like a sent mail does. It is
    // otherwise only appended at send time, so every body the signature was
    // never embedded into - a reply/forward with the default "below quote"
    // position, or an identity whose signature the composer only previewed
    // below the editor - was saved without it (#823). Embed the *marked-up*
    // form so re-opening the draft round-trips the signature as one block and
    // signatureAlreadyInBody sees it instead of appending a second copy.
    const draftSignatureHtml = !signatureIdentity
      ? ''
      : buildEmbeddedSignatureHtml(signatureIdentity, {
          embed: true,
          separator: signatureSeparatorEnabled,
        });
    const draftHtmlBody = plainTextMode ? undefined : `${body}${draftSignatureHtml}`;
    const draftTextBody = plainTextMode
      ? (!signatureIdentity
          ? body
          : appendPlainTextSignature(body, signatureIdentity, { separator: signatureSeparatorEnabled }))
      : composerTextPart(draftHtmlBody!, imageAltText);

    return { uploadedAttachments: draftAttachments(attachmentSources), draftHtmlBody, draftTextBody };
  };

  const draftOptions = () => ({
    priority,
    classification,
    // A plain-text draft says whether its end is the composer's signature:
    // the one added here is (#2130).
    ...(plainTextMode ? { signatureAtEnd: signatureIdentity ? true : signatureAtEnd } : {}),
    ...(selectedTagIds.length > 0 ? { keywords: selectedTagIds.map((id) => KEYWORD_PREFIX + id) } : {}),
  });

  // The save below, for another window to make as this one closes. Null with nothing to save.
  rescueRequestRef.current = () => {
    const { toAddresses, ccAddresses, bccAddresses } = draftRecipients();
    if (!draftHasContent(toAddresses)) return null;
    const { uploadedAttachments, draftHtmlBody, draftTextBody } = draftContent();
    const { fromEmail, fromName } = sender;
    const login = fields.login;
    const previousLogin = draftLocalAccountIdRef.current;
    // A version saved through another login, or one not known, can't be replaced from this one.
    const replaces = previousLogin === login;
    return {
      localAccountId: login,
      to: toAddresses,
      subject,
      body: draftTextBody,
      cc: ccAddresses,
      bcc: bccAddresses,
      identityId: currentIdentityRawId,
      fromEmail,
      draftId: replaces ? draftIdRef.current || undefined : undefined,
      attachments: uploadedAttachments,
      fromName,
      htmlBody: draftHtmlBody,
      inReplyTo: replyThreadingHeaders?.inReplyTo,
      references: replyThreadingHeaders?.references,
      options: {
        ...draftOptions(),
        previousDraftAccountId: replaces ? draftAccountIdRef.current : undefined,
        ...(replaces && draftBlobIdRef.current ? { previousDraftBlobId: draftBlobIdRef.current } : {}),
      },
      state: snapshotStateRef.current(),
    };
  };

  type Source = ComposerAttachment & { blobId: string };

  function resolveDraftAttachments(
    savedDraft: AlmostSavedDraft,
    hookAttachmentSources: Map<string, ComposerAttachment> | undefined,
    copiedBlobIds: Map<string, string> | undefined,
    attachmentSources: Source[],
  ) {
    const savedAttachments = hookAttachmentSources && copiedBlobIds
      ? savedDraft.attachments?.map(({ draftAttachmentId, ...att }) => {
          if (!copiedBlobIds.size) return att;
          const source = draftAttachmentId ? hookAttachmentSources.get(draftAttachmentId) : undefined;
          if (source) {
            const copied = source.blobId === att.blobId ? copiedBlobIds.get(attachmentBlobKey(source)) : undefined;
            return copied ? { ...att, blobId: copied } : att;
          }

          // Older hooks may rebuild the attachment without its ID. Only
          // use the raw blob ID if the possible sources agree on the result.
          const resolvedBlobIds = new Set(attachmentSources
            .filter(part => part.blobId === att.blobId)
            .map(part => copiedBlobIds.get(attachmentBlobKey(part)) ?? part.blobId));
          if (resolvedBlobIds.size > 1) {
            throw new Error('Draft hooks must preserve draftAttachmentId for attachments with the same blob ID across accounts');
          }
          const [blobId = att.blobId] = resolvedBlobIds;
          return { ...att, blobId };
        })
      : draftAttachments();
    return savedAttachments;
  }

  async function replaceDraft(
    composerClient: IJMAPClient,
    savedDraft: AlmostSavedDraft,
    hookAttachmentSources: Map<string, ComposerAttachment> | undefined,
    attachmentSources: Source[],
    previousDraftLogin: string | undefined,
    previousDraftAccountId: string | undefined,
    previousDraftBlobId: string | undefined,
    savingLogin: string | undefined,
  ) {
    // The previous version was saved through another login - From has been
    // switched to another account's identity since. The saving login would
    // destroy whatever has its id on its own server, so that version goes
    // through its own login, once the new one exists. Where that isn't known, it stays.
    const replacedElsewhere = !!savedDraft.draftId && previousDraftLogin !== savingLogin;

    // Use the JMAP client and raw identity id for the *owning* account
    // - falls back to active client for single-account / same-account
    // identities. Within that login
    // the draft goes to the account owning the From identity (a group's own
    // Drafts), and the replaced version is destroyed where it lives (#1090).
    const draftAccountId = composerClient.resolveSendAccountId
      ? await composerClient.resolveSendAccountId(savedDraft.fromEmail)
      : undefined;
    const copiedBlobIds = hookAttachmentSources ? new Map<string, string>() : undefined;
    try {
      await rehomeForeignBlobs(draftAccountId ?? composerClient.getAccountId?.(), undefined, copiedBlobIds);
    } catch (error) {
      // The save below then fails with blobNotFound and reports it.
      debug.warn('email', 'Failed to copy forwarded parts to the sending account:', error);
    }
    const savedAttachments = resolveDraftAttachments(savedDraft, hookAttachmentSources, copiedBlobIds, attachmentSources);
    const ownAccountId = composerClient === useAuthStore.getState().client ? composerClient.getAccountId?.() : undefined;
    const ownDraftsId = ownAccountId && (!draftAccountId || draftAccountId === ownAccountId)
      ? emailStoreIfCreated()?.getState().mailboxes.find((mb) => mb.role === 'drafts' && !mb.isShared)?.id
      : undefined;
    const savedDraftId = await composerClient.createDraft(
      savedDraft.to,
      savedDraft.subject,
      savedDraft.body,
      savedDraft.cc,
      savedDraft.bcc,
      savedDraft.identityId,
      savedDraft.fromEmail,
      replacedElsewhere ? undefined : savedDraft.draftId,
      savedAttachments,
      savedDraft.fromName,
      savedDraft.htmlBody,
      replyThreadingHeaders?.inReplyTo,
      replyThreadingHeaders?.references,
      {
        ...draftOptions(),
        accountId: draftAccountId,
        previousDraftAccountId: replacedElsewhere ? undefined : previousDraftAccountId,
        ...(previousDraftBlobId && !replacedElsewhere ? { previousDraftBlobId } : {}),
        ...(ownDraftsId ? { draftsMailboxId: ownDraftsId } : {}),
      },
    );
    if (replacedElsewhere) {
      if (isStandInId(savedDraftId) && savingLogin) {
        // The new version is only on this device: the old one stays until it's up.
        const previousClient = previousDraftLogin ? useAuthStore.getState().getClientForAccount(previousDraftLogin) : undefined;
        if (await previousClient?.isDraftVersion(savedDraft.draftId!, previousDraftAccountId, previousDraftBlobId)) {
          await noteDraftReplacedElsewhere(savingLogin, savedDraftId, { login: previousDraftLogin!, jmap: previousDraftAccountId, id: savedDraft.draftId!, blobId: previousDraftBlobId });
        }
      } else {
        await removeDraftVersion(savedDraft.draftId!, previousDraftLogin, previousDraftAccountId, previousDraftBlobId);
      }
    }

    return { savedDraftId, draftAccountId, savedAttachments };
  }

  async function refreshDraftParts(
    composerClient: IJMAPClient,
    savedDraftId: string,
    draftAccountId: string | undefined,
    savedAttachments: AlmostSavedDraft['attachments'],
  ) {
    // Re-point every saved attachment at the matching part (by name+size)
    // of the version just created. Parts hydrated from a previous draft
    // version died when that version was destroyed (#849), and an upload's
    // own blobId expires after the server's upload TTL (RFC 8620 §6.1), so
    // a message written for longer failed to save or send with
    // blobNotFound (#1243).
    // A part lives as long as its draft version does.
    // The name each part was saved under: a chip renamed while the save ran
    // still matches its part.
    const savedNames = new Map(savedAttachments?.map(att => [att.blobId, att.name]));
    if (savedNames.size) {
      try {
        const freshDraft = await composerClient.getEmail(savedDraftId, draftAccountId);
        const freshParts = (freshDraft?.attachments ?? []).filter(p => !!p.blobId);
        if (freshParts.length) {
          const remap = (list: ComposerAttachment[]): ComposerAttachment[] => {
            const claimed = new Set<number>();
            return list.map(att => {
              // Uploads that finished during the save are not in this version.
              if (!att.blobId || att.uploading || !savedNames.has(att.blobId)) return att;
              const savedName = savedNames.get(att.blobId) ?? att.name;
              const idx = freshParts.findIndex((p, i) =>
                !claimed.has(i) && (p.name || unnamedAttachmentName(p.type)) === savedName && p.size === att.size);
              if (idx === -1) return att;
              claimed.add(idx);
              return { ...att, blobId: freshParts[idx].blobId, fromDraftPart: true };
            });
          };
          // Ref first, synchronously: a send that awaited this save reads
          // attachmentsRef immediately, before React re-renders.
          attachmentsRef.current = remap(attachmentsRef.current);
          setAttachments(remap);
        }
      } catch (err) {
        // Keep the old blobIds: with create-before-destroy the next save
        // fails loudly instead of losing the draft.
        debug.warn('email', 'Failed to re-resolve draft attachment blobs:', err);
      }
    }
  }

  function buildDraft(
    { toAddresses, ccAddresses, bccAddresses }: ReturnType<DraftFields['draftRecipients']>,
    { uploadedAttachments, draftTextBody, draftHtmlBody }: ReturnType<typeof draftContent>,
    attachmentSources: Source[],
    previousDraftId: string | null,
  ) {
    const { fromEmail, fromName } = sender;
    const hookAttachmentSources = emailHooks.onBeforeDraftAutoSave.size > 0
      ? new Map<string, ComposerAttachment>()
      : undefined;
    const savedDraft: AlmostSavedDraft = {
      to: toAddresses,
      // Save an empty subject as empty. A "(No Subject)" placeholder here
      // came back as a real subject on reopen, and Send then skipped the
      // empty-subject warning (#1189).
      subject,
      body: draftTextBody,
      cc: ccAddresses,
      bcc: bccAddresses,
      identityId: currentIdentityRawId,
      fromEmail,
      draftId: previousDraftId || undefined,
      attachments: hookAttachmentSources
        ? uploadedAttachments.map((att, index) => {
            const draftAttachmentId = generateUUID();
            hookAttachmentSources.set(draftAttachmentId, attachmentSources[index]);
            return { ...att, draftAttachmentId };
          })
        : uploadedAttachments,
      fromName,
      htmlBody: draftHtmlBody,
    };
    return { savedDraft, hookAttachmentSources };
  }

  // `auto`: the debounced save while typing. Only that one may be skipped
  // by a plugin; saves on close and before send always run, or the text
  // would be lost.
  const saveDraftOnce = async (auto = false): Promise<string | null> => {
    const versionAtStart = changeVersionRef.current;

    const recipients = draftRecipients();
    const { toAddresses, ccAddresses, bccAddresses } = recipients;

    if (!draftHasContent(toAddresses)) {
      return null;
    }
    if (!composerClient) {
      // Its login has no connection: whoever is about to close this has to know.
      saveFailedRef.current = true;
      return null;
    }

    const attachmentSources = draftAttachmentSources();
    const content = draftContent(attachmentSources);
    const { draftHtmlBody, draftTextBody } = content;
    const { fromEmail, fromName } = sender;

    // Create a hash of current data to compare with last saved. Hashing the
    // composed bodies (not the raw editor body) means a signature that changed
    // under an unchanged body - switching identity, toggling the separator -
    // still triggers a re-save.
    // blobIds are deliberately left out of the attachment hash: after every
    // save, draft-part blobIds are re-resolved against the newly created
    // draft version (below), and hashing them would mark each save dirty
    // again - an endless save loop. attachmentIdentity tells files apart.
    const currentData = JSON.stringify({
      to: toAddresses, cc: ccAddresses, bcc: bccAddresses, subject, body: draftHtmlBody ?? draftTextBody,
      attachments: attachmentSources.map(attachmentIdentity),
      identityId: selectedIdentityId, fromEmail, fromName, subAddressTag, priority, classification, tags: [...selectedTagIds].sort(),
    });

    // Only save if data has changed
    if (currentData === lastSavedDataRef.current) {
      if (draftIdRef.current) {
        savedVersionRef.current = versionAtStart;
        // A save that failed in between was undone: the server has this text.
        if (saveFailedRef.current) {
          saveFailedRef.current = false;
          setSaveStatus('idle');
        }
      }
      return draftIdRef.current;
    }

    setSaveStatus('saving');

    try {
      const previousDraftId = draftIdRef.current;
      const previousDraftAccountId = draftAccountIdRef.current;
      const previousDraftLogin = draftLocalAccountIdRef.current;
      const previousDraftBlobId = draftBlobIdRef.current;
      const savingLogin = fields.login;
      const prepared = buildDraft(recipients, content, attachmentSources, previousDraftId);
      const { hookAttachmentSources } = prepared;
      let { savedDraft } = prepared;
      if (hookAttachmentSources) {
        // Plugins learn which composer's draft it is (each handler, whatever
        // the one before returned); the id is theirs to read, not to save.
        const withId = (draft: typeof savedDraft) => (fields.composerId ? { ...draft, composerId: fields.composerId } : draft);
        const outcome = await emailHooks.onBeforeDraftAutoSave.interceptWithValue(
          withId(savedDraft),
          (result) => (result && typeof result === 'object' ? withId(result as typeof savedDraft) : undefined),
          { timeoutMs: DRAFT_HOOK_TIMEOUT_MS },
        );
        if (outcome.allowed && fields.composerId) {
          const { composerId: _composerId, ...draft } = outcome.value as typeof savedDraft & { composerId?: string };
          outcome.value = draft;
        }
        if (!outcome.allowed && auto) {
          // Skipped: leave lastSavedDataRef alone so the next save retries.
          setSaveStatus('idle');
          return draftIdRef.current;
        }
        // Which version this one replaces is the composer's to say, not a plugin's.
        if (outcome.allowed) savedDraft = { ...outcome.value, draftId: previousDraftId || undefined };
      }
      const { savedDraftId, draftAccountId, savedAttachments } = await replaceDraft(
        composerClient, savedDraft, hookAttachmentSources, attachmentSources,
        previousDraftLogin, previousDraftAccountId, previousDraftBlobId, savingLogin,
      );
      const savedBlobId = await composerClient.draftBlobIdOf?.(savedDraftId, draftAccountId);
      // Update the ref synchronously so a queued save sees the new id and
      // doesn't try to destroy the just-replaced draft. The new version is in
      // the account owning the From identity, through the saving login.
      draftIdRef.current = savedDraftId;
      draftAccountIdRef.current = draftAccountId;
      draftBlobIdRef.current = savedBlobId;
      draftLocalAccountIdRef.current = savingLogin;
      // Before a save's promise settles: quitting waits for it, then keeps this list.
      noteDraftRef.current({ draftId: savedDraftId, localAccountId: savingLogin ?? useAuthStore.getState().activeAccountId, ownerAccountId: draftAccountId });
      setDraftId(savedDraftId);
      setDraftAccountId(draftAccountId);
      lastSavedDataRef.current = currentData;
      savedVersionRef.current = versionAtStart;

      if (savedAttachments?.length) await refreshDraftParts(composerClient, savedDraftId, draftAccountId, savedAttachments);

      setSavedOnDevice(isStandInId(savedDraftId));
      setSaveStatus('saved');
      saveFailedRef.current = false;
      lastDraftIdRef.current = savedDraftId;
      draftSaved(savedDraftId, savedDraft.subject);

      // Reset status after 2 seconds
      later(() => setSaveStatus('idle'), 2000);

      return savedDraftId;
    } catch (error) {
      console.error('Failed to save draft:', error);
      // A null return means both "nothing worth saving" and "the save broke",
      // so the outcome is recorded here for callers that have to tell them
      // apart - closing the composer on a failed save is worth a warning.
      saveFailedRef.current = true;
      setSaveStatus('error');
      later(() => setSaveStatus('idle'), 3000);
      return null;
    }
  };

  // The user can keep editing while the preceding save is in flight.
  // Read the fields and their version together when this save gets its turn.
  const saveDraftOnceRef = useRef(saveDraftOnce);
  saveDraftOnceRef.current = saveDraftOnce;

  // Serialize saves: each call waits for the previous in-flight save before
  // running. This prevents the autosave timer and the send button from
  // racing two `Email/set { destroy, create }` requests against the same
  // draftId, which left orphan drafts and (when EmailSubmission failed)
  // looked like "send didn't happen" (#303).
  const saveDraft = (opts: { auto?: boolean; announce?: boolean } = {}): Promise<string | null> => {
    const previous = inflightSaveRef.current;
    const promise = (async (): Promise<string | null> => {
      if (previous) {
        try { await previous; } catch { /* prior failure already reported */ }
      }
      const id = await saveDraftOnceRef.current(!!opts.auto);
      // Only the save the user asked for is read out: autosave would say it
      // every minute, and the save before sending is followed by "Sent".
      if (opts.announce && id && !saveFailedRef.current) announceStatus(t('draft_saved'));
      if (id && !saveFailedRef.current) ownWindowRef.current?.onDraftSaved?.(id, { accountId: draftAccountIdRef.current, localAccountId: draftLocalAccountIdRef.current });
      return id;
    })();
    inflightSaveRef.current = promise;
    promise.finally(() => {
      if (inflightSaveRef.current === promise) {
        inflightSaveRef.current = null;
      }
    });
    return promise;
  };

  // Keep saveDraftRef pointing to latest saveDraft
  saveDraftRef.current = saveDraft;

  const flushDraftBeforeSend = () => {
    // Resolve the freshest draftId we can. A scheduled autosave is cancelled
    // before anything is awaited and flushed behind the save in flight
    // (saveDraft queues), so one wait covers both. Left armed, the timer
    // could fire while the send waits and save beside it: the send then
    // destroys a version that save already replaced, and the version it
    // created stays in Drafts. On a slow server - seconds per save - this
    // hit most sends typed up to the last moment.
    // Read draftIdRef (not the React state) afterwards: the saves update it
    // synchronously, before React re-renders.
    let pendingSave = inflightSaveRef.current;
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
      pendingSave = saveDraftRef.current();
    }
    return pendingSave;
  };

  // Trigger auto-save when content changes (only if user modified something)
  useEffect(() => {
    // Clear existing timeout
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }

    // Save and close owns the final save while it waits for uploads.
    // Upload progress and completion must not schedule a competing autosave.
    if (saveCloseAttemptRef.current) return;

    // Don't auto-save if nothing has changed from initial state
    if (!isDirtyRef.current) {
      return;
    }

    // A restored tab reads the server draft. Save after each short pause
    // in typing so a quick reload has the whole edit, including changes
    // made while the previous save was on its way.
    const delay = session.onOpenDraft && !saveFailedRef.current ? 200 : 2000;
    saveTimeoutRef.current = setTimeout(() => {
      // Clear the ref so handleSend can distinguish "save scheduled" from
      // "save in flight" - the former still needs flushing, the latter is
      // tracked via inflightSaveRef.
      saveTimeoutRef.current = null;
      // Plugin observers (AI assist, grammar, …) get a debounced snapshot here.
      onDraftChange();
      void saveDraftRef.current({ auto: true });
    }, delay);

    // Cleanup on unmount
    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
    };
  }, [
    toStr, ccStr, bccStr, subject, body, attachments, priority, selectedTagIds, classification, firstEditSeen,
    selectedIdentityId, subAddressTag, sender.fromEmail, sender.fromName,
    onDraftChange, isDirtyRef, saveCloseAttemptRef, saveTimeoutRef, saveDraftRef,
    session.onOpenDraft, saveFailedRef,
  ]);
  const later = useTimeoutWhileMounted();

  return { saveDraft, flushDraftBeforeSend };
}
