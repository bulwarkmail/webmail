import type JSZip from 'jszip';

// internalStream is part of JSZip's API but missing from its typings.
interface ZipStream {
  on(event: 'data', cb: (chunk: Uint8Array) => void): ZipStream;
  on(event: 'error', cb: (err: Error) => void): ZipStream;
  on(event: 'end', cb: () => void): ZipStream;
  pause(): ZipStream;
  resume(): ZipStream;
}

export class ZipEntryTooLargeError extends Error {}

/**
 * Inflate one entry, stopping as soon as it passes `maxBytes`. The sizes in
 * the ZIP headers are whatever the author wrote; counting the inflated bytes
 * is what stops a ZIP bomb.
 */
export function inflateEntry(entry: JSZip.JSZipObject, maxBytes: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const stream = (entry as unknown as { internalStream(type: 'uint8array'): ZipStream }).internalStream('uint8array');
    stream
      .on('data', (chunk) => {
        if (total > maxBytes) return;
        total += chunk.byteLength;
        if (total > maxBytes) {
          stream.pause();
          reject(new ZipEntryTooLargeError());
          return;
        }
        chunks.push(chunk);
      })
      .on('error', reject)
      .on('end', () => {
        if (total > maxBytes) return;
        const out = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          out.set(chunk, offset);
          offset += chunk.byteLength;
        }
        resolve(out);
      })
      .resume();
  });
}
