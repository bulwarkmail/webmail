"use client";

import React, { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { AlertCircle, ArrowLeftRight, Check, Loader2, Pencil, Search, UsersGroup, X } from "@/components/icons";
import { useIsShellDrag } from "@/components/email/use-is-shell-drag";
import { TOUCH_HIT_AREA } from "@/components/ui/button";
import { Avatar } from "@/components/ui/avatar";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { useContextMenu, isContextMenuKey } from "@/hooks/use-context-menu";
import { cn } from "@/lib/utils";
import { isValidEmail } from "@/lib/validation";
import { recipientDisplayName } from "@/lib/recipient-announcements";
import {
  defaultSuggestionIndex,
  ICON_MAP,
  invalidRecipientAddresses,
  parseRecipient,
  splitPastedRecipients,
  type Recipient,
} from "@/lib/email-composer-utils";

// An autocomplete entry: a person, or a contact group (empty email) that
// inserts as a single chip and expands into its members on send.
export type SuggestionItem = { name: string; email: string; group?: { id: string; memberCount: number } };

/**
 * Build a floating drag image showing the recipient's address, mirroring the
 * email-list drag preview so dragging a chip feels consistent. The element is
 * positioned off-screen; the browser snapshots it for the drag cursor.
 */
function createChipDragPreview(label: string): HTMLElement {
  const preview = document.createElement("div");
  preview.className = "drag-preview";
  preview.style.cssText = `
    position: fixed;
    top: -9999px;
    left: 0;
    padding: 4px 12px;
    background-color: var(--color-primary, #3b82f6);
    color: var(--color-primary-foreground, #ffffff);
    border-radius: 8px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
    font-size: 13px;
    font-weight: 500;
    z-index: 9999;
    white-space: nowrap;
    pointer-events: none;
  `;
  preview.textContent = label;
  document.body.appendChild(preview);
  return preview;
}

const AutocompleteDropdown = React.forwardRef<HTMLDivElement, {
  id: string;
  results: Array<SuggestionItem>;
  selectedIndex: number;
  onSelect: (suggestion: SuggestionItem) => void;
  onSearchServer?: () => void;
  isSearchingServer?: boolean;
}>(function AutocompleteDropdown({ id, results, selectedIndex, onSelect, onSearchServer, isSearchingServer }, ref) {
  const t = useTranslations('email_composer');
  const tContacts = useTranslations('contacts');
  return (
    // The list spans the recipient row (see RecipientChipInput), shifted left
    // so that, past its 1px border, the 12px option padding and the 24px
    // avatar plus gap, each name starts under the typed text: 72px into the
    // row on a phone, 88px with the wider label on larger screens. It ends
    // where the Cc/Bcc buttons end.
    <div ref={ref} id={id} role="listbox" className="absolute top-full left-[27px] md:left-[43px] right-4 z-50 mt-1 bg-background border border-border rounded-md shadow-lg max-h-48 overflow-y-auto">
      {results.map((r, i) => (
        <button
          key={i}
          id={`autocomplete-option-${i}`}
          type="button"
          role="option"
          aria-selected={i === selectedIndex}
          className={cn(
            "w-full px-3 py-2 text-start text-sm flex items-center gap-2",
            i === selectedIndex ? "bg-accent text-accent-foreground" : "hover:bg-muted"
          )}
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(r);
          }}
        >
          {r.group ? (
            <span className="shrink-0 w-6 h-6 rounded-full bg-primary/10 flex items-center justify-center">
              <UsersGroup className="w-3.5 h-3.5 text-primary" aria-hidden />
            </span>
          ) : (
            <Avatar name={r.name} email={r.email} size="sm" className="shrink-0 w-6 h-6 text-[0.625rem]" />
          )}
          {/* Name above address on a phone: side by side, both were cut to
              a few letters in the narrow field ("Use… <userb@exa…"). */}
          <span className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-center sm:gap-2">
            <span className="font-medium truncate">{r.name || r.email}</span>
            {r.group ? (
              <span className="text-muted-foreground truncate">
                {tContacts('groups.member_count', { count: r.group.memberCount })}
              </span>
            ) : r.name && (
              <span className="text-muted-foreground truncate">&lt;{r.email}&gt;</span>
            )}
          </span>
        </button>
      ))}
      {onSearchServer && (
        <button
          type="button"
          disabled={isSearchingServer}
          className={cn(
            "w-full px-3 py-2 text-start text-sm flex items-center gap-2 text-muted-foreground hover:bg-muted disabled:opacity-60 disabled:cursor-default",
            results.length > 0 && "border-t border-border"
          )}
          onMouseDown={(e) => {
            e.preventDefault();
            if (!isSearchingServer) onSearchServer();
          }}
        >
          {isSearchingServer
            ? <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
            : <Search className="w-4 h-4 shrink-0" />}
          <span className="truncate">
            {isSearchingServer ? t('autocomplete_searching') : t('autocomplete_search_server')}
          </span>
        </button>
      )}
    </div>
  );
});

export function RecipientChipInput({
  labelId,
  chips,
  onChipsChange,
  inputText,
  onInputChange,
  inputRef,
  placeholder,
  field,
  onAutocomplete,
  onAutoKeyDown,
  onAutoBlur,
  activeAutoField,
  autocompleteResults,
  autoSelectedIndex,
  dropdownRef,
  onInsertAutocomplete,
  canSearchServer,
  onServerSearch,
  isSearchingServer,
  serverSearchQuery,
  autocompleteResultsQuery,
  validationError,
  validationMessage,
  onTab,
  onMoveChip,
  className,
}: {
  /** The id of the field's visible label ("To:"), which names the input and the chip list. */
  labelId: string;
  chips: Recipient[];
  onChipsChange: (chips: Recipient[]) => void;
  inputText: string;
  onInputChange: (text: string) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  placeholder: string;
  field: 'to' | 'cc' | 'bcc';
  onAutocomplete: (inputText: string, field: 'to' | 'cc' | 'bcc') => void;
  onAutoKeyDown: (e: React.KeyboardEvent, field: 'to' | 'cc' | 'bcc', current?: number) => void;
  onAutoBlur: (e: React.FocusEvent, field: 'to' | 'cc' | 'bcc') => void;
  activeAutoField: 'to' | 'cc' | 'bcc' | null;
  autocompleteResults: Array<SuggestionItem>;
  autoSelectedIndex: number;
  dropdownRef: React.RefObject<HTMLDivElement | null>;
  onInsertAutocomplete: (suggestion: SuggestionItem, field: 'to' | 'cc' | 'bcc') => void;
  canSearchServer: boolean;
  onServerSearch: () => void;
  isSearchingServer: boolean;
  serverSearchQuery: string;
  autocompleteResultsQuery: string;
  validationError?: boolean;
  validationMessage?: string;
  onTab?: () => void;
  onMoveChip: (recipient: Recipient, fromField: 'to' | 'cc' | 'bcc', toField: 'to' | 'cc' | 'bcc', toIndex?: number) => void;
  /** Extra classes for the field's outer box, such as a maximum width. */
  className?: string;
}) {
  const t = useTranslations('email_composer');
  const { contextMenu, openContextMenu, openContextMenuFrom, closeContextMenu, menuRef } = useContextMenu<{ index: number; recipient: Recipient }>();
  const [editingChip, setEditingChip] = useState<{ index: number; editType: 'email' | 'name' } | null>(null);
  // The chip that holds the list's one Tab stop (roving tabindex). The last
  // one by default: Shift+Tab from the input lands next to it.
  const [rovingChip, setRovingChip] = useState<number | null>(null);
  const chipRefs = useRef<Array<HTMLElement | null>>([]);
  // The chip a Backspace in the empty input selected: a second one removes it
  // and goes back to typing.
  const backspaceChipRef = useRef<number | null>(null);
  const errorId = `${labelId}-error`;
  const chipHintId = `${labelId}-chip-hint`;
  const fieldNames: Record<'to' | 'cc' | 'bcc', string> = { to: t('to'), cc: t('cc'), bcc: t('bcc') };
  const tabChip = chips.length === 0 ? -1 : Math.min(rovingChip ?? chips.length - 1, chips.length - 1);

  const focusChip = (index: number) => {
    if (index < 0 || index >= chips.length) return;
    setRovingChip(index);
    chipRefs.current[index]?.focus();
  };

  // A chip removed by keyboard hands the focus to the one that took its
  // place, else the one before it, else the input.
  const removeChipAndRefocus = (index: number) => {
    const remaining = chips.length - 1;
    onChipsChange(chips.filter((_, i) => i !== index));
    if (remaining <= 0) {
      setRovingChip(null);
      setTimeout(() => inputRef.current?.focus(), 0);
      return;
    }
    const next = Math.min(index, remaining - 1);
    setRovingChip(next);
    setTimeout(() => chipRefs.current[next]?.focus(), 0);
  };

  const openChipMenu = (index: number) => {
    const el = chipRefs.current[index];
    if (el) openContextMenuFrom(el, { index, recipient: chips[index] });
  };

  const handleChipKeyDown = (e: React.KeyboardEvent<HTMLElement>, index: number) => {
    if (e.target !== e.currentTarget) return;
    const fromInput = backspaceChipRef.current === index;
    backspaceChipRef.current = null;
    // Escape lets go of the chip (the composer stays open); typing goes on in the input.
    if (e.key === 'Escape') {
      e.preventDefault();
      inputRef.current?.focus();
      return;
    }
    if (fromInput && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault();
      onChipsChange(chips.filter((_, i) => i !== index));
      setRovingChip(null);
      inputRef.current?.focus();
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') {
      inputRef.current?.focus();
      return;
    }
    const rtl = typeof window !== 'undefined' && getComputedStyle(e.currentTarget).direction === 'rtl';
    const back = rtl ? 'ArrowRight' : 'ArrowLeft';
    const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
    if (e.key === back || e.key === 'ArrowUp') {
      e.preventDefault();
      focusChip(Math.max(0, index - 1));
    } else if (e.key === forward || e.key === 'ArrowDown') {
      e.preventDefault();
      if (index + 1 < chips.length) focusChip(index + 1);
      else inputRef.current?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusChip(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      focusChip(chips.length - 1);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removeChipAndRefocus(index);
    } else if (e.key === 'Enter' || e.key === ' ' || e.key === 'F2' || isContextMenuKey(e)) {
      e.preventDefault();
      openChipMenu(index);
    }
  };
  const [editValue, setEditValue] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  // Gap (0..chips.length) a dragged chip would drop into; drives the insertion
  // caret and positional drop for reordering (#593). null when not dragging.
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);

  // Focus edit input when editing starts
  useEffect(() => {
    if (editingChip) {
      setTimeout(() => {
        if (editInputRef.current) {
          editInputRef.current.focus();
          editInputRef.current.select();
        }
      }, 0);
    }
  }, [editingChip]);

  // A chip shows the name only (the address when there is none); the full
  // "Name <address>" is in its tooltip and at the top of its menu.
  const formatChipDisplay = (r: Recipient): string =>
    r.group
      ? `${r.name || 'Group'} (${r.group.members.length})`
      : r.name && r.name !== r.email ? r.name : r.email;
  const formatChipFull = (r: Recipient): string =>
    r.group
      ? formatChipDisplay(r)
      : r.name && r.name !== r.email ? `${r.name} <${r.email}>` : r.email;

  // Handle saving an edited chip
  const handleSaveEdit = (newValue: string) => {
    if (!editingChip) return;
    const { index, editType } = editingChip;
    const chip = chips[index];
    if (!chip) {
      setEditingChip(null);
      return;
    }
    const trimmedNew = newValue.trim();

    let newChip: Recipient;
    if (editType === 'email') {
      // Update email, keep name. Empty email is a no-op (can't drop the email).
      if (!trimmedNew) {
        setEditingChip(null);
        return;
      }
      newChip = { ...chip, email: trimmedNew };
    } else {
      // Update name, keep email. Empty name clears the display name.
      newChip = { ...chip, name: trimmedNew || undefined };
    }

    const newChips = [...chips];
    newChips[index] = newChip;
    onChipsChange(newChips);
    setEditingChip(null);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newInputText = e.target.value;
    onInputChange(newInputText);
    onAutocomplete(newInputText, field);
  };

  const commitCurrentInput = () => {
    if (inputText.trim()) {
      // A typed list ("a@x.com, b@y.com") becomes one chip per entry, like a
      // paste. Entries that are not addresses still become chips so they show
      // up as invalid instead of vanishing.
      const { valid, invalid } = /[,;]/.test(inputText)
        ? splitPastedRecipients(inputText, chips.map(c => c.email))
        : { valid: [parseRecipient(inputText)], invalid: [] as string[] };
      onChipsChange([...chips, ...valid, ...invalid.map(parseRecipient)]);
      onInputChange('');
      // Also drops the debounced lookup for the text just committed, which
      // would otherwise reopen the dropdown over the next field.
      onAutocomplete('', field);
    }
  };

  // Pasting a list of addresses (comma/semicolon/whitespace separated) splits
  // into one chip per valid address; anything that isn't a valid address is
  // left in the input for the user to fix. A single address with no separator
  // falls through to the browser's normal paste so it stays editable.
  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text');
    if (!/[\s,;]/.test(text.trim())) return;
    const { valid, invalid } = splitPastedRecipients(text, chips.map(c => c.email));
    if (valid.length === 0) return;
    e.preventDefault();
    onChipsChange([...chips, ...valid]);
    const remaining = [inputText.trim(), invalid.join(' ')].filter(Boolean).join(' ');
    onInputChange(remaining);
    onAutocomplete(remaining, field);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && activeAutoField === field) {
      onAutoKeyDown(e, field, highlightIndex);
      return;
    }
    if (dropdownOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        onAutoKeyDown(e, field, highlightIndex);
        return;
      }
      // Enter and Tab take the highlighted suggestion; only a complete
      // address with no matching suggestion is added as typed, so "user" +
      // Enter no longer becomes a recipient called "user".
      if ((e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) && highlightIndex >= 0) {
        e.preventDefault();
        onInsertAutocomplete(autocompleteResults[highlightIndex], field);
        if (e.key === 'Tab' && onTab) setTimeout(() => onTab(), 0);
        return;
      }
    }

    // A comma or semicolon after a complete address adds it, as in other mail
    // clients. Inside a name ("Doe, John" <...>) it is typed normally.
    if ((e.key === ',' || e.key === ';') && isValidEmail(parseRecipient(inputText.trim()).email)) {
      e.preventDefault();
      if (highlightIndex >= 0) onInsertAutocomplete(autocompleteResults[highlightIndex], field);
      else commitCurrentInput();
      return;
    }

    // Enter / Tab commit whatever is typed. Space only commits when the input
    // is already a complete email address; otherwise Space is a normal
    // character so a name search like "John Doe" can continue past the space
    // instead of committing "John" as a bogus recipient (#571).
    const trimmedInput = inputText.trim();
    const commitOnKey =
      ((e.key === 'Enter' || e.key === 'Tab') && trimmedInput) ||
      (e.key === ' ' && isValidEmail(trimmedInput));
    if (commitOnKey) {
      if (e.key !== 'Tab') e.preventDefault();
      commitCurrentInput();
      if (e.key === 'Tab' && !e.shiftKey && onTab) {
        e.preventDefault();
        setTimeout(() => onTab(), 0);
      } else if (e.key === 'Tab' && e.shiftKey) {
        // Shift+Tab keeps the browser's move to the previous field.
      } else {
        setTimeout(() => inputRef.current?.focus(), 0);
      }
      return;
    }

    if (e.key === 'Tab' && !e.shiftKey && onTab) {
      e.preventDefault();
      onTab();
      return;
    }

    // ← at the start of the input steps onto the last chip (→ in RTL).
    const caretAtStart = e.target instanceof HTMLInputElement
      && e.target.selectionStart === 0 && e.target.selectionEnd === 0;
    const rtl = typeof window !== 'undefined' && e.target instanceof Element
      && getComputedStyle(e.target).direction === 'rtl';
    if (e.key === (rtl ? 'ArrowRight' : 'ArrowLeft') && caretAtStart && chips.length > 0) {
      e.preventDefault();
      focusChip(chips.length - 1);
      return;
    }

    // Backspace on an empty input selects the last chip; the next one removes
    // it whole. It used to put the address back as text, so a few presses
    // left half an address behind. Editing is a double-click, Enter or F2.
    if (e.key === 'Backspace' && !inputText && chips.length > 0) {
      e.preventDefault();
      backspaceChipRef.current = chips.length - 1;
      focusChip(chips.length - 1);
      return;
    }
  };

  const dropdownOpen = activeAutoField === field && autocompleteResults.length > 0;
  const highlightIndex = !dropdownOpen
    ? -1
    : autoSelectedIndex >= 0
      ? autoSelectedIndex
      : autocompleteResultsQuery === inputText.trim()
        ? defaultSuggestionIndex(inputText, autocompleteResults)
        : -1;

  const handleChipRemove = (index: number, e: React.MouseEvent) => {
    e.stopPropagation();
    onChipsChange(chips.filter((_, i) => i !== index));
  };

  const handleContextMenu = (e: React.MouseEvent, index: number, recipient: Recipient) => {
    openContextMenu(e, { index, recipient });
  };

  const handleEditEmail = () => {
    if (!contextMenu.data) return;
    const { index, recipient } = contextMenu.data;
    closeContextMenu();
    setEditValue(recipient.email);
    setEditingChip({ index, editType: 'email' });
  };

  const handleEditName = () => {
    if (!contextMenu.data) return;
    const { index, recipient } = contextMenu.data;
    closeContextMenu();
    setEditValue(recipient.name || '');
    setEditingChip({ index, editType: 'name' });
  };

  const handleBlur = (e: React.FocusEvent) => {
    const relatedTarget = e.relatedTarget as Node | null;
    if (relatedTarget && dropdownRef.current?.contains(relatedTarget)) {
      return;
    }
    commitCurrentInput();
    onAutoBlur(e, field);
  };

  const isChipDrag = (e: React.DragEvent) =>
    e.dataTransfer.types.includes('application/x-recipient-chip');

  // Dragging over empty container space (past the last chip / over the input)
  // targets the end of the list.
  const handleContainerDragOver = (e: React.DragEvent) => {
    if (!isChipDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setIsDragOver(true);
    setDropIndex(chips.length);
  };

  const handleContainerDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsDragOver(false);
      setDropIndex(null);
    }
  };

  // Dragging over a chip picks the gap before or after it based on which half
  // the pointer is in (mirrored for RTL). stopPropagation keeps the container
  // handler from overriding this finer target.
  const handleChipDragOver = (e: React.DragEvent, index: number) => {
    if (!isChipDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const rtl = typeof window !== 'undefined' &&
      getComputedStyle(e.currentTarget as Element).direction === 'rtl';
    const past = rtl
      ? e.clientX < rect.left + rect.width / 2
      : e.clientX > rect.left + rect.width / 2;
    setIsDragOver(true);
    setDropIndex(past ? index + 1 : index);
  };

  const isShellDrag = useIsShellDrag();
  // Insert the dragged chip at `target`. Same-field is a local reorder;
  // cross-field routes through onMoveChip with the destination index (#593).
  const performDrop = (e: React.DragEvent, target: number) => {
    if (isShellDrag(e)) return;
    e.preventDefault();
    setIsDragOver(false);
    setDropIndex(null);
    setDraggingIndex(null);
    const raw = e.dataTransfer.getData('application/x-recipient-chip');
    if (!raw) return;
    let payload: { recipient: Recipient; fromField: 'to' | 'cc' | 'bcc'; fromIndex?: number };
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }
    const { recipient, fromField, fromIndex } = payload;
    const to = Math.max(0, Math.min(target, chips.length));

    if (fromField === field) {
      const from = typeof fromIndex === 'number'
        ? fromIndex
        : chips.findIndex(c => c.email === recipient.email && (c.name ?? '') === (recipient.name ?? ''));
      if (from < 0 || from >= chips.length) return;
      // Removing the source before `to` shifts the target left by one.
      const insertAt = to > from ? to - 1 : to;
      if (insertAt === from) return; // dropped onto its own position
      const next = [...chips];
      const [moved] = next.splice(from, 1);
      next.splice(insertAt, 0, moved);
      onChipsChange(next);
    } else {
      onMoveChip(recipient, fromField, field, to);
    }
  };

  const handleContainerDrop = (e: React.DragEvent) => {
    performDrop(e, dropIndex ?? chips.length);
  };
  const colorStyles: Record<'success' | 'destructive' | 'warning', string> = {
    success: "bg-success/15 text-secondary-foreground hover:bg-success/30 !border-success",
    destructive: "bg-destructive/15 text-secondary-foreground hover:bg-destructive/30 !border-destructive",
    warning: "bg-warning/15 text-secondary-foreground hover:bg-warning/30 !border-warning",
  };

  return (
    // Not positioned, so the suggestion list is placed against the whole
    // recipient row instead of the input.
    <div className={cn("flex-1 min-w-0", className)}>
      <div
        className={cn(
          // A long list scrolls by itself, or a reply-all to 80 people leaves no room for the text.
          "flex flex-wrap items-center gap-1 min-h-[32px] max-h-[min(30dvh,10rem)] overflow-y-auto p-0.5 -m-0.5 cursor-text rounded",
          // The focus outline (below) goes round the error ring, not over it.
          validationError && "ring-2 ring-red-500 dark:ring-red-400 outline-offset-2",
          isDragOver && "ring-2 ring-primary/50 bg-accent/20"
        )}
        // The chips and the input are one field: the focus outline goes round
        // all of it (app/accessibility.css). Round the input alone it sat on
        // the first letter typed, the input having no padding of its own.
        data-recipient-field=""
        onClick={() => inputRef.current?.focus()}
        onDragOver={handleContainerDragOver}
        onDragLeave={handleContainerDragLeave}
        onDrop={handleContainerDrop}
      >
        {/* The chips are a list with one Tab stop: arrows move between them,
            Delete removes one, Enter opens its menu. `contents` keeps them
            flowing with the input in the one wrapping row. */}
        {chips.length > 0 && <span id={chipHintId} hidden>{t('recipient_chip_hint')}</span>}
        {chips.length > 0 && (
        <div role="list" aria-labelledby={labelId} className="contents" data-testid={`recipient-chips-${field}`}>
        {chips.map((chip, i) => {
          const isEditing = editingChip?.index === i;
          const chipDisplay = formatChipDisplay(chip);
          let IconComponent = null;
          if(chip.extra?.icon){
             IconComponent = ICON_MAP[chip.extra?.icon];
          }
          const isInvalid = invalidRecipientAddresses([chip]).length > 0;
          const customColor = isInvalid ? 'destructive' : chip.extra?.color;

          return (
            <React.Fragment key={`${chip.email}-${i}`}>
            {dropIndex === i && (
              <span
                aria-hidden
                data-testid="recipient-drop-caret"
                className="w-0.5 self-stretch min-h-[20px] rounded-full bg-primary pointer-events-none"
              />
            )}
            <span
              draggable={!isEditing}
              onDragStart={(e) => {
                e.stopPropagation();
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('application/x-recipient-chip', JSON.stringify({ recipient: chip, fromField: field, fromIndex: i }));
                // Show the address while dragging, matching the email-list drag preview.
                const dragPreview = createChipDragPreview(chip.group ? chipDisplay : chip.email);
                e.dataTransfer.setDragImage(dragPreview, 0, 0);
                requestAnimationFrame(() => dragPreview.remove());
                setDraggingIndex(i);
              }}
              onDragEnd={() => { setDraggingIndex(null); setDropIndex(null); }}
              onDragOver={(e) => handleChipDragOver(e, i)}
              onDrop={(e) => { e.stopPropagation(); performDrop(e, dropIndex ?? i); }}
              className={cn(
                "inline-flex items-center gap-1 max-w-full min-w-0 px-2 py-0.5 rounded-md text-sm border border-border transition-colors",
                isEditing
                  ? "bg-background ring-1 ring-ring"
                  : ( customColor && colorStyles[customColor]
                      ? `${colorStyles[customColor]} cursor-grab active:cursor-grabbing`
                      :  "bg-secondary text-secondary-foreground hover:bg-accent cursor-grab active:cursor-grabbing"),
                !isEditing && draggingIndex === i && "opacity-50",
                // Selected: by Backspace in the field, arrows or Tab.
                !isEditing && "focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary"
              )}
              onContextMenu={isEditing ? undefined : (e) => handleContextMenu(e, i, chip)}
              // A click opens the chip's menu too (address, Edit, Move to,
              // Remove), as Gmail and Outlook do; it did nothing visible.
              onClick={isEditing ? undefined : (e) => {
                if (e.target instanceof Element && e.target.closest('button')) return;
                // Not on to the field, whose click puts the caret in the input.
                e.stopPropagation();
                openChipMenu(i);
              }}
              data-invalid={isInvalid || undefined}
              title={isInvalid ? t('invalid_recipient') : undefined}
              role="listitem"
              data-recipient-chip=""
              ref={(el) => { chipRefs.current[i] = el; }}
              tabIndex={isEditing ? undefined : i === tabChip ? 0 : -1}
              aria-describedby={isEditing ? undefined : chipHintId}
              onFocus={(e) => { if (e.target === e.currentTarget) setRovingChip(i); }}
              onKeyDown={isEditing ? undefined : (e) => handleChipKeyDown(e, i)}
            >
              {isInvalid && !IconComponent && (
                <AlertCircle className="w-3.5 h-3.5 shrink-0 text-destructive" aria-hidden />
              )}
              {IconComponent ? (
                                <IconComponent
                   className={cn(
                     "w-4 h-4",
                     customColor === "success"
                       ? "text-success"
                       : customColor === "warning"
                         ? "text-warning"
                         : "text-destructive"
                   )}
                 />
              ) : null}

              {isEditing ? (
                <input
                  ref={editInputRef}
                  type="search"
                  enterKeyHint="done"
                  autoComplete="off"
                  value={editValue}
                  onChange={(e) => setEditValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      handleSaveEdit(editValue);
                    } else if (e.key === 'Escape') {
                      setEditingChip(null);
                    } else if (e.key === 'Tab') {
                      e.preventDefault();
                      handleSaveEdit(editValue);
                    }
                  }}
                  onBlur={(e) => {
                    const relatedTarget = e.relatedTarget as Node | null;
                    if (relatedTarget && dropdownRef.current?.contains(relatedTarget)) {
                      return;
                    }
                    handleSaveEdit(editValue);
                  }}
                  className="flex-1 min-w-[80px] border-0 outline-none h-5 text-sm bg-transparent text-foreground placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none"
                  placeholder={editingChip?.editType === 'email' ? t('recipient_email_placeholder') : t('recipient_name_placeholder')}
                  data-bwignore="true"
                />
              ) : (
                <span
                  className="inline-flex items-center gap-1 min-w-0 max-w-[200px]"
                  title={chip.group ? chip.group.members.map(m => m.email).join(', ') : formatChipFull(chip)}
                >
                  {chip.group && <UsersGroup className="w-3 h-3 shrink-0" aria-hidden />}
                  <span className="truncate">{chipDisplay}</span>
                  {/* Screen readers still hear the address the chip no longer shows. */}
                  {!chip.group && chipDisplay !== chip.email && <span className="sr-only">{` (${chip.email})`}</span>}
                  {isInvalid && <span className="sr-only">{`, ${t('invalid_recipient')}`}</span>}
                </span>
              )}
              <button
                type="button"
                className={cn("flex items-center justify-center shrink-0 w-6 h-6 -m-1 rounded-full hover:bg-muted-foreground/20 transition-colors", TOUCH_HIT_AREA)}
                aria-label={isEditing ? t('recipient_remove') : t('recipient_remove_named', { name: recipientDisplayName(chip) })}
                onClick={(e) => {
                  e.stopPropagation();
                  if (isEditing) {
                    handleSaveEdit(editValue);
                  } else {
                    handleChipRemove(i, e);
                  }
                }}
                tabIndex={-1}
              >
                {isEditing ? (
                  <Check className="w-3 h-3" />
                ) : (
                  <X className="w-3 h-3" />
                )}
              </button>
            </span>
            </React.Fragment>
          );
        })}
        </div>
        )}
        {dropIndex === chips.length && chips.length > 0 && (
          <span
            aria-hidden
            data-testid="recipient-drop-caret"
            className="w-0.5 self-stretch min-h-[20px] rounded-full bg-primary pointer-events-none"
          />
        )}
        {!editingChip && (
          // type="search": Bitwarden skips search fields unconditionally, but
          // honours data-bwignore only when the user opted in, so its inline
          // menu offered logins for the "E-Mail" placeholder. The other
          // data-* attributes cover 1Password, LastPass and Dashlane.
          <input
            ref={inputRef}
            type="search"
            enterKeyHint="enter"
            autoComplete="off"
            placeholder={chips.length === 0 ? placeholder : ''}
            value={inputText}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onBlur={handleBlur}
            // Beside chips the input takes only the room it needs, or it
            // wrapped onto a line of its own under the chips and the row was
            // a line taller than its addresses (a minimum of 120px did that
            // under the first chip on a phone). Empty and not focused it needs
            // none, so it fits after a chip that fills the line (the negative
            // margin cancels the gap before it); focused, it keeps room for
            // the caret, and typed text takes the width it needs and wraps
            // under the chips when the line is full. The placeholder of an
            // empty field needs the room.
            className={cn(
              "flex-1 border-0 outline-none h-7 text-sm bg-transparent text-foreground placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none",
              chips.length === 0 ? "min-w-[120px]" : inputText ? "min-w-4" : "min-w-0 -ms-1 focus:min-w-4 focus:ms-0",
            )}
            style={chips.length > 0 && inputText ? { minWidth: `min(${inputText.length + 1}ch, 100%)` } : undefined}
            role="combobox"
            aria-expanded={activeAutoField === field && autocompleteResults.length > 0}
            aria-autocomplete="list"
            aria-controls={activeAutoField === field ? `autocomplete-${field}` : undefined}
            aria-activedescendant={highlightIndex >= 0 ? `autocomplete-option-${highlightIndex}` : undefined}
            aria-labelledby={labelId}
            aria-invalid={validationError || undefined}
            aria-describedby={validationError && validationMessage ? errorId : undefined}
            data-bwignore="true"
            data-1p-ignore
            data-op-ignore
            data-lpignore="true"
            data-form-type="other"
          />
        )}
      </div>
      {validationError && validationMessage && (
        <p id={errorId} className="flex items-center gap-1 text-xs text-red-600 dark:text-red-400 mt-0.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden />
          {validationMessage}
        </p>
      )}
      {activeAutoField === field &&
        (autocompleteResults.length > 0 || (canSearchServer && serverSearchQuery.length > 0)) && (
        <AutocompleteDropdown
          ref={dropdownRef}
          id={`autocomplete-${field}`}
          results={autocompleteResults}
          selectedIndex={highlightIndex}
          onSelect={(suggestion) => onInsertAutocomplete(suggestion, field)}
          onSearchServer={canSearchServer && serverSearchQuery.length > 0 ? onServerSearch : undefined}
          isSearchingServer={isSearchingServer}
        />
      )}
      <ContextMenu
        isOpen={contextMenu.isOpen}
        position={contextMenu.position}
        onClose={closeContextMenu}
        ref={menuRef}
        label={contextMenu.data ? recipientDisplayName(contextMenu.data.recipient) : undefined}
      >
        {contextMenu.data && (
          <>
            <div className="px-3 py-1.5 text-xs font-medium text-muted-foreground break-all max-w-[260px]">
              {formatChipFull(contextMenu.data.recipient)}
            </div>
            <ContextMenuSeparator />
            {!contextMenu.data.recipient.group && (
              <ContextMenuItem icon={Pencil} label={t('recipient_edit_email')} onClick={handleEditEmail} />
            )}
            <ContextMenuItem icon={Pencil} label={t('recipient_edit_name')} onClick={handleEditName} />
            <ContextMenuSeparator />
            {/* Moving between fields without dragging (WCAG 2.5.7). */}
            {(['to', 'cc', 'bcc'] as const).filter((target) => target !== field).map((target) => (
              <ContextMenuItem
                key={target}
                icon={ArrowLeftRight}
                testId={`recipient-move-${target}`}
                label={t('recipient_move_to', { field: fieldNames[target] })}
                onClick={() => {
                  if (contextMenu.data) onMoveChip(contextMenu.data.recipient, field, target);
                  closeContextMenu();
                  setRovingChip(null);
                  setTimeout(() => inputRef.current?.focus(), 0);
                }}
              />
            ))}
            <ContextMenuSeparator />
            <ContextMenuItem icon={X} label={t('recipient_remove')} onClick={() => {
              if (contextMenu.data) {
                handleChipRemove(contextMenu.data.index, { stopPropagation: () => {} } as React.MouseEvent);
              }
              closeContextMenu();
              setRovingChip(null);
              setTimeout(() => inputRef.current?.focus(), 0);
            }} destructive />
          </>
        )}
      </ContextMenu>
    </div>
  );
}
