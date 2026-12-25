/**
 * Opens pop-out windows: one message, a composer, or a document. The desktop app's quick
 * compose opens the same address from the shell.
 */

import { appPath } from '@/lib/deep-links';
import '@/lib/desktop/types';
import { documentWindowUrl } from '@/lib/documents/window-url';
import { documentKey, type OpenableDocument } from '@/lib/documents/types';
import { createComposeHandoff, type ComposeHandoff } from './compose-handoff';
import type { ComposePopoutPayload } from './compose-payload';

const SIZES = {
  message: { width: 960, height: 820 },
  compose: { width: 760, height: 780 },
  document: { width: 1200, height: 900 },
} as const;

type PopoutKind = keyof typeof SIZES;

/** Offset from the opening window, so the new one doesn't hide it exactly. */
const CASCADE_PX = 48;

export function popoutFeatures(kind: PopoutKind): string {
  const { width, height } = SIZES[kind];
  const left = Math.round((window.screenX || 0) + CASCADE_PX);
  const top = Math.round((window.screenY || 0) + CASCADE_PX);
  return `popup=yes,width=${width},height=${height},left=${left},top=${top}`;
}

/** Windows this page opened. window.open with a name would load the address in it again. */
const openedWindows = new Map<string, Window>();

/** Whether a window opened. False when a pop-up blocker said no: the caller stays as it is. */
function openWindow(url: string, name: string, kind: PopoutKind, quick = false): Window | boolean {
  const bridge = window.bulwarkDesktop?.windows;
  if (bridge?.open) {
    bridge.open(url, { name, ...SIZES[kind], ...(quick ? { quick: true } : {}) });
    return true;
  }
  const existing = openedWindows.get(name);
  if (existing && !existing.closed) return existing;
  // Not noopener: in an installed app that is what sends a window to the
  // system browser (lib/standalone-display.ts).
  const opened = window.open(url, name, popoutFeatures(kind));
  if (!opened) return false;
  openedWindows.set(name, opened);
  return opened;
}

function focused(opened: Window | boolean): boolean {
  if (opened && typeof opened !== 'boolean') opened.focus?.();
  return !!opened;
}

function query(params: Record<string, string | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) search.set(key, value);
  const text = search.toString();
  return text ? `?${text}` : '';
}

/** What a window holds, for its name. An id says nothing without the login and the account it is in. */
function nameOf(id: string, localAccountId?: string | null, ownerAccountId?: string | null): string {
  return [id, localAccountId ?? '', ownerAccountId ?? ''].map((part) => part.replace(/\W/g, '_')).join('-').replace(/-+$/, '');
}

export interface MessageWindowTarget {
  emailId: string;
  /** The login the message is read through. */
  localAccountId?: string | null;
  /** The JMAP account holding it, for a shared or group folder. */
  ownerAccountId?: string | null;
}

export function messagePopoutUrl(target: MessageWindowTarget): string {
  return appPath(`/popout/message/${encodeURIComponent(target.emailId)}`)
    + query({ account: target.localAccountId, owner: target.ownerAccountId });
}

/** The same message twice focuses the same window, without loading it again. */
export function openMessageWindow(target: MessageWindowTarget): boolean {
  return focused(openWindow(messagePopoutUrl(target), `bulwark-message-${nameOf(target.emailId, target.localAccountId, target.ownerAccountId)}`, 'message'));
}

/**
 * A message from a file (an .eml opened from the OS), uploaded as `blobId`, in a
 * message window of its own. It is in no folder until Move imports it.
 */
export function savedMessagePopoutUrl(target: { blobId: string; name?: string; localAccountId?: string | null }): string {
  // `_`: the message window's page the offline shell keeps (lib/offline/shell.ts).
  return appPath('/popout/message/_') + query({ blob: target.blobId, name: target.name, account: target.localAccountId });
}

/** The same file twice focuses the same window. */
export function openSavedMessageWindow(target: { blobId: string; name?: string; localAccountId?: string | null }): boolean {
  return focused(openWindow(savedMessagePopoutUrl(target), `bulwark-message-file-${nameOf(target.blobId, target.localAccountId)}`, 'message'));
}

/**
 * A document in a window or a browser tab of its own (lib/documents/open-document.ts). The
 * same document twice focuses the same one. With a `waitId` it isn't known yet: the window
 * waits for its address.
 */
export function openDocumentWindow(target: OpenableDocument | { waitId: string }, place: 'window' | 'browser-tab'): boolean {
  const waiting = 'waitId' in target;
  const url = waiting ? `${appPath('/popout/document')}?wait=${target.waitId}` : documentWindowUrl(target);
  const name = `bulwark-document-${(waiting ? target.waitId : documentKey(target)).replace(/\W/g, '_')}`;
  if (place === 'window') return focused(openWindow(url, name, 'document'));
  const existing = openedWindows.get(name);
  if (existing && !existing.closed) return focused(existing);
  const opened = window.open(url, name);
  if (opened) openedWindows.set(name, opened);
  return !!opened;
}

/** A new message in its own window, with nothing to hand over. */
export function openNewComposerWindow(localAccountId?: string | null): boolean {
  const name = `bulwark-compose-new-${Date.now().toString(36)}`;
  return focused(openWindow(appPath('/popout/compose') + query({ account: localAccountId }), name, 'compose'));
}

/** A saved draft in a composer window of its own. The same draft twice focuses the same window. */
export function openDraftWindow(target: { draftId: string; localAccountId?: string | null; ownerAccountId?: string | null }): boolean {
  const url = appPath('/popout/compose') + query({ draft: target.draftId, account: target.localAccountId, owner: target.ownerAccountId });
  return focused(openWindow(url, `bulwark-compose-draft-${nameOf(target.draftId, target.localAccountId, target.ownerAccountId)}`, 'compose'));
}

export interface ComposerWindow {
  /** Hands the draft over. True once the composer is on screen there; until then the sender keeps its copy. */
  handOver(payload: ComposePopoutPayload): Promise<boolean>;
  /** Calls it off: the pop-out closes. */
  cancel(): void;
}

/**
 * Opens an empty pop-out composer that waits for its draft. Call it straight
 * from the click: a browser only opens a window for a user action. Null when
 * no window opened.
 */
export function openComposerWindow(localAccountId?: string | null, { quick = false }: { quick?: boolean } = {}): ComposerWindow | null {
  const handoff: ComposeHandoff | null = createComposeHandoff();
  if (!handoff) return null;
  const url = appPath('/popout/compose') + query({ handoff: handoff.id, account: localAccountId });
  // `quick`: the desktop app's quick compose size, for a new message from outside the main window.
  const opened = openWindow(url, `bulwark-compose-${handoff.id}`, 'compose', quick);
  if (!focused(opened)) {
    handoff.cancel();
    return null;
  }
  return { handOver: handoff.complete, cancel: handoff.cancel };
}
