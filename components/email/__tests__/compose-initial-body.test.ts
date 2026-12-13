import { describe, expect, it } from 'vitest';
import { buildInitialBody } from '../compose-initial-body';

describe('the HTML quote in a fresh composer', () => {
  it.each(['reply', 'replyAll', 'forward'] as const)('keeps app-host resources out of a %s in both remote-content modes', (mode) => {
    const htmlBody = [
      '<img src="/local-image"><img src="c id:/../spaced-image">',
      `<img src="http://${location.hostname}/same-host-image">`,
      '<img srcset="data:image/png;base64,AA 1x, /candidate-image 2x">',
      '<div style="background:url(/local-background)">Original</div>',
      '<img src="cid:picture"><img src="https://images.example/logo">',
      '<a href="https://site.example/page">Page</a>',
    ].join('');
    for (const allowed of [true, false]) {
      const body = buildInitialBody({
        mode, plainTextMode: false, replyTo: { htmlBody },
        quoteHeader: { text: 'From', html: '<p>From</p>' },
        quoteRemoteAllowed: () => allowed,
        signature: { identity: null, separator: false, inNewMail: false, aboveQuote: false },
      });
      for (const resource of ['local-image', 'spaced-image', 'same-host-image', 'candidate-image', 'local-background']) {
        expect(body).not.toContain(resource);
      }
      const doc = new DOMParser().parseFromString(body, 'text/html');
      const quote = doc.querySelector('[data-quoted-html]')!;
      expect(quote.getAttribute('data-quoted-remote')).toBe(allowed ? 'allowed' : null);
      expect(quote.textContent).toContain('Original');
      expect(quote.querySelector('img[data-cid="picture"]')).not.toBeNull();
      expect(quote.querySelector('img[src="https://images.example/logo"]')).not.toBeNull();
      expect(quote.querySelector('a[href="https://site.example/page"]')).not.toBeNull();
    }
  });
});
