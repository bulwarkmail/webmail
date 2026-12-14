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
    // A function left open inside it is closed at the end as well.
    'background-image:image-set("https://t.example/q" calc(2x',
    'background-image:-webkit-image-set("https://t.example/q" calc(1x',
    'background-image:image-set("https://t.example/q" type("image/png"',
    'background-image:image-set("https://t.example/q" calc(min(2x',
    // So is a string.
    'background-image:image-set("https://t.example/q',
    "background-image:image-set('a.png' 1x, 'https://t.example/q",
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

describe('a closed image-set() in blocked mode', () => {
  const sanitized = (style: string) => {
    const result = sanitizeEmailBodyForIframe(`<div style="${style.replace(/"/g, '&quot;')}">x</div>`, true);
    const div = document.createElement('div');
    div.innerHTML = result.html;
    return { kept: div.firstElementChild?.getAttribute('style') ?? '', blocked: result.blockedExternalContent };
  };

  it('ends at its own bracket, whatever its strings and nested functions hold', () => {
    const { kept, blocked } = sanitized('background-image:image-set("https://t.example/a)b" calc(1x * (1 + 1)));color:red');
    expect(kept).not.toContain('t.example');
    expect(kept.replace(/\s/g, '')).toContain('color:red');
    expect(blocked).toBe(true);
  });

  it('leaves one that names only attached pictures as it is', () => {
    const { kept, blocked } = sanitized('background-image:image-set("cid:a" 1x, url(cid:b) 2x);color:red');
    expect(kept).toContain('cid:a');
    expect(kept).toContain('cid:b');
    expect(blocked).toBe(false);
  });
});
