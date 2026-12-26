import { pluginPageHref } from "@/hooks/use-plugin-pages";
import { appPath, appUrl, buildFolderRef, buildMailPath, isVirtualFolder, matchSurface } from "@/lib/deep-links";
import { ADMIN_ROOT } from "@/lib/admin/admin-nav";
import { withBasePath } from "@/lib/browser-navigation";
import { documentWindowUrl, hasWindowAddress } from "@/lib/documents/window-url";
import type { EmailDragSource } from "@/lib/email-drag-payload";
import type { Email, Mailbox } from "@/lib/jmap/types";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { emailLinkSource, listRowSource } from "@/stores/email/routing";
import type { ProEmailTabData, ProFolderTabData, ProTab } from "@/stores/pro-tab-store";
import { documentWindowsAvailable } from "@/lib/popout/support";
import { tabLogin, tabLoginClient } from "./pro-tab-login";
import { mainMailView } from "@/stores/email/store-handle";

// The Pro shell's address names a message by its id, its login and the JMAP
// account it is in when that is not the login's own: ids repeat across
// accounts and logins, so a reload opens exactly that message, or nothing
// when the address names no login (MailApp's applyMailDeepLink).

/** The address of a Pro message tab. */
export function emailTabPath(data: ProEmailTabData): string {
  return buildMailPath({
    mailboxId: null,
    threadId: null,
    emailId: data.emailId,
    // The tab's login. A tab that names none and has several logins to
    // choose from gets an address without one, which opens nothing.
    loginId: tabLogin(data.clientAccountId) ?? null,
    // A tab without an account reads the login's own (ProEmailTabBody).
    ownerAccountId: data.accountId || null,
  });
}

/** The address of a folder's tab. Null when it names no login and there are several to choose from. */
export function folderTabPath(data: ProFolderTabData): string | null {
  const login = tabLogin(data.accountId);
  if (!login) return null;
  // The store's own list while it is the active login's folder, else the list kept for it.
  const { mailboxes, accountMailboxes } = useEmailStore.getState();
  const list = login === useAuthStore.getState().activeAccountId ? mailboxes : accountMailboxes[login] ?? [];
  return buildMailPath({ mailboxId: data.mailboxId, emailId: null, threadId: null, loginId: login }, list);
}

/** What an app's tab showed when it was last in front, by its id. In memory: an address can name an event or a person. */
const places = new Map<string, string>();

/** The address bar's path when it names a place in the tab's app. */
function placeInFront(tab: Pick<ProTab, "kind">): string | null {
  return matchSurface(window.location.pathname)?.surface === tab.kind ? `${window.location.pathname}${window.location.search}` : null;
}

/** Notes where a tab is, as it goes behind another one. */
export function noteTabPlace(tab: Pick<ProTab, "id" | "kind">): void {
  const place = placeInFront(tab);
  if (place) places.set(tab.id, place);
}

/** The Mail tab's address with its login named, for another browser tab, where another one may be the active login. */
function mailTabLink(): string {
  const { selectedMailbox, selectedEmail, mailboxes, viewingAccountId } = useEmailStore.getState();
  const path = mailTabPath(selectedMailbox || null, selectedEmail, mailboxes);
  // A view over several accounts is none's.
  const login = viewingAccountId ?? useAuthStore.getState().activeAccountId;
  if (!login || path === "/mail" || (!selectedEmail && isVirtualFolder(selectedMailbox))) return path;
  const [base, search] = path.split("?");
  const params = new URLSearchParams(search);
  if (!params.has("account")) params.set("account", login);
  return `${base}?${params.toString()}`;
}

/**
 * The link to what a tab shows, for a browser tab of its own. Null for what has none: a message
 * being written, a search, an app from the rail and a tab whose login is not known.
 */
export function tabUrl(tab: ProTab, inFront: boolean): string | null {
  switch (tab.kind) {
    case "mail":
      return appUrl(mailTabLink());
    case "email":
      return tab.emailData && tabLogin(tab.emailData.clientAccountId) ? appUrl(emailTabPath(tab.emailData)) : null;
    case "folder": {
      const path = tab.folderData && folderTabPath(tab.folderData);
      return path ? appUrl(path) : null;
    }
    case "calendar":
    case "tasks":
    case "contacts":
    case "files":
    case "settings":
      return `${window.location.origin}${(inFront && placeInFront(tab)) || places.get(tab.id) || appPath(`/${tab.kind}`)}`;
    case "admin":
      return `${window.location.origin}${withBasePath(tab.adminPath ?? ADMIN_ROOT)}`;
    case "document":
      return tab.documentData && hasWindowAddress(tab.documentData) && documentWindowsAvailable()
        ? `${window.location.origin}${documentWindowUrl(tab.documentData)}`
        : null;
    case "plugin-page":
      return tab.pageData
        ? appUrl([pluginPageHref({ pluginId: tab.pageData.pluginId, id: tab.pageData.pageId }), tab.pageData.path].filter(Boolean).join("/"))
        : null;
    default:
      return null;
  }
}

/**
 * The folder tab for a folder dragged from the sidebar onto the Pro shell.
 * The sidebar names the login for another login's folder and none for the
 * active one's: that is the login active at the drop, and the tab names it,
 * so it stays that login's folder when another login becomes the active one.
 * Null while no login is active.
 */
export function droppedFolderTab(payload: { mailboxId: string; name: string; accountId: string | null }): ProFolderTabData | null {
  const login = payload.accountId ?? useAuthStore.getState().activeAccountId;
  if (!login) return null;
  return { accountId: login, mailboxId: payload.mailboxId, title: payload.name };
}

/** The address of the Mail tab: its folder, or the message open in it. */
export function mailTabPath(mailboxId: string | null, open: Email | null, mailboxes: Mailbox[]): string {
  if (!open) return buildMailPath({ mailboxId, emailId: null, threadId: null }, mailboxes);
  const path = buildMailPath({ mailboxId, emailId: open.id, threadId: null, ...emailLinkSource(mainMailView(), open) }, mailboxes);
  if (!mailboxId) return path;
  // The Mail tab names the folder too: this address is the list's view state
  // (the message open beside it), not a message permalink, and a reload tells
  // the two apart by that folder (#2239).
  const [base, search] = path.split('?');
  const params = new URLSearchParams(search);
  params.set('folder', buildFolderRef(mailboxId, mailboxes));
  return `${base}?${params.toString()}`;
}

/**
 * The message tabs for a drop onto the Pro shell. Require a still-listed row
 * from the exact source captured at drag start, even after the list refreshes.
 */
export function droppedEmailTabs(sources: EmailDragSource[], fallbackTitle: string): ProEmailTabData[] {
  const state = useEmailStore.getState();
  const sourceOf = listRowSource(state);
  const tabs: ProEmailTabData[] = [];
  for (const source of sources) {
    const rows = state.emails.filter((email) => {
      if (email.id !== source.emailId) return false;
      if (state.isScheduledView && !(email.sourceClientAccountId && email.sourceAccountId)) return false;
      const { login, account } = sourceOf(email);
      return login === source.clientAccountId && account === source.accountId;
    });
    if (rows.length !== 1) continue;
    const row = rows[0];
    const stamped = row.sourceClientAccountId && row.sourceAccountId;
    // Keep the same tab data as double-clicking an unstamped personal row.
    const own = !stamped && tabLoginClient(source.clientAccountId)?.getAccountId() === source.accountId;
    tabs.push({
      accountId: own ? '' : source.accountId,
      clientAccountId: source.clientAccountId,
      emailId: source.emailId,
      mailboxId: null,
      title: row.subject?.trim() || fallbackTitle,
    });
  }
  return tabs;
}

/**
 * Where turning the Pro interface off lands: the address the focused tab
 * wrote when it names that tab's page (Settings > Appearance, a calendar
 * day), else `fallback`, its surface. The bare surface opened Settings on
 * the tab stored last, not the one the switch is on.
 */
export function standardPathLeavingPro(kind: string | undefined, fallback: string): string {
  const here = matchSurface(window.location.pathname);
  if (!kind || here?.surface !== kind || here.segments.length === 0) return fallback;
  return `${window.location.pathname}${window.location.search}`;
}
