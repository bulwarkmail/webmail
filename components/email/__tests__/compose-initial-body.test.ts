import { describe, expect, it } from 'vitest';
import { buildInitialBody } from '../compose-initial-body';

describe('the HTML quote in a fresh composer', () => {
  it.each(['reply', 'replyAll', 'forward'] as const)('keeps app-host resources out of a %s in both remote-content modes', (mode) => {
    const htmlBody = [
      '<img src="/local-image"><img src="c id:/../local-image">',
      `<img src="http://${location.hostname}/local-image">`,
      '<img srcset="data:image/png;base64,AA 1x, /local-image 2x">',
      '<div style="background:url(/local-image)">Original</div>',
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
      expect(body).not.toContain('local-image');
      expect(body).toContain('Original');
      expect(body).toContain('data-cid="picture"');
      expect(body).toContain('https://images.example/logo');
      expect(body).toContain('https://site.example/page');
    }
  });
});
