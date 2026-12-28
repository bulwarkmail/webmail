import { describe, expect, it } from 'vitest';
import { withoutSvgPictures } from '../email-data-uri-guard';
import { sanitizeEmailHtmlForIframe } from '../email-sanitization';

const SVG = 'data:image/svg+xml;base64,PHN2Zy8+';
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe('pictures written into the CSS of a message', () => {
  it.each([
    ['quoted', `background:url("${SVG}")`],
    ['unquoted', `background:url(${SVG})`],
    ['in capitals with a blank in front', `background:url(" DATA:image/SVG+xml,<svg/>")`],
    ['behind an escape', `background:url("d\\61 ta:image/svg+xml,x")`],
    ['in an image set', `background-image:image-set("${SVG}" 1x)`],
    ['in a custom property', `--logo:"${SVG}"`],
  ])('an SVG is left out: %s', (_name, css) => {
    const out = withoutSvgPictures(`color:red;${css};margin:0`);
    expect(out).toMatch(/^color:red;.*;margin:0$/);
    expect(out.toLowerCase()).not.toContain('svg');
  });

  it.each([
    ['a picture of pixels', `background:url("${PNG}")`],
    ['a font', 'src:url(data:font/woff2;base64,d09GMg==)'],
    ['a remote SVG, which the rule for remote pictures handles', 'background:url("https://shop.example/logo.svg")'],
    ['the word in a comment or a name', '/* data:image/svg+xml, */font-family:"SVG data: Sans"'],
  ])('%s stays as written', (_name, css) => expect(withoutSvgPictures(css)).toBe(css));

  it('holds in a style attribute and in a sheet, and the rest of the message stays', () => {
    const html = sanitizeEmailHtmlForIframe(
      `<style>.a{color:green;background:url(${SVG})}.b{background:url(${PNG})}</style><p class="a" style="margin:4px;background:url('${SVG}')">Hello</p>`,
    );
    expect(html).not.toContain('svg');
    expect(html).toContain('color:green');
    expect(html).toContain('margin:4px');
    expect(html).toContain(PNG);
    expect(html).toContain('Hello');
  });
});
