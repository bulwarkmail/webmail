"use client";

import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { MailApp } from "@/components/mail/mail-app";
import { useTabLogin } from "@/components/pro/pro-tab-login";
import { useIsFocusedProTab } from "@/hooks/use-pane-context";
import { installMailMotion } from "@/lib/mail-list-motion";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { EmailStoreContext } from "@/stores/email/context";
import { noteFrontMailView } from "@/stores/email/front-view";
import { mailboxesInView } from "@/stores/email/routing";
import { createTabEmailStore } from "@/stores/email/tab-store";
import { useProTabStore, type ProFolderTabData } from "@/stores/pro-tab-store";

/**
 * A folder in a tab of its own: the Mail tab's list and reader, with everything they can
 * do, over a mail store of its own. Its selection, search and open message are its own;
 * the messages and folders are the account's, the same in every tab.
 */
export function ProFolderTabBody({ tabId, data }: { tabId: string; data: ProFolderTabData }) {
  const tNotifications = useTranslations("notifications");
  const tRouting = useTranslations("account_routing");
  // The folder's login: the one the tab names. It never follows the active login: folder
  // and message ids repeat across logins, so through another one the tab would show
  // another account's folder.
  const login = useTabLogin(tabId, data.accountId);
  useAuthStore((s) => s.connectedAccountsRevision);
  const connected = useAuthStore((s) => !!login && !!(s.getClientForAccount(login) ?? (login === s.activeAccountId ? s.client : null)));
  if (!login || !connected) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-background p-6">
        <p className="text-sm text-muted-foreground text-center" data-tab-without-login={login ? undefined : ""}>
          {login ? tNotifications("not_connected") : tRouting("tab_names_no_account")}
        </p>
      </div>
    );
  }
  return <FolderMail key={login} tabId={tabId} login={login} mailboxId={data.mailboxId} />;
}

function FolderMail({ tabId, login, mailboxId }: { tabId: string; login: string; mailboxId: string }) {
  const tFolder = useTranslations("sidebar.mailboxes");
  const [view] = useState(() => {
    const created = createTabEmailStore(useEmailStore, { login, mailboxId });
    installMailMotion(created.store, tabId);
    return created;
  });
  // Before anything in it loads.
  useLayoutEffect(() => view.follow(), [view]);
  const inFront = useIsFocusedProTab();
  useEffect(() => (inFront ? noteFrontMailView(view.store) : undefined), [inFront, view]);

  const showFolderInTab = useProTabStore((s) => s.showFolderInTab);
  const onFolderShown = useCallback((shownId: string) => {
    const mailbox = mailboxesInView(view.store.getState()).find((mb) => mb.id === shownId);
    if (mailbox) showFolderInTab(tabId, shownId, localizeMailboxName(mailbox.role, mailbox.name, (role) => tFolder(role)));
    // tFolder is stable per locale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, view, showFolderInTab]);

  return (
    <EmailStoreContext.Provider value={view.store}>
      <MailApp onFolderShown={onFolderShown} />
    </EmailStoreContext.Provider>
  );
}
