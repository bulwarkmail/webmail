import type { SubmissionSendOptions } from './email-submission';
import type { JMAPClient } from './client';
import type { Email, FileNode } from "./types";
import type { SearchSnippetResult } from "@/lib/search-snippet";

/** What a raw send asks of the mail server beyond its recipients (see SubmissionSendOptions). */
export type RawSubmissionOptions = Pick<SubmissionSendOptions, 'requestDsn' | 'requireTls'>;

/** What `migrateKeyword` managed to do. */
export interface KeywordMigration {
  /** Messages now carrying the new keyword. */
  migrated: number;
  /**
   * Messages the server refused to update for a reason other than being gone.
   * Those still carry the old keyword.
   */
  refused: number;
}

export interface KeywordInfo {
  id: string;
  name: string;
  color: string | null;
  total: number;
  unread: number;
  isProviderLabel: boolean;
  source: 'provider' | 'message';
}

export interface KeywordDiscoveryResult {
  keywords: Record<string, number>;
  labels: KeywordInfo[];
  scanned: number;
  total: number;
  complete: boolean;
}

/** One message for `importUploadedEmails`. */
export interface UploadedEmailImport {
  blobId: string;
  mailboxIds: Record<string, boolean>;
  keywords: Record<string, boolean>;
  receivedAt?: string;
}

export type UploadedEmailImportResult = { id: string } | { error: string; type?: string };

export interface CalendarEventUpdateOptions {
  /**
   * Send `sequence` instead of stripping it with the other server-managed
   * fields. Only for a patch that creates a recurrence override and must carry
   * the series' sequence (see buildOccurrenceRsvpPatch), or a change of a
   * whole series that raises it (see withRaisedSequences).
   */
  keepSequence?: boolean;
}

export interface CalendarQueryOptions {
  /** Stops a query of several requests (a long range, several accounts) between them. */
  signal?: AbortSignal;
  /** queryAllCalendarEvents: only these accounts (a push named them as changed). */
  accountIds?: readonly string[];
}

/**
 * FileNode trees by account, shared by the copies of one paste so that each
 * account is read once rather than once per pasted item (see copyFileNode).
 * Start each paste with an empty map.
 */
export type FileNodeListings = Map<string, Promise<FileNode[]>>;
/** How a search request fetches its SearchSnippet/get highlights. */
export interface SearchRequestOptions {
  /**
   * Fetch the snippets in a follow-up request instead of chaining them onto
   * the search, and hand them back as `snippets`. For interactive searches,
   * where the list must not wait for the highlighting.
   */
  deferSnippets?: boolean;
  /**
   * For the search palette. It searches on every few keystrokes, so it keeps its
   * paging apart from the mail list's, and waits less for the local store.
   */
  palette?: boolean;
}

export interface SearchEmailsResult {
  emails: Email[];
  hasMore: boolean;
  total: number;
  /** Set only with `deferSnippets`, when the filter has a term to highlight. */
  snippets?: Promise<SearchSnippetResult[] | undefined>;
}

/** What stands behind a client (IJMAPClient.getClientKind). */
export type ClientKind = 'server' | 'demo';

/**
 * What a client may not offer (IJMAPClient.hasClientFeature):
 * - emailChanges: Email/changes deltas (getEmailChanges);
 * - listAttachments: attachment chips for list rows (getEmailAttachments);
 * - parseEmailBlob: opening a message from a file (parseEmailBlob).
 */
export type ClientFeature = 'emailChanges' | 'listAttachments' | 'parseEmailBlob';

/** The server and demo share the flat client API. Only the server
 * client has a transport and a credential renewal hook. */
export type IJMAPClient = Omit<JMAPClient, 'renewPasswordWith' | 'transport'>;
