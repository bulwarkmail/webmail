/**
 * Byte-level progress for staged-attachment uploads, keyed by the staged file
 * id the composer hands to `onBeforeBlobUpload`.
 *
 * The composer cannot observe a plugin's own transfer directly: a plugin that
 * offloads an attachment (see `isExternalAttachmentResult`) uploads the bytes
 * itself via `api.http.post`, and the File it holds is a structured clone from
 * the sandbox boundary, so object identity can't correlate that request back
 * to an attachment. The staged file id can: the composer generated it, handed
 * it to the hook, and the plugin passes it back via `progressFileId` on the
 * post options. The host counts the bytes (see `doHttpPost`) and reports them
 * here; the composer subscribes before running the hook.
 *
 * A plugin that uploads in pieces of its own (chunks to Nextcloud) reports
 * through `upfiles.progress` instead, and learns whether the file is still
 * wanted. Its reports also keep its `onBeforeBlobUpload` call alive: a file of
 * some gigabytes takes longer than any fixed budget.
 *
 * Progress never crosses into the sandbox. Reports for an id nobody listens to
 * are dropped, so a plugin sending noise for ids it was never handed reaches
 * nothing.
 */

/** Returns false once the user took the file out. */
export type UploadProgressListener = (loaded: number, total: number) => boolean | void;

const listeners = new Map<string, UploadProgressListener>();

/**
 * Subscribe to progress reports for one staged file id. Returns the
 * unsubscribe function. One listener per id: the composer owns the staged id,
 * nothing else has a reason to listen.
 */
export function onUploadProgress(fileId: string, listener: UploadProgressListener): () => void {
  listeners.set(fileId, listener);
  return () => {
    // Only clear our own registration, in case the id was re-registered.
    if (listeners.get(fileId) === listener) listeners.delete(fileId);
  };
}

/**
 * Report transferred bytes for a staged file id. No listener, no effect.
 * False when nobody waits for the file any more.
 */
export function reportUploadProgress(fileId: string, loaded: number, total: number): boolean {
  const listener = listeners.get(fileId);
  if (!listener) return false;
  if (!Number.isFinite(loaded) || !Number.isFinite(total)) return true;
  return listener(loaded, total) !== false;
}

/** The hook whose budget starts over with each report. */
export const UPLOAD_HOOK = 'onBeforeBlobUpload';

const lastReports = new Map<string, number>();

/** A plugin reported progress for a file the composer still waits for. */
export function noteUploadReport(pluginId: string): void {
  lastReports.set(pluginId, Date.now());
}

/** How long ago the plugin last reported; Infinity when it never did. */
export function sinceUploadReport(pluginId: string): number {
  const last = lastReports.get(pluginId);
  return last === undefined ? Infinity : Date.now() - last;
}
