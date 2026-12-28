"use client";

import { memo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { useTranslations } from "next-intl";
import { ArrowUpDown, CheckCheck, MoreVertical, Columns2, Layers, LayoutList, MessagesSquare, RefreshCw, Table, TrashX, type AppIcon } from "@/components/icons";
import { ToolbarButton, TOOLBAR_ACTIVE } from "@/components/ui/toolbar";
import { cn } from "@/lib/cn";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator, ContextMenuSubMenu, ContextMenuCheckItem } from "@/components/ui/context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { PluginMenuSection } from "@/components/plugins/plugin-actions";

/** Top-bar actions are about nothing in particular. */
const NO_CONTEXT: Record<string, unknown> = {};
import { useSettingsStore, getMessageListOrderFor } from "@/stores/settings-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useAuthStore } from "@/stores/auth-store";
import { isDefaultOrder, isKeywordCriterion, sanitizeSortLevels, type SortLevel } from "@/lib/message-list-order";
import { columnSort, type TableColumnId } from "@/lib/table-columns";
import { emptyFolderLabelKey } from "@/lib/empty-folder-text";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import type { StoreGet } from "@/stores/email/types";

/** The orders the list header offers; Settings has the full editor. */
export const SORT_CHOICES = [
  { key: "newest", levels: [] },
  { key: "oldest", levels: [{ criterion: "receivedAt", direction: "asc" }] },
  { key: "unread", levels: [{ criterion: "unread", direction: "desc" }], keyword: true },
  { key: "starred", levels: [{ criterion: "starred", direction: "desc" }], keyword: true },
  { key: "sender", levels: [{ criterion: "from", direction: "asc" }] },
  { key: "subject", levels: [{ criterion: "subject", direction: "asc" }] },
  { key: "largest", levels: [{ criterion: "size", direction: "desc" }] },
] as const satisfies ReadonlyArray<{ key: string; levels: readonly SortLevel[]; keyword?: boolean }>;

export type SortChoiceKey = (typeof SORT_CHOICES)[number]["key"];

/** The choice `levels` is, or null for an order only Settings can make. */
export function sortChoiceFor(levels: SortLevel[]): SortChoiceKey | null {
  // A trailing newest-first level is implicit (see detectPreset).
  const last = levels[levels.length - 1];
  const core = levels.length > 1 && last.criterion === "receivedAt" && last.direction === "desc"
    ? levels.slice(0, -1)
    : levels;
  if (isDefaultOrder(core)) return "newest";
  if (core.length !== 1) return null;
  const match = SORT_CHOICES.find((choice) =>
    choice.levels.length === 1
    && choice.levels[0].criterion === core[0].criterion
    && choice.levels[0].direction === core[0].direction);
  return match?.key ?? null;
}

/**
 * Picks an order for the list. It writes the "Message list order" setting, so
 * Settings and every device agree. That setting applies to the Inbox only
 * unless "Apply to all folders" is on; picked in another folder, it turns
 * that on, or the pick would do nothing there.
 */
export function applySortChoice(get: StoreGet, key: SortChoiceKey, folderRole: string | null | undefined): void {
  const choice = SORT_CHOICES.find((c) => c.key === key);
  if (choice) applyListOrder(get, choice.levels, folderRole);
}

/** The same for any order: a click on a title of the table. */
export function applyListOrder(get: StoreGet, order: readonly SortLevel[], folderRole: string | null | undefined): void {
  const { updateSetting, messageListOrderScope } = useSettingsStore.getState();
  // Newest first is what a list without an order has.
  const levels = isDefaultOrder([...order]) ? [] : sanitizeSortLevels(order.map((level) => ({ ...level })));
  if (messageListOrderScope === "inbox" && folderRole !== "inbox") {
    // Newest first is what this folder has already; the order set is the Inbox's.
    if (levels.length === 0) return;
    updateSetting("messageListOrderScope", "all");
  }
  updateSetting("messageListOrder", levels);
  const client = useAuthStore.getState().client;
  const store = get();
  if (client && store.selectedMailbox) void store.fetchEmails(client, store.selectedMailbox, { background: true });
}

/** Which columns a click can sort by here: what the server can, unless the admin fixed the order. */
export function useListSortable(folderRole: string | null | undefined): (id: TableColumnId) => boolean {
  const fixed = usePolicyStore((s) => s.isSettingHidden("messageListOrder") || s.isSettingLocked("messageListOrder"));
  const scopeFixed = usePolicyStore((s) => s.isSettingLocked("messageListOrderScope") || s.isSettingHidden("messageListOrderScope"));
  const inboxOnly = useSettingsStore((s) => s.messageListOrderScope === "inbox") && folderRole !== "inbox";
  const client = useAuthStore((s) => s.client);
  return (id) => {
    const criterion = columnSort(id);
    if (!criterion || fixed || (scopeFixed && inboxOnly)) return false;
    const options = client?.getEmailQuerySortOptions?.() ?? null;
    return !isKeywordCriterion(criterion) || options === null || options.includes("hasKeyword");
  };
}

/**
 * The Sort entries (MAIL-30), as a submenu of the list header's ⋮. Nothing
 * when policy hides the order setting. Disabled outside the Inbox while the
 * admin keeps the order to the Inbox: a pick there would have to turn on
 * "Apply to all folders", which the admin fixed.
 */
export function MailSortSubMenu({ folderRole, onPicked }: { folderRole: string | null | undefined; onPicked: () => void }) {
  const emailStore = useEmailStoreApi();
  const t = useTranslations("email_list.sort");
  const hidden = usePolicyStore((s) => s.isSettingHidden("messageListOrder"));
  const locked = usePolicyStore((s) => s.isSettingLocked("messageListOrder"));
  // Re-render when the order changes elsewhere (Settings, another device).
  useSettingsStore((s) => s.messageListOrder);
  const scope = useSettingsStore((s) => s.messageListOrderScope);
  const scopeFixed = usePolicyStore((s) => s.isSettingLocked("messageListOrderScope") || s.isSettingHidden("messageListOrderScope"));
  const client = useAuthStore((s) => s.client);
  if (hidden) return null;
  const pickNeedsScope = scope === "inbox" && folderRole !== "inbox";

  const current = sortChoiceFor(getMessageListOrderFor(folderRole));
  // A server without hasKeyword can't order by read state or stars.
  const sortOptions = client?.getEmailQuerySortOptions?.() ?? null;
  const keywordSort = sortOptions === null || sortOptions.includes("hasKeyword");

  return (
    <ContextMenuSubMenu icon={ArrowUpDown} label={t("title")} disabled={locked || (scopeFixed && pickNeedsScope)} testId="mail-sort">
      {SORT_CHOICES.filter((choice) => keywordSort || !("keyword" in choice)).map((choice) => (
        <ContextMenuCheckItem
          key={choice.key}
          kind="radio"
          label={t(choice.key)}
          checked={current === choice.key}
          testId={`mail-sort-${choice.key}`}
          onClick={() => {
            onPicked();
            applySortChoice(emailStore.getState, choice.key, folderRole);
          }}
        />
      ))}
      {current === null && (
        <>
          <ContextMenuSeparator />
          <ContextMenuCheckItem kind="radio" label={t("custom")} checked onClick={onPicked} />
        </>
      )}
    </ContextMenuSubMenu>
  );
}

/**
 * "Group by sort order" for the list's ⋮: a header for each day, sender, subject or
 * whatever the list is sorted by. Nothing when policy hides the setting.
 */
export function MailGroupByDateItem({ onPicked }: { onPicked: () => void }) {
  const tList = useTranslations("mail_list");
  const checked = useSettingsStore((s) => s.groupListByDate);
  const hidden = usePolicyStore((s) => s.isSettingHidden("groupListByDate"));
  const locked = usePolicyStore((s) => s.isSettingLocked("groupListByDate"));
  if (hidden) return null;
  return (
    <ContextMenuCheckItem
      icon={Layers}
      label={tList("group_by_sort")}
      checked={checked}
      disabled={locked}
      testId="mail-group-by-date"
      onClick={() => {
        onPicked();
        useSettingsStore.getState().updateSetting("groupListByDate", !checked);
      }}
    />
  );
}

const PANES = [
  { value: "split", key: "right" },
  { value: "horizontal", key: "below" },
  { value: "wide", key: "wide" },
  { value: "focus", key: "off" },
] as const;

/**
 * How the list and the message are laid out: table or cards, where the message opens,
 * conversations or single messages. Entries the admin hides are left out.
 */
export function MailViewItems({ onPicked }: { onPicked: () => void }) {
  const t = useTranslations("mail_list.view");
  const { listColumns, mailLayout, disableThreading, updateSetting } = useSettingsStore(useShallow((s) => ({
    listColumns: s.listColumns, mailLayout: s.mailLayout, disableThreading: s.disableThreading, updateSetting: s.updateSetting,
  })));
  const { isSettingHidden: hidden, isSettingLocked: locked } = usePolicyStore(useShallow((s) => ({ isSettingHidden: s.isSettingHidden, isSettingLocked: s.isSettingLocked })));
  usePolicyStore((s) => s.policy);
  const pick = (run: () => void) => () => { onPicked(); run(); };
  return (
    <>
      {!hidden("listColumns") && ([[false, "cards", LayoutList], [true, "table", Table]] as const).map(([table, key, icon]) => (
        <ContextMenuCheckItem key={key} icon={icon} kind="radio" label={t(key)} checked={listColumns === table} disabled={locked("listColumns")} testId={`mail-view-${key}`} onClick={pick(() => updateSetting("listColumns", table))} />
      ))}
      {!hidden("mailLayout") && (
        <ContextMenuSubMenu icon={Columns2} label={t("pane")} disabled={locked("mailLayout")} testId="mail-view-pane">
          {PANES.map(({ value, key }) => (
            <ContextMenuCheckItem key={key} kind="radio" label={t(key)} checked={mailLayout === value} testId={`mail-view-pane-${key}`} onClick={pick(() => updateSetting("mailLayout", value))} />
          ))}
        </ContextMenuSubMenu>
      )}
      {!hidden("disableThreading") && (
        <ContextMenuCheckItem icon={MessagesSquare} label={t("conversations")} checked={!disableThreading} disabled={locked("disableThreading")} testId="mail-view-conversations" onClick={pick(() => updateSetting("disableThreading", !disableThreading))} />
      )}
    </>
  );
}

/**
 * The list header's ⋮: Refresh, Sort, Group by date and what the Mountain View list ⋮
 * offers for the folder (MAIL-29). On the phone the folder entries sit in
 * the header's ⋮.
 */
export const MailFolderMenu = memo(function MailFolderMenu({
  folderRole,
  onRefresh,
  refreshDisabled,
  onMarkFolderRead,
  onMarkAllFoldersRead,
  onEmptyFolder,
  disabled,
  pluginActions,
  viewItems,
  icon: Icon = MoreVertical,
  label,
  showLabel,
  searchBar,
}: {
  label?: string;
  /** Draw a visible caption beside the icon (used in captioned list headers). */
  showLabel?: boolean;
  /** Marks the menu button inside the mail search bar. */
  searchBar?: boolean;
  /** With table or cards, the reading pane's place and conversations: not on a phone, nor under Mountain View. */
  viewItems?: boolean;
  /** The button of the list header, where this is the display menu. */
  icon?: AppIcon;
  /** List the plugin buttons (top-bar-actions) of the bar the menu's button sits in that didn't fit, at its end. */
  pluginActions?: boolean;
  /** The open folder's role, for the order the Sort submenu checks. */
  folderRole?: string | null;
  onRefresh?: () => void;
  refreshDisabled?: boolean;
  onMarkFolderRead?: () => void;
  onMarkAllFoldersRead?: () => void;
  /** Only where emptying is the usual thing to do: Spam and Trash. */
  onEmptyFolder?: () => void;
  disabled?: boolean;
}) {
  const t = useTranslations("email_list");
  const menu = useContextMenu<null>();
  const barRef = useRef<HTMLElement | null>(null);
  const buttonLabel = label ?? t("folder_actions");
  const toggleMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (menu.contextMenu.isOpen) menu.closeContextMenu();
    else {
      barRef.current = e.currentTarget.parentElement;
      menu.openContextMenuFrom(e.currentTarget, null, "end");
    }
  };
  return (
    <>
      {showLabel ? (
        <button
          type="button"
          aria-label={buttonLabel}
          title={buttonLabel}
          aria-haspopup="menu"
          aria-expanded={menu.contextMenu.isOpen}
          disabled={disabled}
          data-active={menu.contextMenu.isOpen || undefined}
          data-testid="mail-folder-menu"
          data-list-header-options=""
          data-search-folder-menu={searchBar ? "" : undefined}
          onClick={toggleMenu}
          className={cn(
            "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 disabled:cursor-not-allowed",
            menu.contextMenu.isOpen && TOOLBAR_ACTIVE,
          )}
        >
          <Icon className="h-4 w-4" />
          <span data-list-header-action-label="">{buttonLabel}</span>
        </button>
      ) : (
        <ToolbarButton
          label={buttonLabel}
          aria-haspopup="menu"
          aria-expanded={menu.contextMenu.isOpen}
          disabled={disabled}
          active={menu.contextMenu.isOpen}
          data-testid="mail-folder-menu"
          data-list-header-options=""
          data-search-folder-menu={searchBar ? "" : undefined}
          onClick={toggleMenu}
        >
          <Icon />
        </ToolbarButton>
      )}
      <ContextMenu ref={menu.menuRef} isOpen={menu.contextMenu.isOpen} position={menu.contextMenu.position} onClose={menu.closeContextMenu}>
        <MailListMenuEntries
          folderRole={folderRole}
          onRefresh={onRefresh}
          refreshDisabled={refreshDisabled}
          onMarkFolderRead={onMarkFolderRead}
          onMarkAllFoldersRead={onMarkAllFoldersRead}
          onEmptyFolder={onEmptyFolder}
          viewItems={viewItems}
          onPicked={menu.closeContextMenu}
        />
        {pluginActions && <PluginMenuSection surface="top-bar-actions" context={NO_CONTEXT} root={barRef} onRan={menu.closeContextMenu} />}
      </ContextMenu>
    </>
  );
});

export interface MailListMenuEntriesProps {
  folderRole?: string | null;
  onRefresh?: () => void;
  refreshDisabled?: boolean;
  onMarkFolderRead?: () => void;
  onMarkAllFoldersRead?: () => void;
  onEmptyFolder?: () => void;
  viewItems?: boolean;
  onPicked: () => void;
}

/** What the list's own menu holds: its button in the header and a right-click on the space below the rows. */
export function MailListMenuEntries({ folderRole, onRefresh, refreshDisabled, onMarkFolderRead, onMarkAllFoldersRead, onEmptyFolder, viewItems, onPicked }: MailListMenuEntriesProps) {
  const tCommon = useTranslations("common");
  return (
    <>
      {onRefresh && (
        <ContextMenuItem
          icon={RefreshCw}
          label={tCommon("refresh")}
          disabled={refreshDisabled}
          testId="mail-refresh"
          onClick={() => { onPicked(); onRefresh(); }}
        />
      )}
      <MailSortSubMenu folderRole={folderRole} onPicked={onPicked} />
      <MailGroupByDateItem onPicked={onPicked} />
      <ContextMenuSeparator />
      {viewItems && (
        <>
          <MailViewItems onPicked={onPicked} />
          <ContextMenuSeparator />
        </>
      )}
      <MailFolderMenuItems
        onMarkFolderRead={onMarkFolderRead}
        onMarkAllFoldersRead={onMarkAllFoldersRead}
        onEmptyFolder={onEmptyFolder}
        folderRole={folderRole}
        onPicked={onPicked}
      />
    </>
  );
}

/** The folder entries, for the list ⋮ and the phone header's ⋮. */
export function MailFolderMenuItems({
  onMarkFolderRead,
  onMarkAllFoldersRead,
  onEmptyFolder,
  folderRole,
  onPicked,
}: {
  onMarkFolderRead?: () => void;
  onMarkAllFoldersRead?: () => void;
  onEmptyFolder?: () => void;
  /** Names the entry "Empty Trash" or "Empty Spam". */
  folderRole?: string | null;
  onPicked: () => void;
}) {
  const tFolder = useTranslations("mailbox_context_menu");
  const tRoot = useTranslations();
  return (
    <>
      <ContextMenuItem
        icon={CheckCheck}
        label={tFolder("mark_folder_read")}
        disabled={!onMarkFolderRead}
        onClick={() => { onPicked(); onMarkFolderRead?.(); }}
      />
      {onMarkAllFoldersRead && (
        <ContextMenuItem
          icon={CheckCheck}
          label={tFolder("mark_all_folders_read")}
          onClick={() => { onPicked(); onMarkAllFoldersRead(); }}
        />
      )}
      {onEmptyFolder && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem
            icon={TrashX}
            label={tRoot(emptyFolderLabelKey(folderRole) ?? "mailbox_context_menu.empty_folder")}
            destructive
            testId="mail-empty-folder"
            onClick={() => { onPicked(); onEmptyFolder(); }}
          />
        </>
      )}
    </>
  );
}
