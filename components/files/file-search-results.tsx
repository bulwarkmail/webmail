"use client";

import { useTranslations } from "next-intl";
import { FolderOpen, Loader2 } from "@/components/icons";
import { useSlow } from "@/components/plugins/plugin-app-search-results";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { FileSize, ResourceIcon, formatFullDate, formatShortDate, type IconOptions } from "@/components/files/file-item-parts";
import { FILE_DATE_CELL, FILE_LIST_COLUMNS, FILE_SIZE_CELL } from "@/components/files/file-list-layout";
import type { FileSearch, FoundFile } from "@/components/files/use-file-search";
import { cn } from "@/lib/cn";

interface FileSearchResultsProps {
  search: FileSearch;
  /** Plugins say themselves that they are still searching. */
  quiet: boolean;
  touch: boolean;
  iconOptions: IconOptions;
  onOpen: (found: FoundFile) => void;
  onShowInFolder: (id: string) => void;
}

/** The keys that belong to a found file while the focus is on it, not to what is selected in the list. */
const ROW_KEYS = new Set(["Enter", " ", "Delete", "Backspace", "F2", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"]);

function handleKeys(e: React.KeyboardEvent<HTMLElement>) {
  if (!ROW_KEYS.has(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
  e.stopPropagation();
  const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
  if (!step) return;
  e.preventDefault();
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-found-file]")];
  const at = rows.findIndex((row) => row.closest("li")?.contains(document.activeElement));
  rows[at + step]?.focus();
}

/** What the search finds beyond the open folder's list, each with the folder it is in. */
export function FileSearchResults({ search, quiet, touch, iconOptions, onOpen, onShowInFolder }: FileSearchResultsProps) {
  const t = useTranslations("files");
  const tMore = useTranslations("global_search");
  const tList = useTranslations("email_list");
  const slow = useSlow(search.pending) && !quiet;
  const { named, inside, failed, hasMore } = search;
  if (named.length === 0 && inside.length === 0 && !failed && !slow) return null;

  const rows = (files: FoundFile[]) => (
    <ul>
      {files.map((found) => (
        <FoundFileRow key={found.resource.id} found={found} touch={touch} iconOptions={iconOptions} onOpen={onOpen} onShowInFolder={onShowInFolder} />
      ))}
    </ul>
  );

  return (
    <div className="text-sm" data-testid="file-search-results" onKeyDown={handleKeys} onContextMenu={(e) => e.stopPropagation()}>
      {named.length > 0 && rows(named)}
      {inside.length > 0 && (
        <section aria-label={t("found_inside")}>
          <h2 className="px-4 pt-4 pb-1.5 text-xs font-medium text-muted-foreground border-b border-border/60">{t("found_inside")}</h2>
          {rows(inside)}
        </section>
      )}
      {hasMore && (
        <div className="px-4 py-2">
          <Button variant="ghost" size="sm" onClick={search.more}>{tMore("load_more")}</Button>
        </div>
      )}
      {failed && (
        <div role="status" className="flex items-center gap-2 px-4 py-2 text-muted-foreground">
          {t("search_inside_failed")}
          <Button variant="ghost" size="sm" onClick={search.retry}>{t("retry")}</Button>
        </div>
      )}
      {slow && (
        <div className="flex items-center gap-1.5 px-4 py-2 text-xs text-muted-foreground" aria-busy="true">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {tList("more_results_searching")}
        </div>
      )}
    </div>
  );
}

function FoundFileRow({ found, touch, iconOptions, onOpen, onShowInFolder }: Pick<FileSearchResultsProps, "touch" | "iconOptions" | "onOpen" | "onShowInFolder"> & { found: FoundFile }) {
  const t = useTranslations("files");
  const { resource, folders } = found;
  const path = [...(resource.isShared && resource.ownerName ? [resource.ownerName] : []), ...folders].join(" / ") || t("my_files");
  return (
    <li
      className={cn(
        FILE_LIST_COLUMNS,
        "relative px-4 border-b border-border/60 transition-colors hover:bg-muted/60 focus-within:bg-muted/60",
        touch ? "min-h-[52px] py-1.5" : "h-10",
      )}
    >
      <div className={cn("w-4", touch && "hidden")} />
      <button
        type="button"
        data-found-file={resource.id}
        onClick={() => onOpen(found)}
        // The whole row opens it, apart from the button at its end.
        className={cn("flex items-center gap-3 min-w-0 text-start outline-none after:absolute after:inset-0 focus-visible:after:ring-1 focus-visible:after:ring-inset focus-visible:after:ring-ring/60", touch && "col-span-2")}
      >
        <span className="flex w-6 h-6 shrink-0 items-center justify-center"><ResourceIcon resource={resource} size="sm" options={iconOptions} /></span>
        <span className={cn("min-w-0 flex-1", !touch && "flex items-baseline gap-3")}>
          <span className={cn("truncate", touch ? "block" : "shrink-0 max-w-[70%]", resource.isDirectory && "font-medium")} title={resource.name}>{resource.name}</span>
          <span className={cn("truncate text-xs text-muted-foreground", touch ? "block" : "min-w-0")} title={path}>{path}</span>
        </span>
      </button>
      <div className={cn(FILE_DATE_CELL, "text-muted-foreground tabular-nums truncate")} title={formatFullDate(resource.lastModified)}>
        {formatShortDate(resource.lastModified)}
      </div>
      <div className={cn(FILE_SIZE_CELL, "text-muted-foreground tabular-nums text-end")}>
        {resource.isDirectory ? "—" : <FileSize bytes={resource.contentLength} />}
      </div>
      <div className={cn("flex justify-end", !touch && "w-[6.25rem]")}>
        <IconButton label={t("show_in_folder")} onClick={() => onShowInFolder(resource.id)} className="z-[1] text-muted-foreground hover:text-foreground">
          <FolderOpen />
        </IconButton>
      </div>
    </li>
  );
}
