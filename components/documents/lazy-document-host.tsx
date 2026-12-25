"use client";

import { lazyComponent } from "@/lib/lazy-component";
import { useOpenDocumentsStore } from "@/stores/open-documents-store";

const DocumentHost = lazyComponent(() => import("./document-host").then((m) => m.DocumentHost));

/** The documents' frames, whose code loads with the first document. */
export function LazyDocumentHost() {
  const any = useOpenDocumentsStore((s) => s.documents.length > 0);
  return any ? <DocumentHost /> : null;
}
