import { fetchConfig, getCachedConfig } from '@/hooks/use-config';
import { apiFetch } from '@/lib/browser-navigation';
import { bytesToBase64 } from '@/lib/base64url';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { getOutboxHooks } from '@/lib/offline/outbox-hooks';
import { IS_LITE } from '@/lib/lite';
import { noThirdPartyTraffic } from '@/lib/third-party-mode';

/** Only completed pictures are shared. Each send can stop its own requests. */
const KEEP_MS = 5 * 60_000;
const kept = new Map<string, { image: string; until: number }>();

/** A session started offline may reach its first send without the server settings. */
export async function loadSignatureImageConfig(): Promise<void> {
  if (!IS_LITE && !getCachedConfig()) await fetchConfig();
}

export function canEmbedSignatureImages(): boolean {
  return !IS_LITE && !noThirdPartyTraffic() && getCachedConfig()?.rememberMeEnabled === true;
}

export function reportSignatureLinks(): boolean {
  return !IS_LITE && (!getCachedConfig() || canEmbedSignatureImages());
}

export function deferSignatureImages(client: IJMAPClient | null): boolean {
  return !IS_LITE && (navigator.onLine === false || !!(client && getOutboxHooks()?.shouldQueue(client)));
}

/** Fetch through the server so the browser can read a picture on another site. */
export async function fetchSignatureImage(url: string, signal?: AbortSignal): Promise<string> {
  if (!getCachedConfig()) await loadSignatureImageConfig();
  if (!canEmbedSignatureImages()) throw new Error('Signature images are not fetched here');
  signal?.throwIfAborted();
  const now = Date.now();
  for (const [key, { until }] of kept) if (until <= now) kept.delete(key);
  const known = kept.get(url);
  if (known) return known.image;

  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, 3_000);
  try {
    const res = await apiFetch('/api/inline-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Signature image answered ${res.status}`);
    const type = res.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
    if (!type || !/^image\/(png|jpeg|gif|webp)$/.test(type)) throw new Error('Unknown picture type');
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.length) throw new Error('Empty picture');
    const image = `data:${type};base64,${bytesToBase64(bytes)}`;
    kept.set(url, { image, until: now + KEEP_MS });
    return image;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
