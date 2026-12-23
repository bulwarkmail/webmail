/**
 * What an untrusted plugin's frame may reach by itself: nothing. Its network
 * is `api.http.*` and `api.proxy.*`, which the host checks against the
 * manifest and the permissions the user saw.
 *
 * Three rules together, because no single one covers every browser:
 *
 *  - the document's own headers (proxy.ts): a Content-Security-Policy, and a
 *    Connection-Allowlist, which Chromium 152 and later applies to what a CSP
 *    leaves out: navigations, prerendering, preconnects and WebRTC;
 *  - a second Content-Security-Policy, added here once the runtime's own code
 *    is loaded and before any of the plugin's runs. A page can add policies
 *    but never take one back. This one knows no nonce, so scripts load only
 *    from the sandbox's own files, and a frame the plugin makes inside this
 *    one inherits it and runs no script at all;
 *  - WebRTC, which no Content-Security-Policy covers, is taken out of the
 *    window. A frame inside this one has an origin of its own, so its copy is
 *    out of reach, and by the rule above no script runs there to use it.
 *
 * Workers from a blob keep working; they inherit the policy and have no WebRTC.
 */
import { sanitizeFrameOrigins } from '../extension-origins';

const PEER_CONNECTION_NAMES = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection'];

/** The folder the runtime's script came from, as a CSP source. */
function ownFiles(): string {
  const src = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;
  try {
    const folder = new URL('.', src);
    if (folder.protocol === 'https:' || folder.protocol === 'http:') {
      return `${folder.origin}${folder.pathname}`.replace(/[;,]/g, (c) => encodeURIComponent(c));
    }
  } catch { /* no script element: a test that renders the runtime itself */ }
  return "'self'";
}

/** The policy for a plugin that may embed `frameOrigins` (its manifest's). */
export function pluginFramePolicy(own: string, frameOrigins: unknown): string {
  return [
    `default-src 'none'`,
    `script-src ${own} 'unsafe-eval'`,
    `style-src ${own} 'unsafe-inline'`,
    `img-src 'self' data: blob:`,
    `font-src 'self' data:`,
    `media-src 'self' blob:`,
    `worker-src blob:`,
    `frame-src ${['blob:', ...sanitizeFrameOrigins(frameOrigins)].join(' ')}`,
    `base-uri 'none'`,
    `form-action 'none'`,
  ].join('; ');
}

/** Call once, right before the plugin's bundle runs. */
export function closeFrameNetwork(frameOrigins: unknown): void {
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = pluginFramePolicy(ownFiles(), frameOrigins);
  document.head.appendChild(meta);
  for (const name of PEER_CONNECTION_NAMES) {
    if (!(name in window)) continue;
    // Not only deleted: a later look at the name finds nothing to restore.
    Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false });
  }
}
