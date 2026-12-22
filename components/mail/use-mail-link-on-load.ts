"use client";

import { useRef, useEffect, useLayoutEffect } from "react";
import { initialLinkSearch } from "@/hooks/use-lite-link-segments";
import { consumePendingDeepLinkEntry } from "@/lib/deep-link-handoff";
import { isLinkInLogin, isVirtualFolder, messageLinkFolder, parseMailPath, type MailDeepLink } from "@/lib/deep-links";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { type Email, type Mailbox } from "@/lib/jmap/types";
import { useAuthStore } from "@/stores/auth-store";

export interface MailLinkOnLoadInput {
  applyMailDeepLinkRef: React.RefObject<(link: MailDeepLink, opts?: { onLoad?: boolean | undefined; replyText?: string | undefined; fromAddress?: boolean | undefined; } | undefined) => Promise<void>>;
  client: IJMAPClient | null;
  deepLinkHandledRef: React.RefObject<boolean>;
  emails: Email[];
  initialMailLoadDone: boolean;
  isAuthenticated: boolean;
  linkSegments: string[] | undefined;
  mailboxes: Mailbox[];
  proTakingOver: boolean;
  selectEmail: (email: Email | null) => void;
  /** The link the page was loaded on is applied or dropped: the reader and the address are free. */
  settleStartLink: () => void;
}

/**
 * The link the page was opened with, applied once the session and the folders
 * are up, and the newest unread a generic new-mail notification asks for.
 */
export function useMailLinkOnLoad({
  applyMailDeepLinkRef, client, deepLinkHandledRef, emails, initialMailLoadDone, isAuthenticated, linkSegments,
  mailboxes, proTakingOver, selectEmail, settleStartLink,
}: MailLinkOnLoadInput) {
  // The URL keeper below (useBrowserNavigation) rewrites the address bar as
  // soon as the view initializes - long before the deep-link effect gets to
  // run (it waits for the session and mailbox list) - which strips one-shot
  // entry params like `?view=fullscreen`. Capture the query the page was
  // actually opened with on first client render.
  const initialSearchRef = useRef<string | null>(null);
  if (initialSearchRef.current === null && typeof window !== "undefined") {
    initialSearchRef.current = initialLinkSearch('mail');
  }
  // A move within the app (router.push: a plugin's api.ui.openEmail, a link
  // in another app) renders this page before the address bar shows it: Next
  // writes the new address from an insertion effect of the same commit
  // (HistoryUpdater in next/dist/client/components/app-router). The first
  // render read the page left behind, with none of the link's query, and a
  // message address naming its login was refused while several logins are
  // signed in. Read it again once the commit has written it: a layout effect
  // runs after insertion effects, and before the URL keeper's passive effect
  // rewrites the address. On a full load the address is the same both times.
  useLayoutEffect(() => {
    initialSearchRef.current = initialLinkSearch('mail');
  }, []);

  useEffect(() => {
    if (deepLinkHandledRef.current) return;
    // The standard page that renders while the Pro shell takes over leaves
    // the address to the shell's own mail surface, which gets it through the
    // handoff: opened here it would be read through the active login, opened
    // in the reader and marked read before the shell decides about it.
    if (proTakingOver) return;
    if (!isAuthenticated || !client) return;
    if (mailboxes.length === 0) {
      // The account has no folders to open the link in: stop holding the reader open for it.
      if (initialMailLoadDone) settleStartLink();
      return;
    }
    // A message or conversation of the login on screen opens while the
    // folder's list loads: the store picked that folder from the address
    // already (startMailFolder), and the message only replaces the list if it
    // is in another folder, which then loads after the boot fetch for the
    // list. Anything else waits for that fetch, so a folder switch isn't
    // overwritten by it.
    if (!initialMailLoadDone) {
      const early = linkSegments
        ? parseMailPath(linkSegments, new URLSearchParams(initialSearchRef.current ?? window.location.search))
        : null;
      const opensEarly = !!early && (early.kind === 'message' || early.kind === 'thread')
        && isLinkInLogin(early, useAuthStore.getState().activeAccountId)
        // A view over several accounts is no folder the boot fetch loads.
        && !isVirtualFolder(messageLinkFolder(early, mailboxes) ?? '');
      if (!opensEarly) return;
    }

    // Inside the Pro shell the route is /pro, so the link arrives through the
    // handoff the redirect parked it in rather than as route params. Its query
    // comes with it: the address bar may have none left by the first render.
    const parked = linkSegments ? null : consumePendingDeepLinkEntry('mail');
    if (parked?.search) initialSearchRef.current = parked.search;
    const params = new URLSearchParams(initialSearchRef.current ?? window.location.search);
    const segments = linkSegments ?? parked?.segments ?? [];
    const link = parseMailPath(segments, params);
    const openLatestUnread = params.get('openLatestUnread') === '1';

    if (!link && !openLatestUnread) {
      deepLinkHandledRef.current = true;
      settleStartLink();
      return;
    }

    // The generic "New mail" toast (the preview API failed, so the worker
    // couldn't name a message) needs the inbox loaded before it can pick the
    // newest unread. Bail and let the effect re-run once `emails` arrives.
    if (!link && openLatestUnread && emails.length === 0) return;

    deepLinkHandledRef.current = true;

    if (link) {
      void applyMailDeepLinkRef.current(link, { onLoad: true, fromAddress: true }).finally(settleStartLink);
      return;
    }
    settleStartLink();

    // emails are sorted receivedAt-desc, so the first unread is the newest.
    const newestUnread = emails.find(e => !e.keywords?.$seen);
    if (newestUnread) {
      selectEmail(newestUnread);
    }
  }, [isAuthenticated, client, mailboxes, emails, linkSegments, initialMailLoadDone, selectEmail, proTakingOver, applyMailDeepLinkRef, deepLinkHandledRef, settleStartLink]);
  return {  };
}
