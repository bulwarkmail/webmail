// @vitest-environment node
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { localCollection } from '../local';

// Two containers on one data volume during an update are two processes
// writing the same files: an update in one must not lose an update in the
// other (#2256).

const WRITER = path.join(__dirname, 'store-writer.mjs');
const PER_WRITER = 150;

let dir: string;
let bundleDir: string;
let bundle: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

beforeAll(async () => {
  bundleDir = mkdtempSync(path.join(tmpdir(), 'bw-lock-bundle-'));
  bundle = path.join(bundleDir, 'local.mjs');
  await build({ entryPoints: [path.join(__dirname, '..', 'local.ts')], bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'silent' });
});
afterAll(() => rmSync(bundleDir, { recursive: true, force: true }));

function startWriter(id: string): Promise<{ go: () => void; done: Promise<void> }> {
  const child = spawn(process.execPath, [WRITER, bundle, dir, id, String(PER_WRITER)], { stdio: ['pipe', 'pipe', 'inherit'] });
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`writer exited with ${code}`))));
  });
  return new Promise((resolve, reject) => {
    child.stdout.once('data', () => resolve({ go: () => child.stdin.write('go\n'), done }));
    done.catch(reject);
  });
}

async function runTwoWriters(id: string): Promise<void> {
  const writers = await Promise.all([startWriter(id), startWriter(id)]);
  for (const writer of writers) writer.go();
  await Promise.all(writers.map((writer) => writer.done));
}

describe('local store across processes', () => {
  it('keeps every update when two processes change one document at once', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'bw-lock-'));
    await runTwoWriters('counter.json');
    expect(readFileSync(path.join(dir, 'counter.json'), 'utf8')).toBe(String(2 * PER_WRITER));
    expect(existsSync(path.join(dir, 'counter.json.write-lock'))).toBe(false);
  }, 30_000);

  it('takes over the lock of a process that died holding it, with one winner', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'bw-lock-'));
    const lock = path.join(dir, 'counter.json.write-lock');
    mkdirSync(lock);
    mkdirSync(path.join(lock, 'crashed-holder'));
    const old = new Date(Date.now() - 60 * 60 * 1000);
    utimesSync(path.join(lock, 'crashed-holder'), old, old);
    const started = Date.now();
    await runTwoWriters('counter.json');
    expect(readFileSync(path.join(dir, 'counter.json'), 'utf8')).toBe(String(2 * PER_WRITER));
    expect(existsSync(lock)).toBe(false);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 30_000);

  it('waits for a lock another process holds', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'bw-lock-'));
    const lock = path.join(dir, 'doc.json.write-lock');
    mkdirSync(lock);
    mkdirSync(path.join(lock, 'live-holder'));
    const docs = localCollection('lock-test', { local: { dir: () => dir } });
    let finished = false;
    const write = docs.put('doc.json', 'new').then(() => (finished = true));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(finished).toBe(false);
    rmSync(lock, { recursive: true });
    await write;
    expect(readFileSync(path.join(dir, 'doc.json'), 'utf8')).toBe('new');
  });

  it('leaves lock folders out of the document list', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'bw-lock-'));
    const docs = localCollection('lock-test', { local: { dir: () => dir } });
    await docs.put('a.json', '1');
    mkdirSync(path.join(dir, 'b.json.write-lock'));
    mkdirSync(path.join(dir, 'b.json.write-lock', 'holder'));
    expect(await docs.list()).toEqual(['a.json']);
  });
});
