"use client";

import { useCallback, useEffect, useMemo, useRef, type DragEvent } from "react";
import type { Email } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { EmailBlobContext, StoreGet } from "@/stores/email/types";
import { useSettingsStore } from "@/stores/settings-store";
import { useAuthStore } from "@/stores/auth-store";
import { resolveEmailBlobContext } from "@/stores/email/routing";
import { emailKeyFor } from "@/lib/thread-utils";
import { canDragNativeFiles, forgetDragBlob, keepDragBlob, keptDragBlob, startNativeFileDrag } from "@/lib/desktop/file-drag";
import { canExport, deviceSubjectOf } from "@/lib/device-policy";
import { DEFAULT_EMAIL_TEMPLATE, emailExportFilename, type EmailFilenameOptions } from "@/lib/download-filename";
import { useUIStore } from "@/stores/ui-store";
import { HOVER_PREFETCH_MAX_BYTES, isDragOutSupported } from "./use-attachment-drag";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import { useDragRest } from "./use-drag-rest";

export type FileEntry = {
  key: string;
  name: string;
  url: string | null;
  promise: Promise<string | null> | null;
  /** Ends a download nobody dragged yet; gone once a drag asked for the file. */
  abort?: AbortController;
};

// Object identity also distinguishes a reconnected/replaced client for the same login.
const clientKeys = new WeakMap<IJMAPClient, number>();
let nextClientKey = 0;

export function routeEmail(get: StoreGet, email: Email, options: EmailFilenameOptions, source?: EmailBlobContext) {
  const { client, accountId: owner, clientAccountId } = source ?? resolveEmailBlobContext(get, email, useAuthStore.getState().client);
  const accountId = owner ?? client?.getAccountId();
  if (client && !clientKeys.has(client)) clientKeys.set(client, ++nextClientKey);
  const name = emailExportFilename(email, options);
  const key = JSON.stringify([
    client ? clientKeys.get(client) : null, clientAccountId,
    accountId, emailKeyFor(email), email.blobId, name,
  ]);
  return { email, client, accountId, name, key };
}

export function revokeLater(url: string): void {
  // Chromium may read the URL asynchronously after the drop completes.
  setTimeout(() => {
    URL.revokeObjectURL(url);
    forgetDragBlob(url);
  }, 60_000);
}

export function useEmailFilenameOptions() {
  const template = useSettingsStore((s) => s.emailDownloadTemplate) || DEFAULT_EMAIL_TEMPLATE;
  const spaceReplacement = useSettingsStore((s) => s.filenameSpaceReplacement);
  const lowercase = useSettingsStore((s) => s.filenameLowercase);
  const stripDiacritics = useSettingsStore((s) => s.filenameStripDiacritics);
  const collapseSeparators = useSettingsStore((s) => s.filenameCollapseSeparators);
  const filenameOptions: EmailFilenameOptions = useMemo(
    () => ({ template, spaceReplacement, lowercase, stripDiacritics, collapseSeparators }),
    [template, spaceReplacement, lowercase, stripDiacritics, collapseSeparators],
  );
  return filenameOptions;
}

/** One prefetched file per header or row. List rows resolve their target at
 * drag time. A reader keeps the route it opened, even after a folder switch. */
export function useSingleEmailFile(
  email: Email | null, client: IJMAPClient | null, filenameOptions: EmailFilenameOptions,
  dragOutEnabled: boolean, source?: EmailBlobContext,
) {
  const emailStore = useEmailStoreApi();
  const singleRef = useRef<FileEntry | null>(null);

  useEffect(() => {
    return () => {
      if (singleRef.current?.url) revokeLater(singleRef.current.url);
      singleRef.current?.abort?.abort();
      // A late completion must not repopulate a retired row's cache.
      singleRef.current = null;
    };
  }, [email?.id, email?.blobId, email?.sourceClientAccountId, email?.sourceAccountId, client, filenameOptions, source?.accountId, source?.clientAccountId, dragOutEnabled]);

  const prefetchSingle = useCallback((target: Email, forDrag = false) => {
    // Dragging a message out is an export: not under the account's "No export".
    if (!dragOutEnabled || !target.blobId || !canExport(source?.clientAccountId ?? deviceSubjectOf(target, emailStore.getState))) return;
    const route = routeEmail(emailStore.getState, target, filenameOptions, source);
    if (!route.client) return;
    const previous = singleRef.current;
    if (previous?.key === route.key && (previous.url || previous.promise)) {
      if (forDrag) previous.abort = undefined;
      return;
    }
    if (previous?.url) revokeLater(previous.url);
    const abort = new AbortController();
    const entry: FileEntry = { key: route.key, name: route.name, url: null, promise: null, abort: forDrag ? undefined : abort };
    const transfer = { signal: abort.signal };
    singleRef.current = entry;
    // The desktop app's native drag needs the bytes as well as the address.
    const fetched = canDragNativeFiles()
      ? route.client.fetchBlob(target.blobId, route.name, "message/rfc822", route.accountId, transfer).then((blob) => keepDragBlob(URL.createObjectURL(blob), blob))
      : route.client.fetchBlobAsObjectUrl(target.blobId, route.name, "message/rfc822", route.accountId, transfer);
    entry.promise = fetched
      .then((url) => {
        if (url) {
          if (singleRef.current === entry && routeEmail(emailStore.getState, target, filenameOptions, source).key === entry.key) entry.url = url;
          else revokeLater(url);
        }
        return url;
      })
      .catch(() => null)
      .finally(() => { entry.promise = null; });
  }, [emailStore, dragOutEnabled, filenameOptions, source]);

  const dragSingle = useCallback((e: DragEvent<HTMLElement>, target: Email) => {
    if (!dragOutEnabled || !canExport(source?.clientAccountId ?? deviceSubjectOf(target, emailStore.getState))) return false;
    const route = routeEmail(emailStore.getState, target, filenameOptions, source);
    const url = singleRef.current?.key === route.key ? singleRef.current.url : null;
    if (!url) {
      // A cold drag can't wait for bytes. Keep the pending fetch for a retry.
      prefetchSingle(target, true);
      return false;
    }
    const blob = e.altKey ? keptDragBlob(url) : undefined;
    if (blob) {
      e.preventDefault();
      void startNativeFileDrag([{ name: route.name, blob }]);
      return "native";
    } else {
      // Chromium expects the raw, already sanitised filename.
      e.dataTransfer.setData("DownloadURL", `message/rfc822:${route.name}:${url}`);
    }
    return "download";
  }, [emailStore, dragOutEnabled, filenameOptions, prefetchSingle, source]);

  /** Stops a download no drag asked for. A finished file stays. */
  const cancelSingle = useCallback(() => {
    const entry = singleRef.current;
    if (!entry?.promise || !entry.abort) return;
    singleRef.current = null;
    entry.abort.abort();
  }, []);

  const releaseSingle = useCallback(() => {
    if (singleRef.current?.url) {
      revokeLater(singleRef.current.url);
      singleRef.current = null;
    }
  }, []);
  return { prefetchSingle, cancelSingle, dragSingle, releaseSingle };
}

/** A conversation header exports just this file, regardless of list selection. */
export function useConversationDrag(email: Email | null, source: EmailBlobContext | null, allowed: boolean) {
  const mobile = useUIStore((state) => state.isMobile);
  const options = useEmailFilenameOptions();
  const enabled = allowed && !mobile && !!source?.client && !!email?.blobId && isDragOutSupported();
  const { prefetchSingle, cancelSingle, dragSingle, releaseSingle } = useSingleEmailFile(
    email, source?.client ?? null, options, enabled, source ?? undefined,
  );
  const prefetch = useCallback(() => {
    if (email && (email.size ?? 0) <= HOVER_PREFETCH_MAX_BYTES) prefetchSingle(email);
  }, [email, prefetchSingle]);
  const rest = useDragRest(prefetch, cancelSingle);
  if (!enabled || !email) return undefined;
  return {
    draggable: true,
    ...rest,
    onDragStart: (e: DragEvent<HTMLElement>) => {
      e.dataTransfer.effectAllowed = "copy";
      if (!dragSingle(e, email)) e.preventDefault();
    },
    onDragEnd: releaseSingle,
  };
}
