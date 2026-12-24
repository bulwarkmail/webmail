'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { displayText } from '@/lib/bidi';
import { resolveDocument } from '@/lib/documents/resolve-document';
import { localizeMailboxName } from '@/lib/mailbox-label';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { loadAccountMailboxes } from '@/stores/email/account-clients';
import { TITLE_UNTIL_LOADED, useProTabStore, type ProTab } from '@/stores/pro-tab-store';
import { tabLogin, tabLoginClient } from '@/components/pro/pro-tab-login';

/** The message a tab is named after: the one it shows, or the draft being written. */
function messageOf(tab: ProTab): { login?: string; accountId?: string; id: string } | null {
  if (tab.kind === 'email' && tab.emailData) {
    return { login: tab.emailData.clientAccountId, accountId: tab.emailData.accountId || undefined, id: tab.emailData.emailId };
  }
  if (tab.kind === 'compose' && tab.draft) {
    return { login: tab.draft.localAccountId ?? undefined, accountId: tab.draft.ownerAccountId ?? undefined, id: tab.draft.draftId };
  }
  return null;
}

/** Mail reads the folders itself when it is in front: it gets this long before they are asked for here. */
const FOLDERS_WAIT_MS = 2500;

/**
 * Stored tabs have no subjects and no folder names (storedTabs). A tab's body puts its
 * title back, but only a tab that was opened has a body, so the others are asked for
 * here: the subjects of one account in one request, the folders from the lists there are.
 */
export function useRestoredTabTitles(tabs: readonly ProTab[]): void {
  const t = useTranslations('email_composer');
  const tFolder = useTranslations('sidebar.mailboxes');
  const updateTabTitle = useProTabStore((s) => s.updateTabTitle);
  const client = useAuthStore((s) => s.client);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const revision = useAuthStore((s) => s.connectedAccountsRevision);
  const mailboxes = useEmailStore((s) => s.mailboxes);
  const accountMailboxes = useEmailStore((s) => s.accountMailboxes);
  const accountSharedMailboxes = useEmailStore((s) => s.accountSharedMailboxes);

  const waiting = tabs.filter((tab) => tab.title === TITLE_UNTIL_LOADED && messageOf(tab));
  const key = waiting.map((tab) => tab.id).join(' ');
  // Asked for and not answered yet: another login that connects meanwhile is no reason to ask again.
  const askedTitles = useRef(new Set<string>());
  useEffect(() => {
    if (!key || !client) return;
    const groups = new Map<string, { owner: NonNullable<ReturnType<typeof tabLoginClient>>; accountId?: string; tabs: { tabId: string; id: string }[] }>();
    for (const tab of waiting) {
      if (askedTitles.current.has(tab.id)) continue;
      const message = messageOf(tab)!;
      // Through the tab's own login only. A tab that names none while
      // several logins are signed in is asked nothing: its id is another
      // message in each of them.
      const login = tabLogin(message.login);
      const owner = tabLoginClient(login);
      // Its login is gone or not back yet: asked again once one connects.
      if (!owner) continue;
      const groupKey = JSON.stringify([login, message.accountId]);
      const group = groups.get(groupKey) ?? { owner, accountId: message.accountId, tabs: [] };
      group.tabs.push({ tabId: tab.id, id: message.id });
      groups.set(groupKey, group);
    }
    for (const group of groups.values()) {
      for (const { tabId } of group.tabs) askedTitles.current.add(tabId);
      void group.owner.getEmailFields([...new Set(group.tabs.map((tab) => tab.id))], ['id', 'subject'], group.accountId).then((rows) => {
        const subjects = new Map(rows.map((row) => [row.id, typeof row.subject === 'string' ? row.subject : '']));
        for (const { tabId, id } of group.tabs) {
          // It may have been opened, or gone on to another message, meanwhile.
          const tab = useProTabStore.getState().tabs.find((open) => open.id === tabId);
          if (tab?.title !== TITLE_UNTIL_LOADED || messageOf(tab)?.id !== id) continue;
          const subject = subjects.get(id);
          if (subject !== undefined) updateTabTitle(tabId, displayText(subject) || t('no_subject'));
        }
      }).catch(() => {}).finally(() => { for (const { tabId } of group.tabs) askedTitles.current.delete(tabId); });
    }
    // `waiting` follows `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, client, revision, updateTabTitle]);

  // Documents one by one: there are few, and each names its own drive or message.
  const nameDocumentTab = useProTabStore((s) => s.nameDocumentTab);
  const unnamed = tabs.filter((tab) => tab.documentData && tab.documentData.name === undefined).map((tab) => tab.id).join(' ');
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!unnamed || !client) return;
    for (const tab of useProTabStore.getState().tabs) {
      if (!tab.documentData || tab.documentData.name !== undefined || !tabLoginClient(tab.documentData.login)) continue;
      // Once for each time the logins connect, not again with every name that comes in.
      const question = `${tab.id} ${revision}`;
      if (asked.current.has(question)) continue;
      asked.current.add(question);
      // Gone, or no answer: the tab says so when it is opened.
      void resolveDocument(tab.documentData).then((doc) => { if (doc) nameDocumentTab(tab.id, doc); }, () => {});
    }
  }, [unnamed, client, revision, nameDocumentTab]);

  // Without Mail or a folder in front nothing else reads the folders after a reload.
  const nameless = [...new Set(tabs.flatMap((tab) => (tab.kind === 'folder' && tab.title === TITLE_UNTIL_LOADED ? tabLogin(tab.folderData?.accountId) ?? [] : [])))].join('\n');
  useEffect(() => {
    if (!nameless || !client) return;
    const timer = window.setTimeout(() => {
      for (const login of nameless.split('\n')) {
        const owner = tabLoginClient(login);
        if (owner) void loadAccountMailboxes(owner, login, { withShared: true });
      }
    }, FOLDERS_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [nameless, client, revision]);

  useEffect(() => {
    for (const tab of tabs) {
      if (tab.kind !== 'folder' || tab.title !== TITLE_UNTIL_LOADED || !tab.folderData) continue;
      const login = tabLogin(tab.folderData.accountId);
      if (!login) continue;
      const list = [...(login === activeAccountId ? mailboxes : []), ...(accountMailboxes[login] ?? []), ...(accountSharedMailboxes[login] ?? [])];
      const mailbox = list.find((candidate) => candidate.id === tab.folderData!.mailboxId);
      if (mailbox) updateTabTitle(tab.id, localizeMailboxName(mailbox.role, mailbox.name, (role) => tFolder(role)));
    }
    // tFolder is stable per locale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs, mailboxes, accountMailboxes, accountSharedMailboxes, activeAccountId, updateTabTitle]);
}
