/**
 * What a domain module of the core needs from the client: send method calls,
 * move blobs, and read the session. The client hands its modules this, not
 * itself, so a module can't reach past its own calls.
 */
import type { JmapAccount, JmapMethodCall, JmapResponse } from './protocol';

export interface RequestOptions {
  /**
   * A mail import or export's own request: a 429 throws RateLimitError for the
   * transfer to wait on, without pausing the rest of the client.
   */
  transfer?: boolean;
  /** Not recorded for offline mode (a page of a longer listing). */
  skipOfflineRecord?: boolean;
  /** Only the server may answer, never offline mode. */
  networkOnly?: boolean;
  /** Only offline mode answers (a record that lives on the device). */
  deviceOnly?: boolean;
  /**
   * Work nobody is waiting for (counts, polls, prefetch): it waits behind
   * requests someone is waiting for and never takes the last free slot.
   */
  background?: boolean;
  /** Cancels the request, also while it waits for a slot. */
  signal?: AbortSignal;
  /** Count the wait for a slot in a background request's deadline (RequestSlots). */
  deadlineCountsWait?: boolean;
}

/** The session's ceilings on one request (RFC 8620 section 2, core capability). */
export interface SessionLimits {
  maxCallsInRequest: number;
  maxObjectsInGet: number;
  maxObjectsInSet: number;
  maxSizeUpload: number;
  maxConcurrentRequests: number;
}

export interface JmapTransport {
  /**
   * Sends `methodCalls` in one request, naming the capabilities in `using`;
   * without it, core and mail (and submission for Identity and
   * EmailSubmission calls).
   */
  request(methodCalls: JmapMethodCall[], using?: string[], options?: RequestOptions): Promise<JmapResponse>;
  /** POSTs `body` to the account's upload URL; the server's answer as it came. */
  upload(accountId: string, body: BodyInit, contentType: string): Promise<Response>;
  /** GETs a blob from the account's download URL; the server's answer as it came. */
  download(accountId: string, blobId: string, name: string, type: string, options?: { background?: boolean }): Promise<Response>;
  /** The primary account for `capability`, else the mail account. */
  accountFor(capability: string): string;
  /** The session's entry for one account. */
  account(accountId: string): JmapAccount | undefined;
  /** Whether the session advertises `capability`. */
  hasCapability(capability: string): boolean;
  limits(): SessionLimits;
}
