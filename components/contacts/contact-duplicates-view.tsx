"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { Merge } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import type { AddressBook, ContactCard } from "@/lib/jmap/types";
import { getContactDisplayName, getContactPrimaryEmail } from "@/stores/contact-store";
import { useCollectionNames } from "@/hooks/use-collection-names";

interface ContactDuplicatesViewProps {
  groups: ContactCard[][];
  addressBooks: AddressBook[];
  onMerge: (cards: ContactCard[]) => void;
  onNotDuplicate?: (cards: ContactCard[]) => boolean | void;
  onRemoveNotDuplicate?: (cards: ContactCard[]) => void;
  isGroupDismissed?: (cards: ContactCard[]) => boolean;
  dismissedCount?: number;
  showingDismissed?: boolean;
  onToggleShowDismissed?: () => void;
  onOpen: (id: string) => void;
}

/** "Possible duplicates": cards with the same name, address or phone, each set with Merge and Not a duplicate. */
export function ContactDuplicatesView({
  groups,
  addressBooks,
  onMerge,
  onNotDuplicate,
  onRemoveNotDuplicate,
  isGroupDismissed,
  dismissedCount = 0,
  showingDismissed = false,
  onToggleShowDismissed,
  onOpen,
}: ContactDuplicatesViewProps) {
  const t = useTranslations("ux_pim_cimport");
  const shownName = useCollectionNames();
  const groupItemRefs = useRef<Array<HTMLLIElement | null>>([]);
  const toggleDismissedButtonRef = useRef<HTMLButtonElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const pendingFocusIndexRef = useRef<number | null>(null);

  useEffect(() => {
    const targetIndex = pendingFocusIndexRef.current;
    if (targetIndex === null) return;
    pendingFocusIndexRef.current = null;
    if (groups.length > 0) {
      const nextIndex = Math.min(targetIndex, groups.length - 1);
      const nextGroup = groupItemRefs.current[nextIndex];
      nextGroup?.querySelector<HTMLButtonElement>("button")?.focus();
      return;
    }
    if (toggleDismissedButtonRef.current) {
      toggleDismissedButtonRef.current.focus();
      return;
    }
    headingRef.current?.focus();
  }, [groups, dismissedCount]);

  const bookNames = (card: ContactCard) => Object.keys(card.addressBookIds ?? {})
    .filter((id) => card.addressBookIds[id])
    .map((id) => addressBooks.find((b) => b.id === id))
    .map((book) => (book ? shownName.addressBook(book) : null))
    .filter(Boolean)
    .join(", ");

  const groupLabel = (group: ContactCard[]) => group
    .map((card) => getContactDisplayName(card) || getContactPrimaryEmail(card) || "-")
    .join(", ");

  const handleNotDuplicate = (group: ContactCard[], index: number) => {
    const accepted = onNotDuplicate?.(group);
    if (accepted !== false && !showingDismissed) {
      pendingFocusIndexRef.current = index;
    }
  };

  const dismissedLine = dismissedCount > 0 && onToggleShowDismissed ? (
    <div className="pt-2 pb-4 text-center">
      <button
        ref={toggleDismissedButtonRef}
        type="button"
        onClick={onToggleShowDismissed}
        className="text-xs text-muted-foreground hover:text-foreground underline-offset-4 hover:underline transition-colors py-1 px-2 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {t(showingDismissed ? "hide_not_duplicates" : "show_not_duplicates", { count: dismissedCount })}
      </button>
    </div>
  ) : null;

  return (
    <div className="flex flex-col h-full" data-testid="contact-duplicates">
      <div className="px-6 py-4 border-b border-border">
        <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold focus:outline-none">
          {t("duplicates_title")}
        </h2>
        <p className="text-sm text-muted-foreground mt-1">{t("duplicates_hint")}</p>
      </div>
      {groups.length === 0 ? (
        <div className="flex-1 overflow-y-auto flex flex-col items-center justify-center p-4">
          <EmptyState compact icon={Merge} title={t("duplicates_none")} />
          {dismissedLine}
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          <ul className="space-y-3">
            {groups.map((group, index) => {
              const names = groupLabel(group);
              const marked = Boolean(isGroupDismissed?.(group));
              return (
                <li
                  key={group.map((c) => c.id).join("|")}
                  ref={(el) => { groupItemRefs.current[index] = el; }}
                  className="border border-border rounded-md"
                >
                  <ul className="divide-y divide-border">
                    {group.map((card) => {
                      const name = getContactDisplayName(card);
                      const email = getContactPrimaryEmail(card);
                      const phone = Object.values(card.phones ?? {})[0]?.number;
                      const book = bookNames(card);
                      return (
                        <li key={card.id}>
                          <button
                            type="button"
                            onClick={() => onOpen(card.id)}
                            className="w-full text-start px-3 py-2 hover:bg-muted transition-colors"
                          >
                            <div className="text-sm font-medium truncate">{name || email || "-"}</div>
                            <div className="text-xs text-muted-foreground truncate">
                              {[name ? email : "", phone, book].filter(Boolean).join(" · ")}
                            </div>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="flex flex-wrap items-center justify-end gap-2 px-3 py-2 border-t border-border">
                    {marked ? (
                      onRemoveNotDuplicate && (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={t("remove_not_duplicate_aria", { names })}
                          onClick={() => onRemoveNotDuplicate(group)}
                        >
                          {t("remove_not_duplicate")}
                        </Button>
                      )
                    ) : (
                      onNotDuplicate && (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={t("not_duplicate_aria", { names })}
                          onClick={() => handleNotDuplicate(group, index)}
                        >
                          {t("not_duplicate")}
                        </Button>
                      )
                    )}
                    <Button size="sm" variant="outline" onClick={() => onMerge(group)}>
                      <Merge className="w-4 h-4 me-1.5" />
                      {t("merge_selected")}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
          {dismissedLine}
        </div>
      )}
    </div>
  );
}
