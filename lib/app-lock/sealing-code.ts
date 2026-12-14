/**
 * The X-Wing sealing code (lib/pqc/seal.ts and, where WebCrypto lacks X-Wing, noble's), which
 * loads on demand so it stays out of the boot chunks. Loaded whenever app lock is on (at a start,
 * when the app opens, when the lock is switched on) and kept for the page's life; a failed load is
 * tried again when the browser is back online.
 *
 * Who waits for it: a lock of a running page never does (it seals with P-256 instead); the lock at
 * a start, which has nothing else to do and nothing loaded yet, waits a little; a PIN change waits
 * longer and is refused without it. Nothing waits for it while holding the vault lock.
 *
 * Once loaded, the chunks that just loaded it are named to the service worker, which keeps them
 * for this build (public/sw.js, "Kept code"), so a start that is offline or on a network that
 * hangs still finds them.
 */

import { currentBuildId } from '@/lib/app-update';

export type Pqc = typeof import('@/lib/pqc/seal');

let loadedPqc: Pqc | null = null;
let sealingLoad: Promise<Pqc> | null = null;
let retryArmed = false;
let resolveLoaded: ((pqc: Pqc) => void) | null = null;
let loaded = new Promise<Pqc>((resolve) => {
  resolveLoaded = resolve;
});

/** The code, if it's here now. Never waits. */
export function sealingNow(): Pqc | null {
  return loadedPqc;
}

/** Resolves once the code has loaded, however many tries that takes. */
export function whenSealingLoaded(): Promise<Pqc> {
  return loaded;
}

/** Starts loading the code (once) and resolves with it, or with null when this try failed. */
export function preloadSealing(): Promise<Pqc | null> {
  if (loadedPqc) return Promise.resolve(loadedPqc);
  sealingLoad ??= loadAndKeep();
  return sealingLoad.catch(() => {
    sealingLoad = null;
    retryWhenOnline();
    return null;
  });
}

/** The code, waiting at most `ms` for it. */
export async function waitForSealing(ms: number): Promise<Pqc | null> {
  if (loadedPqc) return loadedPqc;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([preloadSealing(), new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

async function loadAndKeep(): Promise<Pqc> {
  const before = chunkUrls();
  const requests = watchChunkRequests();
  let pqc: Pqc;
  let imported: { at: number; scripts: Set<string> };
  try {
    pqc = await import('@/lib/pqc/seal');
    imported = { at: now(), scripts: chunkUrls() };
    // Makes noble load too, where WebCrypto lacks X-Wing: its chunk is named with the rest.
    await pqc.warmUp();
  } catch (error) {
    requests.stop();
    throw error;
  }
  loadedPqc = pqc;
  resolveLoaded?.(pqc);
  keepOffline(newChunks(before, imported, requests.stop(), pqc.nobleRequestedAt?.() ?? null));
  return pqc;
}

/**
 * Chunk requests that start from now until `stop`, in the order they started. An observer, not the
 * resource timing buffer: that holds 250 entries by default, and a page that made more requests
 * before (mail fetches count) has none left for these. A request that started earlier and ends
 * meanwhile (a boot chunk) isn't one of them.
 */
function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : 0;
}

function watchChunkRequests(): { stop: () => Array<{ url: string; start: number }> } {
  const startedAt = now();
  const seen = new Map<string, number>();
  const take = (entries: PerformanceEntryList) => {
    for (const entry of entries) if (entry.startTime >= startedAt && CHUNK.test(entry.name) && !seen.has(entry.name)) seen.set(entry.name, entry.startTime);
  };
  let observer: PerformanceObserver | null = null;
  try {
    if (typeof PerformanceObserver !== 'undefined') {
      observer = new PerformanceObserver((list) => take(list.getEntries()));
      observer.observe({ type: 'resource' });
    }
  } catch {
    observer = null;
  }
  return {
    stop: () => {
      if (observer) {
        take(observer.takeRecords());
        observer.disconnect();
        observer = null;
      }
      return [...seen].sort((a, b) => a[1] - b[1]).map(([url, start]) => ({ url, start }));
    },
  };
}

function retryWhenOnline(): void {
  if (retryArmed || typeof window === 'undefined') return;
  retryArmed = true;
  window.addEventListener('online', () => {
    retryArmed = false;
    void preloadSealing();
  }, { once: true });
}

const CHUNK = /\/_next\/static\/chunks\/[^?#]+\.js(?:[?#].*)?$/;

/** The chunk scripts on the page now: webpack adds a script element for each chunk it loads. */
function chunkUrls(): Set<string> {
  if (typeof document === 'undefined') return new Set();
  return new Set(Array.from(document.querySelectorAll('script[src]'), (script) => (script as HTMLScriptElement).src).filter((src) => CHUNK.test(src)));
}

/** An import asks for all its chunks at once: requests that start this close together are one import's. */
const BURST_MS = 5;

/**
 * The chunks the import loaded, whatever the build named them: scripts that weren't on the page
 * before it, and, for a runtime that takes its script elements off again, chunk requests made while
 * it ran. First the burst of requests the import itself started (the first chunk requests after it
 * was called), then the burst noble's import started during warm-up (where WebCrypto lacks X-Wing),
 * then the rest: chunks the page loaded meanwhile for itself come last, so the worker's cap never
 * drops the sealing code, however many there are.
 */
function newChunks(before: Set<string>, imported: { at: number; scripts: Set<string> }, requested: Array<{ url: string; start: number }>, nobleAt: number | null): string[] {
  const found = new Set<string>();
  const add = (url: string) => {
    if (!before.has(url)) found.add(url);
  };
  const burstFrom = (from: number) => {
    const first = requested.find(({ start }) => start >= from);
    if (first) for (const { url, start } of requested) if (start >= first.start && start <= first.start + BURST_MS) add(url);
  };
  if (requested.length > 0) burstFrom(requested[0].start);
  if (nobleAt !== null) burstFrom(nobleAt);
  for (const src of imported.scripts) add(src);
  for (const { url } of requested) add(url);
  for (const src of chunkUrls()) add(src);
  return [...found];
}

let keepMessage: { type: 'keep-code'; buildId: string; urls: string[] } | null = null;

/**
 * Names the chunks to the worker that controls the page, and again to each worker that takes over
 * later (a deploy's): the one before may have kept them where the new one doesn't look.
 */
function keepOffline(urls: string[]): void {
  if (urls.length === 0 || typeof navigator === 'undefined' || !navigator.serviceWorker) return;
  const first = keepMessage === null;
  keepMessage = { type: 'keep-code', buildId: currentBuildId(), urls };
  if (first) {
    try {
      navigator.serviceWorker.addEventListener?.('controllerchange', postKeep);
    } catch {
      // Named to the worker there is now, then.
    }
  }
  postKeep();
}

function postKeep(): void {
  try {
    if (keepMessage) navigator.serviceWorker?.controller?.postMessage(keepMessage);
  } catch {
    // No worker: the code loads from the network next time.
  }
}

/** Test only: the module as a new page has it. */
export function resetSealingCodeForTests(): void {
  loadedPqc = null;
  keepMessage = null;
  sealingLoad = null;
  loaded = new Promise<Pqc>((resolve) => {
    resolveLoaded = resolve;
  });
}
