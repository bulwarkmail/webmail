"use client";

import { useCallback } from "react";
import { FileNoPreview } from "@/components/files/file-no-preview";
import { isImageFile } from "@/components/files/file-icons";
import { FilePreviewModal } from "@/components/files/file-preview-modal";
import { ImagePreviewModal } from "@/components/files/image-preview-modal";
import type { FoundFile } from "@/components/files/use-file-search";
import { imageBlobUrl, isFilePreviewable } from "@/lib/file-preview";
import { resourceToView, useFileStore } from "@/stores/file-store";

interface FoundFilePreviewProps {
  found: FoundFile;
  onClose: () => void;
  onDownload: () => Promise<void>;
  downloadsOff: boolean;
  onOpenInApp?: () => void;
  appAction?: { label: string; onRun: () => void };
}

/** A file opened from the search results, over them: the open folder's list doesn't hold it. */
export function FoundFilePreview({ found, onClose, onDownload, downloadsOff, onOpenInApp, appAction }: FoundFilePreviewProps) {
  const { resource, folders } = found;
  const readResource = useFileStore((s) => s.readResource);
  const read = useCallback(() => readResource(resource), [readResource, resource]);
  const readImage = useCallback(async () => {
    const { blob } = await read();
    return imageBlobUrl(blob, resource.contentType);
  }, [read, resource.contentType]);
  const file = resourceToView(resource, `/${folders.join("/")}`);
  if (isImageFile(resource.name)) {
    return <ImagePreviewModal name={resource.name} onClose={onClose} onDownload={downloadsOff ? undefined : onDownload} getImageUrl={readImage} file={file} />;
  }
  if (isFilePreviewable(resource.name)) {
    return <FilePreviewModal name={resource.name} onClose={onClose} onDownload={onDownload} getFileContent={read} file={file} extraAction={appAction && { label: appAction.label, onClick: appAction.onRun }} />;
  }
  return <FileNoPreview resource={resource} onClose={onClose} onDownload={downloadsOff ? undefined : () => void onDownload()} onOpenInApp={onOpenInApp} appAction={appAction} />;
}
