/**
 * The browser closes an unclosed function at the end of a style, so an
 * image-set() without its `)` still names a picture: blocked mode takes it
 * out and counts it, as it does a closed one.
 */
import { describe, expect, it } from 'vitest';
import { sanitizeEmailBodyForIframe } from '../email-sanitization';

describe('an unclosed image-set() in blocked mode', () => {
  for (const style of [
    'background:-webkit-image-set("https://t.example/q" 1x',
    "background:image-set('https://t.example/q' 1x",
    'background:image-set(url(https://t.example/q) 1x',
    'color:red;background-image:-webkit-image-set("https://t.example/q" 1x, "https://t.example/r" 2x',
  ]) {
    it(style, () => {
      const { html, blockedExternalContent } = sanitizeEmailBodyForIframe(`<div style="${style.replace(/"/g, '&quot;')}">x</div>`, true);
      const div = document.createElement('div');
      div.innerHTML = html;
      expect(div.firstElementChild?.getAttribute('style') ?? '').not.toContain('t.example');
      expect(blockedExternalContent).toBe(true);
    });
  }
});
