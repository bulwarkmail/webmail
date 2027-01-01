"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ComposerDraftData, ComposerRequestClose } from "@/components/email/email-composer";
import type { EmailWriteSource } from "@/stores/email/types";
import type { AnsweredMessage } from "@/lib/outgoing/held-registry";
import type { Email } from "@/lib/jmap/types";
import type { ComposePrefill } from "@/lib/plugin-compose-gate";
import type { QuoteHeader } from "@/lib/plugin-types";
import { draftWasDeleted, onDraftsDeleted } from "@/lib/compose/deleted-drafts";
import { keepRescuedDraft, takeRescuedDraft } from "@/lib/popout/rescued-drafts";
import { loginIsHere } from "@/lib/login-client";

/**
 * Whether the login `draft` was written in is still here. Without it the draft
 * could not be saved or sent, so it is not opened: it waits (keepRescuedDraft)
 * until that login is back.
 */
export function draftLoginIsHere({ composerLogin }: ComposerDraftData): boolean {
  return !composerLogin || loginIsHere(composerLogin);
}

export type ComposerMode = 'compose' | 'reply' | 'replyAll' | 'forward';

/**
 * The mail page's composer session: whether a composer is open, what it was
 * opened with, and the ways to open, show again and clear it. A composer is
 * keyed on its session, so every fresh entry point starts a new one.
 *
 * `isMobile` and `setActiveView`: on a phone the composer takes the reader's
 * pane, so opening one shows that pane.
 */
export function useComposerSession(isMobile: boolean, setActiveView: (view: 'list' | 'viewer') => void) {
  const [showComposer, setShowComposerState] = useState(false);
  const [composerMode, setComposerMode] = useState<ComposerMode>('compose');
  const [composerDraftText, setComposerDraftText] = useState("");
  // Reply with attachments: the reply starts with the original's files.
  const [composerAttachOriginals, setComposerAttachOriginals] = useState(false);
  const [pendingDraft, setPendingDraft] = useState<ComposerDraftData | null>(null);
  const [composerSessionId, setComposerSessionId] = useState(0);
  // Mountain View draws the composer in a window, a card or the reading pane
  // depending on the width, and React mounts it anew in each. The composer hands
  // its edits over as it unmounts, too late for the one already mounting there,
  // so that one is mounted once more with them.
  const [composerRemount, setComposerRemount] = useState(0);
  // A draft carried over from a Pro compose tab answers the message that tab was
  // opened from, and an undone reply the one it answered before, whatever is
  // selected here. Holds for the session it arrived in.
  const [handedOffSource, setHandedOffSource] = useState<{ session: number; emailId?: string; source?: EmailWriteSource; email?: Email } | null>(null);
  const composerSessionRef = useRef(composerSessionId);
  composerSessionRef.current = composerSessionId;
  const composerRemountRef = useRef(composerRemount);
  composerRemountRef.current = composerRemount;
  const composerHostRef = useRef('pane');
  // The compose session docked under its message (dockedReply).
  const [dockedSession, setDockedSession] = useState<number | null>(null);
  // The reply session opened in the pane with Replies under the message off.
  const [paneSession, setPaneSession] = useState<number | null>(null);
  // A reply draft opened again from its message (compose-p2-6): it docks too.
  const [resumedReplySession, setResumedReplySession] = useState<number | null>(null);
  const showComposerRef = useRef(showComposer);
  showComposerRef.current = showComposer;
  // Keep the ref in sync synchronously on every show/hide, regardless of caller.
  const setShowComposer = useCallback<React.Dispatch<React.SetStateAction<boolean>>>((next) => {
    if (typeof next === 'boolean') showComposerRef.current = next;
    setShowComposerState((prev) => {
      const value = typeof next === 'function' ? next(prev) : next;
      showComposerRef.current = value;
      return value;
    });
  }, []);
  const pendingDraftRef = useRef(pendingDraft);
  pendingDraftRef.current = pendingDraft;
  // The "Continue draft" bar's draft deleted another way (the list, a pop-out's
  // bin, the bin of a composer since replaced): the bar goes. Text the server
  // never had stays, as a draft to come. An open composer's draft is its own.
  useEffect(() => onDraftsDeleted((deleted) => {
    if (showComposerRef.current) return;
    setPendingDraft((current) => {
      if (!current || !draftWasDeleted(deleted, current)) return current;
      if (!current.unsaved) return null;
      return { ...current, draftId: null, draftAccountId: undefined, draftBlobId: undefined, draftLocalAccountId: undefined };
    });
  }), []);
  // "Always write messages in a new window": the next composer opens here all the same
  // (it came back from its window, or opens to save before a sign-out), and the session
  // of the one that does.
  const composerStaysHereRef = useRef(false);
  const composerHereSessionRef = useRef<number | null>(null);
  // Fields a plugin filled in through onBeforeCompose for the composer about
  // to open. Dropped once the composer hands its own state back, so a
  // remount restores what the user wrote instead.
  const [composerPrefill, setComposerPrefill] = useState<ComposePrefill | null>(null);
  // Plugin-resolved quote header for the next reply/forward composer open.
  // Cleared on close so a subsequent "compose new" doesn't reuse stale state.
  const [composerQuoteHeader, setComposerQuoteHeader] = useState<QuoteHeader | null>(null);
  const suppressComposerStateSaveSessionRef = useRef<number | null>(null);
  // Files from a share or a launch, for the next composer. It attaches an
  // array once, so a stale one does nothing.
  const [composerInitialFiles, setComposerInitialFiles] = useState<File[] | null>(null);
  // The inline composer publishes its dirty-aware close here (the Pro tab bar
  // already uses the same seam), so entry points that replace the session can
  // ask before discarding unsaved text.
  const composerRequestCloseRef = useRef<ComposerRequestClose | null>(null);
  // Mountain View writes replies in place under the conversation until the
  // user pops one out into the docked window.
  const [mvReplyPoppedOut, setMvReplyPoppedOut] = useState(false);
  useEffect(() => {
    if (!showComposer) setMvReplyPoppedOut(false);
  }, [showComposer]);
  const handleMvPopOut = useCallback(() => setMvReplyPoppedOut(true), []);

  // One composer at a time (compose-p2-2). Whatever opens a composer closes
  // the one on screen first, the way its X does: it saves and says "Draft
  // saved" with Discard, then the new one opens. When that save fails the old
  // composer stays with its question, and this never settles: nothing opens.
  const closeOpenComposer = useCallback(() => new Promise<void>((resolve) => {
    const requestClose = composerRequestCloseRef.current;
    if (showComposerRef.current && requestClose) requestClose(resolve);
    else resolve();
  }), []);

  // Text under "Continue draft" the server doesn't have, before another message
  // takes its place: it is offered again once that one has closed.
  const keepWaitingDraft = useCallback(() => {
    const waiting = pendingDraftRef.current;
    if (showComposerRef.current || !waiting?.unsaved) return;
    pendingDraftRef.current = null;
    keepRescuedDraft(waiting);
  }, []);

  /** The waiting text of a saved draft about to be opened: the newest there is, and opened twice it would become two drafts. */
  const takeWaitingDraft = useCallback((draft: { id: string; accountId?: string; localAccountId?: string }): ComposerDraftData | null => {
    const isIt = (waiting: ComposerDraftData) => draftLoginIsHere(waiting) && draftWasDeleted({ ids: [draft.id], accountId: draft.accountId, localAccountId: draft.localAccountId }, waiting);
    const waiting = pendingDraftRef.current;
    if (showComposerRef.current || !waiting?.unsaved || !isIt(waiting)) return takeRescuedDraft(isIt);
    pendingDraftRef.current = null;
    return waiting;
  }, []);

  /** Puts a draft under "Continue draft", or behind the message being written. */
  const offerDraft = useCallback((draft: ComposerDraftData) => {
    if (!showComposerRef.current) {
      keepWaitingDraft();
      setPendingDraft(draft);
    } else if (draft.unsaved) keepRescuedDraft(draft);
  }, [keepWaitingDraft]);

  // Force a clean composer remount on every fresh entry point so prior
  // compose state can't bleed into the new session (#329 C). The composer is
  // keyed on composerSessionId, and pendingDraft would otherwise pin the
  // composer to a stale draft from a discarded reply.
  const startFreshComposerSession = useCallback(() => {
    keepWaitingDraft();
    setComposerSessionId(id => id + 1);
    setPendingDraft(null);
  }, [keepWaitingDraft]);

  /** Shows the composer as it stands, in `mode` when given; a phone shows the reader's pane for it. */
  const revealComposer = useCallback((mode?: ComposerMode) => {
    if (mode) setComposerMode(mode);
    // At once: a waiting draft must not take the place of the one opening.
    showComposerRef.current = true;
    setShowComposer(true);
    if (isMobile) setActiveView('viewer');
  }, [isMobile, setActiveView, setShowComposer]);

  /**
   * A fresh session in `mode`, with the draft or the text to start from. No
   * text means none: a new message or a forward after a reply that started
   * with text began with that text too. `answers`: the message it answers,
   * when that need not be the open one.
   */
  const openFreshComposer = useCallback((mode: ComposerMode, start: { draft?: ComposerDraftData; draftText?: string; attachOriginals?: boolean; answers?: AnsweredMessage } = {}) => {
    if (start.draft && !draftLoginIsHere(start.draft)) {
      keepRescuedDraft(start.draft);
      return;
    }
    if (start.answers) setHandedOffSource({ session: composerSessionRef.current + 1, ...start.answers });
    startFreshComposerSession();
    if (start.draft) setPendingDraft(start.draft);
    setComposerDraftText(start.draftText ?? '');
    setComposerAttachOriginals(!!start.attachOriginals);
    revealComposer(mode);
  }, [startFreshComposerSession, revealComposer]);

  /** Closes the composer and forgets everything it was opened with. */
  const clearComposer = useCallback(() => {
    showComposerRef.current = false;
    setShowComposer(false);
    setComposerMode('compose');
    setComposerDraftText('');
    setComposerAttachOriginals(false);
    setPendingDraft(null);
    setComposerPrefill(null);
    setComposerInitialFiles(null);
    setComposerQuoteHeader(null);
  }, [setShowComposer]);

  return {
    showComposer, setShowComposer,
    composerMode, setComposerMode,
    composerDraftText, setComposerDraftText,
    composerAttachOriginals, setComposerAttachOriginals,
    pendingDraft, setPendingDraft,
    composerSessionId, setComposerSessionId, composerSessionRef,
    composerRemount, setComposerRemount, composerRemountRef,
    handedOffSource, setHandedOffSource,
    composerHostRef,
    dockedSession, setDockedSession,
    paneSession, setPaneSession,
    resumedReplySession, setResumedReplySession,
    showComposerRef,
    composerStaysHereRef, composerHereSessionRef,
    composerPrefill, setComposerPrefill,
    composerQuoteHeader, setComposerQuoteHeader,
    suppressComposerStateSaveSessionRef,
    composerInitialFiles, setComposerInitialFiles,
    composerRequestCloseRef,
    mvReplyPoppedOut, handleMvPopOut,
    closeOpenComposer,
    keepWaitingDraft, takeWaitingDraft, offerDraft,
    startFreshComposerSession,
    revealComposer,
    openFreshComposer,
    clearComposer,
  };
}
