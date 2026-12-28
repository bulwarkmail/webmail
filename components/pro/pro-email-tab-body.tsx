"use client";

import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { ReplyDock } from "@/components/mail/reply-dock";
import { ProComposeTabBody, type CloseRef } from "@/components/pro/pro-compose-tab-body";
import { ProEmailView, type MessagePlace } from "@/components/pro/pro-email-view";
import { useTabLogin } from "@/components/pro/pro-tab-login";
import { useIsMobile } from "@/hooks/use-media-query";
import { useIsTabInFront } from "@/hooks/use-pane-context";
import { displayText } from "@/lib/bidi";
import { toast } from "@/stores/toast-store";
import { toUnicodeEmail } from "@/lib/idn";
import type { Email } from "@/lib/jmap/types";
import { composeInWindowHere } from "@/lib/popout/compose-in-window";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { neighbourInList, watchListOfTab } from "@/stores/email/tab-lists";
import { isSameEmailTab, useProTabStore, type ProComposeTabData, type ProEmailTabData } from "@/stores/pro-tab-store";
import { useSettingsStore } from "@/stores/settings-store";

interface ProEmailTabBodyProps {
  tabId: string;
  data: ProEmailTabData;
}

/** A reply docked in this tab: open, or saved as a draft before a reload. */
function hasReply(tabId: string): boolean {
  const tab = useProTabStore.getState().tabs.find((candidate) => candidate.id === tabId);
  return !!tab?.composeData || !!tab?.draft;
}

/** The composer under the message, apart from it: the message doesn't draw again as the draft is saved. */
function DockedReply({ tabId, answered, closeRef }: { tabId: string; answered: Email | null; closeRef: CloseRef }) {
  const data = useProTabStore((s) => s.tabs.find((tab) => tab.id === tabId)?.composeData);
  const draft = useProTabStore((s) => s.tabs.find((tab) => tab.id === tabId)?.draft);
  const sender = (data?.replyTo?.from ?? answered?.from)?.[0];
  return (
    <ReplyDock
      message={{
        sender: sender ? toUnicodeEmail(sender.name || sender.email || "") : "",
        text: answered?.preview?.trim() || answered?.subject || data?.replyTo?.subject || "",
        receivedAt: data?.replyTo?.receivedAt ?? answered?.receivedAt,
      }}
    >
      <ProComposeTabBody tabId={tabId} data={data} draft={draft} docked closeRef={closeRef} />
    </ReplyDock>
  );
}

/**
 * "Next" and "previous" of a message's tab, in the list it was opened from, and where they are
 * read, for fetching them ahead. Only the tab in front keeps count.
 */
function useTabNeighbours(tabId: string, data: ProEmailTabData): { next: boolean; previous: boolean; places: readonly MessagePlace[] } {
  const inFront = useIsTabInFront();
  const subscribe = useCallback((listener: () => void) => (inFront ? watchListOfTab(tabId, listener) : () => {}), [tabId, inFront]);
  // As text: the same neighbour is the same value, however often the list tells of a change.
  const at = (direction: 1 | -1) => () => {
    const to = inFront ? neighbourInList(tabId, data, direction) : null;
    return to && JSON.stringify([to.clientAccountId, to.accountId, to.emailId]);
  };
  const next = useSyncExternalStore(subscribe, at(1), () => null);
  const previous = useSyncExternalStore(subscribe, at(-1), () => null);
  const places = useMemo(() => [next, previous].flatMap((neighbour): MessagePlace[] => {
    if (!neighbour) return [];
    const [login, accountId, emailId] = JSON.parse(neighbour) as [string | undefined, string | undefined, string];
    const client = login ? useAuthStore.getState().getClientForAccount(login) : undefined;
    return client ? [{ client, emailId, accountId: accountId || undefined }] : [];
  }), [next, previous]);
  return { next: next !== null, previous: previous !== null, places };
}

/**
 * A message in its own Pro tab: the message in its conversation, without the folders
 * and the list, and a reply docked under it as in the Mail tab.
 */
export function ProEmailTabBody({ tabId, data }: ProEmailTabBodyProps) {
  const closeTab = useProTabStore((s) => s.closeTab);
  const updateTabTitle = useProTabStore((s) => s.updateTabTitle);
  const mailboxes = useEmailStore((s) => s.mailboxes);
  const getClientForAccount = useAuthStore((s) => s.getClientForAccount);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const tNotifications = useTranslations('notifications');
  const tRouting = useTranslations('account_routing');

  const [message, setMessage] = useState<Email | null>(null);
  const tNoMessage = useTranslations('mail_p2_desk');
  // The message on screen: it stays there while the tab is on its way to another one.
  const shownRef = useRef<ProEmailTabData | null>(null);
  const askedRef = useRef(data);
  askedRef.current = data;
  const directionRef = useRef<1 | -1>(1);
  const handleLoaded = useCallback((email: Email) => {
    shownRef.current = askedRef.current;
    setMessage(email);
    const now = useProTabStore.getState().tabs.find((tab) => tab.id === tabId)?.emailData;
    if (email.subject && now?.emailId === email.id) updateTabTitle(tabId, displayText(email.subject));
  }, [tabId, updateTabTitle]);
  /** Ends the way to another message: the tab is the one's on screen again. */
  const stay = useCallback(() => {
    const now = useProTabStore.getState().tabs.find((tab) => tab.id === tabId)?.emailData;
    if (shownRef.current && now && !isSameEmailTab(now, shownRef.current)) useProTabStore.getState().showMessageInTab(tabId, shownRef.current);
  }, [tabId]);
  const handleLoadFailed = useCallback((reason: 'missing' | 'failed') => {
    // Gone from the server meanwhile: past it, as it will be gone from the list.
    const past = reason === 'missing' && navigator.onLine ? neighbourInList(tabId, askedRef.current, directionRef.current) : null;
    if (past) {
      useProTabStore.getState().showMessageInTab(tabId, past);
      return;
    }
    stay();
    toast.error(tNoMessage(navigator.onLine ? 'reader_failed' : 'reader_offline'));
  }, [tabId, stay, tNoMessage]);

  const handleClose = useCallback(() => closeTab(tabId), [closeTab, tabId]);

  // A reply or forward goes under its message, as in the Mail tab. A second one, a draft,
  // and every one in a pane as narrow as a phone gets a tab.
  const replying = useProTabStore((s) => s.tabs.some((tab) => tab.id === tabId && (!!tab.composeData || !!tab.draft)));
  const [answered, setAnswered] = useState<Email | null>(null);
  const isMobile = useIsMobile();
  const sessionRef = useRef(0);
  const closeRef: CloseRef = useRef(null);
  const handleCompose = useCallback(async (compose: Omit<ProComposeTabData, 'sessionId'>, source?: Email) => {
    const { dockReply, openComposeTab } = useProTabStore.getState();
    sessionRef.current += 1;
    const opened = { ...compose, sessionId: sessionRef.current };
    const docks = compose.mode !== 'compose' && !isMobile && !hasReply(tabId)
      && useSettingsStore.getState().replyUnderMessage && !composeInWindowHere();
    if (docks) {
      // Under the message on screen, so that one stays.
      stay();
      setAnswered(source ?? null);
      dockReply(tabId, opened);
    } else {
      openComposeTab(opened);
    }
    return true;
  }, [isMobile, tabId, stay]);

  const { next, previous, places } = useTabNeighbours(tabId, data);
  const step = useCallback((direction: 1 | -1) => {
    directionRef.current = direction;
    const go = () => {
      const { tabs, showMessageInTab } = useProTabStore.getState();
      const shown = tabs.find((tab) => tab.id === tabId)?.emailData;
      const to = shown && neighbourInList(tabId, shown, direction);
      if (to) showMessageInTab(tabId, to);
    };
    // The reply belongs to the message left: it is kept as a draft, as going on in the Mail tab does.
    if (closeRef.current) closeRef.current(go);
    else go();
  }, [tabId]);
  const goNext = useCallback(() => step(1), [step]);
  const goPrevious = useCallback(() => step(-1), [step]);

  // A tab that came without a login and account: the owner of the shared or
  // group folder it was opened from, by that folder (not the folder the Mail
  // tab has selected, which is unrelated to this tab).
  const ownerAccountId = useMemo(() => {
    if (!data.mailboxId) return undefined;
    const mb = mailboxes.find((m) => m.id === data.mailboxId);
    return mb?.isShared ? mb.accountId : undefined;
  }, [mailboxes, data.mailboxId]);

  // A message tab names its login: the one it was opened with (a list row,
  // a search hit, a link, #847). Its message is read and written through
  // that login only, in the account the tab names (the login's own when
  // none), and never looked up by its id in the Mail tab's list. It never
  // follows the active login. A tab that names none (kept from before tabs
  // did) is the only login's, or nobody's (useTabLogin).
  useAuthStore((s) => s.connectedAccountsRevision);
  const activeClient = useAuthStore((s) => s.client);
  const login = useTabLogin(tabId, data.clientAccountId);
  const loginClient = login
    ? getClientForAccount(login) ?? (login === activeAccountId ? activeClient : null)
    : null;
  // No login, or that login without a client, shows nothing: through any
  // other login the same id is another message.
  if (!login || !loginClient) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-background p-6">
        <p className="text-sm text-muted-foreground text-center" data-tab-without-login={login ? undefined : ''}>
          {login ? tNotifications('not_connected') : tRouting('tab_names_no_account')}
        </p>
      </div>
    );
  }

  return (
    <div className="relative flex h-full w-full flex-col">
      <ProEmailView
        emailId={data.emailId}
        client={loginClient}
        clientAccountId={login}
        accountId={data.accountId || (data.clientAccountId ? undefined : ownerAccountId)}
        conversation
        replying={replying}
        onNext={next ? goNext : undefined}
        onPrevious={previous ? goPrevious : undefined}
        neighbours={places}
        onLoaded={handleLoaded}
        onLoadFailed={handleLoadFailed}
        onOpenCompose={handleCompose}
        onClose={handleClose}
        className="min-h-0 w-full flex-1"
      />
      {replying && <DockedReply tabId={tabId} answered={answered ?? message} closeRef={closeRef} />}
    </div>
  );
}
