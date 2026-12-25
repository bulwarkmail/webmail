import { toast } from '@/stores/toast-store';
import type { BlobFetchOptions } from '@/lib/jmap/core/blobs';

/**
 * How long a download runs before its toast appears: most attachments
 * arrive sooner, and a toast that only flashes by says nothing.
 */
export const DOWNLOAD_PROGRESS_DELAY_MS = 1000;

export interface DownloadProgressLabels {
  title: string;
  /** The file's name, shown with the percentage as the upload toast does. */
  name: string;
  cancel: string;
}

/**
 * Runs a download with a progress toast that can cancel it. An attachment
 * is saved only once all of it is in, so a large one over a slow line
 * showed nothing for a minute or more, and people clicked again and
 * started the same download several times.
 */
export async function withDownloadProgress<T>(
  labels: DownloadProgressLabels,
  download: (transfer: Required<BlobFetchOptions>) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let toastId: string | null = null;
  let progress: number | null = 0;
  const message = () => progress === null ? labels.name : `${labels.name} · ${Math.round(progress * 100)}%`;
  const timer = setTimeout(() => {
    toastId = toast.progress(labels.title, {
      message: message(),
      progress,
      action: { label: labels.cancel, onClick: () => controller.abort() },
    });
  }, DOWNLOAD_PROGRESS_DELAY_MS);
  try {
    return await download({
      signal: controller.signal,
      onProgress: (loaded, total) => {
        // Whole percents: the bytes come in thousands of chunks.
        const next = total ? Math.floor((loaded / total) * 100) / 100 : null;
        if (next === progress) return;
        progress = next;
        if (toastId) toast.update(toastId, { progress, message: message() });
      },
    });
  } catch (error) {
    // Cancelled while the body came in, the fetch can fail as a network
    // error ("Failed to fetch") rather than an AbortError.
    if (controller.signal.aborted) throw new DOMException('Download cancelled', 'AbortError');
    throw error;
  } finally {
    clearTimeout(timer);
    if (toastId) toast.dismiss(toastId);
  }
}

/** The download was stopped from its toast, or the folder picker was closed. */
export function isDownloadCancelled(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}
