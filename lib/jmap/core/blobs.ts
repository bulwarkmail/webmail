/** Binary data (RFC 8620 section 6, RFC 9404): what reading many blobs at once needs. */

export const BLOB_CAPABILITY = 'urn:ietf:params:jmap:blob';

/**
 * Bytes of blob data one Blob/get in getBlobsAsBase64 asks for. They come
 * back as base64 inside the JSON, a third larger.
 */
export const BLOB_BATCH_BYTES = 4 * 1024 * 1024;
/** The largest contact photo Stalwart 1.0 takes by default (maxMediaSize). */
export const BLOB_LARGE_BYTES = 2 * 1024 * 1024;

/** What `getBlobsAsBase64` brought back. */
export interface BlobBatch {
  /** Contents as base64 by blobId, for every blob the server returned. */
  data: Map<string, string>;
  /** Blobs left unfetched because a request failed; they can still be downloaded one by one. */
  failed: string[];
}
