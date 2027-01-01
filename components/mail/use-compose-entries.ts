"use client";

import { useShallow } from "zustand/react/shallow";
import { useEffect, useState, useRef, useCallback } from "react";
import { useTranslations } from "next-intl";
import type { MutableRefObject, RefObject } from "react";
import type { Identity } from "@/lib/jmap/types";
import type { AccountEntry } from "@/stores/account-store";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useComposerSession } from "@/components/mail/use-composer-session";
import { Email, Mailbox } from "@/lib/jmap/types";
import { useAccountStore } from "@/stores/account-store";
import { useEmailStore } from "@/stores/email-store";
import { readSource, resolveEmailBlobContext, isAggregateListView, sharedMailboxEmailOf, trashIdsInView } from "@/stores/email/routing";
import { resolveSelectedEmails } from "@/stores/email/source-batches";
import { isSameMessage, resolveDraftSource, type DraftSource } from "@/lib/draft-source";
import { isStandInId } from "@/lib/jmap/stand-in-ids";
import { toast } from "@/stores/toast-store";
import { findReplyDraft, messageIdsOf, threadDrafts } from "@/lib/reply-drafts";
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from "@/stores/settings-store";
import { hasDesktopWindows, popoutsAvailable } from "@/lib/popout/support";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import { composerDataForEditAsNew, composerDataFromDraft, withReplyAllRecipients } from "@/lib/draft-composer-data";
import { ownReplyAddresses } from "@/lib/reply-recipients";
import { groupReplyAddressesForClients, ownIdentitiesFor, withoutOpenMailbox } from "@/lib/group-reply-addresses";
import { useGroupReplyAddresses } from "@/hooks/use-group-reply-addresses";
import { sourceStamps } from "@/lib/source-stamps";
import { readerLoginOf } from "@/components/mail/reader-login";
import { keepOrigins } from "@/lib/mail-origin";
import { emailKeyFor } from "@/lib/thread-utils";
import { messageMatcher } from "@/stores/email/row-patches";
import { clientForLogin } from "@/lib/login-client";
import { getDraftComposerBody } from '@/lib/email-body-selection';
import { parseRecipientList } from '@/lib/email-composer-utils';
import { labelSourceHeaders } from "@/lib/outgoing/classification";
import { useProMultiAccountIdentities } from "@/hooks/use-pro-multi-account-identities";
import { consumePendingMailto, mailLinkAccountId, subscribeToPendingMailto } from "@/lib/protocol-handlers/session";
import { pendingHandoffs, subscribeHandoff, takeHandoff, type Handoff } from "@/lib/launch-handoff";
import { INTERNAL_MAILTO_EVENT, type ParsedMailto } from "@/lib/protocol-handlers/mailto";
import { mailtoComposerDraft } from "./mailto-draft";
import { openComposerWindow } from "@/lib/popout/open";
import { answerWhenComposerOpens, onReturnedComposer, takeReturnedComposer } from "@/lib/popout/return-to-main";
import { emailHooks } from "@/lib/plugin-hooks";
import type { ReplyContext } from "@/lib/plugin-types";
import { emailToReadView } from "@/lib/plugin-projection";
import { composeOptionsFor, runBeforeCompose, type ComposePrefill, type ComposerOpenMode } from "@/lib/plugin-compose-gate";
import { formatMailto } from "@/lib/protocol-handlers/mailto";
import { buildForwardAsAttachmentPayload, buildBatchForwardAsAttachmentPayload } from "@/lib/forward-as-attachment";
import { getEffectiveLocale } from '@/i18n/detect-locale';
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import { savedEmailFilenameOptions } from "@/hooks/use-message-file-actions";
import type { ReplyAnswer } from '@/lib/outgoing/composer-send-options';


type ReplyMode = 'reply' | 'replyAll' | 'forward';

/**
 * What plugins are asked before a reply, reply all or forward opens: to
 * enrich the message, then whether it may open at all.
 */
const REPLY_HOOKS: Record<ReplyMode, {
  enrich: (email: Email) => Promise<Email>;
  ask: (context: ReplyContext) => Promise<boolean>;
  pluginMode: ReplyContext['mode'];
}> = {
  reply: {
    enrich: (email) => emailHooks.onBeforeComposeOpenToReply.transform(email),
    ask: (context) => emailHooks.onBeforeReply.intercept(context),
    pluginMode: 'reply',
  },
  replyAll: {
    enrich: (email) => emailHooks.onBeforeComposeOpenToReplyAll.transform(email),
    ask: (context) => emailHooks.onBeforeReplyAll.intercept(context),
    pluginMode: 'reply-all',
  },
  forward: {
    enrich: (email) => emailHooks.onBeforeComposeOpenToForward.transform(email),
    ask: (context) => emailHooks.onBeforeForward.intercept(context),
    pluginMode: 'forward',
  },
};

/** A draft from outside: a mailto:, or a share with files. ParsedMailto stays JSON, for sessionStorage. */
export type DraftRequest = ParsedMailto & { initialFiles?: File[]; unedited?: boolean };

type ComposerSession = ReturnType<typeof useComposerSession>;

interface UseComposeEntriesOptions extends Pick<ComposerSession,
  | 'closeOpenComposer' | 'composerRequestCloseRef' | 'composerSessionId' | 'composerSessionRef'
  | 'composerStaysHereRef' | 'keepWaitingDraft' | 'takeWaitingDraft' | 'openFreshComposer' | 'pendingDraft' | 'revealComposer' | 'setComposerInitialFiles'
  | 'setComposerPrefill' | 'setComposerQuoteHeader' | 'setComposerSessionId' | 'setHandedOffSource'
  | 'setPendingDraft' | 'setResumedReplySession' | 'showComposer' | 'suppressComposerStateSaveSessionRef'> {
  activeAccountId: string | null;
  client: IJMAPClient | null;
  /** What the reader's conversation, once read, holds in drafts (useReaderConversation). */
  conversationDraftsRef: RefObject<{ threadId: string; emailKey: string; drafts: Email[] } | null>;
  /** The phone conversation's messages, drafts included. */
  conversationEmails: Email[];
  /** Drafts whose Discard is still offering Undo: Reply doesn't open them. */
  discardingDraftIdsRef: MutableRefObject<ReadonlySet<string>>;
  getMailtoProtocolAccounts: () => AccountEntry[];
  identities: Identity[];
  isAuthenticated: boolean;
  isEmbedded: boolean;
  isMobile: boolean;
  isScheduledView: boolean;
  multiAccountIdentities: ReturnType<typeof useProMultiAccountIdentities>;
  pendingMailtoAccountChoice: DraftRequest | null;
  proInterfaceActive: boolean;
  /** The open message's saved reply draft (compose-p2-6). */
  replyDraft: { emailKey: string; draft: Email; source: DraftSource } | null;
  /** The message whose reply draft was looked for (useReplyDrafts). */
  replyDraftLookedRef: RefObject<string | null>;
  selectedEmail: Email | null;
  selectedMailbox: string;
  setIsProtocolAccountSwitching: (switching: boolean) => void;
  setPendingMailtoAccountChoice: (choice: DraftRequest | null) => void;
  /** The folders of the login browsed (see viewMailboxes in the mail page). */
  viewMailboxes: Mailbox[];
  viewingAccountId: string | null;
}

/** How long Reply waits for the open message's drafts when it is pressed before they are in. */
const DRAFT_LOOK_MS = 4000;

/** Says that a draft could not be opened; it is still in Drafts. */
export function toastDraftOpenFailure(t: ReturnType<typeof useTranslations<never>>, error: unknown): void {
  console.error('Opening the draft failed:', error);
  toast.error(t('desktopUi.restore.unavailable_title'), { message: t('desktopUi.restore.unavailable_body') });
}

/**
 * Every way the mail page opens its composer: a new message, reply, reply
 * all and forward (with plugins asked first), a reply draft opened again,
 * a draft or a sent message opened for editing, forward as attachment, and
 * drafts from outside the page (mailto: links, shares, launch actions and a
 * composer coming back from its own window). The composer's state is the
 * session's (useComposerSession).
 */
export function useComposeEntries(page: UseComposeEntriesOptions) {
  const emailStore = useEmailStoreApi();
  const {
    activeAccountId, client, closeOpenComposer, composerRequestCloseRef, composerSessionId, composerSessionRef, composerStaysHereRef, conversationDraftsRef, conversationEmails, discardingDraftIdsRef, getMailtoProtocolAccounts, identities, isAuthenticated, isEmbedded, isMobile, isScheduledView, keepWaitingDraft, multiAccountIdentities, openFreshComposer, pendingDraft, pendingMailtoAccountChoice, proInterfaceActive, replyDraft, replyDraftLookedRef, revealComposer, selectedEmail, selectedMailbox, setComposerInitialFiles, setComposerPrefill, setComposerQuoteHeader, setComposerSessionId, setHandedOffSource, setIsProtocolAccountSwitching, setPendingDraft, setPendingMailtoAccountChoice, setResumedReplySession, showComposer, suppressComposerStateSaveSessionRef, takeWaitingDraft, viewMailboxes, viewingAccountId,
  } = page;
  const t = useTranslations();
  const tCommon = useTranslations('common');
  const tQuote = useTranslations('quote_header');
  const tComposeWords = useTranslations('compose_words');
  const {
    selectEmail, clearSelection,
  } = useEmailStore(useShallow((state) => ({
    selectEmail: state.selectEmail, clearSelection: state.clearSelection,
  })));
  const { switchAccount } = useAuthStore(useShallow((state) => ({ switchAccount: state.switchAccount })));
  // Group identities stay in To/Cc on Reply all (#2514).
  const groupReplyEmails = useGroupReplyAddresses(client, activeAccountId, identities.map((i) => i.email));

  // onBeforeCompose, in front of every way the composer opens. `open` runs
  // once plugins agreed (straight away when none listens); a plugin's
  // prefill goes to the composer through `composerPrefill`.
  const withComposeGate = useCallback(async (
    mode: ComposerOpenMode,
    fields: Omit<NonNullable<Parameters<typeof composeOptionsFor>[1]>, 'ownEmails' | 'replyPrefix' | 'forwardPrefix' | 'source'> & { source?: Email | null },
    open: () => void,
  ): Promise<boolean> => {
    if (emailHooks.onBeforeCompose.size === 0) {
      setComposerPrefill(null);
      open();
      return true;
    }
    const { source } = fields;
    const ownIdentities = source ? ownIdentitiesFor(readerLoginOf(emailStore.getState, source), identities) : identities;
    const ownEmails = ownIdentities.map((i) => i.email).filter((e): e is string => Boolean(e));
    const groupEmails = ownIdentities === identities
      ? groupReplyEmails
      : groupReplyAddressesForClients(useAuthStore.getState().getAllConnectedClients().values(), ownEmails);
    const prefill = await runBeforeCompose(composeOptionsFor(mode, {
      ...fields,
      ownEmails,
      groupEmails: withoutOpenMailbox(groupEmails, source ? sharedMailboxEmailOf(emailStore.getState(), source) : undefined),
      replyPrefix: t('email_composer.prefix.reply'),
      forwardPrefix: t('email_composer.prefix.forward'),
    }));
    if (!prefill) return false;
    setComposerPrefill(Object.keys(prefill).length > 0 ? prefill : null);
    open();
    return true;
  }, [emailStore, identities, groupReplyEmails, t, setComposerPrefill]);

  const applyMailtoDraft = useCallback((pending: DraftRequest, suppressOutgoingStash: boolean) => {
    if (suppressOutgoingStash) {
      suppressComposerStateSaveSessionRef.current = composerSessionId;
    }
    setComposerInitialFiles(pending.initialFiles ?? null);
    openFreshComposer('compose', {
      draft: {
        ...mailtoComposerDraft(pending, useSettingsStore.getState().plainTextMode),
        ...(pending.unedited ? { unedited: true } : {}),
      },
    });
  }, [composerSessionId, openFreshComposer, setComposerInitialFiles, suppressComposerStateSaveSessionRef]);

  // A mail link from another program, in the desktop app: a compose window of its own,
  // as Outlook and Thunderbird do, and the main window stays where it was. Plugins get
  // their say first. False when it has to open here instead.
  const openMailtoInWindow = useCallback(async (pending: DraftRequest, accountId?: string): Promise<boolean> => {
    if (!pending.fromOs || !hasDesktopWindows() || !popoutsAvailable()) return false;
    let prefill: ComposePrefill | null = null;
    if (emailHooks.onBeforeCompose.size > 0) {
      prefill = await runBeforeCompose(composeOptionsFor('compose', {
        to: pending.to, cc: pending.cc, subject: pending.subject, body: pending.body,
      }));
      // A plugin said no: nothing opens, here or there.
      if (!prefill) return true;
    }
    // The account the link goes out from, in its own window: the main window keeps the one it shows.
    // Quick compose's size and place: every new message from outside is that window (desktop-p3-12).
    const opened = openComposerWindow(accountId ?? useAuthStore.getState().activeAccountId, { quick: true });
    if (!opened) return false;
    void opened.handOver({
      mode: 'compose',
      initialData: mailtoComposerDraft(pending, useSettingsStore.getState().plainTextMode),
      prefill: prefill && Object.keys(prefill).length > 0 ? prefill : null,
      // Send to and Open with: the files go along (desktop-p2-6).
      ...(pending.initialFiles?.length ? { initialFiles: pending.initialFiles } : {}),
    });
    return true;
  }, []);

  const openMailtoHere = useCallback((pending: DraftRequest) => withComposeGate('compose', {
    to: pending.to, cc: pending.cc, subject: pending.subject, body: pending.body,
  }, () => {
    // A live composer owns text the user has not sent. Replacing it outright
    // used to drop that text on the floor - the stash suppression below is an
    // ordering fix, not a decision anyone made. Route the request through the
    // composer's own "Save or discard draft?" guard instead and open the
    // mailto draft only once it has actually closed; cancelling leaves the
    // draft alone. No suppression on that path: when a save fails the composer
    // deliberately hands its text back to the continue-draft slot (#702), and
    // that rescue must win over this request.
    const requestClose = composerRequestCloseRef.current;
    if (showComposer && requestClose) {
      requestClose(() => applyMailtoDraft(pending, false));
      return;
    }
    applyMailtoDraft(pending, showComposer);
  }), [applyMailtoDraft, showComposer, withComposeGate, composerRequestCloseRef]);

  const openMailtoDraft = useCallback(async (pending: DraftRequest): Promise<boolean> => {
    if (await openMailtoInWindow(pending)) return true;
    // Opening here after all: the shell left this window where it was.
    if (pending.fromOs) getDesktopBridge()?.windows?.focus?.();
    return openMailtoHere(pending);
  }, [openMailtoInWindow, openMailtoHere]);

  const openMailtoForAccount = useCallback(async (pending: DraftRequest, accountId: string) => {
    if (await openMailtoInWindow(pending, accountId)) {
      setPendingMailtoAccountChoice(null);
      return;
    }
    setIsProtocolAccountSwitching(true);
    try {
      if (useAuthStore.getState().activeAccountId !== accountId) {
        await switchAccount(accountId);
      }
      setPendingMailtoAccountChoice(null);
      openMailtoDraft(pending);
    } finally {
      setIsProtocolAccountSwitching(false);
    }
  }, [openMailtoDraft, openMailtoInWindow, switchAccount, setIsProtocolAccountSwitching, setPendingMailtoAccountChoice]);

  // onMailtoIntercept: a plugin may stop a mailto: from opening the composer.
  const mailtoAllowed = useCallback(async (pending: ParsedMailto & { href?: string }): Promise<boolean> => {
    if (emailHooks.onMailtoIntercept.size === 0) return true;
    return emailHooks.onMailtoIntercept.intercept({
      href: pending.href ?? formatMailto(pending),
      to: [...pending.to],
      ...(pending.subject ? { subject: pending.subject } : {}),
      ...(pending.body ? { body: pending.body } : {}),
    });
  }, []);

  // A draft that comes from outside goes out from the default account, as in Outlook and
  // Thunderbird, with no question: the composer's From changes it (desktop-p2-8).
  const routeOutsideDraft = useCallback(async (pending: DraftRequest): Promise<void> => {
    const accountId = mailLinkAccountId(getMailtoProtocolAccounts(), useAccountStore.getState().defaultAccountId, activeAccountId);
    if (accountId) {
      await openMailtoForAccount(pending, accountId);
      return;
    }

    await openMailtoDraft(pending);
  }, [activeAccountId, getMailtoProtocolAccounts, openMailtoDraft, openMailtoForAccount]);

  const handleMailtoProtocolRequest = useCallback(async (pending: ParsedMailto) => {
    if (!(await mailtoAllowed(pending))) return;
    // From another app of this webmail: the account in use, no question.
    if (pending.inApp) {
      openMailtoDraft(pending);
      return;
    }
    void routeOutsideDraft(pending);
  }, [mailtoAllowed, openMailtoDraft, routeOutsideDraft]);

  // A new draft from a shortcut, a share or the desktop app
  // (lib/launch-handoff.ts). Not a mailto:, so onMailtoIntercept stays out of
  // it; onBeforeCompose still runs. The standard page that renders while the
  // Pro shell takes over must leave it for the Pro one.
  const proTakingOver = proInterfaceActive && !isEmbedded;
  // One at a time. A composer that is open holds the user's text, so what comes
  // next stays queued until it closes, and a second one can't replace the
  // first. So does one set aside by reading a message, while the server hasn't
  // got what it holds. Under Pro a composer moves to its own tab, so nothing
  // waits long.
  const handoffOpeningRef = useRef(false);
  const returnOpeningRef = useRef(false);
  const handoffToldWaitingRef = useRef(new Set<string>());
  const composerInUseRef = useRef(false);
  const composerInUse = showComposer || pendingMailtoAccountChoice !== null
    || pendingDraft?.unsaved === true || pendingDraft?.unedited === true;
  composerInUseRef.current = composerInUse;
  const [handoffSettled, setHandoffSettled] = useState(0);
  useEffect(() => {
    if (!isAuthenticated || !client || proTakingOver) return;

    const open = async (handoff: Handoff) => {
      if (!handoff.subject && !handoff.body && handoff.files.length === 0 && !handoff.linkParams) {
        await withComposeGate('compose', {}, () => {
          openFreshComposer('compose');
        });
        return;
      }
      await routeOutsideDraft({
        to: [],
        cc: [],
        bcc: [],
        subject: handoff.subject ?? '',
        body: handoff.body ?? '',
        initialFiles: handoff.files,
        unedited: true,
        ...(handoff.fromOs ? { fromOs: true } : {}),
        ...(handoff.linkParams ? { linkParams: handoff.linkParams } : {}),
      });
    };

    const openNext = () => {
      if (handoffOpeningRef.current || returnOpeningRef.current) return;
      if (composerInUseRef.current) {
        const waiting = pendingHandoffs().find((handoff) => handoff.kind === 'compose');
        if (waiting && !handoffToldWaitingRef.current.has(waiting.id)) {
          handoffToldWaitingRef.current.add(waiting.id);
          toast.info(t('pwaLaunch.compose_waiting'));
        }
        return;
      }
      const handoff = takeHandoff('compose');
      if (!handoff) return;
      handoffOpeningRef.current = true;
      void open(handoff).finally(() => {
        handoffOpeningRef.current = false;
        setHandoffSettled((n) => n + 1);
      });
    };

    openNext();
    return subscribeHandoff('compose', openNext);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, client, proTakingOver, routeOutsideDraft, withComposeGate, isMobile, composerInUse, handoffSettled]);

  // A composer coming back from its own window. It has saved, and keeps its copy until
  // the composer is open here. One already open holds someone's text, and so may one on its
  // way behind a plugin's onBeforeCompose, so either says no.
  useEffect(() => {
    if (!isAuthenticated || !client || proTakingOver) return;
    const adopt = async () => {
      const returned = takeReturnedComposer();
      if (!returned) return;
      const busy = () => composerInUseRef.current || handoffOpeningRef.current;
      if (busy()) {
        returned.answer('busy');
        return;
      }
      // Holds back a handoff until this has gone one way or the other.
      returnOpeningRef.current = true;
      const go = await returned.claim().finally(() => {
        returnOpeningRef.current = false;
        setHandoffSettled((n) => n + 1);
      });
      if (!go) return;
      if (busy()) {
        returned.answer('busy');
        return;
      }
      const { payload } = returned;
      answerWhenComposerOpens(returned);
      composerStaysHereRef.current = true;
      setComposerSessionId((id) => id + 1);
      setHandedOffSource({ session: composerSessionId + 1, emailId: payload.sourceEmailId ?? undefined, source: payload.sourceEmailSource ?? undefined });
      keepWaitingDraft();
      setPendingDraft(payload.initialData ?? null);
      revealComposer(payload.initialData?.mode ?? payload.mode);
    };
    void adopt();
    return onReturnedComposer(() => void adopt());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, client, proTakingOver, isMobile, composerSessionId]);

  useEffect(() => {
    if (!isAuthenticated || !client) return;

    const openPendingMailto = () => {
      const pending = consumePendingMailto();
      if (pending) void handleMailtoProtocolRequest(pending);
    };

    openPendingMailto();
    return subscribeToPendingMailto(openPendingMailto);
  }, [isAuthenticated, client, handleMailtoProtocolRequest]);

  // Address links in the app's own chrome (contact cards, sidebars, contact
  // details) compose in place. Unlike a request arriving from the OS handler,
  // an in-app click carries its own context - the account being read - so this
  // goes straight to the composer instead of through the account picker.
  // Cancelling the event tells the link its click was taken.
  useEffect(() => {
    if (!isAuthenticated || !client) return;

    const onInternalMailto = (event: Event) => {
      const pending = (event as CustomEvent<ParsedMailto & { href?: string }>).detail;
      if (!pending) return;
      // Taken, whatever plugins say: the click must not fall through to the
      // OS mail handler.
      event.preventDefault();
      void mailtoAllowed(pending).then((allowed) => {
        if (allowed) void openMailtoDraft(pending);
      });
    };

    window.addEventListener(INTERNAL_MAILTO_EVENT, onInternalMailto);
    return () => window.removeEventListener(INTERNAL_MAILTO_EVENT, onInternalMailto);
  }, [isAuthenticated, client, mailtoAllowed, openMailtoDraft]);

  // Build the quote header for a reply/forward open, running it through the
  // emailHooks.onBuildQuoteHeader transform so plugins can replace it. Stores
  // the result in composerQuoteHeader; the render site spreads it into
  // EmailComposer.replyTo. Errors fall back to the composer's built-in
  // header (state set to null).
  const prepareComposerQuoteHeader = useCallback(async (
    email: Email | null,
    mode: 'reply' | 'replyAll' | 'forward',
  ) => {
    if (!email) { setComposerQuoteHeader(null); return; }
    try {
      const replyTargets = (email.replyTo?.length
        ? email.replyTo
        : email.from ?? []).filter(r => r.email).map(r => r.email!);
      const newTo = mode === 'reply'
        ? replyTargets
        : mode === 'replyAll'
          ? [...replyTargets, ...(email.to ?? []).filter(r => r.email).map(r => r.email!)]
          : [];
      const newCc = mode === 'replyAll'
        ? (email.cc ?? []).filter(r => r.email).map(r => r.email!)
        : [];
      const { buildQuoteHeader } = await import("@/lib/quote-header");
      const header = await buildQuoteHeader({
        mode,
        email: {
          from: email.from,
          to: email.to,
          cc: email.cc,
          subject: email.subject,
          receivedAt: email.receivedAt,
        },
        newTo,
        newCc,
        locale: getEffectiveLocale(),
        timeFormat: useSettingsStore.getState().timeFormat,
        unknownLabel: tCommon('unknown'),
        labels: {
          formatReplyLine: (vars) => tQuote('reply_line', vars),
          forwardedSeparator: tQuote('forwarded_separator'),
          fromLabel: tQuote('from_label'),
          dateLabel: tQuote('date_label'),
          subjectLabel: tQuote('subject_label'),
          // A forward says who the message went to, as Gmail and Outlook do.
          toLabel: tComposeWords('forward_to_label'),
          ccLabel: tComposeWords('forward_cc_label'),
        },
      });
      setComposerQuoteHeader(header);
    } catch (err) {
      console.warn('[quote-header] plugin transform failed; using default', err);
      setComposerQuoteHeader(null);
    }
  }, [tCommon, tQuote, tComposeWords, setComposerQuoteHeader]);

  // A new message, from every Compose and New message there is.
  const handleCompose = async (onOpen?: () => void) => {
    await closeOpenComposer();
    await withComposeGate('compose', {}, () => {
      openFreshComposer('compose');
      onOpen?.();
    });
  };

  // "Cancel and compose again": an empty message, never the minimised one.
  const composeAgain = async () => {
    await closeOpenComposer();
    await withComposeGate('compose', {}, () => {
      openFreshComposer('compose');
    });
  };

  // The Trash of the folders on screen: a draft thrown away there keeps $draft (#1950).
  const viewTrashIds = () => trashIdsInView(emailStore.getState());

  // Reply on a message with a reply draft opens that draft (compose-p2-6).
  // The open message's draft is known (replyDraft). `readFresh`: after a
  // composer closed (it may have saved that very draft under a new id), and
  // for a message that isn't the open one (a row's menu, a conversation's
  // message), the drafts are read fresh. The message is opened first, so the
  // draft docks under it.
  const resumeReplyDraft = async (open: Email | null, isStale: boolean, mode: 'reply' | 'replyAll', overtaken: () => boolean): Promise<boolean> => {
    if (!client || !open || open.keywords?.$draft || isScheduledView) return false;
    let answered = open;
    const key = emailKeyFor(open);
    let found = replyDraft?.emailKey === key ? replyDraft : null;
    // Pressed before the open message's drafts were looked at.
    const noted = conversationDraftsRef.current;
    const unsure = !isStale && !found && replyDraftLookedRef.current !== key
      && !(noted?.emailKey === key && noted.threadId === open.threadId && noted.drafts.length === 0);
    // A phone's conversation holds its drafts in full.
    const phoneConversation = isMobile && conversationEmails.some((e) => emailKeyFor(e) === key);
    const readFresh = isStale || (unsure && !phoneConversation);
    if (readFresh || phoneConversation) {
      const { client: threadClient, accountId, clientAccountId } = resolveEmailBlobContext(emailStore.getState, open, client);
      if (!threadClient) return false;
      const read = () => threadDrafts(threadClient, open.threadId, accountId).catch((): Email[] => []);
      // Reply on the open message doesn't hang on a slow server.
      const drafts = phoneConversation && !readFresh ? conversationEmails
        : unsure ? await Promise.race([read(), new Promise<Email[]>((resolve) => { setTimeout(() => resolve([]), DRAFT_LOOK_MS); })])
          : await read();
      // A list row has no Message-ID to find its answer by.
      if (drafts.length && (!open.bodyValues || messageIdsOf(open).length === 0)) {
        const full = await threadClient.getEmail(open.id, accountId).catch(() => null);
        if (full) answered = { ...full, ...sourceStamps(open) };
      }
      const draft = await findReplyDraft(drafts, answered, (id) => threadClient.getEmail(id, accountId), viewTrashIds());
      found = draft ? {
        emailKey: key, draft,
        source: { accountId, localAccountId: clientAccountId ?? activeAccountId ?? undefined },
      } : null;
    }
    if (!found || discardingDraftIdsRef.current.has(found.draft.id)) return false;
    // A newer press opens it.
    if (overtaken()) return true;
    const shown = emailStore.getState().selectedEmail;
    if (!shown || emailKeyFor(shown) !== key || !shown.bodyValues) selectEmail(answered);
    await handleEditDraft(found.draft, found.source, { underMessage: true, replyAllTo: mode === 'replyAll' ? answered : undefined });
    return true;
  };

  // Reply, Reply all and Forward on `email`, from every place that offers
  // them: the reader's buttons, the keys, the palette, a plugin's or a
  // notification's reply (the open message), a list row's menu (the row's
  // message), the phone conversation and the reading pane's conversation
  // cards (a message of the open conversation). Plugins enrich the message
  // and may stop it (REPLY_HOOKS), its quote header is built, then
  // onBeforeCompose has its say.
  //
  // Who selects: this function, never the caller. The message goes into the
  // reader as plugins enriched it, so the reader and the reply docked under
  // it show the message being answered, and its quote header and the
  // composer are built from that same message.
  // The message is selected once plugins have let the reply go ahead: a veto
  // leaves the reader, the phone's conversation and its pane as they were,
  // and a message opened only for the reply isn't marked read.
  //
  // A reply with no text of its own opens the reply draft saved for the
  // message instead (compose-p2-6), without asking plugins again, as any
  // draft opened again. With attachments it starts a new reply: the draft
  // may not have them, and stays in Drafts.
  //
  // Reading the message and asking plugins take time. Only the newest press
  // goes on, and none once another composer has opened meanwhile.
  const replyRunRef = useRef(0);
  const openReplyComposer = async (mode: ReplyMode, email: Email | null, draftText?: unknown, attachOriginals = false) => {
    const composerWasOpen = showComposer;
    const run = ++replyRunRef.current;
    const openBefore = emailStore.getState().selectedEmail;
    const isOpenMessage = !!email && !!openBefore && messageMatcher(email)(openBefore);
    await closeOpenComposer();
    const session = composerSessionRef.current;
    // Only a string is text to start with: a click event handed on by a
    // button skipped the reply draft (compose-p3-3).
    const text = typeof draftText === 'string' && draftText ? draftText : undefined;
    const overtaken = () => run !== replyRunRef.current || session !== composerSessionRef.current;
    if (isOpenMessage && !email?.bodyValues && openBefore?.bodyValues) email = openBefore;
    if (mode !== 'forward' && !text && !attachOriginals && await resumeReplyDraft(email, composerWasOpen || !isOpenMessage, mode, overtaken)) return;
    if (overtaken()) return;
    let source = email;
    if (email) {
      const hooks = REPLY_HOOKS[mode];
      // A list row, or a message whose body hasn't arrived yet, has no Reply-To,
      // body or attachments (the list fetches few properties). Built from it, a
      // reply to a self-sent message with an outside Reply-To (a web form's mail)
      // goes back to its To, and quotes the cut preview: fetch it in full first.
      let full = email;
      if (!email.bodyValues) {
        const { client: sourceClient, accountId } = resolveEmailBlobContext(emailStore.getState, email, client);
        const fetched = await sourceClient?.getEmail(email.id, accountId).catch(() => null);
        if (overtaken()) return;
        // "Continue draft" shows its composer in the same session: it saves first.
        await closeOpenComposer();
        if (fetched) full = { ...email, ...fetched };
      }
      source = await hooks.enrich(full);
      keepOrigins([full], [source]);
      const ok = await hooks.ask({
        originalEmailId: email.id,
        originalEmail: emailToReadView(email),
        mode: hooks.pluginMode,
      });
      if (!ok || overtaken()) return;
      selectEmail(source);
      await prepareComposerQuoteHeader(source, mode);
      if (overtaken()) return;
    } else {
      setComposerQuoteHeader(null);
    }
    await withComposeGate(mode, { source, ...(text ? { body: text } : {}) }, () => {
      // The composer answers the open message. Another one opened since, or the
      // reader closed this one because its body didn't come: it goes back first.
      const open = emailStore.getState().selectedEmail;
      if (source && (!open || !messageMatcher(source)(open))) selectEmail(source);
      openFreshComposer(mode, { draftText: text, attachOriginals });
    });
  };
  const handleReply = (draftText?: string, email: Email | null = selectedEmail) => openReplyComposer('reply', email, draftText);
  const handleReplyAll = (draftText?: string, email: Email | null = selectedEmail) => openReplyComposer('replyAll', email, draftText);
  const handleReplyWithAttachments = (all: boolean, email: Email | null = selectedEmail) =>
    openReplyComposer(all ? 'replyAll' : 'reply', email, undefined, true);
  const handleForward = (email: Email | null = selectedEmail) => openReplyComposer('forward', email);

  /**
   * `source`: where the draft lives, given for a message whose send was just
   * undone or cancelled - the account it was sent from (a group or shared one
   * for mail sent from its identity) and the login that sent it.
   */
  // `underMessage`: a reply draft resumed from the message it answers docks
  // under that message, as a new reply does (compose-p2-6).
  const handleEditDraft = async (email?: Email, source?: DraftSource, { underMessage = false, replyAllTo, answers }: { underMessage?: boolean; replyAllTo?: Email; answers?: ReplyAnswer } = {}) => {
    if (!client) return;
    const draftCandidate = email && typeof email === 'object' && typeof email.id === 'string'
      ? email
      : selectedEmail;
    let draft = draftCandidate;
    if (!draft) return;
    await closeOpenComposer();

    // The login and account the draft lives in (resolveDraftSource). The
    // composer removes the old version there when it saves, sends or
    // discards: email ids repeat across accounts and servers, so another
    // account may hold an unrelated message under the same id.
    const readFrom = source ?? readSource(draft, viewingAccountId);
    const { localAccountId, accountId: listedIn } = resolveDraftSource(draft, {
      source: readFrom,
      aggregate: isAggregateListView(emailStore.getState, [draft]),
      mailbox: viewMailboxes.find(mb => mb.id === selectedMailbox),
      viewingAccountId,
      activeAccountId,
    });
    const draftClient = clientForLogin(localAccountId, client);
    if (!draftClient) {
      toast.error(t('notifications.not_connected'));
      return;
    }

    // The email list only fetches limited properties (no bodyValues/htmlBody/bcc).
    // Fetch the full email so the composer gets all draft content. One that doesn't
    // say where it is from is read again too: the open folder is only a guess.
    if (!draft.bodyValues || !(readFrom || (draft.sourceClientAccountId && draft.sourceAccountId))) {
      let fullDraft: Email | null;
      try {
        fullDraft = await draftClient.getEmail(draft.id, listedIn, { throwOnError: true });
      } catch (error) {
        toastDraftOpenFailure(t, error);
        return;
      }
      if (!fullDraft?.keywords?.$draft || !isSameMessage(draft, fullDraft)) {
        // Listed from before it reached the server.
        if (isStandInId(draft.id)) void emailStore.getState().refreshCurrentMailbox(client);
        toast.error(t('deep_link.message_not_found'));
        return;
      }
      draft = { ...fullDraft, sourceClientAccountId: draft.sourceClientAccountId, sourceAccountId: draft.sourceAccountId };
    }

    // Sent or changed since it was opened. Not asked of one whose place the caller
    // names: a send brought back is a draft again by now, whatever its copy here
    // says, and the reply draft under a message or in the phone's conversation was
    // found as one just before.
    if (!source && !draft.keywords?.$draft) {
      toast.error(t('deep_link.message_not_found'));
      return;
    }

    // The version the composer replaces: its account by name, and its ids from
    // here, not from what a plugin hands back.
    const accountId = listedIn ?? draftClient.getAccountId();
    const { id, blobId } = draft;
    draft = { ...await emailHooks.onBeforeEditDraft.transform(draft), id, blobId };

    const { bodyText } = getDraftComposerBody(draft);

    // The list the composer renders: the flat cross-account one when multi-account is on.
    const composerIdentities = multiAccountIdentities.enabled
      ? multiAccountIdentities.allIdentities
      : identities;

    const draftRecipients = (list: typeof draft.to) => (list ?? []).map(a => a.email).filter(Boolean);
    if (!(await withComposeGate('compose', {
      to: draftRecipients(draft.to),
      cc: draftRecipients(draft.cc),
      subject: draft.subject && draft.subject !== t('email_composer.no_subject') ? draft.subject : '',
      body: bodyText,
    }, () => {}))) return;

    // Increment session ID to force the composer to remount with fresh state,
    // even if it was already open (e.g. right-clicking a draft while composing).
    const nextSession = composerSessionRef.current + 1;
    setComposerSessionId(nextSession);
    setResumedReplySession(underMessage ? nextSession : null);
    // Both named, also where the draft leaves them open: ids repeat across accounts.
    const place = { accountId: accountId ?? draftClient.getAccountId?.(), localAccountId: localAccountId ?? activeAccountId ?? undefined };
    const waiting = takeWaitingDraft({ id: draft.id, ...place });
    const opened = {
      ...(waiting ? {
        ...waiting,
        draftAccountId: waiting.draftAccountId ?? place.accountId, draftLocalAccountId: waiting.draftLocalAccountId ?? place.localAccountId, draftBlobId: waiting.draftBlobId ?? blobId,
      } : composerDataFromDraft(draft, {
        accountId,
        localAccountId,
        identities: composerIdentities,
        noSubject: t('email_composer.no_subject'),
      })),
      ...(answers ? { answers } : {}),
    };
    keepWaitingDraft();
    // Reply all on the message the draft answers: its other recipients join.
    const draftOwnEmails = ownReplyAddresses(composerIdentities.map((i) => i.email), [draftClient.getUsername?.()]);
    const connected = useAuthStore.getState().getAllConnectedClients?.();
    const connectedClients = connected && typeof connected.values === 'function' ? [...connected.values()] : [];
    const draftGroupEmails = replyAllTo
      ? withoutOpenMailbox(groupReplyAddressesForClients([client, draftClient, ...connectedClients], draftOwnEmails), sharedMailboxEmailOf(emailStore.getState(), replyAllTo))
      : [];
    setPendingDraft(replyAllTo
      ? withReplyAllRecipients(opened, {
          from: replyAllTo.from ?? undefined,
          replyToAddresses: replyAllTo.replyTo ?? undefined,
          to: replyAllTo.to ?? undefined,
          cc: replyAllTo.cc ?? undefined,
        }, draftOwnEmails, draftGroupEmails)
      : opened);
    revealComposer('compose');
  };

  // "Edit as new" on any message (#1781, #2327): a new composer filled in from
  // it. The original message stays as it is.
  const handleEditAsNew = async (email: Email) => {
    if (!client) return;
    await closeOpenComposer();
    const readFrom = readSource(email, viewingAccountId);
    const { localAccountId, accountId } = resolveDraftSource(email, {
      source: readFrom,
      aggregate: isAggregateListView(emailStore.getState, [email]),
      mailbox: viewMailboxes.find(mb => mb.id === selectedMailbox),
      viewingAccountId,
      activeAccountId,
    });
    const sentClient = clientForLogin(localAccountId, client);
    if (!sentClient) {
      toast.error(t('notifications.not_connected'));
      return;
    }
    // The list has no body, Bcc or attachment parts. A message that doesn't say
    // where it is from is read again too: the open folder is only a guess.
    let sent = email;
    if (!sent.bodyValues || !(readFrom || (email.sourceClientAccountId && email.sourceAccountId))) {
      const full = await sentClient.getEmail(sent.id, accountId, { throwOnError: true });
      if (!full || !isSameMessage(email, full)) {
        toast.error(t('deep_link.message_not_found'));
        return;
      }
      sent = { ...full, sourceClientAccountId: email.sourceClientAccountId, sourceAccountId: email.sourceAccountId };
    }
    const composerIdentities = multiAccountIdentities.enabled
      ? multiAccountIdentities.allIdentities
      : identities;
    const opened = composerDataForEditAsNew(sent, {
      accountId,
      localAccountId,
      identities: composerIdentities,
      noSubject: t('email_composer.no_subject'),
    });
    const gateRecipients = (list: string) => parseRecipientList(list).map(r => r.email?.trim()).filter((e): e is string => !!e);
    if (!(await withComposeGate('compose', {
      to: gateRecipients(opened.to),
      cc: gateRecipients(opened.cc),
      subject: opened.subject,
      body: getDraftComposerBody(sent).bodyText,
    }, () => {}))) return;
    setComposerSessionId(composerSessionRef.current + 1);
    setResumedReplySession(null);
    keepWaitingDraft();
    setPendingDraft(opened);
    revealComposer('compose');
  };

  const reportEditAsNewFailure = (error: unknown) => {
    console.error('Opening the message as a new one failed:', error);
    toast.error(t('mail_p2_desk.reader_failed'));
  };

  // Forward the original message as a message/rfc822 attachment instead of
  // inline-quoted text - e.g. for reporting spam to an upstream gateway
  // that expects the raw original as an attachment, or preserving exact
  // formatting/headers the recipient needs to see untouched. Reuses the
  // same attachment-carry-forward mechanism native Forward already uses
  // for a forwarded message's own attachments (see the `attachments`
  // useState initializer in email-composer.tsx) - we just add one more
  // synthetic entry representing the whole original message, referenced
  // by its existing blobId (no re-fetch/re-upload needed - JMAP blobs are
  // account-scoped, not per-email). Skips prepareComposerQuoteHeader
  // entirely, so the body starts blank instead of quoting the original.
  // Takes an explicit `email` (defaulting to selectedEmail), same pattern
  // handleDelete uses just below, rather than always reading selectedEmail
  // from this closure - callers that just called selectEmail(email) and
  // invoke this synchronously in the same tick would otherwise see the
  // PRE-update value (the Zustand store updates immediately, but this
  // render's selectedEmail closure doesn't until the next render),
  // forwarding the previously selected message or no-op'ing on an
  // unselected row. See the list context-menu wiring below.
  const handleForwardAsAttachment = async (email: Email | null = selectedEmail) => {
    if (!email) return;
    await closeOpenComposer();
    email = await emailHooks.onBeforeComposeOpenToForwardAsAttachment.transform(email);
    // Same filename options "Export as .eml" uses (see emailFilenameOptions
    // in email-viewer.tsx), so the two actions produce consistent filenames
    // for the same message rather than the synthetic attachment silently
    // ignoring the user's configured naming template.
    const payload = buildForwardAsAttachmentPayload(email, t('email_composer.prefix.forward'), savedEmailFilenameOptions());
    if (!payload) return;

    const ok = await emailHooks.onBeforeForward.intercept({
      originalEmailId: email.id,
      originalEmail: emailToReadView(email),
      mode: 'forward' as const,
    });
    if (!ok) return;

    if (!(await withComposeGate('forward', { subject: payload.subject }, () => {}))) return;
    openFreshComposer('forward', { draft: {
        to: "",
        cc: "",
        bcc: "",
        subject: payload.subject,
        body: "",
        showCc: false,
        showBcc: false,
        selectedIdentityId: null,
        subAddressTag: "",
        mode: "forward",
        draftId: null,
        replyTo: {
          subject: email.subject,
          attachments: [payload.attachment],
          headers: labelSourceHeaders(email.headers),
          originalFrom: email.from,
          // The login holding the message, whose blob this attachment is.
          accountId: email.sourceClientAccountId ?? viewingAccountId ?? undefined,
        },
    } });
  };

  // Batch sibling of handleForwardAsAttachment above: opens ONE composer with
  // every selected message attached as message/rfc822. Resolution goes through
  // useEmailStore.getState() - always fresh, immune to the closure-staleness
  // noted above - and matches the account-scoped selection keys against the
  // loaded rows and expanded thread members, so attachment order follows the
  // list, not checkbox-click order. Stale selection keys (folder switched under
  // the selection) simply drop out rather than forwarding something the user
  // can no longer see. Scheduled view offers no selection (its batch toolbar
  // and menu are gated off), so resolving the regular lists is enough.
  const handleBatchForwardAsAttachment = async () => {
    const selected = resolveSelectedEmails(emailStore.getState());
    if (selected.length < 2) return; // menu only offers this for >1; guards future wiring
    await closeOpenComposer();

    const transformed: Email[] = [];
    for (const e of selected) {
      transformed.push(await emailHooks.onBeforeComposeOpenToForwardAsAttachment.transform(e));
    }
    const payload = buildBatchForwardAsAttachmentPayload(
      transformed,
      t('email_composer.prefix.forward'),
      (count) => t('email_composer.forward_batch_count', { count }),
      savedEmailFilenameOptions(),
    );
    if (!payload) return; // nothing attachable - same silent no-op as the single flow

    // A veto on any one original cancels the whole batch compose: opening a
    // composer missing a message a plugin refused would forward a partial set
    // the user never chose. (ReplyContext is single-email; no batch variant.)
    for (const e of transformed) {
      const ok = await emailHooks.onBeforeForward.intercept({
        originalEmailId: e.id,
        originalEmail: emailToReadView(e),
        mode: 'forward' as const,
      });
      if (!ok) return;
    }

    if (!(await withComposeGate('forward', { subject: payload.subject }, () => {}))) return;

    // A selection in the Unified Inbox can span logins, and a blobId only
    // resolves on the login that holds the message. Tag each attachment with
    // its own login so the composer copies the foreign ones over before
    // saving; when they all share one, the composer also defaults to it.
    const owners = transformed
      .filter((e) => e.blobId)
      .map((e) => e.sourceClientAccountId ?? viewingAccountId ?? undefined);
    const attachments = payload.attachments.map((att, i) =>
      owners[i] ? { ...att, sourceAccountId: owners[i] } : att);
    const sharedOwner = owners.every((o) => o === owners[0]) ? owners[0] : undefined;

    openFreshComposer('forward', { draft: {
        to: "",
        cc: "",
        bcc: "",
        subject: payload.subject,
        body: "",
        showCc: false,
        showBcc: false,
        selectedIdentityId: null,
        subAddressTag: "",
        mode: "forward",
        draftId: null,
        // No single original subject to quote - the count-based subject above
        // is the whole story, and the composer seeds attachments from this array.
        replyTo: { attachments, ...(sharedOwner ? { accountId: sharedOwner } : {}) },
    } });
    clearSelection(); // only on success - a vetoed/no-op attempt keeps the selection
  };

  return {
    composeAgain, handleBatchForwardAsAttachment, handleCompose, handleEditAsNew, handleEditDraft, handleForward, handleForwardAsAttachment, handleReply, handleReplyAll, handleReplyWithAttachments, openMailtoForAccount, proTakingOver, reportEditAsNewFailure, viewTrashIds,
  };
}
