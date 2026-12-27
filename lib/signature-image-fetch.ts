import { apiFetch } from '@/lib/browser-navigation';
import { bytesToBase64 } from '@/lib/base64url';
import { IS_LITE } from '@/lib/lite';
import { noThirdPartyTraffic } from '@/lib/third-party-mode';

/** A few messages sent in a row share one fetch; a picture replaced online is in the next ones. */
const KEEP_MS = 5 * 60_000;
const kept = new Map<string, { image: Promise<string>; until: number }>();

/**
 * Whether signature pictures can be embedded: not in Lite, which has no
 * /api/inline-image, and not on a server that contacts no outside host. They
 * then go out as the links they are.
 */
export function canEmbedSignatureImages(): boolean {
  return !IS_LITE && !noThirdPartyTraffic();
}

/** The picture behind a signature's address as a data: URI, fetched by the server: the browser can't read one on another site. */
export function fetchSignatureImage(url: string): Promise<string> {
  if (!canEmbedSignatureImages()) return Promise.reject(new Error('Signature images are not fetched here'));
  const now = Date.now();
  for (const [key, { until }] of kept) if (until <= now) kept.delete(key);
  const known = kept.get(url);
  if (known) return known.image;

  const image = apiFetch('/api/inline-image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  }).then(async (res) => {
    if (!res.ok) throw new Error(`Signature image ${url} answered ${res.status}`);
    return `data:${res.headers.get('Content-Type')};base64,${bytesToBase64(new Uint8Array(await res.arrayBuffer()))}`;
  });
  image.catch(() => kept.delete(url));
  kept.set(url, { image, until: now + KEEP_MS });
  return image;
}
