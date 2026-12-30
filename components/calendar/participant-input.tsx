"use client";

import { useState, useRef, useCallback, useEffect, useLayoutEffect, forwardRef, useImperativeHandle } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { X, UsersGroup, Loader2 } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { looksLikeEmailAddress } from "@/lib/validation";
import { isComposingKey } from "@/lib/composing-key";
import { Input } from "@/components/ui/input";
import { Avatar } from "@/components/ui/avatar";
import { useContactStore } from "@/stores/contact-store";
import { useTimeoutWhileMounted } from "@/hooks/use-timeout-while-mounted";
import { calendarAddressKey } from "@/lib/calendar-address";
import { toAsciiEmail, toUnicodeEmail } from "@/lib/idn";

interface Participant {
  name: string;
  email: string;
  optional?: boolean;
}

interface ParticipantSuggestion extends Participant {
  group?: { id: string; memberCount: number };
}

/** What a participant's row says under the name: their free/busy for the event's time. */
export interface ParticipantStatus {
  text: string;
  tone: "free" | "busy" | "tentative" | "muted";
  checking?: boolean;
}

interface ParticipantInputProps {
  participants: Participant[];
  onAdd: (participant: Participant) => void;
  onRemove: (email: string) => void;
  /** Switches an attendee between required and optional; without it the chips have no switch. */
  onToggleOptional?: (email: string) => void;
  disabled?: boolean;
  /** The field's id, for the label above it. */
  id?: string;
  /** The line under each name; none when it returns null. */
  statusOf?: (participant: Participant) => ParticipantStatus | null;
  /** What is typed in the field and not added yet, for a form that keeps it. */
  text?: string;
  onTextChange?: (text: string) => void;
}

export interface ParticipantInputHandle {
  flush: () => Participant | null;
}

export const ParticipantInput = forwardRef<ParticipantInputHandle, ParticipantInputProps>(function ParticipantInput({ participants, onAdd, onRemove, onToggleOptional, disabled, id, statusOf, text, onTextChange }, ref) {
  const t = useTranslations("calendar.participants");
  const tContacts = useTranslations("contacts");
  const [ownText, setOwnText] = useState("");
  const query = text ?? ownText;
  const setQuery = useCallback((next: string) => {
    setOwnText(next);
    onTextChange?.(next);
  }, [onTextChange]);
  const [suggestions, setSuggestions] = useState<ParticipantSuggestion[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // The list is rendered into <body> at a fixed position. Inside the event
  // form's scroll container it was clipped: overflow-y also clips sideways,
  // which cut off the avatars that sit left of the field.
  const [listPos, setListPos] = useState<{ top: number; left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    if (!showSuggestions) return;
    const place = () => {
      const rect = inputRef.current?.getBoundingClientRect();
      if (!rect) return;
      // 36px left of the field: past the list's 1px border, 12px padding and
      // the 28px avatar plus gap, each name starts under the typed text. Kept
      // inside the window on a narrow screen.
      const left = Math.max(8, rect.left - 36);
      setListPos({ top: rect.bottom + 4, left, width: rect.right - left });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [showSuggestions]);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const updateSuggestions = useCallback((q: string) => {
    if (q.length < 2) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }
    const results = useContactStore.getState().getAutocomplete(q);
    const existing = new Set(participants.map(p => calendarAddressKey(p.email)));
    const filtered = results.filter(r => r.group || !existing.has(calendarAddressKey(r.email)));
    setSuggestions(filtered.slice(0, 8));
    setShowSuggestions(filtered.length > 0);
    setActiveIndex(-1);
  }, [participants]);

  const handleInputChange = useCallback((value: string) => {
    setQuery(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => updateSuggestions(value), 200);
  }, [updateSuggestions, setQuery]);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const addParticipant = useCallback((p: ParticipantSuggestion) => {
    if (!p.group && (!looksLikeEmailAddress(p.email) || participants.some(e => calendarAddressKey(e.email) === calendarAddressKey(p.email)))) return;
    const candidates = p.group
      ? useContactStore.getState().getGroupRecipients(p.group.id)
      : [p];
    const existing = new Set(participants.map(participant => calendarAddressKey(participant.email)));
    for (const candidate of candidates) {
      if (!looksLikeEmailAddress(candidate.email) || existing.has(calendarAddressKey(candidate.email))) continue;
      existing.add(calendarAddressKey(candidate.email));
      onAdd({ name: candidate.name ?? "", email: toAsciiEmail(candidate.email) });
    }
    setQuery("");
    setSuggestions([]);
    setShowSuggestions(false);
    clearTimeout(debounceRef.current);
    inputRef.current?.focus();
  }, [participants, onAdd, setQuery]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (isComposingKey(e)) return;
    if (e.key === "ArrowDown" && showSuggestions) {
      e.preventDefault();
      setActiveIndex(i => Math.min(i + 1, suggestions.length - 1));
    } else if (e.key === "ArrowUp" && showSuggestions) {
      e.preventDefault();
      setActiveIndex(i => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (activeIndex >= 0 && activeIndex < suggestions.length) {
        addParticipant(suggestions[activeIndex]);
      } else if (query.trim() && looksLikeEmailAddress(query.trim())) {
        addParticipant({ name: "", email: query.trim() });
      }
    } else if (e.key === "Escape") {
      setShowSuggestions(false);
    }
  }, [showSuggestions, activeIndex, suggestions, query, addParticipant]);

  const later = useTimeoutWhileMounted();
  const handleBlur = useCallback(() => {
    const trimmed = query.trim();
    if (trimmed && looksLikeEmailAddress(trimmed)) {
      addParticipant({ name: "", email: trimmed });
    }
    later(() => setShowSuggestions(false), 200);
  }, [query, addParticipant, later]);

  useImperativeHandle(ref, () => ({
    flush: () => {
      const trimmed = query.trim();
      if (!trimmed || !looksLikeEmailAddress(trimmed)) return null;
      if (participants.some(e => calendarAddressKey(e.email) === calendarAddressKey(trimmed))) return null;
      const p = { name: "", email: toAsciiEmail(trimmed) };
      onAdd(p);
      setQuery("");
      setSuggestions([]);
      setShowSuggestions(false);
      clearTimeout(debounceRef.current);
      return p;
    },
  }), [query, participants, onAdd, setQuery]);

  return (
    <div className="space-y-2">
      <div className="relative">
        {/* type="search": Bitwarden skips search fields unconditionally and
            otherwise offered logins for the e-mail placeholder. */}
        <Input
          ref={inputRef}
          id={id}
          type="search"
          autoComplete="off"
          enterKeyHint="enter"
          className="[&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none"
          value={query}
          onChange={(e) => handleInputChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => { if (suggestions.length > 0) setShowSuggestions(true); }}
          onBlur={handleBlur}
          placeholder={t("email_placeholder")}
          disabled={disabled}
          role="combobox"
          aria-expanded={showSuggestions}
          aria-controls="participant-suggestions"
          aria-activedescendant={activeIndex >= 0 ? `suggestion-${activeIndex}` : undefined}
          aria-autocomplete="list"
        />

        {showSuggestions && listPos && createPortal(
          <ul
            id="participant-suggestions"
            role="listbox"
            style={{ top: listPos.top, left: listPos.left, width: listPos.width }}
            className="fixed z-[60] bg-background border border-border rounded-md shadow-lg max-h-48 overflow-y-auto"
          >
            {suggestions.map((s, i) => (
              <li
                key={s.group ? `group-${s.group.id}` : s.email}
                id={`suggestion-${i}`}
                role="option"
                aria-selected={i === activeIndex}
                onMouseDown={(e) => { e.preventDefault(); addParticipant(s); }}
                className={`px-3 py-2 text-sm cursor-pointer transition-colors flex items-center gap-2 ${
                  i === activeIndex ? "bg-accent text-accent-foreground" : "hover:bg-muted"
                }`}
              >
                {s.group ? (
                  <span title={tContacts("directory.type.group")} className="shrink-0 w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center">
                    <UsersGroup className="w-4 h-4 text-primary" aria-hidden />
                  </span>
                ) : (
                  <Avatar name={s.name} email={s.email} size="sm" className="shrink-0 w-7 h-7 text-3xs" />
                )}
                <div className="min-w-0">
                  <div className="font-medium truncate" title={s.name || s.email}>{s.name || s.email}</div>
                  {s.group ? (
                    <div className="text-xs text-muted-foreground truncate">
                      {tContacts("groups.member_count", { count: s.group.memberCount })}
                    </div>
                  ) : s.name && (
                    <div className="text-xs text-muted-foreground truncate" title={s.email}>{s.email}</div>
                  )}
                </div>
              </li>
            ))}
          </ul>,
          document.body,
        )}
      </div>

      {participants.length > 0 && (
        <ul className="space-y-0.5" data-testid="participant-list">
          {participants.map((p, i) => {
            const status = statusOf?.(p) ?? null;
            // The user's own list reads as typed; someone else's keeps an xn-- domain, which gives a look-alike away.
            const shown = disabled ? p.email : toUnicodeEmail(p.email);
            return (
              <li key={`${p.email}-${i}`} className="flex min-h-10 items-center gap-2.5">
                <Avatar name={p.name} email={p.email} size="sm" className="h-7 w-7 shrink-0 text-3xs" />
                <div className="min-w-0 flex-1">
                  {!disabled ? (
                    <button
                      type="button"
                      onClick={() => {
                        onRemove(p.email);
                        setQuery(shown);
                        setTimeout(() => inputRef.current?.focus(), 0);
                      }}
                      className="block max-w-full cursor-text truncate text-start text-sm text-foreground hover:underline focus:underline focus:outline-none"
                      aria-label={`${t("edit")} ${p.name || shown}`}
                      title={shown}
                    >
                      {p.name || shown}
                    </button>
                  ) : (
                    <span className="block truncate text-sm text-foreground" title={shown}>{p.name || shown}</span>
                  )}
                  {status && (
                    <span
                      className={`flex items-center gap-1 truncate text-xs ${
                        status.tone === "busy" ? "text-destructive"
                          : status.tone === "tentative" ? "text-amber-600 dark:text-amber-400"
                          : status.tone === "free" ? "text-success"
                          : "text-muted-foreground"
                      }`}
                      data-testid="participant-status"
                      data-status={status.tone}
                    >
                      {status.checking && <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden="true" />}
                      {status.text}
                    </span>
                  )}
                </div>
                {/* Required unless switched on: pressed reads "optional". */}
                {onToggleOptional && !disabled ? (
                  <button
                    type="button"
                    onClick={() => onToggleOptional(p.email)}
                    aria-pressed={!!p.optional}
                    aria-label={`${t("optional")} ${p.name || shown}`}
                    data-testid="participant-optional-toggle"
                    className={`flex-shrink-0 rounded-md px-1.5 py-1 text-xs transition-colors ${
                      p.optional
                        ? "bg-muted text-foreground"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground"
                    }`}
                  >
                    {t("optional")}
                  </button>
                ) : p.optional && (
                  <span className="flex-shrink-0 text-xs text-muted-foreground">{t("optional")}</span>
                )}
                {!disabled && (
                  <IconButton
                    label={`${t("remove")} ${p.name || shown}`}
                    onClick={() => onRemove(p.email)}
                    className="flex-shrink-0 text-muted-foreground"
                  >
                    <X />
                  </IconButton>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
});
