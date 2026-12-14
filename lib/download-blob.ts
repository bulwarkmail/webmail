/**
 * Starting a download through an `<a download>`, and when to revoke the
 * object URL it was started from.
 */

/**
 * Whether the browser may start a download long after the click: WebKit
 * (Safari, and every browser on iOS), the first time only after its "Allow
 * downloads" prompt. Chromium (also the desktop app) and Firefox start it
 * from a task the click queues, which runs once the page's current task is
 * done; Firefox loses the download when the URL is revoked before that.
 */
function downloadMayStartLater(): boolean {
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent ?? '';
  return /AppleWebKit/.test(agent) && !/Chrome\/|Chromium\/|Edg\//.test(agent);
}

/** Clicks a temporary `<a download>` for `url`. */
export function clickDownloadLink(url: string, filename: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

/**
 * Revokes an object URL a download was started from. Never in the click's
 * own task: in a zero timeout, or after a minute in a browser that may start
 * the download later. `afterMs` sets another delay, 0 being the zero timeout.
 */
export function revokeAfterDownload(url: string, afterMs?: number): void {
  setTimeout(() => URL.revokeObjectURL(url), afterMs ?? (downloadMayStartLater() ? 60_000 : 0));
}

/**
 * An object URL to save `blob` from, typed application/octet-stream whatever
 * type the Blob carries: while that URL lives it can be loaded on its own
 * (the browser's downloads list keeps it as the file's address), and a
 * browser that ignores `download` opens it in the tab. Either way the browser
 * saves the file again rather than showing it as a page of the webmail's
 * origin.
 */
export function downloadObjectUrl(blob: Blob): string {
  return URL.createObjectURL(blob.type === 'application/octet-stream' ? blob : blob.slice(0, blob.size, 'application/octet-stream'));
}

/**
 * Saves a file the app made itself (an export, a calendar entry, settings) as
 * `filename`, with its own type: on an iPhone the type is what makes Safari
 * offer to add an event or a contact. Files from mail go through saveBlobAs
 * (lib/download-guard.ts), typed application/octet-stream.
 */
export function downloadBlob(blob: Blob, filename: string): void {
  if (typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  clickDownloadLink(url, filename);
  revokeAfterDownload(url);
}
