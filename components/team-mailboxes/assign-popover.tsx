"use client";

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { Avatar } from "@/components/ui/avatar";
import { Check, Search, X } from "@/components/icons";
import { useEscapeKey, useOutsidePress } from "@/hooks/use-dismiss";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { TeamRef } from "@/lib/team-mailboxes/team";
import { cn } from "@/lib/cn";
import { useAssignPeopleList, type AssignablePerson } from "./assign-dialog";

const POPOVER_WIDTH = 296;
const EDGE_MARGIN = 8;
const ANCHOR_GAP = 10;
const CARET_INSET = 20;
const DEFAULT_LEFT_OFFSET = 14;

export interface PopoverAnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface AssignPopoverProps {
  /** Snapshot of the trigger button's viewport rect taken when opening. */
  anchorRect: PopoverAnchorRect;
  /** The trigger button ref: ignored for outside-press, focused on Escape, and tracked by the caret. */
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** Principal ids currently assigned to the message. */
  assigned: readonly string[];
  /** Toggles one person immediately; resolves when the write settles. */
  onToggle: (person: AssignablePerson, assign: boolean) => void | Promise<unknown>;
  /** Clears every assignee in one step; resolves when the write settles. */
  onClearAll?: () => void | Promise<unknown>;
  team: TeamRef;
  client: IJMAPClient;
}

interface Placement {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  side: "below" | "above";
}

function computePlacement(anchor: PopoverAnchorRect, height: number): Placement {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
  const vh = typeof window !== "undefined" ? window.innerHeight : 768;
  const width = Math.min(POPOVER_WIDTH, Math.max(220, vw - EDGE_MARGIN * 2));
  const maxLeft = Math.max(EDGE_MARGIN, vw - width - EDGE_MARGIN);
  const left = Math.max(EDGE_MARGIN, Math.min(anchor.left - DEFAULT_LEFT_OFFSET, maxLeft));

  const spaceBelow = vh - anchor.bottom - ANCHOR_GAP - EDGE_MARGIN;
  const spaceAbove = anchor.top - ANCHOR_GAP - EDGE_MARGIN;
  if (height <= spaceBelow || spaceBelow >= spaceAbove) {
    const top = Math.min(anchor.bottom + ANCHOR_GAP, Math.max(EDGE_MARGIN, vh - height - EDGE_MARGIN));
    return { top, left, width, side: "below" };
  }
  const bottom = Math.max(EDGE_MARGIN, vh - anchor.top + ANCHOR_GAP);
  return { bottom, left, width, side: "above" };
}

function caretForRect(
  rect: Pick<PopoverAnchorRect, "left" | "width" | "top">,
  anchorTop: number,
  placement: Placement,
): { left: number; visible: boolean } {
  // If adding/removing chips wrapped the trigger onto another row, hide the caret
  // instead of moving the popover or pointing to the wrong line.
  if (Math.abs(rect.top - anchorTop) > 8) {
    return { left: CARET_INSET, visible: false };
  }
  const center = rect.left + rect.width / 2;
  const minX = placement.left + 16;
  const maxX = placement.left + placement.width - 16;
  if (center < minX || center > maxX) {
    return { left: CARET_INSET, visible: false };
  }
  const relative = Math.max(CARET_INSET, Math.min(center - placement.left, placement.width - CARET_INSET));
  return { left: relative, visible: true };
}

/**
 * Anchored "Assign" popover opened from the Assign pill under a team
 * message's subject. Clicks (or Enter) toggle assignees immediately without
 * a Save step, while keeping the popover fixed at its opening viewport
 * coordinates so adding or removing chips above it never shifts the list
 * under the pointer.
 */
export function AssignPopover({
  anchorRect,
  anchorRef,
  onClose,
  assigned,
  onToggle,
  onClearAll,
  team,
  client,
}: AssignPopoverProps) {
  const t = useTranslations("team_assign");
  const tSidebar = useTranslations("sidebar");
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Frozen placement calculated once from the opening anchorRect so chips
  // appearing/disappearing next to the Assign pill never move the popover.
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [caret, setCaret] = useState<{ left: number; visible: boolean }>({ left: 48, visible: true });

  // Optimistic per-person pending toggles so checkboxes react immediately
  // and cleanly revert if the server rejects the change.
  const seqRef = useRef(0);
  const [pending, setPending] = useState<Record<string, { value: boolean; seq: number }>>({});

  const normalizedAssigned = useMemo(() => assigned.map((id) => id.toLowerCase()), [assigned]);
  const assignedKey = normalizedAssigned.join(" ");

  const chosen = useMemo(() => {
    const out = normalizedAssigned.filter((id) => pending[id]?.value !== false);
    for (const [id, entry] of Object.entries(pending)) {
      if (entry.value && !out.includes(id)) out.push(id);
    }
    return out;
  }, [normalizedAssigned, pending]);

  const {
    people,
    text,
    setText,
    searching,
    setActive,
    current,
    listed,
    listRef,
    baseId,
    listId,
    activeId,
    rememberPicked,
  } = useAssignPeopleList({ isOpen: true, assigned: normalizedAssigned, chosen, team, client });

  useLayoutEffect(() => {
    const height = popoverRef.current?.offsetHeight || 280;
    const next = computePlacement(anchorRect, height);
    setPlacement(next);
    setCaret(caretForRect(anchorRect, anchorRect.top, next));
  }, [anchorRect]);

  // Keep only the small caret aligned with the Assign pill if chips shift it
  // horizontally on the same row; the popover box itself never moves.
  useLayoutEffect(() => {
    if (!placement || !anchorRef.current) return;
    const rect = anchorRef.current.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    setCaret(caretForRect(rect, anchorRect.top, placement));
  }, [assignedKey, placement, anchorRef, anchorRect.top]);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  useOutsidePress(true, [popoverRef, anchorRef], () => onCloseRef.current());
  useEscapeKey(true, (event) => {
    event.preventDefault();
    event.stopPropagation();
    onCloseRef.current();
    anchorRef.current?.focus();
  });

  useEffect(() => {
    const onResizeOrBlur = () => onCloseRef.current();
    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && popoverRef.current?.contains(target)) return;
      onCloseRef.current();
    };
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResizeOrBlur);
    window.addEventListener("blur", onResizeOrBlur);
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResizeOrBlur);
      window.removeEventListener("blur", onResizeOrBlur);
    };
  }, []);

  const toggle = (person: AssignablePerson) => {
    const nextOn = !chosen.includes(person.id);
    const seq = ++seqRef.current;
    rememberPicked(person);
    setPending((prev) => ({ ...prev, [person.id]: { value: nextOn, seq } }));
    void Promise.resolve(onToggle(person, nextOn)).finally(() => {
      setPending((prev) => {
        if (prev[person.id]?.seq !== seq) return prev;
        const copy = { ...prev };
        delete copy[person.id];
        return copy;
      });
    });
  };

  const clearAll = () => {
    if (!onClearAll || chosen.length === 0) return;
    const ids = [...chosen];
    const seq = ++seqRef.current;
    setPending((prev) => {
      const next = { ...prev };
      for (const id of ids) next[id] = { value: false, seq };
      return next;
    });
    void Promise.resolve(onClearAll()).finally(() => {
      setPending((prev) => {
        let changed = false;
        const copy = { ...prev };
        for (const id of ids) {
          if (copy[id]?.seq === seq) {
            delete copy[id];
            changed = true;
          }
        }
        return changed ? copy : prev;
      });
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive(Math.max(0, Math.min(current + 1, listed.length - 1)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(Math.max(current - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const person = listed[current];
      if (person) toggle(person);
    }
  };

  const side = placement?.side ?? "below";

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={t("dialog_title")}
      data-testid="team-assign-popover"
      className="fixed z-50 flex flex-col rounded-xl border border-border bg-popover text-popover-foreground shadow-xl"
      style={{
        top: placement ? placement.top : 0,
        bottom: placement ? placement.bottom : undefined,
        left: placement?.left ?? 0,
        width: placement?.width ?? POPOVER_WIDTH,
        visibility: placement ? undefined : "hidden",
      }}
    >
      {caret.visible && (
        <span
          aria-hidden="true"
          data-testid="team-assign-caret"
          className={cn(
            "pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 rotate-45 bg-popover transition-[left] duration-150",
            side === "below"
              ? "-top-[5.5px] border-t border-l border-border"
              : "-bottom-[5.5px] border-b border-r border-border",
          )}
          style={{ left: caret.left }}
        />
      )}

      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label={t("search_label")}
          placeholder={t("search_label")}
          aria-expanded={listed.length > 0}
          aria-controls={listed.length > 0 ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
        {text.length > 0 && (
          <button
            type="button"
            aria-label={tSidebar("clear_search")}
            onClick={() => {
              setText("");
              setActive(0);
              inputRef.current?.focus();
            }}
            className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>

      {listed.length > 0 ? (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-multiselectable="true"
          aria-label={t("people")}
          className="max-h-56 overflow-y-auto p-1"
        >
          {listed.map((person, index) => {
            const me = person.id === people.selfId;
            const on = chosen.includes(person.id);
            const label = person.name || person.email || t("assigned_unknown");
            return (
              <li
                key={person.id}
                id={`${baseId}-option-${index}`}
                data-index={index}
                role="option"
                aria-selected={on}
                data-active={index === current ? "" : undefined}
                onMouseMove={() => {
                  if (index !== current) setActive(index);
                }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => toggle(person)}
                className={cn(
                  "flex min-h-10 cursor-pointer select-none items-center gap-2.5 rounded-lg px-2 py-1.5 pointer-coarse:min-h-11",
                  index === current ? "bg-muted" : "",
                )}
              >
                <span aria-hidden="true" className="shrink-0">
                  <Avatar name={label} email={person.email} size="sm" className="h-7 w-7 text-[0.65rem]" disableFavicon />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-foreground">{label}</span>
                    {me && <span className="shrink-0 text-xs text-muted-foreground">({t("you")})</span>}
                  </span>
                  {person.email && person.email !== person.name && (
                    <span className="block truncate text-xs text-muted-foreground">{person.email}</span>
                  )}
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    "grid h-[18px] w-[18px] shrink-0 place-items-center rounded border transition-colors",
                    on ? "border-primary bg-primary text-primary-foreground" : "border-border",
                  )}
                >
                  {on && <Check className="h-3 w-3" />}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p role="status" className="px-3 py-4 text-center text-sm text-muted-foreground">
          {searching ? null : t("no_one_found")}
        </p>
      )}

      {onClearAll && chosen.length > 0 && (
        <div className="flex items-center justify-between border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
          <span>{t("assignees_label")}: {chosen.length}</span>
          <button
            type="button"
            onClick={clearAll}
            data-testid="team-assign-clear"
            className="rounded px-1.5 py-0.5 font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {t("unassign")}
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
}
