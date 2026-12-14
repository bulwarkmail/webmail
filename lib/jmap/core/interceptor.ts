/**
 * A layer between the client and the network: it can rewrite a request
 * before it goes out, answer it without the network, keep what the server
 * answered, and do the same for blobs. Without one the client is a plain
 * network client. An app's offline mode is one such layer.
 */
import type { JmapMethodCall, JmapResponse, StateChange } from './protocol';

/** What an interceptor knows of the client asking. */
export interface InterceptedClient {
  getServerUrl(): string;
  getUsername(): string;
  getAccountId(): string;
  /** Started without the server: every request is answered locally. */
  isOfflineOnly?(): boolean;
}

/** How a request goes out after `prepare`. */
export interface RequestPlan {
  /** The calls to send, rewritten or as they were. */
  calls: JmapMethodCall[];
  /** Only a local answer will do: the calls name something the server doesn't know yet. */
  localOnly?: boolean;
  /** Turns the answer back into one for the calls as the caller wrote them. */
  restore?: (response: JmapResponse) => JmapResponse;
}

/** An uploaded blob, as the upload endpoint describes it. */
export interface UploadedBlob {
  blobId: string;
  size: number;
  type: string;
}

export interface JmapInterceptor {
  /**
   * Before a request: rewrite its calls, or say only a local answer will do.
   * A plan returned at once sends the request without waiting a turn.
   */
  prepare?(client: InterceptedClient, calls: JmapMethodCall[]): RequestPlan | Promise<RequestPlan>;
  /** Go without the network now (the device is offline). */
  bypassNetwork(client: InterceptedClient): boolean;
  /**
   * A local answer, or null. `networkFailed`: the request went out and its
   * connection broke, so the server may have taken it though no answer came.
   */
  answer(client: InterceptedClient, calls: JmapMethodCall[], info: { networkFailed: boolean }): Promise<JmapResponse | null>;
  /**
   * After a request failed on the network: whether the server is out of reach
   * (then a local answer is asked for), or only refused that request.
   */
  unreachable(client: InterceptedClient, error?: unknown): boolean | Promise<boolean>;
  /** The server answered; `keep` is false for a page of a longer listing. */
  answered(client: InterceptedClient, calls: JmapMethodCall[], response: JmapResponse, info: { keep: boolean }): void;
  /** The server pushed new states. */
  stateChange?(client: InterceptedClient, change: Pick<StateChange, 'changed'>): void;
  /** A blob that exists only locally and is never asked of the server. */
  localBlob?(blobId: string): boolean;
  /** A blob without the network, or null. */
  blob?(client: InterceptedClient, blobId: string, accountId: string): Promise<Blob | null>;
  /** A blob the server sent. */
  blobFetched?(client: InterceptedClient, blobId: string, accountId: string, blob: Blob): void;
  /** Keeps a file to upload later: the blob to use meanwhile, or null. */
  holdUpload?(client: InterceptedClient, file: File, accountId: string): Promise<UploadedBlob | null>;
}

/**
 * The server can't be talked to: offline, DNS, a dropped connection, a request
 * that hung until its deadline, a proxy answering for a server that's down.
 * Not an answer from the server itself.
 */
export function isNetworkFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'OfflineUnavailableError' || error.name === 'RequestTimeoutError' || error.name === 'GatewayError') return true;
  return error.name === 'TypeError' && /fetch|network|load failed|internet/i.test(error.message);
}

/** Thrown for a request nothing could answer: no network, and no local answer. */
export class OfflineUnavailableError extends Error {
  constructor(message = 'Not available offline') {
    super(message);
    this.name = 'OfflineUnavailableError';
  }
}
