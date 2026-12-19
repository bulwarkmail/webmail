"use client";

import { Fragment, useState, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { Book, Check, X } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { AnchoredPopover, useIsPhoneViewport, type PopoverAnchorRect } from "@/components/ui/anchored-popover";
import { cn } from "@/lib/cn";
import type { AddressBook } from "@/lib/jmap/types";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { groupCalendarsByAccount } from "@/lib/calendar-targets";
import { useAccountStore } from "@/stores/account-store";

interface AddressBookPickerDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** The books contacts can be moved to (writable ones). */
  addressBooks: AddressBook[];
  /** The book the contacts are in now, when they are all in one. */
  currentId?: string | null;
  count: number;
  onPick: (book: AddressBook) => void;
  anchorRect?: PopoverAnchorRect | null;
  anchorRef?: RefObject<HTMLElement | null>;
}

/** "Move to…" for contacts: pick the address book they go to. */
export function AddressBookPickerDialog({ isOpen, onClose, addressBooks, currentId, count, onPick, anchorRect, anchorRef }: AddressBookPickerDialogProps) {
  const shownName = useCollectionNames();
  const t = useTranslations("contacts");
  const tCommon = useTranslations("common");
  const isMobile = useIsPhoneViewport();
  const [selected, setSelected] = useState<string | null>(null);
  const choice = addressBooks.find((b) => b.id === selected && b.id !== currentId) ?? null;
  // Under each account's address with several signed in (pim-p2-3).
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const groups = groupCalendarsByAccount(addressBooks, accounts, activeAccountId);

  if (isOpen && anchorRect && !isMobile) {
    return (
      <AnchoredPopover
        anchorRect={anchorRect}
        anchorRef={anchorRef}
        onClose={onClose}
        label={t("address_books.move_title")}
        width={284}
        align="start"
        testId="address-book-picker-popover"
      >
        <div className="flex items-center justify-between gap-2 px-3 pt-2.5 pb-2 border-b border-border">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-foreground">{t("address_books.move_title")}</div>
            <div className="text-[0.6875rem] text-muted-foreground truncate">{t("bulk.moving_contacts", { count })}</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tCommon("close")}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        <div role="menu" aria-label={t("address_books.title")} className="max-h-72 overflow-y-auto p-1.5">
          {groups.map((group) => (
            <Fragment key={group.key || "own"}>
              {group.label && (
                <div className="px-2 pt-2 pb-1 text-[0.6875rem] font-semibold uppercase tracking-wider text-muted-foreground truncate" data-testid="address-book-account" title={group.label}>{group.label}</div>
              )}
              {group.calendars.map((book) => {
                const isCurrent = book.id === currentId;
                return (
                  <button
                    key={book.id}
                    type="button"
                    role="menuitem"
                    disabled={isCurrent}
                    onClick={() => { if (!isCurrent) { onPick(book); onClose(); } }}
                    className={cn(
                      "w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-start outline-none transition-colors",
                      isCurrent ? "text-muted-foreground opacity-60 cursor-default" : "hover:bg-muted text-foreground",
                    )}
                  >
                    <Book className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate flex-1" title={shownName.addressBook(book)}>{shownName.addressBook(book)}</span>
                    {book.isShared && book.accountName && (
                      <span className="text-[0.6875rem] text-muted-foreground truncate max-w-[40%]" title={book.accountName}>{book.accountName}</span>
                    )}
                    {isCurrent && <Check className="w-3.5 h-3.5 shrink-0 text-primary" />}
                  </button>
                );
              })}
            </Fragment>
          ))}
        </div>
      </AnchoredPopover>
    );
  }

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={t("address_books.move_title")}
      description={t("bulk.moving_contacts", { count })}
      onSubmit={(e) => {
        e.preventDefault();
        if (!choice) return;
        onPick(choice);
        onClose();
      }}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>{t("form.cancel")}</Button>
          <Button type="submit" disabled={!choice}>{t("address_books.move_here")}</Button>
        </>
      }
    >
      <div role="radiogroup" aria-label={t("address_books.title")} className="mt-4 max-h-80 overflow-y-auto rounded-md border border-border py-1">
        {groups.map((group) => (
          <Fragment key={group.key || "own"}>
            {group.label && (
              <div className="px-3 pt-2 pb-1 text-xs font-semibold text-muted-foreground truncate" data-testid="address-book-account" title={group.label}>{group.label}</div>
            )}
        {group.calendars.map((book) => {
          const isCurrent = book.id === currentId;
          const isSelected = selected === book.id;
          return (
            <button
              key={book.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              disabled={isCurrent}
              onClick={() => setSelected(book.id)}
              onDoubleClick={() => { if (!isCurrent) { onPick(book); onClose(); } }}
              className={cn(
                "w-full flex items-center gap-2 px-3 h-9 text-sm text-start outline-none focus-inset",
                isSelected ? "bg-selection" : "hover:bg-muted",
                isCurrent && "text-muted-foreground",
              )}
            >
              <Book className="w-4 h-4 shrink-0 text-muted-foreground" />
              <span className="truncate flex-1" title={shownName.addressBook(book)}>{shownName.addressBook(book)}</span>
              {book.isShared && book.accountName && (
                <span className="text-xs text-muted-foreground truncate max-w-[40%]" title={book.accountName}>{book.accountName}</span>
              )}
              {isSelected && <Check className="w-4 h-4 shrink-0 text-primary" />}
            </button>
          );
        })}
          </Fragment>
        ))}
      </div>
    </Dialog>
  );
}
