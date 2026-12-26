"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import {
  File, Folder, FolderOpen, Star, StarOff,
  Upload, FolderUp, FolderPlus, Trash2, TrashX, Download, Eye, X, FolderInput, Share, CursorText,
} from "@/components/icons";
import { isTrashLocation } from "@/lib/files-trash";
import { usePersistedState } from "@/hooks/use-persisted-state";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { MenuGroups, MoreActionsSubMenu } from "@/components/ui/more-actions-submenu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useMenuTarget } from "@/hooks/use-menu-target";
import { sharedFilePages, type FileResource } from "@/stores/file-store";
import { getFileIconByName } from "@/components/files/file-icons";
import { isInternalDrag, readDraggedNames } from "@/components/files/file-item-parts";
import { NewFileMenuItem } from "@/components/files/new-file-menu";
import type { TreeNameField } from "@/components/files/use-files-naming";
import { SidebarHead } from "@/components/layout/sidebar/sidebar-head";
import { sidebarIconStart } from "@/components/layout/sidebar/sidebar-look";
import { SidebarHeading, SidebarItem, SidebarRule, type SidebarItemMenu } from "@/components/layout/sidebar/sidebar-parts";

const COLLAPSED_KEY = "files-sidebar-collapsed";
const RECENT_LIMIT = 8;
const NO_FORMATS: string[] = [];

type MenuTarget =
  | { kind: "root" }
  | { kind: "folder"; folder: FileResource; path: string }
  | { kind: "favorite"; path: string }
  | { kind: "recent"; id: string }
  | { kind: "trash" };

/** Whether two targets are the same row. */
const targetKey = (target: MenuTarget) => `${target.kind}:${target.kind === "folder" ? target.folder.id : target.kind === "favorite" ? target.path : target.kind === "recent" ? target.id : ""}`;
const sameTarget = (a: MenuTarget | null, b: MenuTarget) => !!a && targetKey(a) === targetKey(b);

/** What a "new" or "upload" entry in a folder's menu creates there. */
export type CreateKind = "folder" | "text" | "files" | "dir";

export interface FilesSidebarProps {
  /** Closes the drawer the sidebar is in, below the full desktop. */
  onClose?: () => void;
  /** The login whose files these are, and choosing another, where that is done here (the tabs layout). */
  accountId?: string | null;
  onSelectAccount?: (accountId: string) => void;
  currentParentId: string | null;
  currentPath: string;
  /** Every known folder; the tree is built from their parent links. */
  allFolders: FileResource[];
  sharedRoots: FileResource[];
  favorites: string[];
  recentFiles: { name: string; id: string; timestamp: number }[];
  /** Leave out the folders' New and Upload entries, e.g. in a folder the user may not write to. */
  canCreate: boolean;
  onNavigate: (path: string, resourceId?: string | null) => void;
  onOpenRecent: (id: string) => void;
  /** Document formats a new file can have besides .txt (#1393). */
  newFileFormats?: string[];
  onToggleFavorite: (path: string) => void;
  /** Move dragged items from the open folder into a folder (null = the root). */
  onDropItems: (names: string[], targetId: string | null) => void;
  canShare: (resource: FileResource) => boolean;
  onShare: (resource: FileResource) => void;
  /** Open a folder, then start creating or uploading there. */
  onCreateIn: (path: string, id: string | null, kind: CreateKind, ext?: string) => void;
  onRenameFolder: (folder: FileResource) => void;
  /** Move to… for a folder of the own drive. */
  onMoveFolder?: (folder: FileResource) => void;
  /** Download a folder as a zip. */
  onDownloadFolder?: (folder: FileResource) => void;
  onDeleteFolder: (folder: FileResource) => void;
  /** A folder's new name, typed in its row. */
  nameField?: TreeNameField | null;
  /** What is asked in the place of a folder's row, or null. */
  question?: (folder: FileResource) => React.ReactNode;
  /** Open the folder holding a recent file, with the file selected. */
  onRevealRecent: (id: string) => void;
  /** Left out when a device policy turned downloads off. */
  onDownloadRecent?: (id: string) => void;
  onRemoveRecent: (id: string) => void;
  /** Items in the trash; the entry shows their number. */
  trashCount?: number;
  onOpenTrash?: () => void;
  /** Asks first, as the button above the trash does. */
  onEmptyTrash?: () => void;
  /** Delete items dragged onto the trash entry. */
  onDropToTrash?: (names: string[]) => void;
}

export function FilesSidebar({
  onClose,
  accountId,
  onSelectAccount,
  currentParentId,
  currentPath,
  allFolders,
  sharedRoots,
  favorites,
  recentFiles,
  canCreate,
  onNavigate,
  onOpenRecent,
  newFileFormats = NO_FORMATS,
  onToggleFavorite,
  onDropItems,
  canShare,
  onShare,
  onCreateIn,
  onRenameFolder,
  onMoveFolder,
  onDownloadFolder,
  onDeleteFolder,
  nameField,
  question,
  onRevealRecent,
  onDownloadRecent,
  onRemoveRecent,
  trashCount = 0,
  onOpenTrash,
  onEmptyTrash,
  onDropToTrash,
}: FilesSidebarProps) {
  const t = useTranslations("files");
  const tMenu = useTranslations("menuAudit");
  const itemMenu = useContextMenu<MenuTarget>();
  const target = useMenuTarget(itemMenu);
  const menuFor = (data: MenuTarget, name: string): SidebarItemMenu => ({
    label: t("more_actions", { name }),
    isOpen: itemMenu.contextMenu.isOpen && sameTarget(itemMenu.contextMenu.data, data),
    onOpen: (anchor) => itemMenu.openContextMenuFrom(anchor, data, "end"),
    onContextMenu: (e) => itemMenu.openContextMenu(e, data),
  });
  const [collapsed, setCollapsed] = usePersistedState<Record<string, boolean>>(COLLAPSED_KEY, {});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const toggleSection = useCallback((key: string) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  }, [setCollapsed]);

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, FileResource[]>();
    for (const folder of allFolders) {
      // Shared roots are listed in their own section, never under My files.
      if (folder.isShared && (folder.parentId ?? null) === null) continue;
      const key = folder.parentId ?? null;
      const list = map.get(key);
      if (list) list.push(folder);
      else map.set(key, [folder]);
    }
    for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return map;
  }, [allFolders]);

  // Open the tree down to the folder on screen.
  useEffect(() => {
    if (!currentParentId) return;
    const parentOf = new Map(allFolders.map((f) => [f.id, f.parentId ?? null]));
    const chain: string[] = [];
    for (let id = parentOf.get(currentParentId) ?? null; id != null; id = parentOf.get(id) ?? null) {
      chain.push(id);
    }
    if (chain.length === 0) return;
    setExpanded((prev) => {
      if (chain.every((id) => prev.has(id))) return prev;
      const next = new Set(prev);
      chain.forEach((id) => next.add(id));
      return next;
    });
  }, [currentParentId, allFolders]);

  const toggleExpanded = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const dropProps = (key: string, targetId: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!isInternalDrag(e) || targetId === currentParentId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDropTarget(key);
    },
    onDragLeave: () => setDropTarget((cur) => (cur === key ? null : cur)),
    onDrop: (e: React.DragEvent) => {
      if (!isInternalDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropTarget(null);
      const names = readDraggedNames(e);
      if (names.length > 0) onDropItems(names, targetId);
    },
  });

  const renderFolder = (folder: FileResource, parentPath: string, depth: number): React.ReactNode => {
    const path = parentPath === "/" ? `/${folder.name}` : `${parentPath}/${folder.name}`;
    const children = childrenByParent.get(folder.id) ?? [];
    const isOpen = expanded.has(folder.id);
    const active = folder.id === currentParentId;
    const Icon = isOpen && children.length > 0 ? FolderOpen : Folder;
    // The field and a question stand in for the row; the folders in it stay.
    const instead = nameField?.id === folder.id
      ? nameField.field(sidebarIconStart(depth))
      : question?.(folder);
    return (
      <div key={folder.id} role="listitem">
        {instead || (
          <SidebarItem
            icon={<Icon className={folder.isShared ? "text-primary" : undefined} />}
            label={folder.name}
            title={folder.ownerName ? t("shared_by", { name: folder.ownerName }) : folder.name}
            depth={depth}
            expanded={children.length > 0 ? isOpen : undefined}
            onExpandToggle={() => toggleExpanded(folder.id)}
            expandLabel={isOpen ? t("collapse_folder", { name: folder.name }) : t("expand_folder", { name: folder.name })}
            isSelected={active}
            onSelect={() => onNavigate(path, folder.id)}
            isDropTarget={dropTarget === folder.id}
            menu={menuFor({ kind: "folder", folder, path }, folder.name)}
            rowProps={{ "data-folder-id": folder.id, ...dropProps(folder.id, folder.id) }}
            buttonProps={{ "data-folder-open": "" }}
          />
        )}
        {isOpen && children.length > 0 && (
          <div role="list">{children.map((child) => renderFolder(child, path, depth + 1))}</div>
        )}
      </div>
    );
  };

  const sectionHeader = (key: string, label: string) => (
    <SidebarHeading label={label} expanded={!collapsed[key]} onToggle={() => toggleSection(key)} />
  );

  const atRoot = currentPath === "/" && currentParentId === null;
  const inTrash = isTrashLocation(currentParentId);
  const rootFolders = childrenByParent.get(null) ?? [];
  const sharedFolders = sharedRoots.filter((r) => r.isDirectory);
  // Files shared on their own sit in no shared folder; each owner's are
  // listed on one page.
  const sharedPages = sharedFilePages(sharedRoots);
  const recent = recentFiles.slice(0, RECENT_LIMIT);
  const menuTarget = itemMenu.contextMenu.isOpen ? itemMenu.contextMenu.data : null;
  const run = (action: () => void) => {
    itemMenu.closeContextMenu();
    action();
  };
  // Folders shared with the user only take new items when the owner allows it.
  const mayWrite = (folder: FileResource) => !folder.isShared || !!folder.myRights?.mayAddChildren;
  const newFolderItem = (path: string, id: string | null) => (
    <ContextMenuItem key="new-folder" icon={FolderPlus} label={tMenu("files_new_folder")} onClick={() => run(() => onCreateIn(path, id, "folder"))} />
  );
  const addItems = (path: string, id: string | null) => [
    <NewFileMenuItem key="new-file" formats={newFileFormats} onPick={(ext) => run(() => onCreateIn(path, id, "text", ext))} />,
    <ContextMenuItem key="upload" icon={Upload} label={tMenu("files_upload_files")} onClick={() => run(() => onCreateIn(path, id, "files"))} />,
    <ContextMenuItem key="upload-folder" icon={FolderUp} label={tMenu("files_upload_folder")} onClick={() => run(() => onCreateIn(path, id, "dir"))} />,
  ];

  return (
    <div data-side-pane="" className="flex flex-col h-full bg-secondary">
      <SidebarHead
        title={t("title")}
        onClose={onClose}
        accountScope={{ accountId, onSelect: accountId ? onSelectAccount : undefined }}
      />

      <nav className="flex-1 overflow-y-auto py-1" aria-label={t("folders")} {...target.area({ kind: "root" })}>
        <SidebarItem
          icon={<Folder />}
          label={t("my_files")}
          expanded={rootFolders.length > 0 ? !collapsed.tree : undefined}
          onExpandToggle={() => toggleSection("tree")}
          expandLabel={collapsed.tree ? t("expand_folder", { name: t("my_files") }) : t("collapse_folder", { name: t("my_files") })}
          isSelected={atRoot}
          onSelect={() => onNavigate("/", null)}
          isDropTarget={dropTarget === "__root__"}
          menu={menuFor({ kind: "root" }, t("my_files"))}
          rowProps={dropProps("__root__", null)}
        />
        {!collapsed.tree && rootFolders.length > 0 && (
          <div role="list" aria-label={t("my_files")}>{rootFolders.map((folder) => renderFolder(folder, "/", 1))}</div>
        )}

        {favorites.length > 0 && (
          <div>
            {sectionHeader("starred", t("favorites"))}
            {!collapsed.starred && favorites.map((path) => {
              const name = path === "/" ? t("my_files") : path.split("/").pop() ?? path;
              return (
                <SidebarItem
                  key={path}
                  icon={<Star className="text-amber-400 fill-amber-400" />}
                  label={name}
                  title={path}
                  isSelected={currentPath === path}
                  onSelect={() => onNavigate(path)}
                  menu={menuFor({ kind: "favorite", path }, name)}
                />
              );
            })}
          </div>
        )}

        {recent.length > 0 && (
          <div>
            {sectionHeader("recent", t("recent"))}
            {!collapsed.recent && recent.map((entry) => (
              <SidebarItem
                key={entry.id}
                icon={getFileIconByName(entry.name, "sm")}
                label={entry.name}
                onSelect={() => onOpenRecent(entry.id)}
                menu={menuFor({ kind: "recent", id: entry.id }, entry.name)}
              />
            ))}
          </div>
        )}

        {(sharedFolders.length > 0 || sharedPages.length > 0) && (
          <div>
            {sectionHeader("shared", t("shared_with_me"))}
            {!collapsed.shared && (
            <div role="list" aria-label={t("shared_with_me")}>
            {sharedFolders.map((folder) => renderFolder(folder, "/", 0))}
            {sharedPages.map((page) => {
              const name = t("shared_files_from", { name: page.ownerName });
              return (
                <div key={page.id} role="listitem">
                  <SidebarItem
                    icon={<File className="text-primary" />}
                    label={name}
                    title={t("shared_by", { name: page.ownerName })}
                    isSelected={page.id === currentParentId}
                    onSelect={() => onNavigate(`/${name}`, page.id)}
                  />
                </div>
              );
            })}
            </div>
            )}
          </div>
        )}

        {onOpenTrash && (
          <>
            <SidebarRule />
            <SidebarItem
              icon={<Trash2 />}
              label={t("trash")}
              count={trashCount || undefined}
              isSelected={inTrash}
              onSelect={onOpenTrash}
              isDropTarget={dropTarget === "__trash__"}
              menu={menuFor({ kind: "trash" }, t("trash"))}
              rowProps={{
                onDragOver: (e) => {
                  if (!isInternalDrag(e) || !onDropToTrash || inTrash) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  setDropTarget("__trash__");
                },
                onDragLeave: () => setDropTarget((cur) => (cur === "__trash__" ? null : cur)),
                onDrop: (e) => {
                  if (!isInternalDrag(e) || !onDropToTrash) return;
                  e.preventDefault();
                  setDropTarget(null);
                  const names = readDraggedNames(e);
                  if (names.length > 0) onDropToTrash(names);
                },
              }}
            />
          </>
        )}
      </nav>

      <ContextMenu ref={itemMenu.menuRef} isOpen={itemMenu.contextMenu.isOpen} position={itemMenu.contextMenu.position} onClose={itemMenu.closeContextMenu}>
        {menuTarget?.kind === "root" && (
          <>
            <ContextMenuItem icon={FolderOpen} label={t("open")} onClick={() => run(() => onNavigate("/", null))} />
            {canCreate && <ContextMenuSeparator />}
            {canCreate && newFolderItem("/", null)}
            {canCreate && addItems("/", null)}
          </>
        )}
        {menuTarget?.kind === "trash" && (
          <>
            <ContextMenuItem icon={FolderOpen} label={t("open")} onClick={() => run(() => onOpenTrash?.())} />
            {onEmptyTrash && (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem icon={TrashX} label={t("empty_trash")} destructive disabled={trashCount === 0} onClick={() => run(onEmptyTrash)} />
              </>
            )}
          </>
        )}
        {menuTarget?.kind === "folder" && (() => {
          const { folder, path } = menuTarget;
          const starred = favorites.includes(path);
          const writable = mayWrite(folder);
          const isSharedRoot = !!folder.isShared && sharedRoots.some((r) => r.id === folder.id);
          const mayRename = !isSharedRoot && (folder.myRights?.mayRename ?? true);
          const mayDelete = !isSharedRoot && (folder.myRights?.mayDelete ?? true);
          return (
            // The list's folder menu in the same order; Cut, Copy and Details act
            // on the list and are left out here (R6).
            <MenuGroups
              groups={[
                [<ContextMenuItem key="open" icon={FolderOpen} label={t("open")} onClick={() => run(() => onNavigate(path, folder.id))} />],
                [
                  writable && newFolderItem(path, folder.id),
                  mayRename && <ContextMenuItem key="rename" icon={CursorText} label={t("rename")} onClick={() => run(() => onRenameFolder(folder))} />,
                  onMoveFolder && !folder.isShared && mayRename && (
                    <ContextMenuItem key="move" icon={FolderInput} label={t("move_to")} onClick={() => run(() => onMoveFolder(folder))} />
                  ),
                  !folder.isShared && (
                    <ContextMenuItem key="star" icon={starred ? StarOff : Star} label={starred ? t("unstar") : t("star")} onClick={() => run(() => onToggleFavorite(path))} />
                  ),
                  canShare(folder) && <ContextMenuItem key="share" icon={Share} label={tMenu("files_share")} onClick={() => run(() => onShare(folder))} />,
                  onDownloadFolder && <ContextMenuItem key="download" icon={Download} label={t("download_zip")} onClick={() => run(() => onDownloadFolder(folder))} />,
                ],
                [writable && <MoreActionsSubMenu key="more">{addItems(path, folder.id)}</MoreActionsSubMenu>],
                [mayDelete && <ContextMenuItem key="delete" icon={Trash2} label={t("delete")} destructive onClick={() => run(() => onDeleteFolder(folder))} />],
              ]}
            />
          );
        })()}
        {menuTarget?.kind === "favorite" && (
          <>
            <ContextMenuItem icon={FolderOpen} label={t("open")} onClick={() => run(() => onNavigate(menuTarget.path))} />
            <ContextMenuSeparator />
            <ContextMenuItem icon={StarOff} label={t("unstar")} onClick={() => run(() => onToggleFavorite(menuTarget.path))} />
          </>
        )}
        {menuTarget?.kind === "recent" && (
          <>
            <ContextMenuItem icon={Eye} label={t("open")} onClick={() => run(() => onOpenRecent(menuTarget.id))} />
            <ContextMenuItem icon={FolderOpen} label={t("show_in_folder")} onClick={() => run(() => onRevealRecent(menuTarget.id))} />
            {onDownloadRecent && (
              <ContextMenuItem icon={Download} label={t("download")} onClick={() => run(() => onDownloadRecent(menuTarget.id))} />
            )}
            <ContextMenuSeparator />
            <ContextMenuItem icon={X} label={t("remove_from_recent")} onClick={() => run(() => onRemoveRecent(menuTarget.id))} />
          </>
        )}
      </ContextMenu>
    </div>
  );
}
