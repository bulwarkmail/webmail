"use client";

import { useTranslations } from "next-intl";
import { File, Folder, Share } from "@/components/icons";
import { cn } from "@/lib/utils";
import type { FileResource } from "@/stores/file-store";

/** The folders and pages shared with the user, shown at the top of the root. */
export function SharedWithMe({ folders, pages, onOpen, iconOptions }: {
  folders: FileResource[];
  /** Pages of files shared on their own, one per owner. */
  pages: { id: string; name: string; ownerName: string }[];
  onOpen: (r: { id: string; name: string }) => void;
  iconOptions: { showIcons: boolean; coloredIcons: boolean };
}) {
  const t = useTranslations("files");
  return (
    <section aria-label={t("shared_with_me")} className="px-4 pt-5 pb-4">
      <h2 className="text-xs font-medium text-muted-foreground mb-2 px-0.5 flex items-center gap-1.5">
        <Share className="w-3 h-3" />
        {t("shared_with_me")}
      </h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-2">
        {folders.map((folder) => (
          <button
            key={folder.id}
            type="button"
            onClick={() => onOpen(folder)}
            title={folder.ownerName ? t("shared_by", { name: folder.ownerName }) : folder.name}
            className="flex items-center gap-2.5 h-12 px-3 rounded-lg border border-border hover:bg-muted/60 transition-colors text-start min-w-0"
          >
            {iconOptions.showIcons && <Folder className={cn("w-5 h-5 shrink-0", iconOptions.coloredIcons ? "text-primary" : "text-muted-foreground")} />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{folder.name}</span>
              {folder.ownerName && <span className="block truncate text-xs text-muted-foreground">{folder.ownerName}</span>}
            </span>
          </button>
        ))}
        {pages.map((page) => (
          <button
            key={page.id}
            type="button"
            onClick={() => onOpen(page)}
            title={t("shared_by", { name: page.ownerName })}
            className="flex items-center gap-2.5 h-12 px-3 rounded-lg border border-border hover:bg-muted/60 transition-colors text-start min-w-0"
          >
            {iconOptions.showIcons && <File className={cn("w-5 h-5 shrink-0", iconOptions.coloredIcons ? "text-primary" : "text-muted-foreground")} />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{page.name}</span>
              <span className="block truncate text-xs text-muted-foreground">{page.ownerName}</span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
