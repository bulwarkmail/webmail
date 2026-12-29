"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAskInPlace, type AskInPlace } from "@/components/ui/ask-in-place";
import type { Email } from "@/lib/jmap/types";
import type { ConfirmFn } from "@/lib/mail-removal-confirm";
import { emailKeyFor } from "@/lib/thread-utils";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { resolveViewAccountId } from "@/stores/email/routing";
import type { EmailStore } from "@/stores/email/types";

// Where the mail page asks its questions: in the row, the selection bar, the reader's
// toolbar, the line above the list or the folder list. The page owns the one question
// that is open (useMailAskOwner) and hands it down; each place draws itself with AskPlace.

/** A list row: its button, a swipe, its menu, a key while the cursor is on it. */
export const rowPlace = (email: Email) => `row:${emailKeyFor(email)}`;
/** The toolbar of the reader showing this message. Another message there takes the question away. */
export const readerPlace = (email: Email) => `reader:${emailKeyFor(email)}`;
/** The line above the open folder's list. */
export const listPlace = (mailboxId: string) => `list:${mailboxId}`;
/** A folder's row in the folder list, and its row under Favourites. */
export const folderPlace = (mailboxId: string, login?: string | null) =>
  login ? `login-folder:${JSON.stringify([login, mailboxId])}` : `folder:${mailboxId}`;
export const favoritePlace = (mailboxId: string) => `favorite:${mailboxId}`;
/** The heading above the folders. */
export const FOLDERS_PLACE = "folders";
export const savedSearchPlace = (id: string) => `saved-search:${id}`;

const selectionPlaces = new WeakMap<Set<string>, string>();
/**
 * The bar of the ticked rows. Named after what is ticked: ticking another row takes the
 * question away, so a yes never covers more than it asked about.
 */
export function selectionPlace(keys: Set<string>): string {
  let place = selectionPlaces.get(keys);
  if (place === undefined) {
    place = `selection:${[...keys].sort().join("\n")}`;
    selectionPlaces.set(keys, place);
  }
  return place;
}

const loginKey = (active: string | null, viewing: string | null) => `${active ?? ""}|${viewing && viewing !== active ? viewing : ""}`;

export type MailAsk = Pick<AskInPlace, "confirm" | "place" | "askingAt">;

const MailAskContext = createContext<MailAsk | null>(null);
export const MailAskProvider = MailAskContext.Provider;
export const useMailAsk = () => useContext(MailAskContext);

/** Whose messages and folders a question is about. */
interface AskedOf { login: string; account: string }

/** The account of the open folder, and the folder a search of the list is limited to. */
const accountShown = (state: EmailStore) => JSON.stringify([
  resolveViewAccountId(() => state) ?? "",
  state.searchQuery || !isFilterEmpty(state.searchFilters) ? state.searchMailboxId : null,
]);

/** The places that ask about messages of the open folder. */
const asksAboutMessages = (at: string) => /^(row|selection|reader):/.test(at);

/** Whether what was asked at `at` with `asked` on screen is still about the same with `now` on screen. */
const isSameAsked = (at: string, asked: AskedOf, now: AskedOf) =>
  asked.login === now.login && (asked.account === now.account || !asksAboutMessages(at));

/**
 * The page's question. `ask` keeps its identity until something is asked or answered, so
 * the memoised list and folder rows draw nothing for the page's other renders.
 *
 * It is about the login on screen. Ids repeat from login to login: after a switch the same
 * row is another message or folder, so the question is gone and a yes counts for nothing.
 * Message ids repeat between a login's accounts too: a question about messages goes with the
 * folder when one of another account is opened, and when a search takes the folder's place.
 * `ownMessage`: the page shows one message with a login and account of its own (a Pro tab),
 * whatever folder the mail list opens beside it.
 */
export function useMailAskOwner({ ownMessage = false }: { ownMessage?: boolean } = {}): { ask: MailAsk; fallback: ReactNode } {
  const emailStore = useEmailStoreApi();
  const { confirm: open, place, askingAt: openAt, dismiss, fallback } = useAskInPlace();
  const [asked, setAsked] = useState({ round: 0, login: "", account: "" });
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const viewingAccountId = useEmailStore((s) => (ownMessage ? null : s.viewingAccountId));
  // Nothing to compare without a question.
  const account = useEmailStore((s) => (ownMessage || openAt === null ? "" : accountShown(s)));
  const confirm = useCallback<AskInPlace["confirm"]>(async (options) => {
    const onScreen = (): AskedOf => ({
      login: loginKey(useAuthStore.getState().activeAccountId, ownMessage ? null : emailStore.getState().viewingAccountId),
      account: ownMessage ? "" : accountShown(emailStore.getState()),
    });
    const before = onScreen();
    setAsked(({ round }) => ({ round: round + 1, ...before }));
    let at = "";
    const yes = await open(() => {
      const question = typeof options === "function" ? options() : options;
      at = question.at;
      return question;
    });
    // The page notices a change of the folder only once it has drawn again.
    return yes && isSameAsked(at, before, onScreen());
  }, [open, emailStore, ownMessage]);
  const login = loginKey(activeAccountId, viewingAccountId);
  const stillHere = isSameAsked(openAt ?? "", asked, { login, account });
  const askingAt = stillHere ? openAt : null;
  // Also where the dialog asks, which no row takes along.
  useEffect(() => { if (openAt !== null && !stillHere) dismiss(); }, [openAt, stillHere, dismiss]);
  // `place` is new on every render, but draws something else only once a question comes or goes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const ask = useMemo<MailAsk>(() => ({ confirm, place: openAt === null || askingAt ? place : (_at, row) => row, askingAt }), [confirm, openAt, askingAt, asked]);
  return { ask, fallback };
}

/** The page's question, or one of its own for a list or toolbar drawn outside a mail page. */
export function useMailAskHere(): { ask: MailAsk; around: (node: ReactNode) => ReactNode } {
  const shared = useMailAsk();
  const own = useMailAskOwner();
  return {
    ask: shared ?? own.ask,
    around: (node) => (shared ? node : <MailAskProvider value={own.ask}>{node}{own.fallback}</MailAskProvider>),
  };
}

/** The confirm function the delete and archive helpers take, asking at `at`. */
export const confirmAt = (confirm: MailAsk["confirm"], at: string): ConfirmFn => (options) => confirm({ ...options, at });

/** One row of a list that uses useRowAsk (components/ui/ask-in-place), drawn by a component further down. */
export function AskRow({ at, className, children }: { at: string; className?: string; children: ReactNode }) {
  const ask = useMailAsk();
  return <>{ask?.askingAt === at ? ask.place(at, children, className) : children}</>;
}

/** What stands at `at`, or the question while it is asked there. */
export function AskPlace({ at, className, children }: { at: string; className?: string; children?: ReactNode }) {
  const ask = useMailAsk();
  return <>{ask ? ask.place(at, children, className) : children}</>;
}
