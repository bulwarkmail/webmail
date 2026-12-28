import { call, sendBatch } from './batch';
import { batched, batchedBySize } from './request-limits';
import { isServerBusy, markServerBusy, markUploadRefused, uploadRefusedError } from './upload-errors';
import { downloadNameSegment } from './download-name';
import { answerAt, methodErrorOf, resultOf } from './calls';
import { jmapError, RateLimitError, RequestTimeoutError } from './errors';
import { isNetworkFailure, OfflineUnavailableError } from './interceptor';
import { CONCURRENT_REQUEST_RETRY_DELAYS_MS, isConcurrentRequestRefusal, type ServerQuirks } from './server-quirks';
import type { JmapCore } from './client';
import type { JmapCoreHooks } from './session';
import type { JmapTransport } from './transport';
import type { JmapSession } from './protocol';

/** Binary data (RFC 8620 section 6, RFC 9404): what reading many blobs at once needs. */

export const BLOB_CAPABILITY = 'urn:ietf:params:jmap:blob';

/**
 * Bytes of blob data one Blob/get in getBlobsAsBase64 asks for. They come
 * back as base64 inside the JSON, a third larger.
 */
export const BLOB_BATCH_BYTES = 4 * 1024 * 1024;

/** What `getBlobsAsBase64` brought back. */
export interface BlobBatch {
  /** Contents as base64 by blobId, for every blob the server returned. */
  data: Map<string, string>;
  /** Blobs left unfetched because a request failed; they can still be downloaded one by one. */
  failed: string[];
}

/** A slow attachment transfer can outlive the normal request deadline. */
const TRANSFER_TIMEOUT_MS = 300_000;

/** Bytes of a download read so far, and its size when the server sent one. */
export type DownloadProgress = (loaded: number, total: number | null) => void;

/** What `fetchBlob` can be asked for besides the blob. */
export interface BlobFetchOptions {
  /** Told as the bytes come in. */
  onProgress?: DownloadProgress;
  /** Stops the download, headers or body. */
  signal?: AbortSignal;
}

/** What `uploadBlob` can be asked for besides the upload. */
interface UploadOptions {
  accountId?: string;
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
  /** A file already held on this device that's on its way up: an outage is an error, not a second copy. */
  noHold?: boolean;
}

/** How long to wait for a 400 error body when checking for a concurrency refusal. */
const ERROR_BODY_TIMEOUT_MS = 5_000;

/** Reads an error body up to `timeoutMs` so a stalled stream cannot hold a failed download open. */
async function readErrorBody(response: Response, timeoutMs = ERROR_BODY_TIMEOUT_MS, signal?: AbortSignal): Promise<string> {
  const body = response.body;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  if (!body) {
    const timeout = new Promise<string>((resolve) => {
      onAbort = () => {
        clearTimeout(timer);
        resolve('');
      };
      timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort!);
        resolve('');
      }, timeoutMs);
      if (signal?.aborted) onAbort();
      else signal?.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([response.text().catch(() => ''), timeout]);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let stopped = false;
  const stop = (resolve: (value: string) => void) => {
    stopped = true;
    void reader.cancel().catch(() => {});
    resolve('');
  };
  const timeout = new Promise<string>((resolve) => {
    onAbort = () => {
      clearTimeout(timer);
      stop(resolve);
    };
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort!);
      stop(resolve);
    }, timeoutMs);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
  const read = (async () => {
    let text = '';
    while (!stopped) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    return stopped ? '' : text + decoder.decode();
  })().catch(() => '');
  try {
    return await Promise.race([read, timeout]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

function downloadRefusedError(status: number, serverBusy = false): Error {
  const error = new Error(`Failed to fetch blob: ${status}`);
  return serverBusy ? markServerBusy(error) : error;
}

/** Waits, and stops waiting with the upload's own error when it is cancelled. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Upload aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * The response with its body counted as it is read. The total is the
 * Content-Length; null without one, or once more bytes came than it said
 * (a body the browser decompressed).
 */
function countingBody(response: Response, onProgress: DownloadProgress): Response {
  if (!response.body) return response;
  const length = Number(response.headers.get('Content-Length'));
  let total: number | null = Number.isFinite(length) && length > 0 ? length : null;
  let loaded = 0;
  onProgress(0, total);
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      loaded += chunk.byteLength;
      if (total !== null && loaded > total) total = null;
      onProgress(loaded, total);
      controller.enqueue(chunk);
    },
  }));
  // The headers come along, so blob() types the Blob as before.
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

interface BlobHost {
  readonly client: Pick<JmapCore, 'getServerUrl' | 'getUsername' | 'getAccountId' | 'getAuthHeader' | 'isOfflineOnly' |
    'getBlobDownloadUrl' | 'fetchBlob' | 'hasCapability' | 'getMaxObjectsInGet'>;
  readonly hooks: JmapCoreHooks;
  readonly transport: JmapTransport;
  readonly downloadUrl: string;
  readonly session: JmapSession | null;
  readonly quirks: ServerQuirks;
  /** `renewOnly`: only renew a token that ran out; no request to the API. */
  confirmTokenBeforeXhr(options?: { renewOnly?: boolean }): Promise<void>;
  timedFetch(url: string, init: RequestInit, headers: Record<string, string>, timeoutMs: number): Promise<Response>;
  authenticatedFetch(url: string, init: RequestInit, options: { timeoutMs: number }): Promise<Response>;
  parseRetryAfter(response: Response): number;
  /**
   * Runs a download or an upload in a slot of its kind (RequestSlots): the
   * server counts them against the same limit as API requests.
   */
  inBlobSlot<T>(kind: 'download' | 'upload', send: (timeoutMs: number) => Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T>;
}

export class BlobTransfers {
  constructor(private readonly host: BlobHost) {}

  getBlobDownloadUrl(blobId: string, name?: string, type?: string, accountId?: string): string {
    if (!this.host.downloadUrl) {
      throw new Error('Download URL not available. Please reconnect.');
    }

    // RFC 6570 level 1 URI template expansion. Blobs are scoped per account,
    // so a caller fetching a blob from a delegated/shared account must pass
    // that owner's accountId rather than defaulting to the primary one.
    return this.host.downloadUrl
      .replace('{accountId}', encodeURIComponent(accountId || this.host.client.getAccountId()))
      .replace('{blobId}', encodeURIComponent(blobId))
      .replace('{name}', encodeURIComponent(downloadNameSegment(name)))
      .replace('{type}', encodeURIComponent(type || 'application/octet-stream'));
  }

  private xhrUpload(
    url: string,
    file: File,
    onProgress?: (loaded: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Upload aborted', 'AbortError'));
        return;
      }
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.setRequestHeader('Authorization', this.host.client.getAuthHeader());
      xhr.responseType = 'text';

      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let uploaded = 0;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        stopWatchingConnections?.();
        xhr.onload = xhr.onerror = xhr.onabort = xhr.ontimeout = null;
        xhr.upload.onprogress = null;
      };
      const settle = (complete: () => void): boolean => {
        if (settled) return false;
        settled = true;
        cleanup();
        complete();
        return true;
      };
      const abortWith = (error: Error) => {
        // Settle first: abort() may synchronously dispatch an abort event.
        if (settle(() => reject(error))) xhr.abort();
      };
      const onAbort = () => abortWith(new DOMException('Upload aborted', 'AbortError'));
      const onTimeout = () => abortWith(new RequestTimeoutError(TRANSFER_TIMEOUT_MS));
      const stopWatchingConnections = this.host.hooks.onConnectionsReset?.(onTimeout);
      const resetWatchdog = () => {
        clearTimeout(timer);
        // XHR uses this budget for inactivity, unlike fetch's deadline until
        // response headers. Additional upload bytes renew it; after 100% it
        // stays armed while waiting for the terminal response.
        timer = setTimeout(onTimeout, TRANSFER_TIMEOUT_MS);
      };

      xhr.upload.onprogress = (ev) => {
        if (settled) return;
        if (ev.loaded > uploaded) {
          uploaded = ev.loaded;
          resetWatchdog();
        }
        // ev.total is only meaningful when lengthComputable; fall back
        // to file.size so callers always get a usable denominator.
        onProgress?.(ev.loaded, ev.lengthComputable ? ev.total : file.size);
      };
      xhr.onload = () => settle(() => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(xhr.responseText);
        } else {
          // Retry-After only counts for 429: too many uploads.
          reject(uploadRefusedError(xhr.status, xhr.responseText, xhr.status === 429 ? xhr.getResponseHeader('Retry-After') : null));
        }
      });
      xhr.onerror = () => settle(() => reject(new Error('Upload network error')));
      xhr.onabort = () => settle(() => reject(new DOMException('Upload aborted', 'AbortError')));
      xhr.ontimeout = onTimeout;

      try {
        signal?.addEventListener('abort', onAbort, { once: true });
        // Fire 0% immediately so the UI leaves its initial state even
        // before the first network packet flushes.
        onProgress?.(0, file.size);
        if (settled) return;
        resetWatchdog();
        xhr.send(file);
      } catch (error) {
        settle(() => reject(error));
      }
    });
  }

  /**
   * One upload, sent again when the server refuses it for being one too many
   * at once, as API requests and downloads are: with the account open in a few
   * more browsers that happens in ordinary use.
   */
  private async uploadReplayingRefusals(url: string, file: File, opts: UploadOptions): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.uploadOnce(url, file, opts);
      } catch (error) {
        if (!isServerBusy(error) || !this.host.quirks.replayConcurrencyRefusals
          || attempt >= CONCURRENT_REQUEST_RETRY_DELAYS_MS.length) throw error;
        const base = CONCURRENT_REQUEST_RETRY_DELAYS_MS[attempt];
        await pause(base + Math.random() * base, opts.signal);
      }
    }
  }

  private async uploadOnce(url: string, file: File, opts: UploadOptions): Promise<string> {
    if (opts.onProgress || opts.signal) {
      await this.host.confirmTokenBeforeXhr();
      // Stalwart holds its count for the whole upload, so the slot does too.
      return this.host.inBlobSlot('upload', async () => {
        // A token that ran out while the upload waited for its slot is renewed
        // right before it goes. (The API check above stays out of the slot:
        // at a limit of 1 it would wait for the slot this upload holds.)
        await this.host.confirmTokenBeforeXhr({ renewOnly: true });
        return this.xhrUpload(url, file, opts.onProgress, opts.signal);
      }, TRANSFER_TIMEOUT_MS, opts.signal);
    }
    const response = await this.host.inBlobSlot('upload', (timeoutMs) => this.host.authenticatedFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    }, { timeoutMs }), TRANSFER_TIMEOUT_MS).catch((error: unknown) => {
      // The server answered this upload with 429: too many uploads.
      if (error instanceof RateLimitError && error.retryAfterHeader !== undefined) {
        markUploadRefused(error, 429, error.retryAfterHeader);
      }
      throw error;
    });
    if (!response.ok) {
      const errorText = await response.text();
      throw uploadRefusedError(response.status, errorText, response.headers.get('Retry-After'));
    }
    return response.text();
  }

  // Signature accepts either the legacy positional accountId string OR
  // the options bag introduced for progress / signal so existing
  // call-sites keep compiling without touching every plugin.
  async uploadBlob(
    file: File,
    optsOrAccountId?: string | UploadOptions,
  ): Promise<{ blobId: string; size: number; type: string }> {
    const opts: UploadOptions =
      typeof optsOrAccountId === 'string'
        ? { accountId: optsOrAccountId }
        : optsOrAccountId ?? {};
    if (!this.host.session) {
      throw new Error('Not connected. Call connect() first.');
    }

    const uploadUrl = this.host.session.uploadUrl;
    if (!uploadUrl) {
      throw new Error('Upload URL not available');
    }

    const targetAccountId = opts.accountId || this.host.client.getAccountId();
    const finalUploadUrl = uploadUrl.replace('{accountId}', encodeURIComponent(targetAccountId));

    // Without the network the interceptor may keep the file and hand back a
    // blob to use until it is uploaded.
    const interceptor = this.host.hooks.interceptor?.() ?? null;
    if (this.host.client.isOfflineOnly() || interceptor?.bypassNetwork(this.host.client)) {
      const held = interceptor?.holdUpload && !opts.noHold ? await interceptor.holdUpload(this.host.client, file, targetAccountId) : null;
      if (held) return held;
      throw new OfflineUnavailableError();
    }

    // XHR path: fetch() does not expose upload progress events, so when the
    // caller wants progress (or an AbortSignal) we use XMLHttpRequest. The
    // fetch path is kept for callers that don't need either, to preserve
    // existing 401/retry behaviour through authenticatedFetch().
    let responseText: string;
    try {
      responseText = await this.uploadReplayingRefusals(finalUploadUrl, file, opts);
    } catch (error) {
      // The server is gone though the browser says it's online: the
      // file waits on this device as when offline. Asking whether it is
      // gone tells an outage from a refusal (a too-large file, a quota).
      const gone = interceptor?.holdUpload && !opts.noHold && !opts.signal?.aborted ? interceptor.unreachable(this.host.client) : false;
      if (interceptor?.holdUpload && (gone instanceof Promise ? await gone : gone)) {
        const held = await interceptor.holdUpload(this.host.client, file, targetAccountId);
        if (held) return held;
      }
      throw error;
    }
    let result;
    try {
      result = JSON.parse(responseText);
    } catch {
      throw new Error('Invalid JSON response from upload');
    }

    // Direct format: { blobId, type, size }
    if (result.blobId) {
      return {
        blobId: result.blobId,
        size: result.size || file.size,
        type: result.type || file.type,
      };
    }

    // Nested format: { [accountId]: { blobId, type, size } }
    const blobInfo = result[targetAccountId];
    if (blobInfo?.blobId) {
      return {
        blobId: blobInfo.blobId,
        size: blobInfo.size || file.size,
        type: blobInfo.type || file.type,
      };
    }

    throw new Error('Invalid upload response: blobId not found');
  }

  async fetchBlob(blobId: string, name?: string, type?: string, accountId?: string, options?: BlobFetchOptions): Promise<Blob> {
    const url = this.host.client.getBlobDownloadUrl(blobId, name, type, accountId);
    const response = await this.offlineAwareDownload(url, blobId, accountId, options?.signal);
    if (response instanceof Blob) return response;
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw downloadRefusedError(response.status);
    }
    const downloaded = await (options?.onProgress ? countingBody(response, options.onProgress) : response).blob();
    const blob = this.host.hooks.blobType?.(downloaded, this.host.client.getServerUrl(), type) ?? downloaded;
    this.host.hooks.interceptor?.()?.blobFetched?.(this.host.client, blobId, accountId || this.host.client.getAccountId(), blob);
    return blob;
  }

  /**
   * A blob download, or the copy kept on this device when the
   * browser is offline or the network fails.
   */
  private async offlineAwareDownload(url: string, blobId: string, accountId: string | undefined, signal?: AbortSignal): Promise<Response | Blob> {
    const interceptor = this.host.hooks.interceptor?.() ?? null;
    const account = accountId || this.host.client.getAccountId();
    // A file attached offline only exists on this device, whatever the network does.
    if (this.host.client.isOfflineOnly() || interceptor?.localBlob?.(blobId) || interceptor?.bypassNetwork(this.host.client)) {
      const local = interceptor?.blob ? await interceptor.blob(this.host.client, blobId, account) : null;
      if (local) return local;
      throw new OfflineUnavailableError();
    }
    try {
      return await this.downloadReplayingRefusals(url, signal);
    } catch (error) {
      const gone = interceptor?.blob && isNetworkFailure(error) ? interceptor.unreachable(this.host.client) : false;
      if (interceptor?.blob && (gone instanceof Promise ? await gone : gone)) {
        const local = await interceptor.blob(this.host.client, blobId, account);
        if (local) return local;
      }
      throw error;
    }
  }

  /**
   * Stalwart counts downloads against maxConcurrentRequests and refuses the
   * surplus before sending anything, so a message with more inline images
   * than that showed some blank (#2071). Replay the refusal, as API requests do.
   */
  private async downloadReplayingRefusals(url: string, signal?: AbortSignal): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      // The slot covers the wait for the answer to start, as the server's count does.
      const response = await this.host.inBlobSlot('download', (timeoutMs) => this.host.authenticatedFetch(url, signal ? { signal } : {}, { timeoutMs }), TRANSFER_TIMEOUT_MS);
      if (response.status !== 400) return response;
      const body = await readErrorBody(response, ERROR_BODY_TIMEOUT_MS, signal);
      if (signal?.aborted) throw new DOMException('Download aborted', 'AbortError');
      const serverBusy = isConcurrentRequestRefusal(response.status, body);
      if (!serverBusy || !this.host.quirks.replayConcurrencyRefusals
        || attempt >= CONCURRENT_REQUEST_RETRY_DELAYS_MS.length) {
        throw downloadRefusedError(response.status, serverBusy);
      }
      const base = CONCURRENT_REQUEST_RETRY_DELAYS_MS[attempt];
      await pause(base + Math.random() * base, signal);
    }
  }

  /**
   * One blob for the mail export, outside the client-wide rate limit: a 429
   * throws RateLimitError for the export to wait on instead of pausing every
   * other request (authenticatedFetch would). A 401 goes through fetchBlob,
   * which renews the session or token.
   */
  async fetchBlobForTransfer(blobId: string, accountId: string | undefined, signal?: AbortSignal): Promise<Uint8Array> {
    const url = this.host.client.getBlobDownloadUrl(blobId, 'message.eml', 'message/rfc822', accountId);
    const response = await this.host.inBlobSlot('download',
      (timeoutMs) => this.host.timedFetch(url, { signal }, { Authorization: this.host.client.getAuthHeader() }, timeoutMs),
      TRANSFER_TIMEOUT_MS, signal,
    );
    if (response.status === 401) {
      return new Uint8Array(await (await this.host.client.fetchBlob(blobId, 'message.eml', 'message/rfc822', accountId)).arrayBuffer());
    }
    if (response.status === 429) throw new RateLimitError(this.host.parseRetryAfter(response));
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Failed to fetch blob: ${response.status} - ${body}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  /**
   * The contents of many blobs as base64, through Blob/get (RFC 9404), for an
   * export that needs a lot of them: one download per blob queues behind the
   * server's per-user limits (Stalwart: 4 requests at a time, 1000 a minute),
   * while one Blob/get returns many.
   *
   * More blobs than two of the largest photos would fill are first asked for
   * their sizes, then fetched in requests of about BLOB_BATCH_BYTES, so a
   * response stays bounded however large the photos are.
   *
   * Null when the session doesn't advertise the blob capability, which then
   * must stay out of `using`. Blobs the server doesn't find are left out; once
   * a request fails, the blobs not fetched yet are listed in `failed`.
   *
   * Stalwart answers Blob/get only in accounts the user is a member of: an
   * address book shared with the user is in an account that isn't one, and
   * the call comes back `forbidden` ("You are not an owner of account ...").
   * It checks the access to each blob by itself, though, whichever account the
   * request names, so the rest are asked for in the user's own account.
   */
  async getBlobsAsBase64(blobIds: string[], accountId?: string, options?: { sized?: boolean }): Promise<BlobBatch | null> {
    if (!this.host.client.hasCapability(BLOB_CAPABILITY)) return null;
    let account = accountId || this.host.client.getAccountId();
    const ids = [...new Set(blobIds)];
    const data = new Map<string, string>();
    const blobGet = async (chunk: string[], property: "size" | "data:asBase64") => {
      const request = () => sendBatch(this.host.transport, [
        call("Blob/get", { accountId: account, ids: chunk, properties: [property] }),
      ], ["urn:ietf:params:jmap:core", BLOB_CAPABILITY], { transfer: options?.sized });
      let answer = answerAt(await request());
      if (methodErrorOf(answer)?.type === "forbidden" && account !== this.host.client.getAccountId()) {
        account = this.host.client.getAccountId();
        answer = answerAt(await request());
      }
      const result = resultOf(answer, "Blob/get");
      if (!result) {
        const error = answer?.[1];
        throw jmapError(`Blob/get failed: ${error?.description || error?.type || "unknown"}`, error);
      }
      return (result.list ?? []) as Array<Record<string, unknown>>;
    };

    let chunks: string[][] = ids.length > 0 ? [ids] : [];
    // `sized`: the caller already kept the batch within BLOB_BATCH_BYTES (the mail export knows each message's size).
    if (!options?.sized && ids.length * (this.host.hooks.largestBlobBytes ?? BLOB_BATCH_BYTES) > BLOB_BATCH_BYTES) {
      const sizes = new Map<string, number | undefined>();
      try {
        for (const chunk of batched(ids, this.host.client.getMaxObjectsInGet())) {
          for (const blob of await blobGet(chunk, "size")) {
            if (typeof blob.id === "string") sizes.set(blob.id, typeof blob.size === "number" ? blob.size : undefined);
          }
        }
      } catch (error) {
        this.host.hooks.log?.('debug', "Blob/get of sizes failed:", error);
        return { data, failed: ids };
      }
      chunks = batchedBySize(ids.filter((id) => sizes.has(id)), (id) => sizes.get(id), BLOB_BATCH_BYTES, this.host.client.getMaxObjectsInGet());
    }

    for (let i = 0; i < chunks.length; i++) {
      try {
        for (const blob of await blobGet(chunks[i], "data:asBase64")) {
          const base64 = blob["data:asBase64"];
          if (typeof blob.id === "string" && typeof base64 === "string") data.set(blob.id, base64);
        }
      } catch (error) {
        this.host.hooks.log?.('debug', "Blob/get failed:", error);
        return { data, failed: chunks.slice(i).flat() };
      }
    }
    return { data, failed: [] };
  }

  /** Fetch blob content as an ArrayBuffer (for S/MIME byte processing). */
  async fetchBlobArrayBuffer(blobId: string, name?: string, type?: string, accountId?: string, maxBytes?: number): Promise<ArrayBuffer> {
    const url = this.host.client.getBlobDownloadUrl(blobId, name, type, accountId);
    const response = await this.offlineAwareDownload(url, blobId, accountId);
    if (response instanceof Blob) {
      const bytes = await response.arrayBuffer();
      return maxBytes ? bytes.slice(0, maxBytes) : bytes;
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw downloadRefusedError(response.status);
    }

    // If no Range header requested or stream is missing, fallback to standard arrayBuffer()
    if (!maxBytes || !response.body) {
      return response.arrayBuffer();
    }
    // used to download only the first N bytes of a blob, e.g. for S/MIME /PGP encryption verification
    // Currently, Stalwart server does not support Range requests for the download endpoint,
    // so we have to read the stream and cancel it after reading the first N bytes.
    // Stream reading with early termination via reader.cancel()
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytesRead = 0;

    try {
      while (bytesRead < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;

        chunks.push(value);
        bytesRead += value.length;
      }
    } finally {
      // Cancel the response body stream to close the network connection early
      await reader.cancel().catch(() => {});
    }

    // Slice exact requested length and copy chunks into a contiguous ArrayBuffer
    const totalLength = Math.min(bytesRead, maxBytes);
    const result = new Uint8Array(totalLength);
    let offset = 0;

    for (const chunk of chunks) {
      const bytesToCopy = Math.min(chunk.length, totalLength - offset);
      result.set(chunk.subarray(0, bytesToCopy), offset);
      offset += bytesToCopy;
      if (offset >= totalLength) break;
    }

    return result.buffer;
  }
}
