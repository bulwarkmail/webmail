"use client";

import { useEffect } from 'react';
import { useConfig } from '@/hooks/use-config';
import { useIsFocusedProTab, usePaneId } from '@/hooks/use-pane-context';
import { useAccountStore } from '@/stores/account-store';
import { formatTabTitle } from '@/lib/tab-title';
import { isTitleAlertActive } from '@/lib/title-alert';
import { withTitleBadge } from '@/lib/title-badge';
import { useTitleBadgeCount } from '@/hooks/use-title-badge';

// The surface that set the title last owns it. One that is still mounted
// (during a route transition) stops re-applying, so two titles never fight.
let owner: symbol | null = null;

/**
 * Next's route announcer (the alert region in a `next-route-announcer`
 * shadow root) speaks the title on a navigation and keeps the text. The
 * title changes without one (a folder, the reader closing, leaving mail), so
 * it held an old message's subject long after. An announcement of another
 * view than `sameView` names is emptied, which says nothing; one of this
 * view is kept, also when the unread count or the account name arrived
 * after the navigation it was made for. Its text node stays for Next's next
 * write. Nothing happens without the region.
 */
function clearStaleRouteAnnouncement(sameView: string[]): void {
  const region = document.querySelector('next-route-announcer')?.shadowRoot?.querySelector('[role="alert"]');
  // As the browser reads a title back, and Next speaks that: white space
  // collapsed and trimmed ("Re:  Budget" is said as "Re: Budget").
  const collapse = (text: string) => text.replace(/[\t\n\f\r ]+/g, ' ').trim();
  const said = region?.textContent ? collapse(region.textContent).replace(/^\(\d+\) /, '') : '';
  if (!region || !said || sameView.map(collapse).includes(said)) return;
  region.childNodes.forEach((node) => {
    if (node.nodeType === Node.TEXT_NODE) node.nodeValue = '';
  });
}

/**
 * Sets the browser-tab title for a surface: "<context> - <account> - <app>"
 * (see formatTabTitle). Pass a context that is already localized, or nothing
 * for a surface that has nothing to add.
 *
 * Next renders the root layout's metadata <title> again on every client-side
 * navigation, after the new surface has mounted, which puts the bare app name
 * back. So the title is re-applied whenever <head> changes and it is not ours.
 */
export function useDocumentTitle(
  context?: string | null,
  { showAccount = true }: { showAccount?: boolean } = {},
): void {
  const { appName } = useConfig();
  // The account actually in view, so two windows on two accounts stay apart.
  // Pages that aren't about an account (the admin panel) leave it out.
  const account = useAccountStore(
    (s) => s.accounts.find((a) => a.id === s.activeAccountId)?.email || null,
  );
  const badge = useTitleBadgeCount();
  const base = formatTabTitle(context, showAccount ? account : null, appName);
  // The same view before the account's name was known.
  const withoutAccount = formatTabTitle(context, null, appName);
  // The Pro shell keeps every opened tab mounted (hidden), so only the
  // focused tab may claim the title; outside Pro every surface is in view.
  const paneId = usePaneId();
  const focusedProTab = useIsFocusedProTab();
  const inView = paneId === null || focusedProTab;

  useEffect(() => {
    if (!inView) return;
    const self = Symbol('document-title');
    owner = self;
    // Setting the title is itself a <head> mutation. The browser reads it
    // back with its whitespace stripped and collapsed (HTML's "strip and
    // collapse ASCII whitespace"), so a subject with two spaces in a row
    // never reads back as written. Comparing with what it read back after
    // our own write ends the round; without that, every write set off the
    // observer again, an endless loop that froze the tab.
    let readBack: string | null = null;
    const apply = () => {
      if (owner !== self) return;
      // A visual alert swaps the title for now (lib/title-alert); it puts
      // the title back when it stops, and this runs again then.
      if (isTitleAlertActive()) return;
      const title = withTitleBadge(base);
      const current = document.title;
      if (current === title || current === readBack) return;
      document.title = title;
      readBack = document.title;
      clearStaleRouteAnnouncement([base, withoutAccount]);
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (owner === self) owner = null;
    };
  }, [base, withoutAccount, badge, inView]);
}
