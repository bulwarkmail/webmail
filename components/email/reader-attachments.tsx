"use client";

import type { DocumentPlaceEntry } from "@/hooks/use-document-places";
import { useEffect, useId, useState, type DragEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronRight, ChevronUp, CloudUpload, Copy, Download, FolderInput, Loader2, Paperclip, Eye, Pencil, Save, CursorText } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuItem } from "@/components/ui/context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useMenuTarget } from "@/hooks/use-menu-target";
import { isDesktopApp } from "@/lib/desktop/bridge";
import { IconButton } from "@/components/ui/icon-button";
import { getAttachmentDisplayName, splitFileName } from "@/lib/attachment-name";
import { cn } from "@/lib/cn";
import { formatFileSize } from "@/lib/file-size";
import { noMediaSavingProps } from "@/lib/device-frame";
import { ROW_ITEM_ATTR, ROW_MORE_ATTR, useFirstRowLimit } from "@/hooks/use-first-row-limit";
import { toast } from "@/stores/toast-store";
import type { AttachmentAction } from "@/stores/settings-state";
import { attachmentIcon } from "./attachment-chips";

export interface ReaderAttachmentItem {
  id: string;
  name: string | null;
  type: string;
  size: number;
  blobId?: string;
}

export interface AttachmentDragProps {
  draggable: boolean;
  onPointerEnter: () => void;
  onDragStart: (e: DragEvent<HTMLDivElement>) => void;
  onDragEnd: (e: DragEvent<HTMLDivElement>) => void;
  /** The desktop app only. */
  onCopyAsFile?: () => Promise<boolean>;
}

const HOVER_ACTIONS = cn(
  "flex max-w-0 items-center overflow-hidden opacity-0 transition-opacity",
  "group-hover:max-w-none group-hover:overflow-visible group-hover:opacity-100",
  "group-focus-within:max-w-none group-focus-within:overflow-visible group-focus-within:opacity-100",
  "pointer-coarse:max-w-none pointer-coarse:overflow-visible pointer-coarse:opacity-100",
);

interface ReaderAttachmentsProps<T extends ReaderAttachmentItem> {
  attachments: T[];
  /** Object URLs of image attachments, keyed by attachment id. */
  thumbUrls: Record<string, string>;
  /**
   * Copies the file to the clipboard, from the right-click menu the desktop app has on an
   * attachment. A browser's own menu stays, except where `placesOf` has something to offer.
   */
  onCopyFile?: (attachment: T) => void;
  /**
   * The desktop app's Edit: opens the file in its program. `canEdit` says no where the file
   * type or the organisation's rules keep it out.
   */
  onEdit?: (attachment: T) => void;
  canEdit?: (attachment: T) => boolean;
  /** Where else a document, a PDF or an image opens: a tab, the other side, a window. */
  placesOf?: (attachment: T) => DocumentPlaceEntry[];
  onOpenAt?: (attachment: T, options: DocumentPlaceEntry["options"]) => void;
  /** Whether a click on the attachment previews it instead of downloading it. */
  opensPreview: (attachment: T) => boolean;
  onOpen: (attachment: T) => void;
  onDownload: (attachment: T) => void;
  onDownloadAll: () => void;
  /** "Save all to a folder": left out where the browser can't ask for one. */
  onSaveAllToFolder?: () => void;
  downloadingAll: boolean;
  /**
   * The account's device policy turned downloads off (Organisation >
   * Devices): previews stay, every way to save a copy goes.
   */
  downloadsOff?: boolean;
  /** Set when the Files app can take attachments. */
  onSaveToFiles?: (attachment: T) => void;
  /** Renames the attachment for saving a copy; left out while downloads are off. */
  onRename?: (attachment: T) => void;
  /** Plugin actions for one attachment; renders nothing when no plugin offers any. */
  pluginMenu?: (attachment: T) => ReactNode;
  /** Optional preview action beside the built-in download button. */
  renderPreviewAction?: (attachment: T) => ReactNode;
  /**
   * Wraps one tile, so the viewer can add drag-out and the plugin frames
   * without this component knowing about blobs or plugins.
   */
  renderItem?: (attachment: T, tile: (drag: AttachmentDragProps) => ReactNode) => ReactNode;
  /**
   * The buttons a tile shows (Settings > Reading > Attachments); all of them when left out.
   * The right-click menu keeps every action.
   */
  actions?: readonly AttachmentAction[];
  /** At the foot of the message pane: one line, folded at first, that unfolds to every file. */
  bar?: boolean;
  className?: string;
}

const NO_DRAG: AttachmentDragProps = {
  draggable: false,
  onPointerEnter: () => {},
  onDragStart: () => {},
  onDragEnd: () => {},
};

/**
 * The attachments of an open message, drawn right under its header: a
 * summary line with the bulk actions grouped at its end, then one row of
 * equal tiles (preview with the file type, name, size and a download button
 * that is always there; the other actions show on hover or focus, and always
 * on touch screens). Files that don't fit on that row wait behind a
 * "Show N more" tile, so the first lines of the body stay in view.
 */
export function ReaderAttachments<T extends ReaderAttachmentItem>({
  attachments,
  thumbUrls,
  opensPreview,
  onOpen,
  onDownload,
  onDownloadAll,
  onSaveAllToFolder,
  onCopyFile,
  onEdit,
  canEdit,
  placesOf,
  onOpenAt,
  downloadingAll,
  downloadsOff = false,
  onSaveToFiles,
  onRename,
  pluginMenu,
  renderPreviewAction,
  renderItem,
  actions,
  bar = false,
  className,
}: ReaderAttachmentsProps<T>) {
  const t = useTranslations("email_viewer");
  const tFiles = useTranslations("files");
  const tDevice = useTranslations("device_policy");
  const tWindows = useTranslations("pwaWindows");
  const tDesktop = useTranslations("desktopUi.attachment");
  const tEdit = useTranslations("desktopEdit");
  const tRename = useTranslations("attachment_rename");
  const menu = useContextMenu<T>();
  const target = useMenuTarget(menu);
  const [desktopMenu, setDesktopMenu] = useState(false);
  useEffect(() => setDesktopMenu(isDesktopApp()), []);
  const menuTarget = menu.contextMenu.data;
  const shows = (action: AttachmentAction) => !actions || actions.includes(action);
  // Opens nothing: no preview, and downloads are off.
  const locked = (attachment: T) => downloadsOff && !opensPreview(attachment);
  const openLabel = (attachment: T, name: string) =>
    opensPreview(attachment) ? t("preview_named", { name }) : locked(attachment) ? tDevice("download_off_named", { name }) : t("download_named", { name });
  // One row of tiles; the rest behind "Show N more" until it is clicked,
  // for this message's files only.
  const listKey = attachments.map((a) => a.id).join("|");
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  const expanded = expandedFor === listKey;
  const row = useFirstRowLimit(attachments.length, !expanded && !bar);
  const listId = useId();

  if (attachments.length === 0) return null;

  const totalSize = attachments.reduce((sum, a) => sum + (a.size || 0), 0);
  const limit = expanded || bar ? null : row.limit;
  const shown = limit === null ? attachments : attachments.slice(0, limit);
  const hidden = limit === null ? [] : attachments.slice(limit);

  const tile = (attachment: T, drag: AttachmentDragProps) => {
    const name = getAttachmentDisplayName(attachment.name, attachment.type);
    const [stem, ext] = splitFileName(name);
    const kind = ext ? ext.slice(1).toUpperCase() : "";
    const preview = opensPreview(attachment);
    return (
      <div
        data-testid="attachment"
        data-attachment-name={attachment.name ?? undefined}
        title={locked(attachment) ? tDevice("downloads_off") : `${preview ? tFiles("preview") : t("download")} ${name}`}
        draggable={drag.draggable}
        onPointerEnter={drag.onPointerEnter}
        onDragStart={drag.onDragStart}
        onDragEnd={drag.onDragEnd}
        className="group relative flex h-14 min-w-0 items-center gap-2.5 rounded-lg border border-border bg-card ps-2 pe-1 transition-colors hover:bg-muted/50"
      >
        <AttachmentThumb attachment={attachment} url={thumbUrls[attachment.id]} label={kind} />
        {/* The button covers the whole tile, so a click on the preview opens the file too. */}
        <button
          type="button"
          onClick={() => { if (!locked(attachment)) onOpen(attachment); }}
          aria-disabled={locked(attachment) || undefined}
          aria-label={openLabel(attachment, name)}
          className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 self-stretch text-start outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring"
        >
          <span className="flex min-w-0 text-sm text-foreground" dir="auto">
            <span className="truncate">{stem}</span>
            {ext && <span className="shrink-0">{ext}</span>}
          </span>
          {/* The type is on the preview already. */}
          <span className="truncate text-xs text-muted-foreground">
            <bdi>{formatFileSize(attachment.size)}</bdi>
          </span>
        </button>
        <div className="relative z-10 flex shrink-0 items-center">
          {/* The less common actions wait for hover or focus, so a tile reads as one file with one download button.
              Until then they take no width, so the name gets the whole tile; they stay in the tab order and for screen readers. */}
          <div data-testid="attachment-more-actions" className={HOVER_ACTIONS}>
            {onSaveToFiles && shows("saveToFiles") && attachment.blobId && (
              <IconButton label={t("save_to_files.title")} className="text-muted-foreground hover:text-foreground" onClick={() => onSaveToFiles(attachment)}>
                <CloudUpload className="h-4 w-4" />
              </IconButton>
            )}
            {!downloadsOff && onRename && shows("rename") && (
              <IconButton label={tRename("rename_named", { name })} title={tRename("rename")} className="text-muted-foreground hover:text-foreground" onClick={() => onRename(attachment)}>
                <CursorText className="h-4 w-4" />
              </IconButton>
            )}
            {pluginMenu?.(attachment)}
            {!downloadsOff && drag.onCopyAsFile && shows("copyAsFile") && <CopyAsFileButton copy={drag.onCopyAsFile} />}
          </div>
          {renderPreviewAction?.(attachment)}
          {!downloadsOff && shows("download") && (
            <IconButton
              label={t("download_named", { name })}
              title={t("download")}
              className="text-muted-foreground hover:text-foreground"
              onClick={() => onDownload(attachment)}
            >
              <Download className="h-4 w-4" />
            </IconButton>
          )}
        </div>
      </div>
    );
  };

  const summary = (
    <span className="truncate">
      <span className="font-medium text-foreground">{t("attachments_count", { count: attachments.length })}</span>
      {" · "}
      {bar && attachments.length === 1 && <><bdi data-attachment-bar-name="">{getAttachmentDisplayName(attachments[0].name, attachments[0].type)}</bdi>{" · "}</>}
      <bdi data-attachment-bar-size={bar ? "" : undefined}>{formatFileSize(totalSize)}</bdi>
    </span>
  );
  const downloadLabel = attachments.length > 1 ? t("download_all") : t("download");

  return (
    <section
      aria-label={t("attachments")}
      className={cn("@container flex flex-col", bar ? "max-h-[45%] shrink-0 border-t border-border bg-background px-4 py-1.5 lg:px-6" : "gap-3", className)}
      data-testid="reader-attachments"
      data-attachment-bar={bar ? (expanded ? "open" : "folded") : undefined}
      {...noMediaSavingProps(downloadsOff)}
    >
      {/* One file: its tile already shows its name and size, so a summary
          line saying "1 attachment" with the same size adds nothing. */}
      {(bar || attachments.length > 1 || downloadsOff) && (
      <div className="flex min-h-8 shrink-0 items-center gap-3" data-attachment-bar-line={bar ? "" : undefined}>
        {bar ? (
          <button
            type="button"
            onClick={() => setExpandedFor(expanded ? null : listKey)}
            aria-expanded={expanded}
            aria-controls={expanded ? listId : undefined}
            className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md text-start text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-attachment-bar-toggle=""
          >
            {expanded ? <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />}
            <Paperclip className="h-4 w-4 shrink-0" aria-hidden="true" />
            {summary}
          </button>
        ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2 text-sm text-muted-foreground">
          <Paperclip className="h-4 w-4 shrink-0" aria-hidden="true" />
          {summary}
        </div>
        )}
        {downloadsOff && (
          <span className="text-xs text-muted-foreground" data-testid="attachments-downloads-off">{tDevice("downloads_off")}</span>
        )}
        {(bar || attachments.length > 1) && !downloadsOff && (
          <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={attachments.length > 1 ? onDownloadAll : () => onDownload(attachments[0])}
            disabled={downloadingAll}
            title={downloadLabel}
            aria-label={downloadLabel}
            data-attachment-bar-save={bar ? "" : undefined}
            className="shrink-0 gap-1.5 whitespace-nowrap disabled:cursor-wait"
          >
            {downloadingAll ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {/* Just the icon in a narrow pane, so the row stays one row. */}
            <span className={onSaveAllToFolder ? "hidden @md:inline" : undefined}>{downloadLabel}</span>
          </Button>
          {onSaveAllToFolder && attachments.length > 1 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onSaveAllToFolder}
            disabled={downloadingAll}
            title={tWindows("save_all_to_folder")}
            aria-label={tWindows("save_all_to_folder")}
            className="shrink-0 gap-1.5 whitespace-nowrap disabled:cursor-wait"
            data-testid="attachments-save-to-folder"
          >
            <FolderInput className="h-4 w-4" />
            <span className="hidden @md:inline">{tWindows("save_all_to_folder")}</span>
          </Button>
          )}
          </div>
        )}
      </div>
      )}

      {(!bar || expanded) && (
      <div ref={row.ref} id={bar ? listId : undefined} className={cn("grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-2", bar && "min-h-0 overflow-y-auto pb-1.5 pt-1.5")} data-testid="reader-attachments-row" data-attachment-bar-files={bar ? "" : undefined}>
        {shown.map((attachment) => (
          <div key={attachment.id} {...{ [ROW_ITEM_ATTR]: "" }} className="flex min-w-0 flex-col gap-1" {...(locked(attachment) ? {} : target(attachment))}>
            {renderItem
              ? renderItem(attachment, (drag) => tile(attachment, drag))
              : tile(attachment, NO_DRAG)}
          </div>
        ))}
        {hidden.length > 0 && (
          <button
            type="button"
            {...{ [ROW_MORE_ATTR]: "" }}
            onClick={() => setExpandedFor(listKey)}
            className="flex h-14 min-w-0 items-center justify-between gap-3 rounded-lg border border-border px-4 text-start transition-colors hover:bg-muted/50"
          >
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t("attachments_show_more", { count: hidden.length })}</span>
              <span className="truncate text-xs text-muted-foreground" dir="auto">
                {hidden.map((a) => getAttachmentDisplayName(a.name, a.type)).join(", ")}
              </span>
            </span>
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          </button>
        )}
        {expanded && !bar && (
          <button
            type="button"
            onClick={() => setExpandedFor(null)}
            className="flex h-14 min-w-0 items-center justify-between gap-3 rounded-lg border border-border px-4 text-start text-sm text-foreground transition-colors hover:bg-muted/50"
          >
            {t("attachments_show_fewer")}
            <ChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          </button>
        )}
      </div>
      )}
      {menuTarget && (
        <ContextMenu ref={menu.menuRef} isOpen={menu.contextMenu.isOpen} position={menu.contextMenu.position} onClose={menu.closeContextMenu}>
          {!locked(menuTarget) && (
            <ContextMenuItem icon={Eye} label={tDesktop("open")} onClick={() => { menu.closeContextMenu(); onOpen(menuTarget); }} />
          )}
          {placesOf?.(menuTarget).map((entry) => (
            <ContextMenuItem key={entry.key} icon={entry.icon} label={entry.label} onClick={() => { menu.closeContextMenu(); onOpenAt?.(menuTarget, entry.options); }} testId={`attachment-open-${entry.key}`} />
          ))}
          {!downloadsOff && (
            <ContextMenuItem icon={desktopMenu ? Save : Download} label={desktopMenu ? tDesktop("save_as") : t("download")} onClick={() => { menu.closeContextMenu(); onDownload(menuTarget); }} />
          )}
          {!downloadsOff && onRename && (
            <ContextMenuItem icon={CursorText} label={tRename("rename_menu")} onClick={() => { menu.closeContextMenu(); onRename(menuTarget); }} />
          )}
          {!downloadsOff && onEdit && canEdit?.(menuTarget) && (
            <ContextMenuItem icon={Pencil} label={tEdit("edit")} onClick={() => { menu.closeContextMenu(); onEdit(menuTarget); }} />
          )}
          {!downloadsOff && onCopyFile && (
            <ContextMenuItem icon={Copy} label={tDesktop("copy")} onClick={() => { menu.closeContextMenu(); onCopyFile(menuTarget); }} />
          )}
        </ContextMenu>
      )}
    </section>
  );
}

/** The desktop app's "Copy as file", for pasting the attachment into Explorer or Finder. */
function CopyAsFileButton({ copy }: { copy: () => Promise<boolean> }) {
  const t = useTranslations("desktopOs");
  return (
    <IconButton
      label={t("copy_as_file")}
      className="text-muted-foreground hover:text-foreground"
      onClick={() => {
        void copy().then((ok) => {
          if (ok) toast.success(t("copied"));
          else toast.error(t("copy_failed"));
        }, () => toast.error(t("copy_failed")));
      }}
    >
      <Copy className="h-4 w-4" />
    </IconButton>
  );
}

/**
 * The image itself when there is a thumbnail, else the file type's icon over
 * its extension, in the type's colour.
 */
function AttachmentThumb({ attachment, url, label }: { attachment: ReaderAttachmentItem; url?: string; label: string }) {
  if (url) {
    // The chip is the drag source: its thumbnail never goes out as an image file.
    return <img src={url} alt="" loading="lazy" draggable={false} className="h-10 w-10 shrink-0 rounded-md bg-muted object-cover" />;
  }
  const { icon: Icon, className } = attachmentIcon(attachment.type, attachment.name);
  return (
    <div aria-hidden="true" className="flex h-10 w-10 shrink-0 flex-col items-center justify-center gap-0.5 rounded-md bg-muted">
      <Icon className={cn("h-4 w-4", className)} />
      {label && label.length <= 5 && (
        <span className={cn("text-[0.5625rem] font-semibold leading-none", className)}>{label}</span>
      )}
    </div>
  );
}
