// @vitest-environment node
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { PSTFile } from 'pst-extractor';
import { walkPst, type PstItem } from '@/lib/mail-import/pst/items';
import { openPstSource } from '@/lib/mail-import/pst-source';
import { runImport } from '@/lib/mail-import/engine';
import { LOCAL_FILE_UNAVAILABLE } from '@/lib/desktop/local-import';
import { buildPstWorker } from '@/scripts/build-pst-worker.mjs';
import type { IJMAPClient, UploadedEmailImport } from '@/lib/jmap/client-interface';
import type { Mailbox } from '@/lib/jmap/types';

const FIXTURE = path.join(__dirname, 'fixtures', 'Outlook.pst');

/** Runs the worker's protocol in this thread over the real fixture. */
class FakeWorker {
  static instances: FakeWorker[] = [];
  static failWith: { code: string; message: string } | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  terminated = false;
  pulls: number[] = [];
  private items: Generator<PstItem> | null = null;
  constructor(readonly url: string) { FakeWorker.instances.push(this); }
  postMessage(msg: { type: string; skipBefore?: number; maxMessageBytes?: number; count?: number }) {
    queueMicrotask(() => {
      if (msg.type === 'open') {
        if (FakeWorker.failWith) { this.onmessage?.({ data: { type: 'error', ...FakeWorker.failWith } }); return; }
        const walk = walkPst(new PSTFile(fs.readFileSync(FIXTURE)), { skipBefore: msg.skipBefore ?? 0, maxMessageBytes: msg.maxMessageBytes ?? Infinity });
        this.items = walk.items;
        this.onmessage?.({ data: { type: 'opened', total: walk.total } });
      } else if (msg.type === 'pull') {
        this.pulls.push(msg.count ?? 1);
        for (let i = 0; i < (msg.count ?? 1); i++) {
          const next = this.items!.next();
          if (next.done) { this.onmessage?.({ data: { type: 'done' } }); return; }
          const item = next.value;
          const data = item.kind === 'message' ? { ...item, mime: item.mime.slice().buffer } : item;
          this.onmessage?.({ data: { type: 'item', item: data, fraction: 0.5 } });
        }
      }
    });
  }
  terminate() { this.terminated = true; }
}

afterEach(() => {
  FakeWorker.instances = [];
  FakeWorker.failWith = null;
  vi.unstubAllGlobals();
});

const box = (id: string, name: string, extra: Partial<Mailbox> = {}): Mailbox => ({
  id, name, sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0, isSubscribed: true,
  myRights: {} as Mailbox['myRights'], ...extra,
});

function fakeClient() {
  const imported: Array<UploadedEmailImport & { text: string }> = [];
  const blobs = new Map<string, string>();
  const created: string[] = [];
  let n = 0;
  const client = {
    getCapabilities: () => ({ 'urn:ietf:params:jmap:core': { maxConcurrentUpload: 4 } }),
    getMaxConcurrentRequests: () => 4,
    getMaxSizeUpload: () => 50_000_000,
    getMailboxes: async () => [box('in', 'Inbox', { role: 'inbox' }), box('sent', 'Sent Items', { role: 'sent' })],
    createMailbox: async (name: string) => { created.push(name); return box(`c${created.length}`, name); },
    uploadBlob: async (f: File) => { const id = `b${n++}`; blobs.set(id, await f.text()); return { blobId: id, size: f.size, type: f.type }; },
    importUploadedEmails: async (entries: UploadedEmailImport[]) => entries.map((e) => {
      imported.push({ ...e, text: blobs.get(e.blobId)! });
      return { id: `e${imported.length}` };
    }),
  } as unknown as IJMAPClient;
  return { client, imported, created };
}

describe('openPstSource', () => {
  it('imports a PST into its own folders: Inbox and Sent Items into the account\'s, with read state', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const { client, imported, created } = fakeClient();
    const file = new File([fs.readFileSync(FIXTURE)], 'Outlook.pst');
    const result = await runImport({
      client, accountId: 'acc', targetMailboxId: null, keepFolders: true,
      files: [{ file, format: 'pst' }], scope: 's', resume: false, signal: new AbortController().signal,
      onProgress: () => {}, openPst: openPstSource, sleep: async () => {}, reportEveryMs: 0,
    });
    expect(result.phase).toBe('done');
    expect(result.imported).toBe(14);
    expect(result.skipped).toEqual({ contact: 1, calendar: 1, embedded: 4 });
    // No folder was created: both exist with their special roles.
    expect(created).toEqual([]);
    const byBox = imported.reduce<Record<string, number>>((acc, e) => { const k = Object.keys(e.mailboxIds)[0]; acc[k] = (acc[k] ?? 0) + 1; return acc; }, {});
    expect(byBox).toEqual({ in: 8, sent: 6 });
    expect(imported.filter((e) => !e.keywords.$seen)).toHaveLength(2);
    expect(imported.every((e) => typeof e.receivedAt === 'string' && e.receivedAt.startsWith('2011-06-2'))).toBe(true);
    // The worker is asked for a few messages at a time, never the whole file at once.
    expect(Math.max(...FakeWorker.instances[0].pulls)).toBeLessThanOrEqual(4);
    expect(FakeWorker.instances[0].terminated).toBe(true);
  });

  it('gives up on a worker that stops answering (killed for memory sends no error)', async () => {
    class SilentWorker {
      onmessage: unknown = null;
      onerror: unknown = null;
      terminated = false;
      postMessage() {}
      terminate() { this.terminated = true; }
    }
    vi.stubGlobal('Worker', SilentWorker);
    const source = openPstSource(new File(['!BDN'], 'x.pst'), { skipBefore: 0, maxMessageBytes: 1e9 }, { watchdogMs: 30 });
    await expect(source.next()).rejects.toMatchObject({ name: 'PstReadError', code: 'unreadable' });
  });

  it('turns a worker error into a coded failure', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    FakeWorker.failWith = { code: 'encrypted', message: 'PSTFile::open PST is encrypted' };
    const { client } = fakeClient();
    const result = await runImport({
      client, accountId: 'acc', targetMailboxId: 'in', keepFolders: false,
      files: [{ file: new File(['!BDN'], 'x.pst'), format: 'pst' }], scope: 's', resume: false, signal: new AbortController().signal,
      onProgress: () => {}, openPst: openPstSource, sleep: async () => {},
    });
    expect(result.phase).toBe('failed');
    expect(result.error).toMatch(/^pst:encrypted:/);
    expect(FakeWorker.instances[0].terminated).toBe(true);
  });
});

describe('a PST the desktop app reads from disk', () => {
  const intact = fs.readFileSync(FIXTURE);
  let bytes = intact;
  let script: vm.Script;
  /** The status a read of the file gets, by how many went before it. */
  let answer: (read: number) => number = () => 206;
  let reads = 0;

  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pst-worker-'));
    try {
      await buildPstWorker({ outfile: path.join(dir, 'worker.js') });
      script = new vm.Script(fs.readFileSync(path.join(dir, 'worker.js'), 'utf8'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  class DiskRequest {
    status = 0;
    response: ArrayBuffer | null = null;
    private range = [0, 0];
    open() {}
    setRequestHeader(_: string, value: string) { this.range = value.replace('bytes=', '').split('-').map(Number); }
    send() {
      this.status = this.range.every(Number.isInteger) && this.range.length === 2 && this.range[0] < bytes.length ? answer(reads++) : 416;
      if (this.status === 206) this.response = new Uint8Array(bytes.subarray(this.range[0], this.range[1] + 1)).buffer;
    }
  }

  /** The built worker in a context of its own. */
  class BuiltWorker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    private alive = true;
    private readonly scope: { onmessage?: (e: { data: unknown }) => void };
    constructor() {
      this.scope = vm.createContext({
        XMLHttpRequest: DiskRequest, TextDecoder, TextEncoder, crypto, btoa, atob,
        postMessage: (data: unknown) => queueMicrotask(() => { if (this.alive) this.onmessage?.({ data }); }),
      });
      script.runInContext(this.scope);
    }
    postMessage(data: unknown) { queueMicrotask(() => { if (this.alive) this.scope.onmessage?.({ data }); }); }
    terminate() { this.alive = false; }
  }

  async function importFile(client: IJMAPClient, name: string, resume = false) {
    vi.stubGlobal('Worker', BuiltWorker);
    reads = 0;
    const waits: number[] = [];
    const file = { name, size: bytes.length, lastModified: 1, rangeUrl: 'bulwark-import://file' } as unknown as File;
    const result = await runImport({
      client, accountId: 'acc', targetMailboxId: null, keepFolders: true,
      files: [{ file, format: 'pst' }], scope: 's', resume, signal: new AbortController().signal, onProgress: () => {},
      openPst: (f, options) => openPstSource(f, options, { sleep: async (ms) => { waits.push(ms); } }),
      sleep: async () => {}, reportEveryMs: 0,
    });
    return { result, waits };
  }

  // The boundaries differ from one worker to the next.
  const texts = (imported: Array<{ text: string }>) => imported.map((e) => e.text.replace(/=_bulwark_\w+/g, '=_')).sort();

  async function whole() {
    answer = () => 206;
    const { client, imported } = fakeClient();
    const { result } = await importFile(client, 'whole.pst');
    expect(result.phase).toBe('done');
    expect(imported).toHaveLength(14);
    return { all: texts(imported), pages: reads };
  }

  it('goes on by itself after a read that failed for a moment, with every message once and whole', async () => {
    const { all, pages } = await whole();
    for (const at of [0, Math.floor(pages / 2), pages - 1]) {
      answer = (read) => (read === at ? 503 : 206);
      const { client, imported } = fakeClient();
      const { result, waits } = await importFile(client, `moment-${at}.pst`);
      expect(result.phase).toBe('done');
      expect(result.skipped).toEqual({ contact: 1, calendar: 1, embedded: 4 });
      expect(waits).toEqual([1000]);
      expect(texts(imported)).toEqual(all);
    }
  });

  it('goes on past a damaged block, which is no reason to stop', async () => {
    const { all } = await whole();
    // The leaf entries of the block tree: where each block starts, from byte 8 on.
    const pointers: number[] = [];
    const walk = (page: number) => {
      for (let i = 0; i < intact[page + 488]; i++) {
        const entry = page + i * intact[page + 490];
        if (intact[page + 491] > 0) walk(Number(intact.readBigUInt64LE(entry + 16)));
        else pointers.push(entry + 8);
      }
    };
    walk(Number(intact.readBigUInt64LE(240)));
    try {
      for (const offset of [BigInt(-1000), BigInt(intact.length + 1_000_000)]) {
        bytes = Buffer.from(intact);
        bytes.writeBigInt64LE(offset, pointers[96]);
        const { client, imported } = fakeClient();
        const { result } = await importFile(client, `damaged${offset}.pst`);
        expect(result.phase).toBe('done');
        expect(texts(imported)).not.toEqual(all);
        expect(imported.length).toBeGreaterThanOrEqual(10);
      }
    } finally {
      bytes = intact;
    }
  });

  it('stops when the file stays unreadable, and the next import brings what is left', async () => {
    const { all, pages } = await whole();
    const { client, imported } = fakeClient();
    answer = (read) => (read >= Math.floor(pages / 2) ? 404 : 206);
    const first = await importFile(client, 'gone.pst');
    expect(first.result).toMatchObject({ phase: 'failed', error: LOCAL_FILE_UNAVAILABLE });
    expect(first.waits).toEqual([]);
    expect(imported.length).toBeLessThan(14);
    answer = () => 206;
    const second = await importFile(client, 'gone.pst', true);
    expect(second.result.phase).toBe('done');
    expect(texts(imported)).toEqual(all);
  });
});
