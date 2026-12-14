"use client";

import { useCallback, useState } from "react";
import { useFileStore, type UploadReport, type FileResource } from "@/stores/file-store";
import { useUploadRateLimitText } from "@/hooks/use-upload-rate-limit-text";
import { fileErrorKind, isPartialCopy } from "@/lib/file-errors";
import { toast } from "@/stores/toast-store";
import type { UploadConflictQuestion } from "@/components/files/upload-conflict-dialog";
import { type UploadConflictResolver, resolveConflictsInTurn, type ConflictAnswer } from "@/lib/files-upload-conflicts";
import { formatFileSize } from "@/lib/file-size";
import type { FilesShell } from "./use-files-shell";

/** Moving between folders, new folders, and uploads with their conflicts and reports. */
export function useFilesUploads(shell: FilesShell) {
  const { client, createDirectory, isEmbedded, navigate, navigateByPath, t, tPc, uploadFiles, uploadFolder } = shell;
  const handleNavigate = useCallback((path: string, resourceId?: string | null) => {
    // Pro shell only: the Account breadcrumb segment signals "go to this
    // account's filesystem root" via a sentinel, distinguishing it from a
    // Home click (which detaches the account and returns to the picker).
    if (resourceId === '__account_root__') {
      void navigate(null);
      return;
    }
    if (isEmbedded && path === '/' && resourceId === undefined) {
      useFileStore.getState().clearClient();
      return;
    }
    if (resourceId !== undefined) {
      // Direct ID-based navigation (directory click, breadcrumb dropdown folder)
      navigate(resourceId, path.split('/').pop() || '');
    } else {
      // Path-based navigation (breadcrumbs, favorites, recent files)
      navigateByPath(path);
    }
  }, [navigate, navigateByPath, isEmbedded]);

  // What the server said went wrong, as the second line under an action's
  // own error message; undefined when it said nothing specific.
  const rateLimitText = useUploadRateLimitText();
  const serverReason = useCallback((err: unknown): string | undefined => {
    switch (fileErrorKind(err)) {
      case "overQuota": return t("error_over_quota");
      case "tooDeep": return t("error_too_deep");
      case "invalidName": return t("error_invalid_name");
      case "forbidden": return t("error_forbidden");
      case "tooLarge": return t("error_too_large");
      case "rateLimited": return rateLimitText(err);
      default: return undefined;
    }
  }, [t, rateLimitText]);
  // A copy that stopped part-way and could not all be taken back says so too.
  const failureReason = useCallback((err: unknown): string | undefined => {
    const reason = serverReason(err);
    if (!isPartialCopy(err)) return reason;
    return reason ? `${reason} ${t("error_partial_copy")}` : t("error_partial_copy");
  }, [serverReason, t]);

  // An upload goes on past a file the server refuses; the refused ones are
  // reported once it is done.
  const showUploadReport = useCallback((report: UploadReport) => {
    if (report.canceled) {
      toast.info(tPc("upload_cancelled"), report.uploaded > 0 ? tPc("upload_cancelled_partial", { count: report.uploaded }) : undefined);
    } else if (report.uploaded > 0) {
      toast.success(t("upload_success", { count: report.uploaded }));
    }
    if (report.failed.length === 0) return;
    const names = report.failed.slice(0, 3).map((f) => f.name).join(", ")
      + (report.failed.length > 3 ? ", …" : "");
    // Too many uploads explains every file after it, so it is the one named.
    const shown = report.failed.find((f) => fileErrorKind(f.error) === "rateLimited") ?? report.failed[0];
    const reason = failureReason(shown.error);
    toast.error(t("upload_failed", { count: report.failed.length }), reason ? `${names}: ${reason}` : names);
  }, [t, tPc, failureReason]);

  const handleCreateFolder = useCallback(async (name: string) => {
    try {
      await createDirectory(name);
      toast.success(t("create_folder_success"));
    } catch (err) {
      console.error("Failed to create folder:", err);
      toast.error(t("create_folder_error"), failureReason(err));
    }
  }, [createDirectory, t, failureReason]);

  const maxSizeUpload = client?.getMaxSizeUpload() || 0;

  // A name that is taken in the target folder: asked one at a time (pim-10).
  const [conflictQuestion, setConflictQuestion] = useState<UploadConflictQuestion | null>(null);
  const resolveConflicts = useCallback<UploadConflictResolver>((conflicts) => resolveConflictsInTurn(
    conflicts,
    (conflict, index, total) => new Promise<ConflictAnswer>((resolve) => {
      setConflictQuestion({
        conflict,
        remaining: total - index,
        answer: (answer) => {
          setConflictQuestion(null);
          resolve(answer);
        },
      });
    }),
  ), []);

  const handleUploadFiles = useCallback(async (files: File[], into?: FileResource) => {
    if (maxSizeUpload > 0) {
      const oversized = files.filter(f => f.size > maxSizeUpload);
      files = files.filter(f => f.size <= maxSizeUpload);
      if (oversized.length > 0) {
        toast.error(t("file_too_large", { name: oversized[0].name, max: formatFileSize(maxSizeUpload) }));
      }
    }
    if (files.length === 0) return;
    try {
      showUploadReport(await uploadFiles(files, { resolveConflicts, ...(into ? { into: { id: into.id, name: into.name } } : {}) }));
    } catch (err) {
      console.error("Failed to upload files:", err);
      toast.error(t("upload_error"), failureReason(err));
    }
  }, [uploadFiles, t, maxSizeUpload, showUploadReport, failureReason, resolveConflicts]);

  const handleUploadFolder = useCallback(async (files: File[], into?: FileResource) => {
    if (maxSizeUpload > 0) {
      const oversized = files.filter(f => f.size > maxSizeUpload);
      files = files.filter(f => f.size <= maxSizeUpload);
      if (oversized.length > 0) {
        toast.error(t("file_too_large", { name: oversized[0].name, max: formatFileSize(maxSizeUpload) }));
      }
    }
    if (files.length === 0) return;
    try {
      showUploadReport(await uploadFolder(files, { resolveConflicts, ...(into ? { into: { id: into.id, name: into.name } } : {}) }));
    } catch (err) {
      console.error("Failed to upload folder:", err);
      toast.error(t("upload_error"), failureReason(err));
    }
  }, [uploadFolder, t, maxSizeUpload, showUploadReport, failureReason, resolveConflicts]);
  return { handleNavigate, rateLimitText, serverReason, failureReason, showUploadReport, handleCreateFolder, maxSizeUpload, conflictQuestion, setConflictQuestion, resolveConflicts, handleUploadFiles, handleUploadFolder };
}

export type FilesUploads = ReturnType<typeof useFilesUploads>;
