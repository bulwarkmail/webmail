/**
 * What a finished send looks like when it waits. An outbox entry is a finished
 * message: everything a send does up to the transport ran when the user clicked
 * Send (the organisation's checks, the label, signatures, plugin send checks,
 * S/MIME or PGP with the user present). What is kept is the arguments of the
 * final send, or the finished raw message of a plugin's send. Sending it later
 * can't skip any of that.
 */

/** The arguments of useEmailStore.sendEmail after the client (positional, as the client takes them). */
export interface EmailSendItem {
  kind: 'email';
  args: unknown[];
}

export interface RawSendItem {
  kind: 'raw';
  /** The finished message, kept as an upload until it is sent. */
  blobId: string;
  identityId: string;
  delayedUntil?: string;
  envelopeRecipients?: string[];
  /** submitRaw: no copy in Sent. */
  submitOnly?: boolean;
  /** Delivery notifications and required TLS, as the composer set them. */
  submission?: { requestDsn?: boolean; requireTls?: boolean };
  /** The From address in the message, which picks the rules that apply to it. */
  sender?: string;
  /** It carries a classification label. */
  labelled?: boolean;
}

export type SendItem = EmailSendItem | RawSendItem;

export interface OutboxSummary {
  subject: string;
  to: string[];
}

/**
 * - waiting: goes out by itself when the server answers;
 * - sending: on its way (a tab took it);
 * - failed: the server refused it; the error says why;
 * - uncertain: the connection broke after it may have reached the server.
 *   Looked up when the server is back; stays this way only when the lookup
 *   can't tell, and then it's the user's to send again or delete;
 * - held: the organisation's rules got stricter while it waited.
 */
export type OutboxStatus = 'waiting' | 'sending' | 'failed' | 'uncertain' | 'held';

/** Why an entry failed: one of ours (a code the UI translates) or the server's own words. */
export interface OutboxError {
  code?: 'file_missing' | 'no_sent_mailbox' | 'no_drafts_mailbox';
  text?: string;
}

/**
 * The other rules in force when the message was finished
 * (lib/offline/outgoing-rules.ts). Texts and rules as hashes: an entry only
 * has to tell whether they are the same today.
 */
export interface NotedRules {
  disclaimer?: string;
  /** The organisation's signature, when it was locked. */
  signature?: string;
  /** The question before mail leaves the organisation. */
  recipientWarning?: boolean;
  /** The data protection rules that stop or ask. */
  protection?: string[];
  /**
   * Each label of the organisation, for a labelled message that can't be read
   * back: any of them may be the one it carries.
   */
  labels?: string[];
}

/** What the organisation required when the message was finished. */
export interface PolicyFingerprint {
  labelRequired: boolean;
  hasLabel: boolean;
  guards: string[];
  /** Missing on an entry queued by an older version. */
  rules?: NotedRules;
}

export interface StoredOutboxEntry {
  id: number;
  seq: number;
  createdAt: number;
  summary: OutboxSummary;
  status: OutboxStatus;
  sendingSince?: number;
  /** When the first try that may have reached the server began. */
  firstAttemptAt?: number;
  lastAttemptAt?: number;
  error?: OutboxError;
  item: SendItem;
  fingerprint?: PolicyFingerprint;
  messageId?: string;
  copyId?: string;
}

/** Stand-in blob ids of files kept on this device start with this. */
export const LOCAL_BLOB_PREFIX = 'bulwark-local-';

export function isLocalBlobId(blobId: unknown): blobId is string {
  return typeof blobId === 'string' && blobId.startsWith(LOCAL_BLOB_PREFIX);
}

/** The stand-in blob ids an outbox entry needs uploaded first. */
export function heldBlobIds(item: SendItem): string[] {
  if (item.kind === 'raw') return isLocalBlobId(item.blobId) ? [item.blobId] : [];
  const attachments = item.args[10];
  if (!Array.isArray(attachments)) return [];
  return attachments.map((a) => (a as { blobId?: unknown }).blobId).filter(isLocalBlobId);
}

export type ConflictReason = 'changed' | 'gone' | 'refused';

export interface ConflictSummary {
  subject: string;
  /** `draft`: a draft saved here met a version changed elsewhere. Both are kept. */
  op: 'update' | 'destroy' | 'draft';
  reason: ConflictReason;
  /** The server's word when it refused. */
  detail?: string;
}

export interface StoredConflict {
  id: number;
  jmap: string;
  recordId: string;
  createdAt: number;
  summary: ConflictSummary;
}
