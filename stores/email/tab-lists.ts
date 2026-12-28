import type { StoreApi } from "zustand";
import type { Email } from "@/lib/jmap/types";
import { registerAccountStore } from "@/lib/account-state-manager";
import { shownListEmails } from "@/lib/list-step";
import { emailKeyFor } from "@/lib/thread-utils";
import { captureShownList } from "@/stores/email/list-requests";
import type { EmailStore } from "@/stores/email/types";
import { isSameEmailTab, useProTabStore, type ProEmailTabData } from "@/stores/pro-tab-store";

/** One step of "next" and "previous": a message, or a conversation's row with the messages in it. */
interface Step {
  email: Email;
  members: readonly Email[];
}

interface TabList {
  view: StoreApi<EmailStore>;
  /** Whether the view still shows this list: another folder or search in it is another one. */
  isShown: () => boolean;
  byRows: boolean;
  toTab: (email: Email) => ProEmailTabData;
  kept: Step[];
}

// In memory only: a list is mail, and after a reload the tab stands alone.
const lists = new Map<string, TabList>();
let unwatchTabs: (() => void) | null = null;

/** A closed tab's list goes with it. */
function forgetClosed(): void {
  const { tabs } = useProTabStore.getState();
  for (const id of lists.keys()) if (!tabs.some((tab) => tab.id === id)) lists.delete(id);
  if (lists.size > 0) return;
  unwatchTabs?.();
  unwatchTabs = null;
}

function stepsOf(view: StoreApi<EmailStore>, byRows: boolean): Step[] {
  const { emails, listRows } = view.getState();
  const shown = shownListEmails(emails, listRows);
  if (!byRows || !listRows?.length) return shown.map((email) => ({ email, members: [] }));
  const byKey = new Map(shown.map((email) => [emailKeyFor(email), email]));
  return listRows.flatMap(({ key, members }) => {
    const email = byKey.get(key);
    return email ? [{ email, members: members.flatMap((member) => byKey.get(member) ?? []) }] : [];
  });
}

/**
 * Notes the list a message's tab was opened from, for "next" and "previous" in it. `byRows`:
 * the list steps by conversation. `toTab` names a message of it as a tab does.
 */
export function noteListOfTab(tabId: string, view: StoreApi<EmailStore>, byRows: boolean, toTab: TabList["toTab"]): void {
  lists.set(tabId, { view, isShown: captureShownList(view.getState), byRows, toTab, kept: stepsOf(view, byRows) });
  unwatchTabs ??= useProTabStore.subscribe((state, prev) => {
    if (state.tabs !== prev.tabs) forgetClosed();
  });
}

/**
 * The message before or after the tab's in the list it was opened from: as that list is
 * now, while it is still on screen there, else as it was. Null at its ends, and for a tab
 * that came from no list.
 */
export function neighbourInList(tabId: string, shown: ProEmailTabData, direction: 1 | -1): ProEmailTabData | null {
  const list = lists.get(tabId);
  if (!list) return null;
  // Ids repeat across accounts, so by the tab each one would be.
  const isTabs = (email: Email) => email.id === shown.emailId && isSameEmailTab(list.toTab(email), shown);
  // A message's own row first: an unfolded conversation has its messages under it.
  const find = (steps: Step[]) => {
    const own = steps.findIndex((step) => isTabs(step.email));
    return own >= 0 ? own : steps.findIndex((step) => step.members.some(isTabs));
  };
  let steps = list.isShown() ? stepsOf(list.view, list.byRows) : list.kept;
  let at = find(steps);
  if (at < 0 && steps !== list.kept) {
    // Out of the list meanwhile, by a filter or a move: its old place still says what is next to it.
    steps = list.kept;
    at = find(steps);
  }
  if (at < 0) return null;
  // An unfolded conversation's row and its newest message's row open the same message: past it.
  let to = at + direction;
  while (steps[to]?.email === steps[at].email) to += direction;
  return steps[to] ? list.toTab(steps[to].email) : null;
}

registerAccountStore("tabLists", {
  // A tab names its login: its list outlives a switch.
  clear: () => {},
  forgetLogin: (login) => {
    for (const list of lists.values()) list.kept = list.kept.filter(({ email }) => list.toTab(email).clientAccountId !== login);
  },
});

/** Tells of every change of that list. */
export function watchListOfTab(tabId: string, listener: () => void): () => void {
  return lists.get(tabId)?.view.subscribe((state, prev) => {
    if (state.emails !== prev.emails || state.listRows !== prev.listRows || state.viewToken !== prev.viewToken) listener();
  }) ?? (() => {});
}
