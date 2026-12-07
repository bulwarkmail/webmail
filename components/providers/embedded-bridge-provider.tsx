"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { isEmbedded, listenFromParent, notifyParent } from "@/lib/iframe-bridge";
import { getPathPrefix, getLocaleFromPath } from "@/lib/browser-navigation";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useConfig } from "@/hooks/use-config";

const UNREAD_DEBOUNCE_MS = 500;

export function EmbeddedBridgeProvider({ children }: { children: React.ReactNode }) {
  const { parentOrigin, embeddedMode } = useConfig();
  const logout = useAuthStore((s) => s.logout);
  const pathname = usePathname();
  const username = useAuthStore((s) => s.username);
  // The signed-in account's own inbox count. The email store keeps it current
  // from JMAP push and local read/unread actions.
  const inboxUnread = useEmailStore((s) => {
    const inbox = s.mailboxes.find((mb) => mb.role === "inbox" && !mb.isShared);
    return inbox ? inbox.unreadEmails : null;
  });

  useEffect(() => {
    if (!embeddedMode || !isEmbedded()) return;
    // Refuse to attach the listener without a pinned parent origin -
    // otherwise any cross-origin frame could forge sso:trigger-logout.
    if (!parentOrigin) {
      console.error(
        "[embedded-bridge] embeddedMode is enabled but parentOrigin is not configured; refusing to attach message listener",
      );
      return;
    }

    const unsubscribe = listenFromParent((msg) => {
      switch (msg.type) {
        case "sso:trigger-login": {
          // Navigate to login page to start SSO flow
          const prefix = getPathPrefix();
          const locale = getLocaleFromPath();
          window.location.href = `${prefix}/${locale}/login`;
          break;
        }
        case "sso:trigger-logout":
          logout();
          break;
      }
    }, parentOrigin);

    return unsubscribe;
  }, [embeddedMode, parentOrigin, logout]);

  // Tell the embedding page where the app is, so it can keep its own address
  // in step. Client-side moves (and pages served from the router cache) never
  // reach the server, so the parent has no other way to know.
  useEffect(() => {
    if (!embeddedMode || !isEmbedded() || !pathname) return;
    notifyParent("navigation", { path: pathname });
  }, [embeddedMode, pathname]);

  // The account whose count was last seen. After an account switch the first
  // count is the previous account's store snapshot: it is skipped, and the
  // next change (the new account's own mailboxes) is sent.
  const countedFor = useRef<string | null>(null);

  // Inbox unread count for the embedding page's badges: once on load, then on
  // every change (debounced).
  useEffect(() => {
    if (!embeddedMode || !isEmbedded() || !parentOrigin) return;
    if (!username) return;
    const switched = countedFor.current !== null && countedFor.current !== username;
    countedFor.current = username;
    if (inboxUnread === null || switched) return;
    const timer = setTimeout(() => {
      notifyParent("unread", { mailbox: username, count: inboxUnread });
    }, UNREAD_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [embeddedMode, parentOrigin, username, inboxUnread]);

  return <>{children}</>;
}
