"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import {
  Menu, MoreVertical, ChevronRight, ChevronDown, Search, ArrowUpDown, LayoutGrid, LayoutList,
  PanelRight, Eye, EyeOff, Clipboard, MoreHorizontal, FolderOpen, Folder, RefreshCw, TrashX, Info, Plus, Upload, SortAscending, SortDescending,
} from "@/components/icons";
import { Button, TOUCH_HIT_AREA } from "@/components/ui/button";
import { ToolbarButton, ToolbarSearch, TOOLBAR_ACTIVE } from "@/components/ui/toolbar";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator, ContextMenuCheckItem } from "@/components/ui/context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useFoldLevel } from "@/hooks/use-fold-level";
import { foldPath } from "@/lib/fold-path";
import { PhoneHeaderActions } from "@/components/layout/phone-header-actions";
import { cn } from "@/lib/cn";
import { isInternalDrag, readDraggedNames } from "@/components/files/file-item-parts";
import { useShowFolderOnScreen } from "@/components/files-sync/files-sync-item";
import { useFileStore } from "@/stores/file-store";

export type SortKey = "name" | "size" | "modified";
export type SortDir = "asc" | "desc";
export type ViewMode = "list" | "grid";

export interface Crumb {
  /** Folder id; null for the root. */
  id: string | null;
  name: string;
  path: string;
}

/** Something is ticked: the header says how much, the side pane or the bar acts on it. */
interface HeaderSelection {
  count: number;
}

/** Upload and New, where the folder on screen takes new items. */
interface HeaderCreate {
  onUpload: () => void;
  /** The New menu's entries: upload a folder, new folder, new document. */
  newMenu: (close: () => void) => ReactNode;
}

interface FilesHeaderProps {
  crumbs: Crumb[];
  /** Pro shell: a label between the root and the account's folders. */
  accountLabel?: string | null;
  onNavigateCrumb: (crumb: Crumb) => void;
  onNavigateAccountRoot?: () => void;
  onDropOnCrumb: (names: string[], targetId: string | null) => void;
  onMenuClick?: () => void;
  menuOpen?: boolean;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  sortKey: SortKey;
  sortDir: SortDir;
  onSortChange: (key: SortKey, dir: SortDir) => void;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  /** Dot-files (.env) are listed. The same switch as Settings > Files > Show hidden files. */
  showHidden: boolean;
  onToggleShowHidden: () => void;
  showDetails: boolean;
  onToggleDetails: () => void;
  clipboardCount: number;
  onPaste: () => void;
  onRefresh: () => void;
  isLoading: boolean;
  compact: boolean;
  /** Hide the tools that only apply to a folder listing (Pro account picker). */
  toolsHidden?: boolean;
  selection: HeaderSelection | null;
  create?: HeaderCreate | null;
  /** No side pane (tablet, phone): the selection's bar at the foot of the list says it. */
  selectionBar?: boolean;
  /** In the trash: the Empty trash button. */
  emptyTrash?: { onEmpty: () => void; disabled: boolean };
  /** The plugin side panel's button, after the details button (desktop and tablet). */
  panelToggle?: ReactNode;
}

const MAX_VISIBLE_CRUMBS = 3;

/** What a part of the path keeps before the parts in front of it fold away. */
const CRUMB_MIN = "7rem";
/** What the path keeps before the buttons beside it fold. */
const PATH_MIN = "12rem";

// What the header leaves out as its room gets smaller (useFoldLevel).
const FOLD_WORDS = 1;
const FOLD_SEARCH = 2;
const FOLD_TOOLS = 3;

/** One part of the path: a folder, or the account whose folders these are. */
interface PathPart {
  key: string;
  name: string;
  /** Missing for the account. */
  crumb?: Crumb;
  open: () => void;
}

export function FilesHeader({
  crumbs,
  accountLabel,
  onNavigateCrumb,
  onNavigateAccountRoot,
  onDropOnCrumb,
  onMenuClick,
  menuOpen,
  searchQuery,
  onSearchChange,
  searchInputRef,
  sortKey,
  sortDir,
  onSortChange,
  viewMode,
  onViewModeChange,
  showHidden,
  onToggleShowHidden,
  showDetails,
  onToggleDetails,
  clipboardCount,
  onPaste,
  onRefresh,
  isLoading,
  compact,
  toolsHidden,
  selection,
  create,
  selectionBar = false,
  emptyTrash,
  panelToggle,
}: FilesHeaderProps) {
  const t = useTranslations("files");
  const tTopBar = useTranslations("top_bar");
  const sortMenu = useContextMenu<null>();
  const newMenu = useContextMenu<null>();
  const moreMenu = useContextMenu<null>();
  const overflowMenu = useContextMenu<PathPart[]>();
  const [searchOpen, setSearchOpen] = useState(false);
  const [dropCrumb, setDropCrumb] = useState<string | null>(null);
  const toolsRef = useRef<HTMLDivElement>(null);

  const headerClass = "flex items-center gap-1 px-3 h-14 box-content border-b border-border min-w-0 flex-shrink-0";
  // The row is px-3; the margin puts the button where the reader has it (px-4, lg:px-6).
  const toggleSlot = panelToggle ? <div className="flex items-center shrink-0 me-1 lg:me-3" data-panel-toggle-slot="">{panelToggle}</div> : null;

  const rowRef = useRef<HTMLDivElement>(null);
  const showCreate = !!create && !compact;
  const fold = useFoldLevel(rowRef, toolsRef, FOLD_TOOLS, [
    compact, toolsHidden, !!selection, selectionBar, showCreate, !!emptyTrash, clipboardCount, viewMode, !!panelToggle, searchOpen, crumbs.map((c) => c.path).join("\n"), accountLabel,
  ].join("|"));
  const words = !compact && fold < FOLD_WORDS;
  const searchFolded = compact || fold >= FOLD_SEARCH;
  // A phone has neither words nor a field, so its first step is the ⋮.
  const toolsFolded = fold >= (compact ? FOLD_WORDS : FOLD_TOOLS);

  // Deep paths keep the root and the last folders, a phone the folder you are
  // in; the rest go in a menu. So does what the row has no room for.
  const parts: PathPart[] = crumbs.map((crumb) => ({ key: `${crumb.id ?? "root"}:${crumb.path}`, name: crumb.name, crumb, open: () => onNavigateCrumb(crumb) }));
  if (accountLabel) parts.splice(1, 0, { key: "account", name: accountLabel, open: () => onNavigateAccountRoot?.() });
  const firstFolder = accountLabel ? 2 : 1;
  const foldedAnyway = compact && crumbs.length > (toolsFolded ? 1 : 2)
    ? { from: 0, to: parts.length - 1 }
    : { from: firstFolder, to: firstFolder + (crumbs.length > MAX_VISIBLE_CRUMBS + 1 ? crumbs.length - MAX_VISIBLE_CRUMBS : 0) };
  const measureRef = useRef<HTMLDivElement>(null);
  const pathRef = useRef<HTMLElement>(null);
  const [measured, setMeasured] = useState<{ widths: number[]; separator: number; more: number; room: number } | null>(null);
  const names = parts.map((part) => part.name).join("\n");
  useLayoutEffect(() => {
    const path = pathRef.current;
    const measure = measureRef.current;
    if (!path || !measure) return;
    const check = () => {
      if (path.clientWidth === 0) return;
      const [separator, more, ...widths] = Array.from(measure.children, (el) => Math.ceil(el.getBoundingClientRect().width));
      const next = { widths, separator, more, room: path.clientWidth };
      setMeasured((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(path);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [names, toolsHidden, searchOpen]);
  const usable = measured && measured.widths.length === parts.length ? measured : null;
  // At the root there is nothing to fold: the account after it is a way in, not a parent.
  const folded = crumbs.length < 2
    ? { from: 0, to: 0 }
    : foldPath(foldedAnyway, usable ?? { widths: parts.map(() => 0), separator: 0, more: 0, room: null });
  const hidden = parts.slice(folded.from, folded.to);
  // "/" and Edit > Search focus the field; while it is folded away that opens it.
  useEffect(() => {
    if (!searchFolded || searchOpen || toolsHidden) return;
    const opener = { focus: () => setSearchOpen(true) } as HTMLInputElement;
    searchInputRef.current = opener;
    return () => { if (searchInputRef.current === opener) searchInputRef.current = null; };
  }, [searchFolded, searchOpen, toolsHidden, searchInputRef]);

  const crumbDropProps = (crumb: Crumb, isLast: boolean) => isLast ? {} : {
    onDragOver: (e: React.DragEvent) => {
      if (!isInternalDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDropCrumb(crumb.path);
    },
    onDragLeave: () => setDropCrumb((cur) => (cur === crumb.path ? null : cur)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDropCrumb(null);
      const names = readDraggedNames(e);
      if (names.length > 0) onDropOnCrumb(names, crumb.id);
    },
  };

  const arrow = <ChevronRight className="w-3.5 h-3.5 text-muted-foreground shrink-0" aria-hidden />;
  const renderPart = (part: PathPart, first: boolean) => {
    const { crumb } = part;
    const isLast = !!crumb && crumb === crumbs[crumbs.length - 1];
    return (
      // It gives way down to what foldPath counted for it; the folder on screen
      // further when it stands alone. At the root the account's name gives way.
      <li
        key={part.key}
        className={cn("flex items-center min-w-0", crumbs.length < 2 && first ? "shrink-0" : "shrink")}
        style={usable && crumbs.length > 1 && parts.length - hidden.length > 1 ? { minWidth: usable.widths[parts.indexOf(part)] + (first ? 0 : usable.separator) } : undefined}
      >
        {!first && arrow}
        <button
          type="button"
          onClick={part.open}
          aria-current={isLast ? "page" : undefined}
          title={part.name}
          className={cn(
            "px-1.5 py-1 rounded-md transition-colors truncate max-w-[16rem]",
            isLast ? "font-semibold text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-muted",
            crumb && dropCrumb === crumb.path && "bg-primary/10 text-foreground ring-1 ring-primary/40",
          )}
          {...(crumb ? crumbDropProps(crumb, isLast) : {})}
        >
          {part.name}
        </button>
      </li>
    );
  };

  const overflowMenuEl = (
    <ContextMenu ref={overflowMenu.menuRef} isOpen={overflowMenu.contextMenu.isOpen} position={overflowMenu.contextMenu.position} onClose={overflowMenu.closeContextMenu}>
      {(overflowMenu.contextMenu.data ?? []).map((part) => (
        <ContextMenuItem
          key={part.key}
          icon={Folder}
          label={part.name}
          onClick={() => { overflowMenu.closeContextMenu(); part.open(); }}
        />
      ))}
    </ContextMenu>
  );

  // What stands in the ⋮ once the row has no room for it.
  const foldedItems = (close: () => void) => (
    <>
      <ContextMenuItem icon={ArrowUpDown} label={t("sort_by")} onClick={() => { close(); if (toolsRef.current) sortMenu.openContextMenuFrom(toolsRef.current, null, "end"); }} />
      {viewMode === "list"
        ? <ContextMenuItem icon={LayoutGrid} label={t("grid_view")} onClick={() => { close(); onViewModeChange("grid"); }} />
        : <ContextMenuItem icon={LayoutList} label={t("list_view")} onClick={() => { close(); onViewModeChange("list"); }} />}
      <ContextMenuCheckItem icon={showHidden ? Eye : EyeOff} label={t("show_hidden_files")} checked={showHidden} onClick={() => { close(); onToggleShowHidden(); }} />
      <ContextMenuItem icon={PanelRight} label={t("details")} onClick={() => { close(); onToggleDetails(); }} />
    </>
  );

  const treeButton = onMenuClick && (
    <ToolbarButton
      label={t("open_folder_tree")}
      onClick={onMenuClick}
      aria-expanded={menuOpen}
    >
      <Menu />
    </ToolbarButton>
  );

  const searchField = (
    <ToolbarSearch
      ref={searchInputRef}
      className={searchOpen ? "flex-1" : "w-56 min-w-32 shrink"}
      role="searchbox"
      aria-label={t("search_placeholder")}
      placeholder={t("search_placeholder")}
      autoComplete="off"
      shortcut="/"
      value={searchQuery}
      onChange={(e) => onSearchChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          onSearchChange("");
          setSearchOpen(false);
          (e.target as HTMLInputElement).blur();
        }
      }}
      autoFocus={searchOpen}
      onClear={() => { onSearchChange(""); setSearchOpen(false); }}
      clearLabel={t("clear_search")}
      alwaysShowClear={searchOpen}
    />
  );


  if (searchOpen && !toolsHidden) {
    return (
      <div data-app-bar="" className={headerClass}>
        {searchField}
      </div>
    );
  }

  return (
    <div ref={rowRef} data-app-bar="" role="toolbar" aria-label={t("toolbar")} className={headerClass}>
      {treeButton}

      <nav ref={pathRef} aria-label={t("breadcrumbs")} className="relative flex-1" style={{ minWidth: `min(${PATH_MIN}, 100%)` }}>
        <ol className="flex items-center text-sm min-w-0">
          {parts.slice(0, folded.from).map((part, index) => renderPart(part, index === 0))}
          {hidden.length > 0 && (
            <li className="flex items-center shrink-0">
              {folded.from > 0 && arrow}
              <button
                type="button"
                className="px-1.5 py-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted"
                aria-label={t("show_path")}
                aria-haspopup="menu"
                onClick={(e) => overflowMenu.openContextMenuFrom(e.currentTarget, hidden)}
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>
            </li>
          )}
          {parts.slice(folded.to).map((part, index) => renderPart(part, folded.to === 0 && index === 0))}
        </ol>
        {/* What the arrow, the menu's button and each part need, for foldPath. */}
        <div className="absolute inset-0 h-0 overflow-hidden invisible" aria-hidden="true">
          <div ref={measureRef} className="flex w-max items-center text-sm">
            <span className="w-3.5" />
            <span className="px-1.5"><MoreHorizontal className="w-4 h-4" /></span>
            {parts.map((part, index) => (
              <span
                key={part.key}
                data-name={part.name}
                className={cn("block overflow-hidden whitespace-nowrap px-1.5 before:content-[attr(data-name)]", index === parts.length - 1 && "font-semibold")}
                style={{ maxWidth: CRUMB_MIN }}
              />
            ))}
          </div>
        </div>
      </nav>

      {/* The selection in words; its actions and Clear are in the side pane. Where
          there is none, the bar at the foot of the list says it, beside them. */}
      {!toolsHidden && selection && !selectionBar && (
        <div className="flex items-center gap-1 shrink-0" data-testid="files-header-selection">
          <span className="px-1 text-sm font-medium whitespace-nowrap tabular-nums" aria-live="polite">
            {t("selected_count", { count: selection.count })}
          </span>
          {toggleSlot}
        </div>
      )}
      {!toolsHidden && selection && selectionBar && (
        <div className="flex items-center gap-1 shrink-0">
          {!toolsFolded && <DetailsToggle showDetails={showDetails} onToggle={onToggleDetails} label={t("details")} />}
          {toggleSlot}
        </div>
      )}

      {!toolsHidden && !selection && (
        <div ref={toolsRef} className="flex items-center gap-1 min-w-0">
          {create && showCreate && (
            <>
              <Button size="xs" className="gap-1.5 shrink-0" onClick={create.onUpload} title={words ? undefined : t("upload")} data-testid="files-upload">
                <Upload className="w-4 h-4" />
                <span className={cn(!words && "sr-only")}>{t("upload")}</span>
              </Button>
              <Button
                variant="outline"
                size="xs"
                className="gap-1 shrink-0"
                title={words ? undefined : t("new")}
                aria-haspopup="menu"
                aria-expanded={newMenu.contextMenu.isOpen}
                onMouseDown={(e) => { if (newMenu.contextMenu.isOpen) e.stopPropagation(); }}
                onClick={(e) => {
                  if (newMenu.contextMenu.isOpen) newMenu.closeContextMenu();
                  else newMenu.openContextMenuFrom(e.currentTarget, null, "end");
                }}
                data-testid="files-new"
              >
                <Plus className="w-4 h-4" />
                <span className={cn(!words && "sr-only")}>{t("new")}</span>
                <ChevronDown className="w-4 h-4 text-muted-foreground" />
              </Button>
            </>
          )}
          {emptyTrash && (
            <Button
              variant="outline"
              size="xs"
              className="gap-1.5 shrink-0 text-destructive hover:text-destructive"
              onClick={emptyTrash.onEmpty}
              disabled={emptyTrash.disabled}
              title={t("empty_trash")}
            >
              <TrashX className="w-4 h-4" />
              <span className={cn("whitespace-nowrap", !words && "sr-only")}>{t("empty_trash")}</span>
            </Button>
          )}
          {clipboardCount > 0 && (
            <Button variant="outline" size="xs" className="gap-1.5 shrink-0" onClick={onPaste} title={t("paste_here")}>
              <Clipboard className="w-4 h-4" />
              <span className={cn("whitespace-nowrap", !words && "sr-only")}>{t("paste_count", { count: clipboardCount })}</span>
            </Button>
          )}
          {searchFolded ? (
            <ToolbarButton label={t("search_placeholder")} onClick={() => setSearchOpen(true)}>
              <Search />
            </ToolbarButton>
          ) : searchField}
          {/* The list sorts by its column headings; the grid has none. */}
          {!toolsFolded && viewMode === "grid" && <ToolbarButton
            label={t("sort_by")}
            active={sortMenu.contextMenu.isOpen}
            aria-haspopup="menu"
            aria-expanded={sortMenu.contextMenu.isOpen}
            onMouseDown={(e) => { if (sortMenu.contextMenu.isOpen) e.stopPropagation(); }}
            onClick={(e) => {
              if (sortMenu.contextMenu.isOpen) sortMenu.closeContextMenu();
              else sortMenu.openContextMenuFrom(e.currentTarget, null, "end");
            }}
          >
            <ArrowUpDown />
          </ToolbarButton>}
          {!toolsFolded && <div className="flex items-center h-8 rounded-md border border-input p-0.5 shrink-0" role="radiogroup" aria-label={t("view_mode")}>
            {([["list", LayoutList, t("list_view")], ["grid", LayoutGrid, t("grid_view")]] as const).map(([mode, Icon, label]) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={viewMode === mode}
                aria-label={label}
                title={label}
                onClick={() => onViewModeChange(mode)}
                className={cn(
                  "h-full w-7 flex items-center justify-center rounded transition-colors",
                  // A 44px hit area on touch, as every Button has (R1).
                  TOUCH_HIT_AREA,
                  viewMode === mode ? TOOLBAR_ACTIVE : "text-muted-foreground hover:text-foreground hover:bg-muted",
                )}
              >
                <Icon className="w-4 h-4" />
              </button>
            ))}
          </div>}
          {!toolsFolded && <ToolbarButton label={t("show_hidden_files")} active={showHidden} onClick={onToggleShowHidden} aria-pressed={showHidden}>
            {showHidden ? <Eye /> : <EyeOff />}
          </ToolbarButton>}
          {!compact && !toolsHidden && <ShowFolderOnScreen />}
          {!toolsFolded && <DetailsToggle showDetails={showDetails} onToggle={onToggleDetails} label={t("details")} />}
          {!compact && toolsFolded && (
            <ToolbarButton
              label={tTopBar("more")}
              active={moreMenu.contextMenu.isOpen}
              aria-haspopup="menu"
              aria-expanded={moreMenu.contextMenu.isOpen}
              onClick={(e) => moreMenu.openContextMenuFrom(e.currentTarget, null, "end")}
            >
              <MoreVertical />
            </ToolbarButton>
          )}
          {toggleSlot}
          <PhoneHeaderActions
            below="md"
            menuItems={(close) => (
              <>
                {toolsFolded && foldedItems(close)}
                {/* The phone header has no room for Refresh as a button. */}
                <ContextMenuItem icon={RefreshCw} label={t("refresh")} onClick={() => { close(); onRefresh(); }} disabled={isLoading} />
              </>
            )}
          />
        </div>
      )}

      {create && (
        <ContextMenu ref={newMenu.menuRef} isOpen={newMenu.contextMenu.isOpen} position={newMenu.contextMenu.position} onClose={newMenu.closeContextMenu} label={t("new")}>
          {create.newMenu(newMenu.closeContextMenu)}
        </ContextMenu>
      )}

      <ContextMenu ref={sortMenu.menuRef} isOpen={sortMenu.contextMenu.isOpen} position={sortMenu.contextMenu.position} onClose={sortMenu.closeContextMenu}>
        {([["name", t("name")], ["modified", t("modified")], ["size", t("size")]] as const).map(([key, label]) => (
          <SortItem
            key={key}
            label={label}
            checked={sortKey === key}
            onClick={() => { onSortChange(key, sortKey === key ? sortDir : key === "name" ? "asc" : "desc"); sortMenu.closeContextMenu(); }}
          />
        ))}
        <ContextMenuSeparator />
        <SortItem
          icon={SortAscending}
          label={t("settings_ascending")}
          checked={sortDir === "asc"}
          onClick={() => { onSortChange(sortKey, "asc"); sortMenu.closeContextMenu(); }}
        />
        <SortItem
          icon={SortDescending}
          label={t("settings_descending")}
          checked={sortDir === "desc"}
          onClick={() => { onSortChange(sortKey, "desc"); sortMenu.closeContextMenu(); }}
        />
      </ContextMenu>

      <ContextMenu ref={moreMenu.menuRef} isOpen={moreMenu.contextMenu.isOpen} position={moreMenu.contextMenu.position} onClose={moreMenu.closeContextMenu}>
        {foldedItems(moreMenu.closeContextMenu)}
      </ContextMenu>

      {overflowMenuEl}
    </div>
  );
}

function DetailsToggle({ showDetails, onToggle, label }: { showDetails: boolean; onToggle: () => void; label: string }) {
  return (
    <ToolbarButton label={label} active={showDetails} onClick={onToggle} aria-pressed={showDetails}>
      <Info />
    </ToolbarButton>
  );
}

function SortItem({ label, checked, onClick }: {
  label: string;
  checked: boolean;
  onClick: () => void;
  icon?: React.ComponentType<{ className?: string }>;
}) {
  return <ContextMenuCheckItem kind="radio" label={label} checked={checked} onClick={onClick} />;
}

/** "Show in Explorer" for the folder on screen, when the drive or a synced folder has it (files-p3-9). */
function ShowFolderOnScreen() {
  const folderId = useFileStore((s) => s.currentParentId);
  const show = useShowFolderOnScreen(folderId);
  if (!show) return null;
  return (
    <ToolbarButton label={show.label} onClick={show.run} data-testid="files-sync-show-folder">
      <FolderOpen />
    </ToolbarButton>
  );
}
