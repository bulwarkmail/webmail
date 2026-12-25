"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useShallow } from "zustand/react/shallow";
import { ChevronDown, EyeOff, Folder, Hash, History, Mail, MoreVertical, PenSquare, RefreshCw, Stack2, Star, Tag, User, Users, type AppIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuCheckItem, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { IconButton } from "@/components/ui/icon-button";
import { useConnectionState } from "@/hooks/use-connection-state";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import { accountDisplayLabel } from "@/lib/account-utils";
import { cn } from "@/lib/cn";
import { toggleFolderMode, type FolderMode } from "@/lib/folder-modes";
import { toUnicodeEmail } from "@/lib/idn";
import { refreshMailView } from "@/lib/manual-mail-refresh";
import { useAccountStore } from "@/stores/account-store";
import { useAuthStore } from "@/stores/auth-store";
import { invalidateUnifiedMailboxes, loadAccountMailboxes } from "@/stores/email/account-clients";
import type { StoreGet } from "@/stores/email/types";
import { usePolicyStore } from "@/stores/policy-store";
import { useSettingsStore } from "@/stores/settings-store";
import { toast } from "@/stores/toast-store";
import { useRecentFolders } from "./folder-lists";

const MODE_ICONS: Record<FolderMode, AppIcon> = { all: Folder, unified: Stack2, unread: Mail, favorites: Star, recent: History, tags: Tag };

/** Reads one login's folders again, and the list on screen when it shows that login's mail. */
async function getMessagesOf(get: StoreGet, loginId: string, withShared: boolean): Promise<boolean> {
  const { activeAccountId, getClientForAccount } = useAuthStore.getState();
  const client = getClientForAccount(loginId);
  if (!client) return false;
  if (loginId === activeAccountId) {
    await refreshMailView(get, client);
    return true;
  }
  invalidateUnifiedMailboxes(client);
  const { viewingAccountId, isUnifiedView, refreshCurrentMailbox } = get();
  const active = useAuthStore.getState().client;
  // The list finds the login of what it shows by itself, whichever client asks.
  const [ok] = await Promise.all([
    loadAccountMailboxes(client, loginId, { withShared }),
    active && (viewingAccountId === loginId || isUnifiedView) ? refreshCurrentMailbox(active) : undefined,
  ]);
  return ok;
}

export interface FolderHeaderProps {
  modes: readonly FolderMode[];
  /** The modes that have something to show here, in the menu's order. */
  offered: readonly FolderMode[];
  /** The logins' shared mailboxes are listed too (tabs). */
  withShared: boolean;
  /** The folder on screen, noted for the Recent section. */
  open: { loginId: string; mailboxId: string } | null;
  onCompose?: () => void;
}

/**
 * The bar above the folders: Get messages (with several accounts also for one of
 * them), New message, and what the folder pane shows.
 */
export function FolderHeader({ modes, offered, withShared, open, onCompose }: FolderHeaderProps) {
  const t = useTranslations("mail_parts");
  const tSidebar = useTranslations("sidebar");
  const tViewer = useTranslations("email_viewer");
  const tFolders = useTranslations("mail_p2_folders");
  const tMove = useTranslations("menuMove");
  const tComposer = useTranslations("email_composer");
  const tNotifications = useTranslations("notifications");
  const emailStore = useEmailStoreApi();
  const accounts = useAccountStore(useShallow((s) => s.accounts.filter((a) => a.isConnected)));
  const showTotals = useSettingsStore((s) => s.showFolderTotalCount);
  const updateSetting = useSettingsStore((s) => s.updateSetting);
  const isSettingLocked = usePolicyStore((s) => s.isSettingLocked);
  const { offline } = useConnectionState();
  const [busy, setBusy] = useState(false);
  const accountMenu = useContextMenu<null>();
  const optionsMenu = useContextMenu<null>();
  const several = accounts.length > 1;
  useRecentFolders(open);

  const getMessages = async (loginIds: string[]) => {
    accountMenu.closeContextMenu();
    if (busy || offline) return;
    setBusy(true);
    try {
      const done = await Promise.all(loginIds.map((id) => getMessagesOf(emailStore.getState, id, withShared).catch(() => false)));
      if (done.includes(false)) toast.error(tNotifications("error_loading"));
    } finally {
      setBusy(false);
    }
  };
  const all = () => void getMessages(accounts.map((account) => account.id));

  const modeLabels: Record<FolderMode, string> = {
    all: tFolders("all_folders"),
    unified: tSidebar("unified_mailbox"),
    unread: tViewer("unread"),
    favorites: tSidebar("favorites"),
    recent: tMove("recent"),
    tags: tSidebar("tags"),
  };

  return (
    <div data-folder-header="" className="flex items-center gap-1 px-2 py-2">
      <div className="flex shrink-0 items-center">
        <IconButton
          label={t("get_messages")}
          onClick={all}
          onContextMenu={several ? (e) => accountMenu.openContextMenu(e, null) : undefined}
          disabled={offline}
          aria-busy={busy || undefined}
          data-folder-header-get=""
        >
          <RefreshCw className={cn(busy && "animate-spin")} />
        </IconButton>
        {several && (
          <IconButton
            label={t("get_messages_for")}
            className="w-5"
            aria-haspopup="menu"
            aria-expanded={accountMenu.contextMenu.isOpen}
            disabled={offline}
            onClick={(e) => accountMenu.openContextMenuFrom(e.currentTarget, null)}
            data-folder-header-accounts=""
          >
            <ChevronDown className="size-3.5" />
          </IconButton>
        )}
      </div>
      {onCompose && (
        <Button
          size="sm"
          data-filled=""
          className="min-w-0 flex-1 gap-2"
          title={tSidebar("compose_hint")}
          onClick={onCompose}
          data-tour="compose-button"
          data-folder-header-new=""
        >
          <PenSquare className="size-4 shrink-0" />
          <span className="truncate">{tComposer("new_message")}</span>
        </Button>
      )}
      <IconButton
        label={t("folder_options")}
        className="ms-auto shrink-0"
        aria-haspopup="menu"
        aria-expanded={optionsMenu.contextMenu.isOpen}
        onClick={(e) => optionsMenu.openContextMenuFrom(e.currentTarget, null, "end")}
        data-folder-header-options=""
      >
        <MoreVertical />
      </IconButton>

      <ContextMenu
        ref={accountMenu.menuRef}
        isOpen={accountMenu.contextMenu.isOpen}
        position={accountMenu.contextMenu.position}
        onClose={accountMenu.closeContextMenu}
        label={t("get_messages_for")}
      >
        <ContextMenuItem icon={Users} label={tSidebar("all_accounts")} onClick={all} testId="get-messages-all" />
        <ContextMenuSeparator />
        {accounts.map((account) => (
          <ContextMenuItem
            key={account.id}
            icon={User}
            label={toUnicodeEmail(accountDisplayLabel(account))}
            onClick={() => void getMessages([account.id])}
            testId="get-messages-account"
          />
        ))}
      </ContextMenu>
      <ContextMenu
        ref={optionsMenu.menuRef}
        isOpen={optionsMenu.contextMenu.isOpen}
        position={optionsMenu.contextMenu.position}
        onClose={optionsMenu.closeContextMenu}
        label={t("folder_options")}
      >
        {/* It stays open: several of these are often changed together. The last one stays on. */}
        {offered.map((mode) => (
          <ContextMenuCheckItem
            key={mode}
            icon={MODE_ICONS[mode]}
            label={modeLabels[mode]}
            checked={modes.includes(mode)}
            disabled={isSettingLocked("folderModes")}
            onClick={() => updateSetting("folderModes", toggleFolderMode(modes, mode))}
            testId={`folder-mode-${mode}`}
          />
        ))}
        <ContextMenuSeparator />
        <ContextMenuCheckItem
          icon={Hash}
          label={t("total_messages")}
          checked={showTotals}
          disabled={isSettingLocked("showFolderTotalCount")}
          onClick={() => updateSetting("showFolderTotalCount", !showTotals)}
          testId="folder-totals"
        />
        <ContextMenuSeparator />
        <ContextMenuItem
          icon={EyeOff}
          label={t("hide_folder_header")}
          disabled={isSettingLocked("folderHeader")}
          onClick={() => { optionsMenu.closeContextMenu(); updateSetting("folderHeader", false); }}
          testId="folder-header-hide"
        />
      </ContextMenu>
    </div>
  );
}
