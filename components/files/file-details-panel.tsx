"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { X, FolderOpen } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { SelectionPane, type SelectionAction } from "@/components/ui/selection-pane";
import { cn } from "@/lib/cn";
import type { FileResource } from "@/stores/file-store";
import type { FileResourceView } from "@/lib/plugin-types";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { FilesSyncDetailsRow, ShowInFolderRow } from "@/components/files-sync/files-sync-item";
import {
  FileSize, ResourceIcon, Thumbnail, canShowThumbnail, formatFullDate, type IconOptions,
} from "@/components/files/file-item-parts";

/** The most file icons over a selection's title. */
const ICONS_SHOWN = 3;

interface FileDetailsPanelProps {
  /** The one selected item, or null. */
  resource: FileResource | null;
  /** Everything selected. */
  selection: FileResource[];
  /** The folder on screen, summarised when nothing is selected. */
  folderName: string;
  folderItems: FileResource[];
  path: string;
  iconOptions: IconOptions;
  getImageUrl: (name: string) => Promise<string>;
  /** Folds the pane (the details toggle); only offered while nothing is selected. */
  onClose: () => void;
  /** What can be done with the selection: the primary action and the rest as rows. */
  actions: { primary: SelectionAction | null; actions: SelectionAction[] } | null;
  /** The row that deletes the selection, or what is asked in its place. */
  deleteRow?: React.ReactNode;
  /** Plugins' actions for the selection, as rows. */
  pluginRows?: React.ReactNode;
  onClearSelection: () => void;
  className?: string;
  /** The one selected item as plugins see it (file-preview-section). */
  pluginFile?: FileResourceView | null;
}

function kindOf(resource: FileResource, t: (key: string, values?: Record<string, string>) => string): string {
  if (resource.isDirectory) return t("folder");
  if (resource.isSymlink) return t("symlink");
  const dot = resource.name.lastIndexOf(".");
  const ext = dot > 0 ? resource.name.slice(dot + 1).toUpperCase() : "";
  return ext ? t("file_kind", { ext }) : (resource.contentType || t("file"));
}

function totalSize(items: FileResource[]): number {
  return items.reduce((sum, r) => sum + (r.isDirectory || r.isSymlink ? 0 : r.contentLength), 0);
}

/**
 * The side pane of Files. With something selected it carries the selection:
 * what it is and every action for it, with words. Otherwise, opened with the
 * details toggle, it sums up the folder on screen.
 */
export function FileDetailsPanel({
  resource, selection, folderName, folderItems, path, iconOptions, getImageUrl, onClose, actions, deleteRow, pluginRows,
  onClearSelection, className, pluginFile,
}: FileDetailsPanelProps) {
  const t = useTranslations("files");
  const pluginProps = useMemo(() => (pluginFile ? { file: pluginFile } : null), [pluginFile]);

  const shell = (body: React.ReactNode, header = false) => (
    <aside aria-label={t("details")} className={cn("flex flex-col bg-background border-s border-border", className)} data-testid="files-details-pane">
      {header && (
        // h-14 like the other side panels' headers (the contact panel, the plugin panels).
        <div className="flex items-center justify-between px-4 h-14 box-content border-b border-border flex-shrink-0" data-details-header="" data-side-panel-head="">
          <h2 className="text-sm font-semibold">{t("details")}</h2>
          <Button variant="ghost" size="icon" className="h-7 w-7 -me-1.5" onClick={onClose} aria-label={t("close_details")}>
            <X className="w-4 h-4" />
          </Button>
        </div>
      )}
      <div className="flex-1 min-h-0">{body}</div>
    </aside>
  );

  // Several items: what they are and what can be done with all of them.
  if (selection.length > 1 && actions) {
    const folders = selection.filter((r) => r.isDirectory).length;
    return shell(
      <SelectionPane
        compact
        testId="files-selection-pane"
        title={t("selected_count", { count: selection.length })}
        media={(
          <div className="flex items-center gap-2">
            {selection.slice(0, ICONS_SHOWN).map((r) => (
              <ResourceIcon key={r.id} resource={r} size="lg" options={{ showIcons: true, coloredIcons: iconOptions.coloredIcons }} />
            ))}
          </div>
        )}
        subtitle={(
          <>
            {/* Only a mixed selection needs the split; "No folders, 2 files" says nothing the title doesn't. */}
            {folders > 0 && folders < selection.length && (
              <>
                <span data-testid="files-selection-kinds">{t("folder_summary", { folders, files: selection.length - folders })}</span>
                <br />
              </>
            )}
            <FileSize bytes={totalSize(selection)} />
          </>
        )}
        primary={actions.primary}
        actions={actions.actions}
        extra={<>{deleteRow}{pluginRows}</>}
        onClear={onClearSelection}
      />,
    );
  }

  // One item: its details and its actions in the same pane.
  if (resource && actions) {
    const sharedWith = resource.shareWith ? Object.keys(resource.shareWith).length : 0;
    const sharing = resource.isShared
      ? (resource.ownerName ? t("shared_by", { name: resource.ownerName }) : t("shared_with_me"))
      : sharedWith > 0 ? t("shared_with_count", { count: sharedWith }) : t("only_you");
    const bigIcon = <ResourceIcon resource={resource} size="xl" options={{ showIcons: true, coloredIcons: iconOptions.coloredIcons }} />;
    return shell(
      <SelectionPane
        compact
        testId="files-item-pane"
        title={resource.name}
        subtitle={kindOf(resource, t)}
        media={(
          <div className="aspect-[4/3] rounded-lg bg-muted/50 flex items-center justify-center overflow-hidden">
            {canShowThumbnail(resource, iconOptions) ? (
              <Thumbnail
                key={`${resource.id}|${resource.blobId}`}
                resource={resource}
                getImageUrl={getImageUrl}
                wrapperClassName="w-full h-full"
                className="w-full h-full object-contain"
                fallback={bigIcon}
              />
            ) : bigIcon}
          </div>
        )}
        primary={actions.primary}
        actions={actions.actions}
        extra={<>{deleteRow}{pluginRows}<ShowInFolderRow nodeId={resource.id} /></>}
        details={(
          <>
            <dl className="space-y-3 text-sm">
              <Row
                label={t("type")}
                value={resource.isDirectory || resource.isSymlink ? kindOf(resource, t) : (resource.contentType || kindOf(resource, t))}
              />
              {!resource.isDirectory && !resource.isSymlink && <Row label={t("size")} value={<FileSize bytes={resource.contentLength} />} />}
              {resource.lastModified && <Row label={t("modified")} value={formatFullDate(resource.lastModified)} />}
              <Row label={t("sharing")} value={sharing} />
              <Row label={t("path")} value={path} mono />
              <FilesSyncDetailsRow nodeId={resource.id} />
            </dl>
            {pluginProps && <PluginSlot name="file-preview-section" className="w-full mt-5" extraProps={pluginProps} />}
          </>
        )}
        onClear={onClearSelection}
      />,
    );
  }

  // Nothing selected: the folder on screen.
  const folders = folderItems.filter((r) => r.isDirectory).length;
  return shell(
    <div className="h-full overflow-y-auto p-4 space-y-5">
      <div className="aspect-[4/3] rounded-lg bg-muted/50 flex items-center justify-center">
        <FolderOpen className="w-14 h-14 text-primary" />
      </div>
      <div>
        <p className="font-medium break-words">{folderName}</p>
        <p className="text-sm text-muted-foreground">{t("folder_summary", { folders, files: folderItems.length - folders })}</p>
      </div>
      <dl className="space-y-3 text-sm">
        <Row label={t("size")} value={<FileSize bytes={totalSize(folderItems)} />} />
        <Row label={t("path")} value={path} mono />
      </dl>
      <p className="text-xs text-muted-foreground">{t("details_hint")}</p>
    </div>,
    true,
  );
}

function Row({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("break-all", mono && "font-mono text-xs mt-0.5")}>{value}</dd>
    </div>
  );
}
