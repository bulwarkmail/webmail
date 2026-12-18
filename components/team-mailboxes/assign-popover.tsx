"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { useTranslations } from "next-intl";
import { Avatar } from "@/components/ui/avatar";
import { Check, Search, X } from "@/components/icons";
import { AnchoredPopover, type PopoverAnchorRect } from "@/components/ui/anchored-popover";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { TeamRef } from "@/lib/team-mailboxes/team";
import { cn } from "@/lib/cn";
import { useAssignPeopleList, type AssignablePerson } from "./assign-dialog";

export type { PopoverAnchorRect };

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

/**
 * Anchored "Assign" popover opened from the Assign pill under a team
 * message's subject or the row hover strip. Clicks (or Enter) toggle assignees
 * immediately without a Save step, while keeping the popover fixed at its
 * opening viewport coordinates so adding or removing chips above it never
 * shifts the list under the pointer.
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
  const inputRef = useRef<HTMLInputElement>(null);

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

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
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

  return (
    <AnchoredPopover
      anchorRect={anchorRect}
      anchorRef={anchorRef}
      onClose={onClose}
      label={t("dialog_title")}
      testId="team-assign-popover"
      caretTestId="team-assign-caret"
      caretTrackKey={assignedKey}
    >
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
    </AnchoredPopover>
  );
}
