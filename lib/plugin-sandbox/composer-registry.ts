// Open composers that plugins may work on (api.composer.*).
//
// Each composer registers a handle under a random id while it is open. A
// plugin learns the id only from the composer itself: the click context of
// a composer action (Attach menu, toolbar, Options, Send menu) or the props
// of a composer slot. So a plugin edits the message the user pointed it
// at, never one it found by itself.

import { generateUUID } from '@/lib/uuid';
import { clearComposerActionStates } from './actions';
import type { ComposerSnapshot, ComposerAttachmentData } from '@/lib/plugin-types';
import type { FileBlock } from '@/lib/compose/file-links';

export interface ComposerContent {
  html: string;
  text: string;
}

export interface ComposerAttachment {
  blobId: string;
  name: string;
  type: string;
  size: number;
}

export type ComposerMetadata = {
  subject: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  pending?: boolean;
  attachments: ComposerSnapshot['attachments'];
  accountKey?: string;
  identityId?: string;
};

export interface ComposerHandle {
  /** Read this composer's metadata; account and identity stay host-side. */
  readMetadata?(): ComposerMetadata;
  /** Read a file currently attached to this composer. */
  readAttachment?(id: string): Promise<ComposerAttachmentData>;
  /** The user's own text, without the signature and the quote. */
  readBody(): ComposerContent;
  readSelection(): ComposerContent & { empty: boolean };
  /** Replace the user's own text. */
  replaceBody(html: string, text: string): boolean;
  /** Replace the selection (or insert at the caret), or with `below` add after it. */
  replaceSelection(html: string, text: string, opts: { below: boolean }): boolean;
  /**
   * Replace the subject (plain text, already cleaned), as the user typing it
   * would: one undo step, the draft marked changed. Absent where the
   * composer has no subject (a quick reply).
   */
  setSubject?(subject: string): boolean;
  /**
   * Add files the message links to (file-links.ts) to the block at its end.
   * Absent where the composer has no room for one (a quick reply).
   */
  addFileLinks?(block: FileBlock): boolean;
  /** Attach a blob the plugin uploaded, through the composer's usual checks. */
  attach(file: ComposerAttachment): Promise<boolean>;
  /**
   * Attach a file from the user's Files (host only, api.files.attach), with
   * the login whose Files hold it, through the same checks.
   */
  attachFile?(file: ComposerAttachment & { sourceAccountId?: string }): Promise<boolean>;
}

const handles = new Map<string, ComposerHandle>();
const snapshots = new Map<string, { fingerprint: string; revision: string }>();

/** Bind an opaque revision to the current body, recipients, files and account. */
export function captureComposer(id: string): ComposerSnapshot {
  const handle = handles.get(id);
  if (!handle) throw new Error('composer is not open any more');
  const body = handle.readBody();
  const metadata = handle.readMetadata?.() ?? { subject: '', to: [], attachments: [] };
  const fingerprint = JSON.stringify({ body, metadata });
  let current = snapshots.get(id);
  if (!current || current.fingerprint !== fingerprint) {
    current = { fingerprint, revision: generateUUID() };
    snapshots.set(id, current);
  }
  return {
    revision: current.revision,
    subject: metadata.subject,
    text: body.text,
    to: [...metadata.to],
    cc: [...(metadata.cc ?? [])],
    bcc: [...(metadata.bcc ?? [])],
    attachments: metadata.attachments.map(file => ({ ...file })),
    pending: metadata.pending ?? false,
  };
}

let pluginWrites = 0;

/**
 * Runs a plugin's write to a composer's fields. A write goes in as typing
 * would, so the field fires `input`: pluginWriteRunning() tells those events
 * from the user's own.
 */
export function asPluginWrite<T>(write: () => T): T {
  pluginWrites += 1;
  try {
    return write();
  } finally {
    pluginWrites -= 1;
  }
}

export function pluginWriteRunning(): boolean {
  return pluginWrites > 0;
}

/** Register an open composer, optionally using a preallocated capability id. */
export function registerComposer(handle: ComposerHandle, id = generateUUID()): { id: string; unregister: () => void } {
  handles.set(id, handle);
  return {
    id,
    unregister: () => {
      handles.delete(id);
      snapshots.delete(id);
      // What plugins set for this composer's actions (ui.setActionState) goes with it.
      clearComposerActionStates(id);
    },
  };
}

export function composerHandle(id: unknown): ComposerHandle | null {
  return typeof id === 'string' ? handles.get(id) ?? null : null;
}

/** Test helper. */
export function resetComposers(): void {
  handles.clear();
  snapshots.clear();
}
