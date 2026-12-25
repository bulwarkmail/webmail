import { getDesktopBridge } from '@/lib/desktop/bridge';
import type { DocumentsOpenIn } from '@/lib/files-settings';
import { getFilePreviewKind } from '@/lib/file-preview';
import { openPopoutChannel } from '@/lib/popout/channel';
import { openDocumentWindow } from '@/lib/popout/open';
import { documentWindowsAvailable } from '@/lib/popout/support';
import { isProShellUp } from '@/lib/pro-shell';
import { documentHandle, useOpenDocumentsStore } from '@/stores/open-documents-store';
import { useProTabStore, type OpenTabOptions } from '@/stores/pro-tab-store';
import { useSettingsStore } from '@/stores/settings-store';
import { toast } from '@/stores/toast-store';
import { documentKey, type DocumentRef, type OpenableDocument } from './types';
import { hasWindowAddress } from './window-url';
import { generateUUID } from '@/lib/uuid';

/** A place a document can open in: what Settings > Files offers, and what a menu asks for by name. */
export type DocumentPlace = DocumentsOpenIn;

/** Where documents open now. The desktop app has no browser tabs, and not every window can open another. */
export function documentsOpenIn(): DocumentPlace {
  const chosen = useSettingsStore.getState().filesSettings.openDocumentsIn;
  if (chosen === 'here' || !documentWindowsAvailable()) return 'here';
  return getDesktopBridge() ? 'window' : chosen;
}

export interface OpenDocumentOptions {
  /** Instead of the setting: a menu entry that names a place. */
  place?: DocumentPlace;
  /** In Pro: the pane, and whether it opens behind the tab in front. */
  tab?: OpenTabOptions;
  /** Back closes it where it opens over the page. */
  closeOnBack?: boolean;
  /** What to say when the browser blocked the window and it opened here instead. */
  blockedText: string;
}

/**
 * Opens a document where the user has them open: a tab in Pro, over the page in the other
 * layouts, or a browser tab or window of its own. Call it straight from the click, before
 * anything asynchronous: a browser opens a window for nothing else. Everything that opens
 * a document comes through here.
 */
export function openDocument(doc: OpenableDocument, { place = documentsOpenIn(), tab, closeOnBack, blockedText }: OpenDocumentOptions): void {
  const key = documentKey(doc);
  const here = useOpenDocumentsStore.getState().documents.find((entry) => entry.key === key);
  if (here?.place === 'overlay') {
    documentHandle(key)?.focus();
    return;
  }
  // Open in a tab already, whatever the setting says now.
  const inTab = useProTabStore.getState().tabs.some((candidate) => candidate.documentData && documentKey(candidate.documentData) === key);
  if (!inTab && place !== 'here' && hasWindowAddress(doc)) {
    if (openDocumentWindow(doc, place)) return;
    toast.warning(blockedText);
  }
  openHere(doc, tab, closeOnBack);
}

/** Whether the built-in preview of this file has a tab or window of its own, as a document has: a PDF or an image. */
export function previewsAsDocument(name: string, type?: string): boolean {
  const kind = getFilePreviewKind(name, type);
  return kind === 'pdf' || kind === 'image';
}

/**
 * Opens a PDF or an image where documents open. False where that is over the page: the
 * caller shows its preview there, with the way to the file before and after it.
 */
export function openPreview(doc: OpenableDocument, { place = documentsOpenIn(), tab, blockedText }: OpenDocumentOptions): boolean {
  if (!previewsAsDocument(doc.name, doc.type)) return false;
  const shown = { ...doc, preview: true };
  if (place !== 'here' && hasWindowAddress(doc)) {
    if (openDocumentWindow(shown, place)) return true;
    toast.warning(blockedText);
  }
  if (!isProShellUp()) return false;
  useProTabStore.getState().openDocumentTab(shown, tab);
  return true;
}

function openHere(doc: OpenableDocument, tab?: OpenTabOptions, closeOnBack?: boolean): void {
  if (isProShellUp()) useProTabStore.getState().openDocumentTab(doc, tab);
  else useOpenDocumentsStore.getState().open(doc, { place: 'overlay', closeOnBack });
}

/** How long a window waits to hear which document it shows. */
export const DOCUMENT_ADDRESS_WAIT_MS = 60_000;

export interface ReservedDocumentPlace {
  /** The document is there: it opens in the place that was kept for it. */
  open: (doc: OpenableDocument) => void;
  /** There is none after all: a window that was opened for it closes. */
  cancel: () => void;
}

/**
 * Keeps a place for a document that doesn't exist yet: "New file" makes it first, and by
 * then a browser takes no window for the user's any more. So the window opens now and
 * waits to hear which.
 */
export function reserveDocumentPlace({ place = documentsOpenIn(), tab, closeOnBack, blockedText }: OpenDocumentOptions): ReservedDocumentPlace {
  const waitId = generateUUID();
  const opened = place !== 'here' && openDocumentWindow({ waitId }, place);
  if (!opened) {
    return {
      open: (doc) => {
        if (place !== 'here') toast.warning(blockedText);
        openHere(doc, tab, closeOnBack);
      },
      cancel: () => {},
    };
  }
  // The window may still be loading: it asks until it hears.
  let given: DocumentRef | null | undefined;
  const channel = openPopoutChannel((message) => {
    if (message.type === 'document-awaited' && message.waitId === waitId && given !== undefined) answer();
  });
  const answer = () => channel?.post({ type: 'document-given', waitId, doc: given ?? null });
  const settle = (doc: OpenableDocument | null) => {
    // Its ids: the window reads the name itself.
    given = doc && { kind: doc.kind, id: doc.id, login: doc.login, owner: doc.owner, messageId: doc.messageId, preview: doc.preview };
    answer();
    setTimeout(() => channel?.close(), DOCUMENT_ADDRESS_WAIT_MS);
  };
  return { open: settle, cancel: () => settle(null) };
}
