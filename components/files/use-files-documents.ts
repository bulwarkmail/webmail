"use client";

import { useCallback, useEffect } from "react";
import { useTranslations } from "next-intl";
import { onDocumentClosed } from "@/lib/documents/across-windows";
import type { DocumentPlaceEntry } from "@/hooks/use-document-places";
import { openDocument, openPreview, reserveDocumentPlace, type OpenDocumentOptions } from "@/lib/documents/open-document";
import type { OpenableDocument } from "@/lib/documents/types";
import { useAuthStore } from "@/stores/auth-store";
import { resourceServerRef, useFileStore, type FileResource } from "@/stores/file-store";

type Place = Omit<OpenDocumentOptions, "blockedText">;

/**
 * The document behind a file listed here, in the drive's own login: Pro may show another
 * login's files than the active one's. A node shared with the user opens in its owner's
 * account, by its own id (#1094).
 */
export function documentOfFile(file: Pick<FileResource, "id" | "name" | "ownerAccountId"> & Partial<Pick<FileResource, "contentType" | "contentLength">>): OpenableDocument | null {
  const { client, currentAccountId } = useFileStore.getState();
  const login = currentAccountId ?? useAuthStore.getState().activeAccountId;
  if (!client || !login) return null;
  const node = resourceServerRef(file);
  return { kind: "file", id: node.id, login, owner: node.accountId ?? client.getFilesAccountId(), name: file.name, type: file.contentType, size: file.contentLength };
}

/** Opening files in the document editor, where the user has documents open. */
export function useFilesDocuments(refresh: () => void) {
  const blockedText = useTranslations("documents")("blocked_here");

  const openFile = useCallback((file: Parameters<typeof documentOfFile>[0], place: Place = {}) => {
    const doc = documentOfFile(file);
    if (doc) openDocument(doc, { closeOnBack: true, blockedText, ...place });
  }, [blockedText]);

  /** By its name in the folder on screen. */
  const openNamed = useCallback((name: string, place?: Place) => {
    const file = useFileStore.getState().resources.find((resource) => resource.name === name);
    if (file) openFile(file, place);
  }, [openFile]);

  /** Where its menu says: the editor's documents there, a PDF or an image in the preview. */
  const openAt = useCallback((file: FileResource, inEditor: boolean, options: DocumentPlaceEntry["options"]) => {
    const doc = documentOfFile(file);
    if (!doc) return;
    if (inEditor) openDocument(doc, { closeOnBack: true, blockedText, ...options });
    else openPreview(doc, { blockedText, ...options });
  }, [blockedText]);

  /** A PDF or an image where documents open. False where that is over the page. */
  const openPreviewElsewhere = useCallback((file: FileResource) => {
    const doc = documentOfFile(file);
    return !!doc && openPreview(doc, { blockedText });
  }, [blockedText]);

  /** Kept in the click for a file that is still being made. */
  const reserve = useCallback(() => {
    const kept = reserveDocumentPlace({ closeOnBack: true, blockedText });
    return {
      openNamed: (name: string) => {
        const file = useFileStore.getState().resources.find((resource) => resource.name === name);
        const doc = file && documentOfFile(file);
        if (doc) kept.open(doc);
        else kept.cancel();
      },
      cancel: kept.cancel,
    };
  }, [blockedText]);

  // The editor may have saved: a new size and date.
  useEffect(() => onDocumentClosed((key) => {
    if (key.startsWith('["file"')) refresh();
  }), [refresh]);

  return { openFile, openNamed, openAt, openPreviewElsewhere, reserve };
}

export type FilesDocuments = ReturnType<typeof useFilesDocuments>;
