// Raw message bytes: blobs by id, raw send, submission and import, and the
// files the user just attached. All but uploadBlob and upfiles.get are for
// the privileged tier only.

import type { InstalledPlugin } from '../plugin-types';
import { WRITE_RATES, type ApiMethods } from './api-method';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { labelRawSend } from '@/lib/outgoing/classification-raw';
import { completesComposeTakeover, composeTakeoverOptions, isTakeoverImageId, refuseGivenUpSend, takeoverImage, trackRawSend } from '@/lib/outgoing/compose-takeover';
import { noteUnconfirmedRawSend, rawMessageId, reconcileRawSend } from '@/lib/outgoing/unconfirmed-raw-sends';
import { takeoverSubmission, withTakeoverHeaders } from '@/lib/outgoing/takeover-headers';
import { getOutboxHooks } from '@/lib/offline/outbox-hooks';
import { useAuthStore } from '@/stores/auth-store';
import { frontMailView } from '@/stores/email/front-view';
import { stripCrossAccountIdentityPrefix } from '@/hooks/use-pro-multi-account-identities';
import { isServerSetKeyword } from '../jmap/server-keywords';
import { IMPORTED_KEYWORD } from '../email-headers';
import { fileStorage } from '../plugin-storage';
import { noteUploadReport, reportUploadProgress } from '../upload-progress';
import { generateUUID } from '../uuid';
import { readFileName, readId, readMediaType, sessionClient } from './host-api-input';

/**
 * Fetch the raw bytes of a blob by id, using the host's authenticated JMAP
 * client. The plugin decides WHICH blobId to fetch (e.g. a pkcs7-mime part, or
 * the full RFC822 message blob) and runs its own detection; the host only
 * exposes the byte-fetch primitive. Returns a Uint8Array (structured-cloneable
 * across the postMessage boundary). A signature image of the send the plugin
 * is handling comes from memory; its id never goes to the server.
 */
async function doJmapFetchBlob(pluginId: string, blobId: string, opts?: { name?: string; type?: string, rangeHeader?: number }): Promise<Uint8Array> {
  if (typeof blobId !== 'string' || !blobId) throw new Error('jmap.fetchBlob: blobId required');
  const client = sessionClient('jmap.fetchBlob');
  if (isTakeoverImageId(blobId)) {
    const image = takeoverImage(pluginId, blobId);
    if (!image) throw new Error('jmap.fetchBlob: this image is only readable while its message is being sent');
    return new Uint8Array(await (opts?.rangeHeader ? image.slice(0, opts.rangeHeader) : image).arrayBuffer());
  }
  const buf = await client.fetchBlobArrayBuffer(blobId, opts?.name, opts?.type, undefined, opts?.rangeHeader);
  return new Uint8Array(buf);
}

/** Largest blob a plugin may upload when the server names no limit of its own. */
export const MAX_PLUGIN_UPLOAD_BYTES = 50 * 1024 * 1024;

/**
 * jmap.uploadBlob: bytes from the plugin, checked like the attachment refs a
 * plugin hands the composer (readBlobRefs): a real file name, a media type,
 * and no more than the server accepts (its maxSizeUpload, or 50 MB when it
 * names none).
 */
async function doJmapUploadBlob(content: unknown, name: unknown, type: unknown): Promise<{ blobId: string; size: number; type: string; }> {
  const method = 'jmap.uploadBlob';
  const bytes = content instanceof Uint8Array ? content
    : content instanceof ArrayBuffer ? new Uint8Array(content)
    : null;
  if (!bytes) throw new Error(`${method}: content must be a Uint8Array or ArrayBuffer`);
  const fileName = readFileName(name, method, 'name');
  const mediaType = readMediaType(type, method, 'type');
  const client = sessionClient(method);
  const serverLimit = client.getMaxSizeUpload();
  const limit = serverLimit > 0 ? serverLimit : MAX_PLUGIN_UPLOAD_BYTES;
  if (bytes.byteLength > limit) {
    throw new Error(`${method}: content is ${bytes.byteLength} bytes, more than the ${limit} bytes allowed`);
  }
  const file = new File([bytes as BlobPart], fileName, { type: mediaType });
  return await client.uploadBlob(file);
}

interface JmapSubmitRawOptions {
  delayedUntil?: string;
  envelopeRecipients?: string[];
  /** The `labelToken` of the onComposeSend request this send completes. */
  labelToken?: string;
}

/**
 * The plugin's bytes, copied into a fresh ArrayBuffer-backed array so a Blob
 * part is definitely ArrayBuffer (not SharedArrayBuffer), detached from the
 * caller's view.
 */
function ownBytes(rawBytes: ArrayBuffer | ArrayBufferView): Uint8Array {
  const view = rawBytes instanceof ArrayBuffer
    ? new Uint8Array(rawBytes)
    : new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy;
}

/**
 * The message a raw send or submission hands the server. The classification
 * label goes into the top-level header block, outside what the plugin signed
 * or encrypted (lib/outgoing/classification-raw.ts). So do the Reply-To, read
 * receipt and priority of the composer send this completes: the plugin isn't
 * told about them (lib/outgoing/takeover-headers.ts). `submitted` tells the
 * label it went out.
 */
function takeoverMessage(rawBytes: ArrayBuffer | ArrayBufferView, identityId: string, opts: JmapSubmitRawOptions | undefined, pluginId: string) {
  // First, as they may refuse the send.
  refuseGivenUpSend(pluginId, identityId);
  const takeover = composeTakeoverOptions(pluginId, identityId);
  let submitted: (() => void) | undefined;
  const labelled = labelRawSend(ownBytes(rawBytes), identityId, opts?.labelToken, done => { submitted = done; });
  const complete = withTakeoverHeaders(labelled, takeover);
  return {
    complete,
    submission: takeoverSubmission(takeover),
    blob: new Blob([complete.buffer as ArrayBuffer], { type: 'message/rfc822' }),
    submitted: () => submitted?.(),
  };
}

function resolveRawSendTarget(method: string, identityId: string): {
  client: IJMAPClient;
  rawIdentityId: string;
  localAccountId: string | null;
} {
  const { localAccountId, rawId } = stripCrossAccountIdentityPrefix(identityId);
  if (!rawId) throw new Error(`${method}: identityId required`);
  if (localAccountId) {
    const auth = useAuthStore.getState();
    const client = auth.getClientForAccount(localAccountId)
      ?? (localAccountId === auth.activeAccountId ? auth.client : undefined);
    if (!client) throw new Error(`${method}: no active session for account`);
    return { client, rawIdentityId: rawId, localAccountId };
  }
  return { client: sessionClient(method), rawIdentityId: rawId, localAccountId: null };
}

/**
 * Submit a fully-formed raw RFC822 message (e.g. one a plugin has signed and/or
 * encrypted) via the host's raw-send path, which also files it into Sent. The
 * plugin passes raw bytes; the host wraps them in a Blob.
 */
async function doJmapSendRaw(
  rawBytes: ArrayBuffer | ArrayBufferView,
  identityId: string,
  opts?: JmapSubmitRawOptions,
  pluginId = '',
): Promise<unknown> {
  if (typeof identityId !== 'string' || !identityId) throw new Error('jmap.sendRaw: identityId required');
  const { client, rawIdentityId, localAccountId } = resolveRawSendTarget('jmap.sendRaw', identityId);
  const { complete, submission, blob, submitted } = takeoverMessage(rawBytes, identityId, opts, pluginId);
  const result = await trackRawSend(pluginId, identityId, true, () => sendOnce(client, localAccountId, complete, true, () =>
    frontMailView().getState().sendRawEmail(
      client,
      blob,
      rawIdentityId,
      opts?.delayedUntil,
      opts?.envelopeRecipients,
      // Completing the composer's send: offline mode may keep it (#523). Its
      // delivery notifications and required TLS go to the server with it.
      {
        outbox: completesComposeTakeover(pluginId, identityId),
        ...(submission ? { submission } : {}),
        ...(localAccountId ? { localAccountId } : {}),
      },
    )));
  submitted();
  return result;
}

/**
 * Submit a fully-formed raw RFC822 message without putting it in Sent.
 */
async function doJmapSubmitRaw(
  rawBytes: ArrayBuffer | ArrayBufferView,
  identityId: string,
  opts?: JmapSubmitRawOptions,
  pluginId = '',
): Promise<unknown> {
  if (typeof identityId !== 'string' || !identityId) throw new Error('jmap.submitRaw: identityId required');
  const { client, rawIdentityId, localAccountId } = resolveRawSendTarget('jmap.submitRaw', identityId);
  const { complete, submission, blob, submitted } = takeoverMessage(rawBytes, identityId, opts, pluginId);

  // Completing the composer's send while offline: kept in the outbox (#523).
  const outbox = completesComposeTakeover(pluginId, identityId) ? getOutboxHooks() : null;
  if (outbox?.shouldQueue(client)) {
    const queued = await outbox.queueRaw(client, blob, { identityId: rawIdentityId, delayedUntil: opts?.delayedUntil, envelopeRecipients: opts?.envelopeRecipients, submitOnly: true, ...(submission ? { submission } : {}) });
    submitted();
    return queued;
  }

  const result = await trackRawSend(pluginId, identityId, false, () => sendOnce(client, localAccountId, complete, false, () =>
    client.submitRawEmail(
      blob,
      rawIdentityId,
      opts?.delayedUntil,
      opts?.envelopeRecipients,
      undefined,
      submission,
    )));
  submitted();
  return result;
}

/**
 * A raw send of `bytes`, unless an earlier send of the same message may have
 * gone out and the server doesn't show that it didn't (unconfirmed-raw-sends.ts).
 */
async function sendOnce<T>(
  client: IJMAPClient,
  localAccountId: string | null,
  bytes: Uint8Array,
  copyKept: boolean,
  send: () => Promise<T>,
): Promise<T> {
  const login = localAccountId ?? useAuthStore.getState().activeAccountId;
  const messageId = rawMessageId(bytes);
  await reconcileRawSend(client, login, messageId, copyKept);
  try {
    return await send();
  } catch (error) {
    if (error instanceof Error && error.name === 'SendUnconfirmedError') noteUnconfirmedRawSend(login, messageId);
    throw error;
  }
}

interface JmapImportRawOptions {
  keywords?: Record<string, boolean>;
  accountId?: string;
}

/**
 * Import a fully-formed raw RFC822 message into the user's mailbox.
 */
async function doJmapImportRaw(
  rawBytes: ArrayBuffer | ArrayBufferView,
  mailboxRoles: string[],
  opts?: JmapImportRawOptions,
): Promise<string> {
  const client = sessionClient('jmap.importRaw');
  const mailboxIds: Record<string, boolean> = {};
  // The folders of the account the message goes into: ids repeat across accounts.
  const mailboxes = await client.getMailboxes(opts?.accountId);
  for (const role of mailboxRoles) {
    const mailbox = mailboxes.find(mb => mb.role === role);
    if (!mailbox) {
      throw new Error(`Mailbox with role "${role}" not found`);
    }
    mailboxIds[mailbox.id] = true;
  }
  if (Object.keys(mailboxIds).length === 0) {
    throw new Error('No valid mailboxes found for the specified roles');
  }
  const blob = new Blob([ownBytes(rawBytes).buffer as ArrayBuffer], { type: 'message/rfc822' });

  // Stalwart 1.0 sets the attachment keyword an imported message deserves and
  // keeps any other it is given: a `$hasattachment` from the plugin would make
  // `hasAttachment` true for a message without attachments.
  // Read when the plugin names none, as importRawEmail has it.
  const own = Object.entries(opts?.keywords ?? { $seen: true })
    .filter(([keyword]) => !isServerSetKeyword(keyword) && keyword.toLowerCase() !== IMPORTED_KEYWORD.toLowerCase());
  const keywords = {
    ...Object.fromEntries(own),
    // Whatever the plugin says: the message wasn't received here, so the reader
    // builds no trust on the header lines in it (as for an import from a file).
    [IMPORTED_KEYWORD]: true,
  };

  return client.importRawEmail(
    blob,
    mailboxIds,
    keywords,
    opts?.accountId,
  );
}

// ─── Uploaded files in IndexedDB (privileged tier) ──────────────────────────

async function getFile(fileID:string): Promise<File | null> {
  return await fileStorage.getFile(fileID)
}

async function saveFile(formerFileID:string, file: File): Promise<string> {
  const fileId = generateUUID();
  await fileStorage.saveFile(fileId, file);
  await fileStorage.deleteFile(formerFileID);
  return fileId;
}

function doUploadProgress(plugin: InstalledPlugin, id: unknown, loaded: unknown, total: unknown): boolean {
  const method = 'upfiles.progress';
  const fileId = readId(id, method, 'fileId');
  if (typeof loaded !== 'number' || typeof total !== 'number' || !(loaded >= 0) || !(total >= 0)) {
    throw new Error(`${method}: loaded and total must be numbers of bytes`);
  }
  const wanted = reportUploadProgress(fileId, loaded, total);
  if (wanted) noteUploadReport(plugin.id);
  return wanted;
}

export const RAW_MAIL_METHODS: ApiMethods = {
  'jmap.fetchBlob': {
    permission: 'email:blob-read',
    privileged: true,
    run: (plugin, args) => doJmapFetchBlob(plugin.id, args[0] as string, args[1] as { name?: string; type?: string, rangeHeader?: number } | undefined),
  },
  // Not privileged-only: the composer's `composer-attachment-source` slot is
  // built for untrusted plugins that upload a file (from cloud storage, say)
  // and hand the blob id to onAttach.
  'jmap.uploadBlob': { permission: 'email:blob-write', rate: WRITE_RATES.uploads, run: (_plugin, args) => doJmapUploadBlob(args[0], args[1], args[2]) },
  'jmap.sendRaw': {
    permission: 'email:raw-send',
    privileged: true,
    run: (plugin, args) => doJmapSendRaw(
      args[0] as ArrayBuffer | ArrayBufferView,
      args[1] as string,
      args[2] as JmapSubmitRawOptions | undefined,
      plugin.id,
    ),
  },
  'jmap.submitRaw': {
    permission: 'email:raw-send',
    privileged: true,
    run: (plugin, args) => doJmapSubmitRaw(
      args[0] as ArrayBuffer | ArrayBufferView,
      args[1] as string,
      args[2] as JmapSubmitRawOptions | undefined,
      plugin.id,
    ),
  },
  'jmap.importRaw': {
    permission: 'email:raw-send',
    privileged: true,
    run: (_plugin, args) => doJmapImportRaw(
      args[0] as ArrayBuffer | ArrayBufferView,
      args[1] as string[],
      args[2] as { keywords?: Record<string, boolean>; accountId?: string } | undefined,
    ),
  },
  // upfiles.get reads back a just-attached file (see onBeforeBlobUpload) and
  // is a read: it sits behind email:blob-read and is not tier-gated. It is
  // not arbitrary message bytes from the server (those stay behind
  // jmap.fetchBlob). The id is not a secret from the plugin:
  // onBeforeBlobUpload hands it to every registered handler, so any
  // untrusted plugin granted email:blob-read can read the bytes of every
  // file the user attaches. That grant is what the consent dialog for
  // email:blob-read says out loud.
  'upfiles.get': { permission: 'email:blob-read', run: (_plugin, args) => getFile(args[0] as string) },
  // How far a plugin is with moving the file elsewhere (lib/upload-progress.ts).
  'upfiles.progress': { permission: 'email:blob-write', run: (plugin, args) => doUploadProgress(plugin, args[0], args[1], args[2]) },
  // Replacing the bytes of a file the user is about to send is strictly more
  // dangerous than reading them, so the write stays privileged-only.
  'upfiles.save': { permission: 'email:blob-write', privileged: true, run: (_plugin, args) => saveFile(args[0] as string, args[1] as File) },
};
