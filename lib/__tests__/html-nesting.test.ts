import { describe, expect, it } from 'vitest';
import { boundNesting, MAX_CSS_NESTING, namesTag } from '../html-nesting';
import { cssNestsDeeperThan } from '../style-declarations';
import { parseHtmlSafely } from '../email-text';
import { sanitizeEmailBodyForIframe, sanitizeEmailHtml } from '../email-sanitization';
import { groupNativeReplyQuote } from '../quote-collapse';
import { getQuoteBodies } from '../email-composer-utils';
import { readStructuredMailDetailed } from '../structured-mail';
import { rewriteInlineImages } from '@/components/email/composer-blobs';

const DEEP = 3000;
const nest = (open: string, inside = '', close = '') => open.repeat(DEEP) + inside + close.repeat(DEEP);
const sheet = (css: string) => `<style>${css}</style><p>Hello</p>`;

/** The deepest nesting the parser gets to see: every sheet's text and every attribute. */
function deepNesting(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const found: string[] = [];
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    if (el.localName === 'style' && cssNestsDeeperThan(el.textContent ?? '', MAX_CSS_NESTING)) found.push('style');
    for (const attr of Array.from(el.attributes)) {
      if (cssNestsDeeperThan(attr.value, MAX_CSS_NESTING)) found.push(attr.name);
    }
  }
  return found;
}

describe('CSS nesting in mail HTML', () => {
  const deep: Record<string, string> = {
    'rules left open': sheet(nest('a{')),
    'rules that are closed': sheet(nest('a{', '', '}')),
    '@media blocks': sheet(nest('@media all{', '', '}')),
    'selector functions': sheet(`${nest(':is(', 'a', ')')}{color:red}`),
    '@supports brackets': sheet(`@supports ${nest('(', 'color:red', ')')}{a{color:red}}`),
    'square brackets': sheet(`${nest('[', 'a', ']')}{}`),
    'mixed kinds': sheet(nest('a{b:c([')),
    'closers in comments': sheet(nest('a{/*}*/')),
    'closers in strings': sheet(nest('a{b:"}";')),
    'closers that are escaped': sheet(nest('a{\\}')),
    'closers of another kind': sheet(nest('a{)')),
    'closers in an address': sheet(nest('a{b:url(x});')),
    'a sheet without an end tag': `<p>Hello</p><style>${nest('a{')}`,
    'a quoted value in the style tag': `<style title="'>">${nest('a{')}</style><p>Hello</p>`,
    'an unquoted value in the style tag': `<style title=x'>${nest('a{')}</style><p>Hello</p>`,
    'an earlier style tag in a comment': `<!--<style>/*--><style>${nest('a{')}</style><p>Hello</p>`,
    'an earlier style tag in an attribute': `<p title="<style>/*">Hello</p><style>${nest('a{')}</style>`,
    'a sheet in a picture': `<svg><style>${nest('a{<g title="/*"/>', '', '')}</style></svg><p>Hello</p>`,
    'an end tag in a picture\'s attribute': `<svg><style><g title="</style>"/>${nest('a{')}</style></svg><p>Hello</p>`,
    'references in a picture': `<svg><style>${nest('a&#123;')}</style></svg><p>Hello</p>`,
    'a style attribute': `<p style="color:${nest('rgb(from ', 'red', ' r g b)')}">Hello</p>`,
    'a style attribute with references': `<p style="color:${nest('var&#40;--x,', 'red', ')')}">Hello</p>`,
    'a style attribute with a named reference': `<p style='a:${nest('b&lpar;')}'>Hello</p>`,
    'a style attribute with a reference that is text': `<p style="a:&quot=${nest('(')}">Hello</p>`,
    'a style attribute without quotes': `<p style=${nest('@media(a){')}>Hello</p>`,
    'a style attribute without quotes after a space': `<p style= ${nest('b(/*)*/')}>Hello</p>`,
    'a style attribute after a value that opens a comment': `<p title="x=/*"style=${nest('b(')}>Hello</p>`,
    'a style attribute without quotes after other tags in the same run': `<p a=<q/b=<q/c=<q/d=<q/style=${nest('b(')}>Hello</p>`,
    'a style attribute after a quote closed inside a run': `<p title="<q/a="style='${nest('b(')}'>Hello</p>`,
    'a sheet after a comment that is an attribute': `<p title="<!--">Hello</p><style>${nest('a{')}</style><p>--></p>`,
    'a media attribute': `<style media="${nest('(', 'width', ')')}"></style><p>Hello</p>`,
  };

  for (const [name, html] of Object.entries(deep)) {
    it(`is bounded for ${name}, and the text stays`, () => {
      expect(deepNesting(html)).not.toEqual([]);
      const bounded = boundNesting(html);
      expect(deepNesting(bounded)).toEqual([]);
      expect(new DOMParser().parseFromString(bounded, 'text/html').body.textContent).toContain('Hello');
    });
  }

  // Blanks for JavaScript, but part of the name to the HTML parser.
  it.each(['\u00a0', '\v', '\u2028', '\u2029', '\ufeff', '\u1680', '\u2003', '\u3000', '\u0085'])('is bounded when %j follows the name of an end tag', (blank) => {
    for (const html of [`<style>x</style${blank}{}${nest('a{')}</style><p>Hello</p>`, `<style>x</style${blank}>{}${nest('a{')}</style><p>Hello</p>`]) {
      expect(deepNesting(html)).toEqual(['style']);
      expect(deepNesting(boundNesting(html))).toEqual([]);
    }
  });

  it.each(['\t', '\n', '\f', '\r', ' ', '/', '>'])('takes a sheet to end where %j follows the name of its end tag', (end) => {
    const text = '{[('.repeat(200);
    const html = `<style>a{b:c}</style${end}${end === '>' ? '' : '>'}<p>${text}</p>`;
    expect(boundNesting(html)).toBe(html);
    expect(new DOMParser().parseFromString(html, 'text/html').querySelector('p')!.textContent).toBe(text);
  });

  it('tells tags by their whole name', () => {
    for (const end of ['>', ' type="text/css">', '\n>', '/type=a>', '/>']) expect(namesTag(`<p>x</p><STYLE${end}`, 'style')).toBe(true);
    for (const html of ['<style\u00a0>', '<styled>', '<\u017ftyle>', '</style>', '<style']) expect(namesTag(html, 'style')).toBe(false);
  });

  it('keeps the text of a mail with templates in templates', () => {
    const doc = new DOMParser().parseFromString(boundNesting(`${'<template>'.repeat(DEEP)}Hello`), 'text/html');
    expect(doc.querySelector('template')).toBeNull();
    expect(doc.body.textContent).toBe('Hello');
  });

  it('takes only the sheet that nests too deep', () => {
    const good = '<style>@media (max-width:600px){.a{width:calc(100% - (2 * 10px))!important}}</style>';
    const out = boundNesting(`${good}<style>${nest('a{')}</style><p style="color:rgb(1,2,3)">Hello (all)</p>`);
    expect(out.startsWith(good)).toBe(true);
    expect(out.endsWith('<p style="color:rgb(1,2,3)">Hello (all)</p>')).toBe(true);
  });

  it('answers in time when style tags overlap', () => {
    const html = `${'<style '.repeat(40_000)}${nest('a{')}`;
    const start = performance.now();
    expect(deepNesting(boundNesting(html))).toEqual([]);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('leaves the CSS of real mail byte for byte', () => {
    const rules = Array.from({ length: 400 }, (_, i) => `.c${i}{color:rgb(${i % 255},0,0);background:url(https://cdn.example/a(${i}).png)}`).join('');
    const mails = [
      // A newsletter: hundreds of rules, media queries, @supports, attribute selectors.
      `<style type="text/css">${rules}@media only screen and (max-width:480px){${rules}}@supports (display:grid) and (not (display:inline-grid)){.g:not(:is(.a,.b)) > a[href*="x"]{color:red}}</style><p>x</p>`,
      // Word: comments around the sheet, conditional comments, VML.
      `<!--[if gte mso 9]><style>v\\:* {behavior:url(#default#VML);}</style><![endif]--><style><!--\n${rules}\n@page WordSection1 {size:612.0pt 792.0pt;}\n--></style><p class=MsoNormal style='mso-style:"Table Normal"'>x</p>`,
      // A sheet that is simply broken: an open brace, an open bracket, a stray one.
      `<style>.a{color:red .b{width:calc(100% - 1px} ${rules}</style><p>x</p>`,
      // Text and attributes with many brackets that aren't nested.
      `<p title="${'(a) '.repeat(300)}" style="box-shadow:${'1px 1px rgba(0,0,0,.1),'.repeat(200)}">${'{(['.repeat(500)}</p>`,
      `<a href=https://x.example/?q=${'(a)'.repeat(200)}>x</a>`,
      `<svg><g/></svg><style>${rules}</style>`,
      `<svg><g/></svg><style><!--\n${rules}\n--></style><p>x</p>`,
      // One line, with a selector that has no quotes.
      `<style>[class*=col]{width:100%!important}${rules}.x:after{content:""}</style><p>x</p>`,
    ];
    for (const html of mails) expect(boundNesting(html)).toBe(html);
  });

  describe('text', () => {
    const items = Array.from({ length: 120 }, (_, i) => `{"id":${i},"ok":[true]}`).join(',');
    const json = `{"next":"https://api.example/v1/items?page=2","items":[${items}]}`;
    const text = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.textContent;

    it('stays as written in a mail that is read, however many brackets it has', () => {
      const code = Array.from({ length: 150 }, (_, i) => `if(a[${i}]=='x'){b(c={d:'}'});}//it's{`).join('');
      for (const body of [json, code, json.replaceAll('"', "'"), `x="${'{(['.repeat(200)}`]) {
        const html = `<p>${body}</p><a href="x">y</a>`;
        expect(boundNesting(html)).toBe(html);
        expect(text(sanitizeEmailHtml(html))).toBe(`${body}y`);
      }
    });

    it('stays as written in a mail that is sent', () => {
      expect(text(rewriteInlineImages(`<p>${json}</p>`, []).html)).toBe(json);
    });

    it('stays as written beside a style tag that is only named in a comment', () => {
      const lines = Array.from({ length: 200 }, () => "{ it's }").join('\n');
      const html = `<!-- <style> goes here --><pre>${lines}</pre>`;
      expect(text(boundNesting(html))).toBe(lines);
      expect(text(boundNesting(`<svg></svg>${html}<p>x</p>`))).toBe(`${lines}x`);
    });

    it('leaves the data of an order readable', () => {
      const data = JSON.stringify({
        '@context': 'http://schema.org', '@type': 'Order', orderNumber: '7', merchant: { '@type': 'Organization', name: 'Shop' },
        url: 'https://shop.example/o?id=7', orderStatus: 'http://schema.org/OrderProcessing',
        acceptedOffer: Array.from({ length: 60 }, (_, i) => ({ '@type': 'Offer', price: '1', priceCurrency: 'EUR', itemOffered: { '@type': 'Product', name: `Item${i}` } })),
      });
      const html = `<html><head><script type="application/ld+json">${data}</script></head><body><p>x</p></body></html>`;
      expect(readStructuredMailDetailed(html, { mailDate: new Date(), parseHtml: parseHtmlSafely } as never).cards).toHaveLength(1);
    });
  });

  it('answers in time however tags, names and values overlap', () => {
    const start = performance.now();
    for (const unit of ['<q/r=', '<a', '<a ', '="', '<a x="', "<a x='\"", '<a/b="<c d=\'', '{<q/r=']) {
      const html = `<p ${unit.repeat(100_000)}${nest('a{')}`;
      expect(boundNesting(html)).toHaveLength(html.length);
    }
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it.each([
    ['sheets with tags in a picture', '<svg>', '<style><a></style>'],
    ['sheets in comments that stay open', '<svg>', '<!--<style><a></style>'],
    ['comments that end between sheets', '<svg><!--', '--><style><a></style>'],
    ['sheets with sections in a picture', '<svg>', '<style><![CDATA[</style>'],
    ['sheets that nest too deep', '<svg>', `<style>${'a{'.repeat(110)}</style>`],
    ['pictures', '', '<svg><style>'],
    ['sheets that stay open', '', '<style>{}'],
    ['style tags that hold each other', '', '<style a=\'"<style b="'],
    ['templates', '', '<template><style>{'],
    ['end tags', '<svg><style>', '</style\u00a0</'],
    ['comments', '<svg><style>', '<!--'],
    ['addresses', '<style>', 'url('],
  ])('answers in step with the length for many %s', (_name, before, unit) => {
    const html = `${before}${unit.repeat(1_000_000 / unit.length)}${nest('a{')}`;
    const start = performance.now();
    expect(boundNesting(html)).toHaveLength(html.length);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it('keeps a sheet that nothing is wrong with beside ones that are only named', () => {
    const sheetText = '.a{color:rgb(1,2,3)}'.repeat(200);
    const html = `${'<!-- a <style> tag goes here -->'.repeat(6)}<svg><g/></svg><style type="text/css"><!--\n${sheetText}\n--></style><p>x</p>`;
    const doc = new DOMParser().parseFromString(boundNesting(html), 'text/html');
    expect(doc.querySelector('style')!.textContent).toContain(sheetText);
    expect(doc.body.lastChild!.textContent).toBe('x');
  });

  it('holds for everything that parses a mail', () => {
    const html = sheet(nest('a{'));
    expect(parseHtmlSafely(html).querySelector('style')!.textContent).not.toContain('{');
    expect(sanitizeEmailBodyForIframe(`<p>first</p>${html}`, true).html).not.toContain('a{a{');
    expect(sanitizeEmailHtml(`<p style="color:${nest('light-dark(red,', 'red', ')')}">x</p>`)).not.toContain('light-dark(');
    expect(groupNativeReplyQuote(`${html}<p data-reply-quote-start="true">On</p><div data-quoted-html="">q</div>`)).not.toContain('a{a{');
    expect(getQuoteBodies({ htmlBody: [{ partId: '1', type: 'text/html' }], bodyValues: { 1: { value: html } } } as never).htmlBody).not.toContain('a{a{');
  });
});
