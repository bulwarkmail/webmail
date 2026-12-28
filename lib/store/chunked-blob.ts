/**
 * `start` and the stored chunks after it as one Blob of `start`'s type.
 * `chunk` reads chunk n, undefined past the last. Each step only refers to
 * the last Blob, so one chunk at a time is in the worker's memory.
 */
export function withChunks(start: Blob, chunk: (seq: number) => { data: Uint8Array } | undefined): Blob {
  let blob = start;
  for (let seq = 0; ; seq += 1) {
    const next = chunk(seq);
    if (!next) return blob;
    blob = new Blob([blob, next.data as BlobPart], { type: start.type });
  }
}
