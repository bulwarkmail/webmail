"use client";

import { useEffect, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Filter } from "@/components/icons";
import { QuickFilterBar } from "@/components/mail/quick-filter-bar";
import { TOOLBAR_ACTIVE } from "@/components/ui/toolbar";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import { useOwnsKeyboard } from "@/hooks/use-pane-context";
import { cn } from "@/lib/cn";
import { isQuickFilterOn } from "@/lib/jmap/search-utils";
import { onLayoutCommand } from "@/lib/layout-commands";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";

/**
 * The bar above the list: the folder's name, how many messages it has and how many are
 * selected, the quick filter and the display menu (`menu`).
 */
export function ListHeader({ name, total, menu }: { name: string; total: number | undefined; menu: ReactNode }) {
  const t = useTranslations("mail_list");
  const emailStore = useEmailStoreApi();
  const open = useSettingsStore((s) => s.quickFilter);
  const selected = useEmailStore((s) => s.selectedEmailKeys.size);
  const mine = useOwnsKeyboard();
  const setOpen = (next: boolean) => {
    useSettingsStore.getState().updateSetting("quickFilter", next);
    const { searchFilters, setSearchFilters, fetchEmails, selectedMailbox } = emailStore.getState();
    if (next || !searchFilters.quick) return;
    // Hidden, it filters nothing.
    const wasOn = isQuickFilterOn(searchFilters.quick);
    setSearchFilters({ quick: null });
    const { client } = useAuthStore.getState();
    if (wasOn && client) void fetchEmails(client, selectedMailbox);
  };
  useEffect(() => (mine ? onLayoutCommand("quick-filter", () => {
    setOpen(!useSettingsStore.getState().quickFilter);
    if (useSettingsStore.getState().quickFilter) requestAnimationFrame(() => {
      const field = "[data-quick-filter-text]";
      (document.querySelector<HTMLElement>(`[data-pro-tab-focused] ${field}`) ?? document.querySelector<HTMLElement>(field))?.focus();
    });
  }) : undefined));

  return (
    <>
      <div data-list-header="" className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-background px-3">
        <h3 dir="auto" data-list-header-name="" className="min-w-0 truncate text-sm font-semibold text-foreground">{name}</h3>
        <span className="flex min-w-0 flex-1 items-baseline gap-2 text-xs text-muted-foreground">
          {total !== undefined && <span data-list-header-count="" className="min-w-0 truncate">{t("messages", { count: total })}</span>}
          {selected > 0 && <span data-list-header-selected="" className="shrink-0">{t("selected", { count: selected })}</span>}
        </span>
        <button
          type="button"
          data-quick-filter-button=""
          aria-pressed={open}
          title={t("quick_filter.label")}
          onClick={() => setOpen(!open)}
          className={cn("inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground", open && TOOLBAR_ACTIVE)}
        >
          <Filter className="h-4 w-4" />
          <span data-quick-filter-button-label="">{t("quick_filter.label")}</span>
        </button>
        {menu}
      </div>
      {open && <QuickFilterBar onClose={() => setOpen(false)} />}
    </>
  );
}
