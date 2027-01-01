"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useCanAsk, type ConfirmOptions } from "@/hooks/use-confirm-dialog";
import { usePromiseDialog } from "@/hooks/use-promise-dialog";
import { isFullCatalogReady, waitForFullCatalog } from "@/i18n/catalog-ready";
import { cn } from "@/lib/cn";
import { isShown } from "@/lib/keyboard";

/**
 * How long a question that just appeared ignores the mouse and the finger: the second
 * half of a double click on "Delete" must not answer it.
 */
export const ANSWER_GUARD_MS = 500;

/**
 * A question that comes or goes moves what is around it, so the second half of a double
 * click lands on something else than the first: on the next message, on another file. It
 * does nothing there. A new click counts at once.
 */
export function useSecondClickGuard(ref: RefObject<HTMLElement | null>, question?: unknown) {
  useLayoutEffect(() => {
    const doc = ref.current?.ownerDocument;
    if (!doc) return;
    ignoreSecondClick(doc);
    return () => ignoreSecondClick(doc);
  }, [ref, question]);
}

const CLICK_EVENTS = ["mousedown", "click", "dblclick"] as const;

function ignoreSecondClick(doc: Document) {
  const until = performance.now() + ANSWER_GUARD_MS;
  const onClick = (e: globalThis.MouseEvent) => {
    if (performance.now() >= until || (e.type === "mousedown" && e.detail <= 1)) {
      CLICK_EVENTS.forEach((type) => doc.removeEventListener(type, onClick, true));
      return;
    }
    // A question's own buttons decide that themselves.
    if (e.detail <= 1 || (e.target as Element | null)?.closest?.("[data-inline-question]")) return;
    e.preventDefault();
    e.stopPropagation();
  };
  CLICK_EVENTS.forEach((type) => doc.addEventListener(type, onClick, true));
}

export interface InlineQuestionProps {
  /** The question. Left out where the message asks it already. */
  title?: string;
  message?: ReactNode;
  confirmText?: string;
  cancelText?: string;
  variant?: "default" | "destructive";
  onAnswer: (yes: boolean) => void;
  className?: string;
  testId?: string;
}

/**
 * A question in the page, where the thing it is about was: in the row that was clicked, in
 * the line above a list, in an editor's button row. It covers nothing and the page around
 * it stays usable.
 *
 * It takes the focus, on Cancel for what can't be undone. Escape says no and goes no
 * further, so the editor or card around it stays open. Mount it only while it asks.
 */
export function InlineQuestion({ title, message, confirmText, cancelText, variant = "default", onAnswer, className, testId }: InlineQuestionProps) {
  const t = useTranslations("confirm_dialog");
  const textId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const shownAt = useRef(0);
  const latest = useRef(onAnswer);
  useLayoutEffect(() => {
    latest.current = onAnswer;
  });
  const startOnCancel = variant === "destructive";
  useSecondClickGuard(rootRef);

  useEffect(() => {
    shownAt.current = performance.now();
    rootRef.current?.scrollIntoView?.({ block: "nearest" });
    (startOnCancel ? cancelRef : confirmRef).current?.focus({ preventScroll: true });
  }, [startOnCancel]);

  // On the element itself, not through React: a focus trap or an Escape handler around the
  // question listens on the elements above it and would close the editor first.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      latest.current(false);
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, []);

  const answer = (yes: boolean) => (e: MouseEvent) => {
    // Inside a row that opens on click.
    e.stopPropagation();
    // A key press has no click count: only a pointer can still be on its second click.
    if (e.detail > 0 && performance.now() - shownAt.current < ANSWER_GUARD_MS) return;
    onAnswer(yes);
  };
  // Enter held down on the button that asked must not go on to answer.
  const ignoreRepeat = (e: KeyboardEvent) => {
    if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault();
  };

  return (
    <div
      ref={rootRef}
      role="group"
      aria-labelledby={textId}
      data-inline-question=""
      data-testid={testId}
      onKeyDown={ignoreRepeat}
      className={cn("flex w-full flex-wrap items-center gap-x-3 gap-y-2 bg-muted/30 px-3 py-2 text-sm text-foreground", className)}
    >
      <div id={textId} className="min-w-[12rem] flex-1 whitespace-normal text-start wrap-anywhere">
        {title && <span className={cn(message && "font-medium")}>{title}</span>}
        {title && message ? " " : null}
        {message}
      </div>
      <div className="ms-auto flex flex-wrap justify-end gap-2">
        <Button ref={cancelRef} type="button" variant="outline" size="sm" className="max-md:h-11" aria-describedby={textId} onClick={answer(false)}>
          {cancelText?.trim() || t("cancel")}
        </Button>
        <Button
          ref={confirmRef}
          type="button"
          variant={variant === "destructive" ? "destructive" : "default"}
          size="sm"
          className="max-md:h-11"
          aria-describedby={textId}
          onClick={answer(true)}
        >
          {confirmText?.trim() || t("confirm")}
        </Button>
      </div>
    </div>
  );
}

export interface AskInPlaceOptions extends ConfirmOptions {
  /** Which place asks: the `at` of a `place()` on the page. */
  at: string;
  /** The message asks already ("Delete “Team”?"): leave the title out in the page. */
  messageOnly?: boolean;
}

export interface AskInPlace {
  /** Asks at `at` and resolves with the answer; false when the page goes away meanwhile. */
  confirm: (options: AskInPlaceOptions | (() => AskInPlaceOptions)) => Promise<boolean>;
  /** Draws `children`, or the question instead of them while it is asked at `at`. */
  place: (at: string, children: ReactNode, className?: string) => ReactNode;
  /** The `at` that asks right now, or null. */
  askingAt: string | null;
  /** Answers no to what is asked right now. */
  dismiss: () => void;
  /** Render it once: the dialog that asks when no `place()` for the question is on the page. */
  fallback: ReactNode;
}

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * `useConfirmDialog` without the dialog: the question takes the place of the row it is
 * about.
 *
 * ```tsx
 * const ask = useAskInPlace();
 * const ok = await ask.confirm({ at: folder.id, title, message, confirmText, variant: "destructive" });
 * …
 * <li>{ask.place(folder.id, <FolderRow … />)}</li>
 * {ask.fallback}
 * ```
 */
export function useAskInPlace(): AskInPlace {
  const { request, open, answer, close } = usePromiseDialog<AskInPlaceOptions, boolean>(false);
  const opener = useRef<HTMLElement | null>(null);
  const shown = useRef(false);
  const [unplaced, setUnplaced] = useState(false);

  const canAsk = useCanAsk();
  const confirm = useCallback(async (input: AskInPlaceOptions | (() => AskInPlaceOptions)) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const readEarly = typeof input !== "function" && !isFullCatalogReady();
    if (!isFullCatalogReady()) await waitForFullCatalog();
    // A question still open is answered no: only one asks at a time.
    close();
    const question = typeof input === "function" ? input() : input;
    return canAsk(question, readEarly) && open(question);
  }, [open, close, canAsk]);

  // The row may not be on the page (scrolled out of a virtual list, filtered away): ask in
  // a dialog then, never not at all.
  useEffect(() => {
    setUnplaced(request !== null && !shown.current);
  }, [request]);

  const settle = useCallback((yes: boolean) => {
    answer(yes);
    close();
  }, [answer, close]);

  // The row went away while it asked (a search, another page of the list): nobody can
  // answer any more, so it's a no. A tick later, as the row may only be drawn again.
  const latestRequest = useRef(request);
  useLayoutEffect(() => {
    latestRequest.current = request;
  });
  const withdraw = useCallback((question: AskInPlaceOptions) => {
    setTimeout(() => {
      if (!shown.current && latestRequest.current === question) settle(false);
    }, 0);
  }, [settle]);

  const place = (at: string, children: ReactNode, className?: string) => (
    <Place
      question={request?.at === at ? request : null}
      className={className}
      onAnswer={settle}
      onGone={withdraw}
      opener={opener}
      shown={shown}
    >
      {children}
    </Place>
  );

  return {
    confirm,
    place,
    askingAt: request?.at ?? null,
    dismiss: close,
    fallback: (
      <ConfirmDialog
        isOpen={unplaced && request !== null}
        onClose={close}
        onConfirm={() => answer(true)}
        title={request?.title ?? ""}
        message={request?.message ?? ""}
        confirmText={request?.confirmText}
        cancelText={request?.cancelText}
        variant={request?.variant ?? "default"}
      />
    ),
  };
}

/**
 * Draws the rows of a long list, or what is asked in the place of one. The row comes
 * without a wrapper while nothing is asked, since the list draws all of them on every
 * change; so it is a new one after the question, and `rowOf` finds it to give it the focus.
 */
export function useRowAsk(ask: Pick<AskInPlace, "place" | "askingAt"> | null, rowOf: (at: string) => HTMLElement | null | undefined) {
  const at = ask?.askingAt ?? null;
  const askedAt = useRef<string | null>(null);
  useLayoutEffect(() => {
    const before = askedAt.current;
    askedAt.current = at;
    if (!before || at) return;
    const row = rowOf(before);
    // As in Place: at once, before the page looks for a place for the lost focus.
    if (row && focusIsFree(row.ownerDocument)) row.focus({ preventScroll: true });
  });
  return (place: string, row: ReactNode, className?: string): ReactNode => (ask && at === place ? ask.place(place, row, className) : row);
}

interface PlaceProps {
  question: AskInPlaceOptions | null;
  className?: string;
  onAnswer: (yes: boolean) => void;
  onGone: (question: AskInPlaceOptions) => void;
  opener: { current: HTMLElement | null };
  shown: { current: boolean };
  children: ReactNode;
}

/** Nothing in this document has the focus: it went with the question, nobody moved it on. */
function focusIsFree(doc: Document): boolean {
  return !doc.activeElement || doc.activeElement === doc.body;
}

/** Focuses the first of these that takes it. */
function focusFirst(doc: Document, candidates: Array<HTMLElement | null>): void {
  for (const el of candidates) {
    if (!el || el.ownerDocument !== doc || el === doc.body || !isShown(el)) continue;
    el.focus({ preventScroll: true });
    if (doc.activeElement === el) return;
  }
}

function Place({ question, className, onAnswer, onGone, opener, shown, children }: PlaceProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const asked = useRef(false);

  // Before the hook's own effect looks whether anyone shows the question.
  useLayoutEffect(() => {
    if (question) {
      asked.current = true;
      shown.current = true;
      return () => {
        shown.current = false;
        onGone(question);
      };
    }
    if (!asked.current) return;
    asked.current = false;
    // Back to the button that asked, else to the row: a menu it was opened from is gone.
    // At once, before the page looks for a place for the lost focus (focus-rescue.tsx).
    // In the row's own document: a dialog can be a window of its own (dialog-surface.tsx).
    const row = rowRef.current;
    if (!row || !focusIsFree(row.ownerDocument)) return;
    focusFirst(row.ownerDocument, [opener.current, ...Array.from(row.querySelectorAll<HTMLElement>(FOCUSABLE))]);
  }, [question, onGone, opener, shown]);

  return (
    <>
      {/* Hidden, not removed: what is typed or unfolded in the row stays. */}
      <div ref={rowRef} className={question ? "hidden" : "contents"}>{children}</div>
      {question && (
        <InlineQuestion
          title={question.messageOnly ? undefined : question.title}
          message={question.message}
          confirmText={question.confirmText}
          cancelText={question.cancelText}
          variant={question.variant}
          onAnswer={onAnswer}
          className={className}
        />
      )}
    </>
  );
}
