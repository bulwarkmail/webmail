"use client";

import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { ReplyDock } from "@/components/mail/reply-dock";
import { ProComposeTabBody, type CloseRef } from "@/components/pro/pro-compose-tab-body";
import { ProEmailView } from "@/components/pro/pro-email-view";
import { useTabLogin } from "@/components/pro/pro-tab-login";
import { useIsMobile } from "@/hooks/use-media-query";
import { useIsTabInFront } from "@/hooks/use-pane-context";
import { displayText } from "@/lib/bidi";
import { toUnicodeEmail } from "@/lib/idn";
import type { Email } from "@/lib/jmap/types";
import { composeInWindowHere } from "@/lib/popout/compose-in-window";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { neighbourInList, watchListOfTab } from "@/stores/email/tab-lists";
import { useProTabStore, type ProComposeTabData, type ProEmailTabData } from "@/stores/pro-tab-store";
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

/** "Next" and "previous" of a message's tab, in the list it was opened from. Only the tab in front keeps count. */
function useTabNeighbours(tabId: string, data: ProEmailTabData): { next: boolean; previous: boolean } {
  const inFront = useIsTabInFront();
  const subscribe = useCallback((listener: () => void) => (inFront ? watchListOfTab(tabId, listener) : () => {}), [tabId, inFront]);
  const has = (direction: 1 | -1) => () => inFront && neighbourInList(tabId, data, direction) !== null;
  return {
    next: useSyncExternalStore(subscribe, has(1), () => false),
    previous: useSyncExternalStore(subscribe, has(-1), () => false),
  };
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
  const handleLoaded = useCallback((email: Email) => {
    setMessage(email);
    if (email.subject) updateTabTitle(tabId, displayText(email.subject));
  }, [tabId, updateTabTitle]);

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
      setAnswered(source ?? null);
      dockReply(tabId, opened);
    } else {
      openComposeTab(opened);
    }
    return true;
  }, [isMobile, tabId]);

  const { next, previous } = useTabNeighbours(tabId, data);
  const step = useCallback((direction: 1 | -1) => {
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
        onLoaded={handleLoaded}
        onOpenCompose={handleCompose}
        onClose={handleClose}
        className="min-h-0 w-full flex-1"
      />
      {replying && <DockedReply tabId={tabId} answered={answered ?? message} closeRef={closeRef} />}
    </div>
  );
}
