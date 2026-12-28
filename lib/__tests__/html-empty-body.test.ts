import { describe, expect, it } from 'vitest';
import { isHtmlBodyEffectivelyEmpty } from '../html-empty-body';


describe('pictures hidden by their style', () => {
  it.each(['display:none', 'width:1px;height:1px', 'max-height: 0; overflow:hidden', 'visibility: hidden'])('reads a body with only an image of %s as empty', (style) => {
    expect(isHtmlBodyEffectivelyEmpty(`<p>&nbsp;</p><img src="https://t.example/p.gif" style="${style}">`)).toBe(true);
  });
  it.each(['width:100px', 'border-width:1px', 'width:10%'])('keeps a body with an image of %s', (style) => {
    expect(isHtmlBodyEffectivelyEmpty(`<img src="cid:a" style="${style}">`)).toBe(false);
  });
});

describe('isHtmlBodyEffectivelyEmpty', () => {
  it('takes the body Outlook writes around an empty message as empty', () => {
    expect(isHtmlBodyEffectivelyEmpty(
      '<html><head><STYLE type="text/css"><!-- p.MsoNormal { margin: 0 } --></STYLE><style>a{color:red}</style></head>'
      + '<body lang="EN-GB"><p class="MsoNormal">&nbsp;</p>\r\n<p>&#160;<br></p></body></html>',
    )).toBe(true);
    expect(isHtmlBodyEffectivelyEmpty('')).toBe(true);
  });

  it('sees a picture without text, but no tracking pixel', () => {
    expect(isHtmlBodyEffectivelyEmpty('<html><body><p>&nbsp;</p><IMG alt="" src="cid:photo"></body></html>')).toBe(false);
    expect(isHtmlBodyEffectivelyEmpty('<html><body><img src="https://t.example/p.gif" width="1" height="1"></body></html>')).toBe(true);
  });

  it('sees text, also next to brackets that are no tags', () => {
    expect(isHtmlBodyEffectivelyEmpty('<style>p{}</style><p>Hello</p>')).toBe(false);
    expect(isHtmlBodyEffectivelyEmpty('<p></p><>')).toBe(false);
    expect(isHtmlBodyEffectivelyEmpty('<br>1 < 2')).toBe(false);
    // A style block that never closes is not taken out: its text counts.
    expect(isHtmlBodyEffectivelyEmpty('<style>p{}')).toBe(false);
  });
});
