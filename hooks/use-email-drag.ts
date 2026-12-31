"use client";

import { useCallback, useMemo, DragEvent } from "react";
import { Email } from "@/lib/jmap/types";
import { revokeLater, routeEmail, useEmailFilenameOptions, useSingleEmailFile, type FileEntry } from "./use-email-file-drag";
import { emailLinkSource, listRowSource } from "@/stores/email/routing";
import { resolveSelectedEmails } from "@/stores/email/source-batches";
import { emailKeyFor } from "@/lib/thread-utils";
import { EMAIL_IDS_DRAG_MIME, EMAIL_SOURCES_DRAG_MIME, type EmailDragSource } from "@/lib/email-drag-payload";
import { useAuthStore } from "@/stores/auth-store";
import { useDragDropContext } from "@/contexts/drag-drop-context";
import { useUIStore } from "@/stores/ui-store";
import { HOVER_PREFETCH_MAX_BYTES, isDragOutSupported } from "@/hooks/use-attachment-drag";
import { setTextDragImage } from "@/lib/drag-image";
import { keepDragBlob, keptDragBlob, startNativeFileDrag } from "@/lib/desktop/file-drag";
import { canExport, deviceSubjectOf } from "@/lib/device-policy";
import { appUrl, buildMailPath } from "@/lib/deep-links";
import {
  bundleExportFilename,
  DEFAULT_BUNDLE_TEMPLATE,
  uniqueFilename,
  type EmailFilenameOptions,
} from "@/lib/download-filename";
import { useSettingsStore } from "@/stores/settings-store";
import { useTranslations } from "next-intl";
import { toast } from "@/stores/toast-store";
import { type RowAction } from "@/lib/conversation-row";
import { listSelectionFor, ticksConversation } from "@/stores/email/row-where";
import { useEmailStoreApi, useIsFolderTab } from "@/hooks/use-email-store-api";
import { useDragRest } from "./use-drag-rest";

interface UseEmailDragOptions {
  email: Email;
  sourceMailboxId: string;
  threadEmails?: Email[];
  /**
   * A conversation row: what each row action takes of its messages
   * (rowMessages). A drag takes those for Move.
   */
  rowFor?: (action: RowAction) => Email[];
}

interface UseEmailDragReturn {
  dragHandlers: {
    draggable: boolean;
    onPointerEnter?: () => void;
    onPointerLeave?: () => void;
    onPointerUp?: () => void;
    /** A row with a press handler of its own calls this from it. */
    onPointerDown?: () => void;
    onDragStart: (e: DragEvent<HTMLDivElement>) => void;
    onDragEnd: (e: DragEvent<HTMLDivElement>) => void;
  };
  isDragging: boolean;
}

// Rows in the same selection share a bundle. Scope cached bytes to the actual
// authenticated client, owner and message, since raw email/blob IDs can collide.
type EmailBundleEntry = FileEntry & {
  onError?: () => void;
  /** Every message is here; only the zip is missing. */
  loaded?: boolean;
  /** Lets the zip be made: a press or a drag, never the pointer resting. */
  zip: () => void;
};

let currentBundle: EmailBundleEntry | null = null;

type RoutedEmail = ReturnType<typeof routeEmail>;

function selectionKey(emails: RoutedEmail[], bundleOptions: EmailFilenameOptions): string {
  return JSON.stringify([emails.map((entry) => entry.key).sort(), bundleOptions]);
}

async function buildEmailZip(emails: RoutedEmail[], signal: AbortSignal, pressed: Promise<void>, onLoaded: () => void): Promise<string> {
  if (emails.length === 0 || emails.some(({ email, client }) => !email.blobId || !client)) {
    throw new Error("Every selected message must have a blob and source client to export a ZIP");
  }
  const used = new Set<string>();
  const files = await Promise.all(
    emails.map(async ({ email: em, client, accountId, name: filename }) => {
      const base = filename.replace(/\.eml$/, "");
      // Full id, not a prefix: messages in one thread share their leading
      // characters (Stalwart packs the thread id into the high bits), and a
      // prefix collision here used to spin the main thread forever (#1039).
      const name = uniqueFilename(used, base, ".eml", em.id);
      used.add(name.toLowerCase());
      return { name, blob: await client!.fetchBlob(em.blobId!, name, "message/rfc822", accountId, { signal }) };
    }),
  );
  onLoaded();
  await pressed;
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  for (const { name, blob } of files) zip.file(name, blob);
  const zipBlob = await zip.generateAsync({ type: "blob", mimeType: "application/zip" });
  return keepDragBlob(URL.createObjectURL(zipBlob), zipBlob);
}

function prefetchEmailBundle(
  emails: RoutedEmail[],
  bundleOptions: EmailFilenameOptions,
  drag?: { onError: () => void },
): void {
  const key = selectionKey(emails, bundleOptions);
  if (currentBundle?.key === key && (currentBundle.url || currentBundle.promise)) {
    if (drag) {
      // Hover is silent. The first drag joining this build owns its one error
      // notification, even when several selected rows join the same promise.
      currentBundle.onError ??= drag.onError;
      currentBundle.abort = undefined;
      currentBundle.zip();
    }
    return;
  }
  if (currentBundle?.url) {
    const old = currentBundle.url;
    revokeLater(old);
  }
  const abort = new AbortController();
  let zip!: () => void;
  const pressed = new Promise<void>((resolve) => { zip = resolve; });
  if (drag) zip();
  const entry: EmailBundleEntry = {
    key,
    name: bundleExportFilename(emails.length, bundleOptions),
    url: null,
    promise: null,
    onError: drag?.onError,
    abort: drag ? undefined : abort,
    zip,
  };
  entry.promise = buildEmailZip(emails, abort.signal, pressed, () => { entry.loaded = true; })
    .then((url) => {
      if (currentBundle === entry) entry.url = url;
      else revokeLater(url);
      return url;
    })
    .catch(() => {
      // An obsolete failure must not retire a newer build or notify over it.
      // Clearing this entry lets the next pointer/drag event really retry.
      if (currentBundle === entry) {
        currentBundle = null;
        entry.onError?.();
      }
      return null;
    })
    .finally(() => { entry.promise = null; });
  currentBundle = entry;
}

/** Stops a download no drag asked for. Messages that are all here stay. */
function cancelEmailBundle(): void {
  const entry = currentBundle;
  if (!entry?.promise || !entry.abort || entry.loaded) return;
  currentBundle = null;
  entry.abort.abort();
}

function getReadyBundle(emails: RoutedEmail[], bundleOptions: EmailFilenameOptions): { url: string; name: string } | null {
  const key = selectionKey(emails, bundleOptions);
  if (currentBundle && currentBundle.key === key && currentBundle.url) {
    return { url: currentBundle.url, name: currentBundle.name };
  }
  return null;
}

export function useEmailDrag({ email, sourceMailboxId, threadEmails, rowFor }: UseEmailDragOptions): UseEmailDragReturn {
  const emailStore = useEmailStoreApi();
  const isFolderTab = useIsFolderTab();
  const tNotifications = useTranslations("notifications");
  const tViewer = useTranslations("email_viewer");
  const tThreads = useTranslations("threads");
  // The selection and the list are read when a drag starts, not subscribed
  // to: every message row runs this hook, and a subscription to the list
  // re-rendered every row on each list update (new results, a snippet, a
  // read flag elsewhere), however memoised the rows were.
  const { startDrag, endDrag, isDragging, draggedEmails } = useDragDropContext();
  const isMobile = useUIStore((state) => state.isMobile);
  const client = useAuthStore((state) => state.client);
  const bundleTemplate = useSettingsStore((s) => s.bundleDownloadTemplate) || DEFAULT_BUNDLE_TEMPLATE;
  const filenameOptions = useEmailFilenameOptions();
  const bundleOptions: EmailFilenameOptions = useMemo(
    () => ({ ...filenameOptions, template: bundleTemplate }),
    [bundleTemplate, filenameOptions],
  );

  const dragOutEnabled = !isMobile && isDragOutSupported() && !!client;
  const { prefetchSingle, cancelSingle, dragSingle, releaseSingle } = useSingleEmailFile(email, client, filenameOptions, dragOutEnabled);

  // What a drag of this row carries to the desktop.
  const filesOfRow = useCallback(() => {
    const state = emailStore.getState();
    return state.selectedEmailKeys.has(emailKeyFor(email)) ? resolveSelectedEmails(state) : threadEmails || [email];
  }, [emailStore, email, threadEmails]);

  const handleRest = useCallback(() => {
    if (!dragOutEnabled) return;
    const selected = filesOfRow();
    if (!selected.every((em) => canExport(deviceSubjectOf(em, emailStore.getState)))) return;
    // A resting pointer is a weak sign of a drag: a large message, or a
    // selection large together, waits for the drag itself.
    if (selected.reduce((total, em) => total + (em.size || 0), 0) > HOVER_PREFETCH_MAX_BYTES) return;
    if (selected.length > 1) {
      if (selected.some((em) => em.blobId)) {
        prefetchEmailBundle(selected.map((em) => routeEmail(emailStore.getState, em, filenameOptions)), bundleOptions);
      }
    } else if (selected[0]) {
      prefetchSingle(selected[0]);
    }
  }, [emailStore, dragOutEnabled, filesOfRow, prefetchSingle, filenameOptions, bundleOptions]);

  const handleStop = useCallback(() => {
    cancelSingle();
    cancelEmailBundle();
  }, [cancelSingle]);
  const rest = useDragRest(handleRest, handleStop);

  const handlePointerDown = useCallback(() => {
    if (!currentBundle?.promise) return;
    const selected = filesOfRow();
    if (selected.length < 2) return;
    const routed = selected.map((em) => routeEmail(emailStore.getState, em, filenameOptions));
    if (currentBundle.key === selectionKey(routed, bundleOptions)) currentBundle.zip();
  }, [emailStore, filesOfRow, filenameOptions, bundleOptions]);

  const handleDragStart = useCallback((e: DragEvent<HTMLDivElement>) => {
    const state = emailStore.getState();
    const { selectedEmailKeys } = state;
    // Determine which emails to drag:
    // - If current email is selected, drag all selected, ticked conversation
    //   rows as their row's Move takes them (rowSelection)
    // - A conversation row: what its Move takes (rowFor)
    // - Otherwise, drag only this email
    const isSelected = selectedEmailKeys.has(emailKeyFor(email));
    const dragRow = isSelected
      ? (ticksConversation(emailStore.getState, selectedEmailKeys) ? (action: RowAction) => resolveSelectedEmails({ ...state, selectedEmailKeys: listSelectionFor(emailStore.getState, client, action, selectedEmailKeys) }) : undefined)
      : rowFor;
    const emailsToDrag = dragRow ? dragRow("move") : isSelected ? resolveSelectedEmails(state) : threadEmails || [email];
    // A row of only drafts outside Drafts: nothing to drag, and it says why.
    if (emailsToDrag.length === 0) {
      e.preventDefault();
      toast.info(tNotifications("row_only_drafts", { count: (threadEmails ?? [email]).length }));
      return;
    }

    e.dataTransfer.effectAllowed = "copyMove";
    e.dataTransfer.setData(
      EMAIL_IDS_DRAG_MIME,
      JSON.stringify(emailsToDrag.map(em => em.id))
    );
    const sourceOf = listRowSource(state);
    const sources = emailsToDrag.flatMap((em): EmailDragSource[] => {
      // Unstamped Scheduled rows don't have an openable Pro tab source.
      if (state.isScheduledView && !(em.sourceClientAccountId && em.sourceAccountId)) return [];
      const { login, account } = sourceOf(em);
      return login && account ? [{ emailId: em.id, clientAccountId: login, accountId: account }] : [];
    });
    e.dataTransfer.setData(EMAIL_SOURCES_DRAG_MIME, JSON.stringify(sources));
    e.dataTransfer.setData(
      "text/plain",
      emailsToDrag.map(em => em.subject || tViewer("no_subject")).join(", ")
    );
    // Dropped on the browser's tab strip or address bar, text/uri-list wins
    // over text/plain - the message permalink opens instead of a search for
    // the subject text. One URL per message (RFC 2483 CRLF-separated);
    // browsers open the first on a tab-strip drop. In-app drop targets use
    // their own payloads and ignore this entry. `view=fullscreen` opens
    // the message alone, without the folder sidebar and list.
    e.dataTransfer.setData(
      "text/uri-list",
      emailsToDrag
        .map(em => appUrl(buildMailPath({ mailboxId: null, emailId: em.id, threadId: null, ...emailLinkSource(emailStore.getState, em), fullscreen: true })))
        .join("\r\n")
    );

    // Drag-out to file explorer, unless a device policy turned export off
    // for one of the messages' accounts. Moving to a folder still works.
    if (dragOutEnabled && client && emailsToDrag.every((em) => canExport(deviceSubjectOf(em, emailStore.getState)))) {
      if (emailsToDrag.length === 1 && emailsToDrag[0].blobId) {
        if (dragSingle(e, emailsToDrag[0]) === "native") return;
      } else if (emailsToDrag.length > 1) {
        const routed = emailsToDrag.map((em) => routeEmail(emailStore.getState, em, filenameOptions));
        const ready = getReadyBundle(routed, bundleOptions);
        if (ready) {
          const blob = e.altKey ? keptDragBlob(ready.url) : undefined;
          if (blob) {
            e.preventDefault();
            void startNativeFileDrag([{ name: ready.name, blob }]);
            return;
          }
          e.dataTransfer.setData(
            "DownloadURL",
            `application/zip:${ready.name}:${ready.url}`,
          );
        } else {
          // Kick off the bundle build for the next attempt.
          prefetchEmailBundle(routed, bundleOptions, { onError: () => toast.error(tNotifications("export_email_error")) });
        }
      }
    }

    setTextDragImage(e.dataTransfer, tThreads("messages_count", { count: emailsToDrag.length }));

    if (isFolderTab) startDrag(emailsToDrag, sourceMailboxId, dragRow, emailStore);
    else if (dragRow) startDrag(emailsToDrag, sourceMailboxId, dragRow);
    else startDrag(emailsToDrag, sourceMailboxId);
  }, [email, sourceMailboxId, isFolderTab, emailStore, startDrag, threadEmails, rowFor, dragOutEnabled, client, dragSingle, filenameOptions, bundleOptions, tNotifications, tViewer, tThreads]);

  const handleDragEnd = useCallback(() => {
    endDrag();
    releaseSingle();
  }, [endDrag, releaseSingle]);

  // Check if this specific email is being dragged
  const isThisEmailDragging = isDragging && draggedEmails.some(em => em.id === email.id);

  return {
    dragHandlers: isMobile
      ? { draggable: false, onDragStart: () => {}, onDragEnd: () => {} }
      : {
          draggable: true,
          ...(dragOutEnabled ? { ...rest, onPointerDown: handlePointerDown } : {}),
          onDragStart: handleDragStart,
          onDragEnd: handleDragEnd,
        },
    isDragging: isThisEmailDragging,
  };
}
