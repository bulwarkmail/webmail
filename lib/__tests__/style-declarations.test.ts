/**
 * The scan reads a style attribute as CSS Syntax 3 does. Each case is
 * `prefix` + `url(x/*);"*` + `/);b:url(y)`: where the browser reads `url(`
 * as a url, `/*` is part of the address and the rest is a string; where it
 * reads a unit, a hash or another function, `/*` starts a comment and
 * `b:url(y)` is a declaration of its own. Expected readings worked out
 * from the spec, by hand.
 */
import { describe, expect, it } from 'vitest';
import { scanDeclarations } from '../style-declarations';

const TAIL = 'url(x/*);"*/);b:url(y)';

/** Whether `b:url(y)` comes out as a declaration of its own. */
function tailIsLive(prefix: string): boolean {
  return scanDeclarations(`a:${prefix}${TAIL}`).some((d) => d.property === 'b' && d.urls.includes('y'));
}

describe('scanning a style as the browser does', () => {
  it('reads url( as a url after a character that ends the token before it', () => {
    for (const prefix of ['', ' ', '\t', '+', '.', '*', ',', ':', '=', '>', '<', '?', '^', '|', '~', '(', '[', '{', '/', '/**/', '!', '$', '&', '1%', '-->', '<!--']) {
      expect(tailIsLive(prefix), JSON.stringify(prefix)).toBe(false);
      expect(scanDeclarations(`a:${prefix}${TAIL}`)[0].urls, JSON.stringify(prefix)).toContain('x/*');
    }
  });

  it('reads a unit, a hash, a longer name or an at-keyword where something runs into url', () => {
    // Numbers and dimensions (4.3.3), hashes (4.3.4), names (4.3.11),
    // at-keywords, an escaped backslash: none of them leaves a url token.
    for (const prefix of ['1', '9', '.5', '-1', '+1', '1e3', '1e', '#', '##', '-', '--', '_', 'x', 'u', 'é', '\u00a0', '@', String.raw`\\`, String.raw`\31 `]) {
      expect(tailIsLive(prefix), JSON.stringify(prefix)).toBe(true);
    }
  });

  it('reads a quote before url as the start of a string', () => {
    for (const prefix of ['"', "'"]) expect(tailIsLive(prefix), prefix).toBe(prefix === '"');
  });

  it('decodes an escaped url name and still reads it as a url', () => {
    expect(scanDeclarations(String.raw`a:\75 rl(x)`)[0].urls).toEqual(['x']);
    expect(scanDeclarations(String.raw`a:1\75 rl(x/*);"*/);b:url(y)`).some((d) => d.urls.includes('y'))).toBe(true);
  });
});
