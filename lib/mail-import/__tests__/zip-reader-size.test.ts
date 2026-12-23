// The sizes in a ZIP's headers are whatever its author wrote, and deflate
// expands about a thousand times. Reading an entry must not unpack more than
// its caller can take: the test counts the bytes the inflater hands out and
// the size of the pieces a stream yields, not memory or time.
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Bytes that came out of the inflater since the last reset. */
const unpacked = vi.hoisted(() => ({ bytes: 0 }));

vi.mock('fflate', async (importOriginal) => {
  const real = await importOriginal<typeof import('fflate')>();
  type Handler = (chunk: Uint8Array, final: boolean) => void;
  class CountingInflate extends real.Inflate {
    constructor(...args: unknown[]) {
      super(...(args as []));
      let handler = this.ondata as Handler | undefined;
      Object.defineProperty(this, 'ondata', {
        configurable: true,
        get: () => (chunk: Uint8Array, final: boolean) => { unpacked.bytes += chunk.length; handler?.(chunk, final); },
        set: (next: Handler) => { handler = next; },
      });
    }
  }
  return {
    ...real,
    Inflate: CountingInflate,
    inflateSync: ((data: Uint8Array, opts?: never) => {
      const out = real.inflateSync(data, opts);
      unpacked.bytes += out.length;
      return out;
    }) as typeof real.inflateSync,
  };
});

import { zipSync } from 'fflate';
import { listZipEntries, readZipEntry, streamZipEntry } from '@/lib/mail-import/zip-reader';
import { zipSource, type ImportItem } from '@/lib/mail-import/sources';

const MB = 1024 * 1024;

/** A ZIP whose one entry is `size` zero bytes: about a thousandth of that on disk. */
function highlyCompressed(name: string, size: number): Uint8Array {
  return zipSync({ [name]: new Uint8Array(size) }, { level: 9 });
}

/** Rewrites the sizes the central directory and the local header declare for the first entry. */
function declareSize(zip: Uint8Array, size: number): Uint8Array {
  const out = zip.slice();
  const view = new DataView(out.buffer);
  for (let at = 0; at + 4 <= out.length; at++) {
    const sig = view.getUint32(at, true);
    if (sig === 0x04034b50) view.setUint32(at + 22, size, true); // local header: uncompressed size
    if (sig === 0x02014b50) view.setUint32(at + 24, size, true); // central directory: uncompressed size
  }
  return out;
}

beforeEach(() => { unpacked.bytes = 0; });

describe('a ZIP entry that unpacks to more than it says', () => {
  it('streamZipEntry hands out pieces of about the chunk size, not the whole entry at once', async () => {
    const zip = highlyCompressed('Inbox.mbox', 256 * MB); // about 250 KB as a file
    expect(zip.length).toBeLessThan(MB);
    const file = new Blob([zip as BlobPart]);
    const [entry] = await listZipEntries(file);
    let largest = 0;
    for await (const chunk of streamZipEntry(file, entry)) {
      largest = Math.max(largest, chunk.length);
      if (largest > 16 * MB) break;
    }
    // The caller asked for 1 MB pieces; 16 MB leaves room for one deflate step.
    expect(largest).toBeLessThanOrEqual(16 * MB);
  }, 120_000);

  it('readZipEntry stops unpacking near the size the entry declares', async () => {
    // Says 100 bytes, unpacks to 64 MB.
    const zip = declareSize(highlyCompressed('mail.eml', 64 * MB), 100);
    const file = new Blob([zip as BlobPart]);
    const [entry] = await listZipEntries(file);
    expect(entry.size).toBe(100);
    unpacked.bytes = 0;
    await expect(readZipEntry(file, entry)).rejects.toThrow();
    expect(unpacked.bytes).toBeLessThanOrEqual(16 * MB);
  }, 120_000);

  it('the import skips such a message without unpacking it', async () => {
    const zip = declareSize(highlyCompressed('mail.eml', 64 * MB), 100);
    const file = new File([zip as BlobPart], 'export.zip');
    unpacked.bytes = 0;
    const items: ImportItem[] = [];
    for await (const item of zipSource(file, { maxMessageBytes: 50 * MB, skipBefore: 0 })) items.push(item);
    expect(items.map((i) => i.kind)).toEqual(['skipped']);
    expect(unpacked.bytes).toBeLessThanOrEqual(16 * MB);
  }, 120_000);

  // Control: an honest entry is read whole.
  it('still reads an entry whose size is what it says', async () => {
    const text = new TextEncoder().encode('From: a@example.org\r\nSubject: Hello\r\n\r\nHi.\r\n'.repeat(200));
    const file = new Blob([zipSync({ 'mail.eml': text }, { level: 9 }) as BlobPart]);
    const [entry] = await listZipEntries(file);
    const data = await readZipEntry(file, entry);
    expect(data.length).toBe(text.length);
    expect(unpacked.bytes).toBe(text.length);
  });

  it('refuses an entry larger than the caller takes, without reading it', async () => {
    const file = new Blob([highlyCompressed('mail.eml', 4 * MB) as BlobPart]);
    const [entry] = await listZipEntries(file);
    unpacked.bytes = 0;
    await expect(readZipEntry(file, entry, MB)).rejects.toThrow();
    expect(unpacked.bytes).toBe(0);
    expect(await readZipEntry(file, entry, 4 * MB)).toHaveLength(4 * MB);
  });

  it('refuses an entry that holds less than it says', async () => {
    const file = new Blob([declareSize(highlyCompressed('mail.eml', 1000), 1001) as BlobPart]);
    const [entry] = await listZipEntries(file);
    await expect(readZipEntry(file, entry)).rejects.toThrow();
  });

  it('reads a stored entry as long as it is in the file', async () => {
    const text = new TextEncoder().encode('From: a@example.org\r\n\r\nHi.\r\n');
    const file = new Blob([zipSync({ 'mail.eml': text }, { level: 0 }) as BlobPart]);
    const [entry] = await listZipEntries(file);
    expect(Array.from(await readZipEntry(file, entry, 1000))).toEqual(Array.from(text));
    await expect(readZipEntry(file, entry, 10)).rejects.toThrow();
  });

  it('gives the messages of an mbox up to the size it says, and names it in the summary', async () => {
    const message = (n: number) => `From a@example.org Tue May  5 10:11:12 2020\nSubject: ${n}\n\nHi\n\n`;
    const text = new TextEncoder().encode(Array.from({ length: 5 }, (_, i) => message(i)).join('') + ' '.repeat(40 * MB));
    const whole = zipSync({ 'Inbox.mbox': text }, { level: 9 });
    const read = async (zip: Uint8Array) => {
      const kinds: string[] = [];
      const options = { maxMessageBytes: 50 * MB, skipBefore: 0 };
      for await (const item of zipSource(new File([zip as BlobPart], 'export.zip'), options)) kinds.push(item.kind);
      return kinds;
    };
    expect(await read(whole)).toEqual(Array(5).fill('message'));
    unpacked.bytes = 0;
    expect((await read(declareSize(whole, 1000))).at(-1)).toBe('skipped');
    expect(unpacked.bytes).toBeLessThanOrEqual(17 * MB);
  }, 120_000);
});
