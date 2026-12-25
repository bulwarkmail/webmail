"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAskInPlace, type AskInPlace } from "@/components/ui/ask-in-place";
import type { Email } from "@/lib/jmap/types";
import type { ConfirmFn } from "@/lib/mail-removal-confirm";
import { emailKeyFor } from "@/lib/thread-utils";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";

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
export const folderPlace = (mailboxId: string) => `folder:${mailboxId}`;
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

/**
 * The page's question. `ask` keeps its identity until something is asked or answered, so
 * the memoised list and folder rows draw nothing for the page's other renders.
 *
 * It is about the login on screen. Ids repeat from login to login: after a switch the same
 * row is another message or folder, so the question is gone and a yes counts for nothing.
 */
export function useMailAskOwner(): { ask: MailAsk; fallback: ReactNode } {
  const emailStore = useEmailStoreApi();
  const { confirm: open, place, askingAt: openAt, fallback } = useAskInPlace();
  const [asked, setAsked] = useState({ round: 0, login: "" });
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const viewingAccountId = useEmailStore((s) => s.viewingAccountId);
  const confirm = useCallback<AskInPlace["confirm"]>(async (options) => {
    const loginNow = () => loginKey(useAuthStore.getState().activeAccountId, emailStore.getState().viewingAccountId);
    const login = loginNow();
    setAsked((before) => ({ round: before.round + 1, login }));
    return (await open(options)) && loginNow() === login;
  }, [open, emailStore]);
  const askingAt = asked.login === loginKey(activeAccountId, viewingAccountId) ? openAt : null;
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

/**
 * Draws list and folder rows, or what is asked in the place of one. The row comes without a
 * wrapper while nothing is asked, since a list draws all of them on every change; so it is
 * a new one after the question, and `rowOf` finds it to give it the focus back.
 */
export function useRowAsk(ask: MailAsk | null, rowOf: (at: string) => HTMLElement | null | undefined) {
  const at = ask?.askingAt ?? null;
  const askedAt = useRef<string | null>(null);
  const find = useRef(rowOf);
  useEffect(() => { find.current = rowOf; });
  useEffect(() => {
    const before = askedAt.current;
    askedAt.current = at;
    if (!before || at) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body) find.current(before)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [at]);
  return (place: string, row: ReactNode, className?: string): ReactNode => (ask && at === place ? ask.place(place, row, className) : row);
}

/** One row of a list that uses useRowAsk, drawn by a component further down. */
export function AskRow({ at, className, children }: { at: string; className?: string; children: ReactNode }) {
  const ask = useMailAsk();
  return <>{ask?.askingAt === at ? ask.place(at, children, className) : children}</>;
}

/** What stands at `at`, or the question while it is asked there. */
export function AskPlace({ at, className, children }: { at: string; className?: string; children?: ReactNode }) {
  const ask = useMailAsk();
  return <>{ask ? ask.place(at, children, className) : children}</>;
}
