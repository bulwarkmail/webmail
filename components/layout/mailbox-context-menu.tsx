"use client";

import { useLocale, useTranslations } from "next-intl";
import { Mailbox, UnifiedMailboxRole } from "@/lib/jmap/types";
import { getMailboxPath } from "@/lib/mailbox-tree";
import { buildFolderMoveMenu } from "@/lib/folder-tree-dnd";
import { SCHEDULED_MAILBOX_ID } from "@/lib/deep-links";
import { canHideFolder } from "@/lib/folder-subscriptions";
import { localizeMailboxName } from "@/lib/mailbox-label";
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSubMenu,
  ContextMenuHeader,
} from "@/components/ui/context-menu";
import { MoveFolderList } from "@/components/email/move-target-list";
import { MenuGroups, MoreActionsSubMenu } from "@/components/ui/more-actions-submenu";
import {
  CheckCheck,
  ChevronRight,
  Folder,
  FolderInput,
  MoreHorizontal,
  Trash2,
  FolderPlus,
  RefreshCw,
  Upload,
  Download,
  EyeOff,
  Bell,
  BellOff,
  RotateCcw,
  ArrowUp,
  ArrowDown,
  Star,
  StarOff, TrashX, CursorText, Share, Icons,
  AppWindow,
  Columns2,
  PanelTop,
} from "@/components/icons";
import type { FolderRef } from "@/components/layout/sidebar/folder-tabs";
import { FolderRulesSubMenu, UnifiedRulesSubMenu } from "@/components/email/rules-menu";
import { openMailExport } from "@/stores/mail-transfer-store";
import { useDevicePolicy } from "@/hooks/use-device-policy";
import { useConnectionState } from "@/hooks/use-connection-state";
import { cutText } from "@/lib/cut-text";

interface Position {
  x: number;
  y: number;
}

export type MailboxContextTarget =
  /** `sharedAccountId`: the folder is a shared account's inbox standing for the
   *  whole account (compact shared mailboxes, #1342), so the account's entries
   *  are added. */
  | { kind: "mailbox"; mailbox: Mailbox; hasChildren: boolean; sharedAccountId?: string;
      /** Opened on the folder's row under Favourites: it can move there (#1965). */
      favorite?: boolean }
  | { kind: "folders-section"; accountId?: string }
  /** The app's own virtual Scheduled view of the user's own account (#2027):
   *  it can be a favourite, and moves there when `favorite` is set. */
  | { kind: "scheduled"; favorite?: boolean }
  /** A folder listed under a different login. */
  | { kind: "account-folder"; folder: FolderRef; canDelete?: boolean }
  // A unified/cross-account row ("All Trash", "All Inbox", ...) - a virtual
  // aggregate, not a single mailbox, so only actions that make sense across
  // every account's copy (empty, rules, refresh) apply; rename/delete/share/etc. don't.
  | { kind: "unified-mailbox"; role: UnifiedMailboxRole; label: string; totalEmails: number; hasChildren?: boolean };

const PATH_SEPARATOR = " › ";

/** Unread messages in a folder and the folders under it; undefined where a count isn't known. */
export function unreadInTree(mailbox: Mailbox, mailboxes: Mailbox[]): number | undefined {
  let total = 0;
  const seen = new Set<string>();
  const visit = (box: Mailbox): boolean => {
    if (seen.has(box.id)) return true;
    seen.add(box.id);
    if (typeof box.unreadEmails !== "number") return false;
    total += box.unreadEmails;
    return mailboxes.filter((child) => child.parentId === box.id).every(visit);
  };
  return visit(mailbox) ? total : undefined;
}
const MAX_PATH_LENGTH = 40;
const truncateSegment = (name: string) => cutText(name, 16);

function renderPathSegments(segments: string[]): React.ReactNode {
  return (
    <span className="inline-flex items-center gap-1 align-middle">
      {segments.map((seg, i) => (
        <span key={i} className="inline-flex items-center gap-1">
          {i > 0 && <ChevronRight className="w-3.5 h-3.5 opacity-60" />}
          {seg === "…" ? <MoreHorizontal className="w-3.5 h-3.5" /> : <span>{seg}</span>}
        </span>
      ))}
    </span>
  );
}

function renderShortenedPath(fullPath: string): React.ReactNode {
  const segments = fullPath.split(PATH_SEPARATOR);
  if (fullPath.length <= MAX_PATH_LENGTH) {
    return renderPathSegments(segments);
  }
  if (segments.length <= 2) {
    return renderPathSegments(segments.map(truncateSegment));
  }
  return renderPathSegments([
    truncateSegment(segments[0]),
    "…",
    truncateSegment(segments[segments.length - 1]),
  ]);
}

/**
 * Per-account and per-folder notification mutes (#1169). An `accountId` of
 * undefined is the login's own account, as on the folders-section target.
 */
export interface MailboxNotificationActions {
  isMailboxMuted: (mailbox: Mailbox) => boolean;
  isAccountMuted: (accountId?: string) => boolean;
  /** True when some folder of the account has its own setting. */
  hasFolderSettings: (accountId?: string) => boolean;
  setMailboxMuted: (mailbox: Mailbox, muted: boolean) => void;
  setAccountMuted: (accountId: string | undefined, muted: boolean) => void;
  resetFolderSettings: (accountId?: string) => void;
}

interface MailboxContextMenuProps {
  target: MailboxContextTarget | null;
  position: Position;
  isOpen: boolean;
  onClose: () => void;
  menuRef: React.RefObject<HTMLDivElement | null>;
  mailboxes: Mailbox[];
  /** Tabs only: opens the folder in a tab, in this pane or in the one beside it. */
  onOpenInTab?: (folder: FolderRef, side: boolean) => void;
  onMarkFolderRead?: (mailboxId: string) => void;
  onMarkFolderTreeRead?: (mailboxId: string) => void;
  onMarkAllFoldersRead?: () => void;
  onEmptyFolder?: (mailboxId: string) => void;
  /** Empties a unified role's mailbox (e.g. trash/junk) across every account. */
  onEmptyUnifiedMailbox?: (role: UnifiedMailboxRole) => void;
  onCreateSubfolder?: (parentId: string) => void;
  onCreateFolder?: (accountId?: string) => void;
  onRenameFolder?: (mailboxId: string) => void;
  onMoveFolder?: (mailboxId: string, newParentId: string | null) => void;
  onDeleteFolder?: (mailboxId: string) => void;
  /** Share the folder with other principals (mail:share); omitted when the server lacks it. */
  onShareFolder?: (mailboxId: string) => void;
  onImportEmail?: (mailboxId: string) => void;
  onRefresh?: () => void;
  /** Set while the user has the bar above the folders hidden: brings it back. */
  onShowFolderHeader?: () => void;
  /** Hide a shared account's mail folders from the sidebar (#1228). */
  onHideSharedAccount?: (accountId: string) => void;
  /** Choose a custom icon or image for a shared account, saved in contacts. */
  onChangeSharedAccountIcon?: (accountId: string) => void;
  /** Unsubscribe from an own folder so it leaves the sidebar; only while unsubscribed folders are hidden (#1398). */
  onHideFolder?: (mailboxId: string) => void;
  /** Move a shared account one place up or down among the visible ones. */
  sharedAccountOrder?: {
    canMove: (accountId: string, direction: "up" | "down") => boolean;
    move: (accountId: string, direction: "up" | "down") => void;
  };
  /** Omitted when muting has no effect (no emailPush filter on the server). */
  notifications?: MailboxNotificationActions;
  /** Favourite folders at the top of the folder list (#1965). */
  favorites?: {
    has: (mailboxId: string) => boolean;
    toggle: (mailboxId: string) => void;
    canMove: (mailboxId: string, direction: "up" | "down") => boolean;
    move: (mailboxId: string, direction: "up" | "down") => void;
    /** Own name for the shortcut; the folder keeps its name. */
    rename?: (mailboxId: string) => void;
    hasOwnName?: (mailboxId: string) => boolean;
    resetName?: (mailboxId: string) => void;
  };
}

export function MailboxContextMenu({
  target,
  position,
  isOpen,
  onClose,
  menuRef,
  mailboxes,
  onOpenInTab,
  onMarkFolderRead,
  onMarkFolderTreeRead,
  onMarkAllFoldersRead,
  onEmptyFolder,
  onEmptyUnifiedMailbox,
  onCreateSubfolder,
  onCreateFolder,
  onRenameFolder,
  onMoveFolder,
  onDeleteFolder,
  onShareFolder,
  onImportEmail,
  onRefresh,
  onShowFolderHeader,
  onHideSharedAccount,
  onChangeSharedAccountIcon,
  onHideFolder,
  sharedAccountOrder,
  notifications,
  favorites,
}: MailboxContextMenuProps) {
  const t = useTranslations("mailbox_context_menu");
  const tP2 = useTranslations("mail_p2_folders");
  const tSidebar = useTranslations("sidebar");
  const tImport = useTranslations("mail_import");
  const tExport = useTranslations("mail_export");
  const tContextMenu = useTranslations("context_menu");
  const tFolders = useTranslations("settings.folders");
  const locale = useLocale();
  // Organisation > Devices > No export hides it; import stays.
  const exportOff = useDevicePolicy().noExport;
  // Folders, rules and sharing need the server. Marking read waits in the outbox
  // where the account keeps its mail on this device.
  const { offline, canChangeMail } = useConnectionState();
  const tMenu = useTranslations("menuAudit");
  const tTabs = useTranslations("pro_tabs");
  const tParts = useTranslations("mail_parts");
  const offlineHeader = offline ? <ContextMenuHeader>{tMenu("offline_header")}</ContextMenuHeader> : null;

  const handleAction = (action: () => void) => {
    action();
    onClose();
  };

  if (!target) return null;

  // An account's notifications and, for a shared one, moving and hiding it: on the
  // account's heading, and on a compact shared mailbox's row.
  const accountGroups = (accountId?: string): React.ReactNode[][] => {
    const accountMuted = notifications?.isAccountMuted(accountId);
    return [
      notifications ? [
        <ContextMenuItem
          key="mute"
          icon={accountMuted ? Bell : BellOff}
          label={accountMuted ? t("unmute_account_notifications") : t("mute_account_notifications")}
          onClick={() => handleAction(() => notifications.setAccountMuted(accountId, !accountMuted))}
          testId="mailbox-mute-account"
        />,
        notifications.hasFolderSettings(accountId) && (
          <ContextMenuItem
            key="reset"
            icon={RotateCcw}
            label={t("reset_folder_notifications")}
            onClick={() => handleAction(() => notifications.resetFolderSettings(accountId))}
            testId="mailbox-reset-folder-mutes"
          />
        ),
      ] : [],
      accountId ? [
        onChangeSharedAccountIcon && (
          <ContextMenuItem
            key="icon"
            icon={Icons}
            label={t("change_shared_account_icon")}
            onClick={() => handleAction(() => onChangeSharedAccountIcon(accountId))}
            disabled={offline}
            testId="mailbox-change-shared-account-icon"
          />
        ),
        onHideSharedAccount && sharedAccountOrder?.canMove(accountId, "up") && (
          <ContextMenuItem
            key="up"
            icon={ArrowUp}
            label={t("move_shared_account_up")}
            onClick={() => handleAction(() => sharedAccountOrder.move(accountId, "up"))}
            testId="mailbox-move-shared-account-up"
          />
        ),
        onHideSharedAccount && sharedAccountOrder?.canMove(accountId, "down") && (
          <ContextMenuItem
            key="down"
            icon={ArrowDown}
            label={t("move_shared_account_down")}
            onClick={() => handleAction(() => sharedAccountOrder.move(accountId, "down"))}
            testId="mailbox-move-shared-account-down"
          />
        ),
        onHideSharedAccount && (
          <ContextMenuItem
            key="hide"
            icon={EyeOff}
            label={t("hide_shared_account")}
            onClick={() => handleAction(() => onHideSharedAccount(accountId))}
            testId="mailbox-hide-shared-account"
          />
        ),
      ] : [],
    ];
  };

  // Add to / Remove from Favourites, for a folder and for the Scheduled view (#1965, #2027).
  const favoriteItem = (id: string) => {
    if (!favorites) return null;
    const favorite = favorites.has(id);
    return (
      <ContextMenuItem
        key="favorite"
        icon={favorite ? StarOff : Star}
        label={favorite ? t("remove_from_favorites") : t("add_to_favorites")}
        onClick={() => handleAction(() => favorites.toggle(id))}
        testId="mailbox-favorite"
      />
    );
  };
  // On a favourite's own row: its place, and for a folder a name of its own.
  const favoriteRowItems = (id: string, renamable = false): React.ReactNode[] => favorites ? [
    favorites.canMove(id, "up") && (
      <ContextMenuItem
        key="up"
        icon={ArrowUp}
        label={t("move_shared_account_up")}
        onClick={() => handleAction(() => favorites.move(id, "up"))}
        testId="mailbox-move-favorite-up"
      />
    ),
    favorites.canMove(id, "down") && (
      <ContextMenuItem
        key="down"
        icon={ArrowDown}
        label={t("move_shared_account_down")}
        onClick={() => handleAction(() => favorites.move(id, "down"))}
        testId="mailbox-move-favorite-down"
      />
    ),
    renamable && favorites.rename && (
      <ContextMenuItem
        key="rename"
        icon={CursorText}
        label={t("rename_favorite")}
        onClick={() => handleAction(() => favorites.rename?.(id))}
        testId="mailbox-rename-favorite"
      />
    ),
    renamable && favorites.resetName && favorites.hasOwnName?.(id) && (
      <ContextMenuItem
        key="reset"
        icon={RotateCcw}
        label={t("reset_favorite_name")}
        onClick={() => handleAction(() => favorites.resetName?.(id))}
        testId="mailbox-reset-favorite-name"
      />
    ),
  ] : [];

  if (target.kind === "folders-section") {
    return (
      <ContextMenu ref={menuRef} isOpen={isOpen} position={position} onClose={onClose}>
        {offlineHeader}
        {!target.accountId && (
          <>
            <ContextMenuItem
              icon={CheckCheck}
              label={t("mark_all_folders_read")}
              onClick={() => handleAction(onMarkAllFoldersRead!)}
              disabled={!onMarkAllFoldersRead || !canChangeMail}
            />
            <ContextMenuSeparator />
          </>
        )}
        <ContextMenuItem
          icon={FolderPlus}
          label={t("new_folder")}
          onClick={() => handleAction(() => onCreateFolder?.(target.accountId))}
          disabled={!onCreateFolder || offline}
          testId="mailbox-new-folder"
        />
        <ContextMenuItem
          icon={RefreshCw}
          label={t("refresh")}
          onClick={() => handleAction(onRefresh!)}
          disabled={!onRefresh || offline}
        />
        {onShowFolderHeader && (
          <ContextMenuItem icon={PanelTop} label={tParts("show_folder_header")} onClick={() => handleAction(onShowFolderHeader)} testId="folder-header-show" />
        )}
        {accountGroups(target.accountId).some((group) => group.some(Boolean)) && <ContextMenuSeparator />}
        <MenuGroups groups={accountGroups(target.accountId)} />
      </ContextMenu>
    );
  }

  const openInTabItem = (folder: FolderRef) => onOpenInTab && (
    <ContextMenuItem key="tab" icon={AppWindow} label={tTabs("open_in_tab")} onClick={() => handleAction(() => onOpenInTab(folder, false))} testId="mailbox-open-tab" />
  );
  const openToSideItem = (folder: FolderRef) => onOpenInTab && (
    <ContextMenuItem key="side" icon={Columns2} label={tTabs("open_to_side")} onClick={() => handleAction(() => onOpenInTab(folder, true))} testId="mailbox-open-side" />
  );

  if (target.kind === "account-folder") {
    return (
      <ContextMenu ref={menuRef} isOpen={isOpen} position={position} onClose={onClose}>
        <ContextMenuHeader>{target.folder.name}</ContextMenuHeader>
        {openInTabItem(target.folder)}
        {openToSideItem(target.folder)}
        {target.canDelete && onDeleteFolder && (
          <ContextMenuItem icon={Trash2} label={t("delete_folder")} destructive disabled={offline}
            onClick={() => handleAction(() => onDeleteFolder(target.folder.mailboxId))} testId="mailbox-delete" />
        )}
      </ContextMenu>
    );
  }

  if (target.kind === "scheduled") {
    // A view, not a folder: nothing to rename, empty or file rules on.
    return (
      <ContextMenu ref={menuRef} isOpen={isOpen} position={position} onClose={onClose}>
        <ContextMenuHeader>{tSidebar("scheduled")}</ContextMenuHeader>
        {favoriteItem(SCHEDULED_MAILBOX_ID)}
        <MenuGroups groups={[target.favorite ? favoriteRowItems(SCHEDULED_MAILBOX_ID) : []]} />
        <ContextMenuItem
          icon={RefreshCw}
          label={t("refresh")}
          onClick={() => handleAction(onRefresh!)}
          disabled={!onRefresh || offline}
        />
      </ContextMenu>
    );
  }

  if (target.kind === "unified-mailbox") {
    // Only Trash: the item, its dialog and its toasts all talk about Trash.
    const canEmpty = target.role === "trash";
    return (
      <ContextMenu ref={menuRef} isOpen={isOpen} position={position} onClose={onClose}>
        <ContextMenuHeader>{target.label}</ContextMenuHeader>
        {(target.role === "inbox" || target.role === "archive") && (
          <UnifiedRulesSubMenu role={target.role} onClose={onClose} disabled={offline} />
        )}
        <ContextMenuItem
          icon={RefreshCw}
          label={t("refresh")}
          onClick={() => handleAction(onRefresh!)}
          disabled={!onRefresh}
        />
        {canEmpty && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              icon={TrashX}
              label={t("empty_folder_all_accounts")}
              onClick={() => handleAction(() => onEmptyUnifiedMailbox?.(target.role))}
              disabled={!onEmptyUnifiedMailbox || offline || (target.totalEmails === 0 && !target.hasChildren)}
              destructive
            />
          </>
        )}
      </ContextMenu>
    );
  }

  const mailbox = target.mailbox;
  // Emptying is offered where people expect it, as "Empty Trash" and "Empty
  // Spam"; rules and notifications mean nothing there (mail-20, pass 2 p2-14).
  const isTrashOrJunk = mailbox.role === "trash" || mailbox.role === "junk";
  // Nothing arrives in Sent, Drafts or Scheduled, so no rule or notification
  // applies there either (mail-p3-12).
  const noIncomingMail = isTrashOrJunk || mailbox.role === "sent" || mailbox.role === "drafts" || mailbox.role === "scheduled";
  const isSystem =
    !!mailbox.role &&
    ["inbox", "sent", "drafts", "trash", "junk", "archive"].includes(mailbox.role);
  // A folder of the user's own empties into the Trash, after a confirm
  // (#1785). The Inbox and the other system folders keep their menus short.
  const emptiesToTrash = !isSystem && mailbox.role !== "scheduled";
  const canRename = mailbox.myRights?.mayRename !== false && !isSystem;
  const canDelete = mailbox.myRights?.mayDelete !== false && !isSystem;
  const canCreateChild = mailbox.myRights?.mayCreateChild !== false;
  const canSetSeen = mailbox.myRights?.maySetSeen !== false;
  const canRemoveItems = mailbox.myRights?.mayRemoveItems !== false;
  const canAddItems = mailbox.myRights?.mayAddItems !== false;
  const nothingUnread = mailbox.unreadEmails === 0;
  const nothingUnreadBelow = unreadInTree(mailbox, mailboxes) === 0;
  // Sharing needs the mail:share extension (handler present) and, on a folder
  // someone else shared with us, their permission to re-share it.
  const canShare = !!onShareFolder && (!mailbox.isShared || mailbox.myRights?.mayShare === true);

  // A compact shared mailbox's row is named after its account, so is its menu.
  const canMove = !mailbox.role && mailbox.myRights?.mayRename !== false;
  const folderMoveModel = canMove && onMoveFolder ? buildFolderMoveMenu(mailbox, mailboxes, locale) : null;
  const canPickMoveTarget = !!folderMoveModel && (!!mailbox.parentId || folderMoveModel.targetCount > 0);
  const fullPath = target.sharedAccountId && mailbox.accountName
    ? mailbox.accountName
    : mailbox.role && !mailbox.parentId
      ? localizeMailboxName(mailbox.role, mailbox.name, (k) => tSidebar(`mailboxes.${k}`))
      : getMailboxPath(mailbox, mailboxes);

  const folderRef: FolderRef = { mailboxId: mailbox.id, name: fullPath, accountId: null };
  const muted = !!notifications && notifications.isMailboxMuted(mailbox);
  // Refresh is always there, so More actions is never empty.
  const moreGroups: React.ReactNode[][] = [
    [
      openToSideItem(folderRef),
      target.hasChildren && (
        <ContextMenuItem
          key="read-tree"
          icon={CheckCheck}
          label={t("mark_folder_tree_read")}
          onClick={() => handleAction(() => onMarkFolderTreeRead?.(mailbox.id))}
          disabled={!onMarkFolderTreeRead || !canSetSeen || !canChangeMail || nothingUnreadBelow}
        />
      ),
    ],
    target.favorite ? favoriteRowItems(mailbox.id, true) : [],
    target.sharedAccountId ? [
      <ContextMenuItem
        key="new-folder"
        icon={FolderPlus}
        label={t("new_folder")}
        onClick={() => handleAction(() => onCreateFolder?.(target.sharedAccountId))}
        disabled={!onCreateFolder || offline}
        testId="mailbox-new-folder"
      />,
    ] : [],
    ...(target.sharedAccountId ? accountGroups(target.sharedAccountId) : []),
    // Rules draws nothing for an account without filters, so it shares a group with Refresh.
    [
      !noIncomingMail && <FolderRulesSubMenu key="rules" mailbox={mailbox} onClose={onClose} disabled={offline} />,
      notifications && !noIncomingMail && (
        <ContextMenuItem
          key="mute"
          icon={muted ? Bell : BellOff}
          label={muted ? t("unmute_notifications") : t("mute_notifications")}
          onClick={() => handleAction(() => notifications.setMailboxMuted(mailbox, !muted))}
          testId="mailbox-mute"
        />
      ),
      onHideFolder && canHideFolder(mailbox) && (
        <ContextMenuItem
          key="hide"
          icon={EyeOff}
          label={t("hide_folder")}
          onClick={() => handleAction(() => onHideFolder(mailbox.id))}
          disabled={offline}
          testId="mailbox-hide-folder"
        />
      ),
      !isTrashOrJunk && (
        <ContextMenuItem
          key="import"
          icon={Upload}
          label={tImport("menu_import")}
          onClick={() => handleAction(() => onImportEmail?.(mailbox.id))}
          disabled={!onImportEmail || !canAddItems || offline}
          testId="mailbox-import"
        />
      ),
      !exportOff && (
        <ContextMenuItem
          key="export"
          icon={Download}
          label={tExport("menu_export")}
          onClick={() => handleAction(() => openMailExport({ mailboxId: mailbox.id }))}
          disabled={mailbox.totalEmails === 0 || mailbox.myRights?.mayReadItems === false}
          testId="mailbox-export"
        />
      ),
      <ContextMenuItem
        key="refresh"
        icon={RefreshCw}
        label={t("refresh")}
        onClick={() => handleAction(onRefresh!)}
        disabled={!onRefresh || offline}
      />,
    ],
  ];

  return (
    <ContextMenu ref={menuRef} isOpen={isOpen} position={position} onClose={onClose}>
      <ContextMenuHeader>
        <span title={fullPath}>{renderShortenedPath(fullPath)}</span>
      </ContextMenuHeader>
      {offlineHeader}

      <MenuGroups
        groups={[
          [
            openInTabItem(folderRef),
            <ContextMenuItem
              key="read"
              icon={CheckCheck}
              label={t("mark_folder_read")}
              onClick={() => handleAction(() => onMarkFolderRead?.(mailbox.id))}
              disabled={!onMarkFolderRead || !canSetSeen || !canChangeMail || nothingUnread}
            />,
          ],
          [
            // Trash and Spam hold mail on its way out: no subfolders, no imports (mail-p3-12).
            !isTrashOrJunk && (
              <ContextMenuItem
                key="subfolder"
                icon={FolderPlus}
                label={t("new_subfolder")}
                onClick={() => handleAction(() => onCreateSubfolder?.(mailbox.id))}
                disabled={!onCreateSubfolder || !canCreateChild || offline}
                testId="mailbox-new-subfolder"
              />
            ),
            // The server's own folders can't be renamed or deleted: not shown greyed out.
            !isSystem && (
              <ContextMenuItem
                key="rename"
                icon={CursorText}
                label={t("rename")}
                onClick={() => handleAction(() => onRenameFolder?.(mailbox.id))}
                disabled={!onRenameFolder || !canRename || offline}
                testId="mailbox-rename"
              />
            ),
            !mailbox.role && onMoveFolder && (
              <ContextMenuSubMenu
                key="move-to"
                icon={FolderInput}
                label={tContextMenu("move_to_dialog")}
                disabled={!canMove || !canPickMoveTarget || offline}
                testId="mailbox-move-to"
              >
                {mailbox.parentId && (
                  <>
                    <ContextMenuItem
                      icon={Folder}
                      label={tFolders("move_to_top_level")}
                      onClick={() => handleAction(() => onMoveFolder(mailbox.id, null))}
                      testId="folder-move-top-level"
                    />
                    {folderMoveModel && folderMoveModel.nodes.length > 0 && <ContextMenuSeparator />}
                  </>
                )}
                {folderMoveModel && folderMoveModel.nodes.length > 0 && (
                  <MoveFolderList
                    model={folderMoveModel}
                    onPick={(targetId) => handleAction(() => onMoveFolder(mailbox.id, targetId))}
                    noRecent
                    testIdPrefix="folder-move-to:"
                  />
                )}
              </ContextMenuSubMenu>
            ),
            favoriteItem(mailbox.id),
            onShareFolder && (
              <ContextMenuItem
                key="share"
                icon={Share}
                label={t("share")}
                onClick={() => handleAction(() => onShareFolder(mailbox.id))}
                disabled={!canShare || offline}
                testId="mailbox-share"
              />
            ),
          ],
          [<MoreActionsSubMenu key="more"><MenuGroups groups={moreGroups} /></MoreActionsSubMenu>],
        ]}
      />

      {/* Destructive entries last (R6). */}
      {(isTrashOrJunk || !isSystem) && <ContextMenuSeparator />}

      {isTrashOrJunk && (
        <ContextMenuItem
          icon={TrashX}
          label={mailbox.role === "trash" ? tP2("empty_trash") : tP2("empty_spam")}
          onClick={() => handleAction(() => onEmptyFolder?.(mailbox.id))}
          disabled={!onEmptyFolder || (mailbox.totalEmails === 0 && !(mailbox.role === 'trash' && target.hasChildren)) || !canRemoveItems || offline}
          destructive
          testId="mailbox-empty"
        />
      )}
      {emptiesToTrash && (
        <ContextMenuItem
          icon={TrashX}
          label={tP2("empty_folder")}
          onClick={() => handleAction(() => onEmptyFolder?.(mailbox.id))}
          disabled={!onEmptyFolder || mailbox.totalEmails === 0 || !canRemoveItems || offline}
          destructive
          testId="mailbox-empty-folder"
        />
      )}
      {!isSystem && (
        <ContextMenuItem
          icon={Trash2}
          label={t("delete_folder")}
          onClick={() => handleAction(() => onDeleteFolder?.(mailbox.id))}
          disabled={!onDeleteFolder || !canDelete || offline}
          destructive
          testId="mailbox-delete"
        />
      )}
    </ContextMenu>
  );
}
