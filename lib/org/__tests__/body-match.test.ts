// @vitest-environment jsdom
// A forced disclaimer or signature counts as there only where the recipient can read it.
import { describe, expect, it } from 'vitest';
import { htmlCarriesDisclaimer, htmlCarriesSignature } from '../body-match';
import { disclaimerHtml } from '../outgoing';

const NOTICE = { html: '<p>Confidential notice</p>', text: 'Confidential notice', fields: [] } as never;
const BRAND = {
  html: '<table bgcolor="#003366"><tr><td style="font-size:0"><span style="font-size:12px;color:#ffffff">Jane Doe</span></td></tr><tr><td style="color:#888;font-size:8pt">ACME Ltd</td></tr></table><div style="display:none">x</div>',
  text: 'Jane Doe\nACME Ltd', fields: [],
} as never;

const unseen: Record<string, string> = {
  'display:none': '<div style="display:none">Confidential notice</div>',
  'inside something hidden': '<div style="display:none"><p style="display:block">Confidential notice</p></div>',
  'visibility:hidden': '<p style="visibility:hidden">Confidential notice</p>',
  'the hidden attribute': '<p hidden>Confidential notice</p>',
  'no size': '<p style="font-size:0">Confidential notice</p>',
  'a tiny size': '<p style="font-size:1px">Confidential notice</p>',
  'a tiny size around it': '<div style="font-size:1pt"><p>Confidential notice</p></div>',
  'a size relative to none around it': '<div style="font-size:0"><p style="font-size:1em">Confidential notice</p></div>',
  'a percentage of no size': '<div style="font-size:0"><p style="font-size:100%"><b style="font-size:larger">Confidential notice</b></p></div>',
  'a calculation on no size': '<div style="font-size:0"><p style="font-size:calc(1em + 0px)">Confidential notice</p></div>',
  'another relative unit on no size': '<div style="font-size:0"><p style="font-size:1cap">Confidential notice</p></div>',
  'sizes that shrink step by step': '<div style="font-size:0.4em"><p style="font-size:40%">Confidential notice</p></div>',
  'a tiny size in points': '<p style="font-size:4pt">Confidential notice</p>',
  'a calculation that comes to a tiny size': '<p style="font-size:calc(20px - 19px)">Confidential notice</p>',
  'the smaller of two sizes': '<p style="font-size:min(1px, 1em)">Confidential notice</p>',
  'a size from a variable': '<p style="--s:1px;font-size:var(--s)">Confidential notice</p>',
  'white on white': '<p style="color:#ffffff">Confidential notice</p>',
  'nearly white': '<p style="color:rgb(250, 250, 250)">Confidential notice</p>',
  'a font colour': '<p><font color="#ffffff">Confidential notice</font></p>',
  'the colour behind it': '<div style="background-color:#003366"><p style="color:#003366">Confidential notice</p></div>',
  'no colour': '<p style="color:transparent">Confidential notice</p>',
  'no opacity': '<p style="opacity:0">Confidential notice</p>',
  'no height': '<div style="max-height:0;overflow:hidden">Confidential notice</div>',
  'off the page': '<p style="position:absolute;left:-9999px">Confidential notice</p>',
  'folded away': '<details><summary>More</summary>Confidential notice</details>',
};

describe('a locked signature in an HTML body', () => {
  it.each(Object.entries(unseen))('doesn\'t count with %s', (_name, html) => {
    expect(htmlCarriesSignature(`<p>Hi</p>${html}`, NOTICE)).toBe(false);
    expect(htmlCarriesSignature(`<p>Hi</p><div data-signature-block="">${html}</div>`, NOTICE)).toBe(false);
  });

  it.each(['6px', '5pt', 'calc(12px + 0.2vw)', 'clamp(13px, 2vw, 18px)', 'max(12px, 0.8em)', 'calc((1rem - 2px) * 0.9)', 'small'])('counts in a size people use: %s', (size) => {
    expect(htmlCarriesSignature(`<p>Hi</p><p style="font-size:${size}">Confidential notice</p>`, NOTICE)).toBe(true);
  });

  it('counts where it can be read, also with the template\'s own colours, sizes and spacers', () => {
    expect(htmlCarriesSignature('<p>Hi</p><p>Confidential notice</p><p>PS: thanks</p>', NOTICE)).toBe(true);
    expect(htmlCarriesSignature('<p>Hi</p><p style="color:#fff;background:#003366">Confidential notice</p>', NOTICE)).toBe(true);
    expect(htmlCarriesSignature('<div style="font-size:0"><div style="font-size:1rem"><p style="font-size:0.8em">Confidential notice</p></div></div>', NOTICE)).toBe(true);
    expect(htmlCarriesSignature(`<p>Hi</p>-- <br>${(BRAND as { html: string }).html}`, BRAND)).toBe(true);
    expect(htmlCarriesSignature(`<div style="color:#1a1a1a;font-size:14px"><p>Hi</p>${(BRAND as { html: string }).html}</div>`, BRAND)).toBe(true);
  });
});

describe('the disclaimer in an HTML body', () => {
  it('doesn\'t count by its wrapper, only by its text at the end', () => {
    expect(htmlCarriesDisclaimer('<p>Hi</p><div data-org-disclaimer=""></div>', NOTICE)).toBe(false);
    expect(htmlCarriesDisclaimer('<div data-org-disclaimer="">Something else</div><p>Hi</p>', NOTICE)).toBe(false);
    expect(htmlCarriesDisclaimer('<div data-org-disclaimer=""><p>Confidential notice</p></div><p>Hi</p>', NOTICE)).toBe(false);
    expect(htmlCarriesDisclaimer(`<p>Hi</p><div data-quoted-html="">${disclaimerHtml(NOTICE)}</div>`, NOTICE)).toBe(false);
  });

  it.each(Object.entries(unseen))('doesn\'t count with %s', (_name, html) => {
    expect(htmlCarriesDisclaimer(`<p>Hi</p><div data-org-disclaimer="">${html}</div>`, NOTICE)).toBe(false);
  });

  it('counts in a message sent again, with and without its wrapper', () => {
    expect(htmlCarriesDisclaimer(`<p>Hi</p>${disclaimerHtml(NOTICE)}`, NOTICE)).toBe(true);
    expect(htmlCarriesDisclaimer('<p>Hi</p><hr><p>Confidential notice</p>', NOTICE)).toBe(true);
    expect(htmlCarriesDisclaimer(`<p>Hi</p>${disclaimerHtml(BRAND)}`, BRAND)).toBe(true);
    const picture = { html: '<img src="https://x.example/a.png">', text: 'See x.example', fields: [] } as never;
    expect(htmlCarriesDisclaimer(`<p>Hi</p>${disclaimerHtml(picture)}`, picture)).toBe(true);
  });
});
