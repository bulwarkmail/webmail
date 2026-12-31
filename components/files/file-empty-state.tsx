"use client";

import { useTranslations } from "next-intl";
import { Upload, FolderPlus, FolderOpen, SearchX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

interface EmptyFolderProps {
  isRoot: boolean;
  canCreate: boolean;
  onUpload: () => void;
  onCreateFolder: () => void;
}

/** What an empty folder shows: what to do next, and that dropping files works. */
export function EmptyFolder({ isRoot, canCreate, onUpload, onCreateFolder }: EmptyFolderProps) {
  const t = useTranslations("files");
  // Both open a picker or a dialog, so they end in "…" as the menus' entries do.
  const tMenu = useTranslations("menuAudit");
  return (
    <EmptyState
      className="h-full"
      icon={isRoot ? Upload : FolderOpen}
      title={isRoot ? t("empty_state_title") : t("empty_folder_title")}
      description={canCreate ? t("empty_folder_description") : t("empty_folder_read_only")}
      actions={canCreate ? (
        <>
          <Button size="sm" onClick={onUpload} className="gap-1.5">
            <Upload className="w-4 h-4" />
            {tMenu("files_upload_files")}
          </Button>
          <Button variant="outline" size="sm" onClick={onCreateFolder} className="gap-1.5">
            <FolderPlus className="w-4 h-4" />
            {tMenu("files_new_folder")}
          </Button>
        </>
      ) : undefined}
    />
  );
}

/** `namesOnly`: nothing was looked for inside the files, and it says no more than that. */
export function NoSearchResults({ query, namesOnly, onClear }: { query: string; namesOnly: boolean; onClear: () => void }) {
  const t = useTranslations("files");
  return (
    <EmptyState
      className="h-full"
      icon={SearchX}
      title={t(namesOnly ? "no_names_for" : "no_results_for", { query })}
      actions={<Button variant="outline" size="sm" onClick={onClear}>{t("clear_search")}</Button>}
    />
  );
}
