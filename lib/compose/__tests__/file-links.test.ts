import { describe, expect, it } from 'vitest';
import {
  addFileBlockToHtml, fileBlockHtml, fileBlockText, hasFileLinks, parseFileBlock, readFileBlock,
  type FileBlock, type FileBlockWords, type FileLink, type FileService,
} from '../file-links';
import { composerTextPart, replaceEmbeddedSignature } from '@/components/email/compose-format';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const LOGO = 'data:image/png;base64,TG9nbw==';
const GB = 1024 ** 3;
const FILM: FileLink = { name: 'film <1>.mp4', url: 'https://cloud.example/s/a/download?x=1&y=2', size: 1.2 * GB, until: 'available until "Friday"', icon: PNG };
const PLANS: FileLink = { name: 'plans.zip', url: 'https://cloud.example/s/b/download', until: 'available until "Friday"', icon: PNG };
const CLOUD: FileService = { name: 'ACME Cloud', color: '#00679e', textColor: '#ffffff', accent: '#00679e', logo: { src: LOGO, width: 48 } };
const words: FileBlockWords = { download: 'Download', summary: (count, size) => [`${count} files`, size].filter(Boolean).join(', ') };

const element = (html: string) => {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host.firstElementChild!;
};
const draw = (block: FileBlock) => element(fileBlockHtml(block, words));
const files = (count: number, patch: Partial<FileLink> = {}) =>
  Array.from({ length: count }, (_, i): FileLink => ({ name: `${i}.pdf`, url: `https://cloud.example/${i}`, size: 1024, ...patch }));

describe('the block of linked files', () => {
  it('reads back what it wrote, whatever the layout says where', () => {
    for (const block of [{ links: [FILM, PLANS], service: CLOUD }, { links: [{ ...FILM, note: 'Password: x' }] }, { links: files(9, { until: 'x' }), service: CLOUD }]) {
      expect(parseFileBlock(draw(block))).toEqual(block);
    }
  });

  it('takes only web addresses, names, colours and small PNGs from a plugin', () => {
    const read = (links: unknown, service?: unknown) => readFileBlock(links, service, 'x');
    expect(() => read([{ name: 'x', url: 'javascript:alert(1)' }])).toThrow(/http/);
    expect(() => read([{ name: ' \n', url: 'https://a.example' }])).toThrow(/name/);
    expect(() => read([])).toThrow(/list/);
    expect(() => read([PLANS], { name: 'x', color: 'red;background:url(//evil)' })).toThrow(/color/);
    expect(read([{ name: 'cod\u202egpj.exe', url: 'https://a.example/x', until: 'a\nb', icon: 'https://evil.example/pixel.png' }], { ...CLOUD, accent: 'x', logo: { src: 'data:image/svg+xml,<svg>', width: 48 } }))
      .toEqual({ links: [{ name: 'cod gpj.exe', url: 'https://a.example/x', until: 'a b' }], service: { name: 'ACME Cloud', color: '#00679e', textColor: '#ffffff', accent: '#00679e' } });
  });

  it('drops a dangerous address from a stored block', () => {
    const html = fileBlockHtml({ links: [PLANS] }, words).replace('https://cloud.example/s/b/download', 'javascript:alert(1)');
    expect(parseFileBlock(element(html)).links).toEqual([]);
  });

  it('says once what all files share, and per file what differs', () => {
    expect(draw({ links: [FILM] }).textContent).toBe('film <1>.mp41.2\u00a0GB, available until "Friday"Download');
    const same = draw({ links: [FILM, { ...PLANS, size: GB }] }).textContent!;
    expect(same.match(/available until/g)).toHaveLength(1);
    expect(same).toMatch(/2 files, 2\.2\sGB, available until "Friday"$/);
    const differing = draw({ links: [FILM, { ...PLANS, until: 'available until Monday' }] }).textContent!;
    expect(differing.match(/available until/g)).toHaveLength(2);
    // A folder has no size, so neither has the sum.
    expect(differing).toMatch(/2 files$/);
  });

  it('names the service beside its logo, unless the logo is a wordmark', () => {
    const bar = (service: FileService) => draw({ links: [PLANS], service }).querySelector('table')!;
    expect(bar(CLOUD).textContent).toBe('ACME Cloud');
    expect(bar(CLOUD).querySelector('img')!.alt).toBe('');
    const wide = bar({ ...CLOUD, logo: { src: LOGO, width: 110 } });
    expect(wide.textContent).toBe('');
    expect(wide.querySelector('img')!.alt).toBe('ACME Cloud');
    expect(bar({ ...CLOUD, logo: undefined }).textContent).toBe('ACME Cloud');
  });

  it('has a filled button for one file, quiet ones for some, and links for many', () => {
    const colours = (count: number) => new Set(Array.from(draw({ links: files(count), service: CLOUD }).querySelectorAll('td[bgcolor]')).slice(1).map((td) => td.getAttribute('bgcolor')));
    expect(colours(1)).toEqual(new Set(['#00679e']));
    // Nextcloud's own light button.
    expect(colours(5)).toEqual(new Set(['#e6f0f5']));
    expect(colours(6)).toEqual(new Set());
  });

  it('sends a picture once, however many files show it', () => {
    const ids = Array.from(draw({ links: files(3, { icon: PNG }), service: CLOUD }).querySelectorAll('img')).map((img) => img.getAttribute('data-cid'));
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(2);
  });

  it('goes above the quote in a body without an editor, and into the block of the same service', () => {
    const add = (html: string, block: FileBlock) => addFileBlockToHtml(html, block, words, '[data-reply-quote-start]');
    const one = add('<p>Hi</p><p data-reply-quote-start="true">Bob wrote:</p>', { links: [PLANS], service: CLOUD });
    const two = add(one, { links: [FILM, PLANS], service: CLOUD });
    expect(two).toMatch(/^<p>Hi<\/p><div data-file-links/);
    expect(two).toMatch(/<\/div><p data-reply-quote-start="true">Bob wrote:<\/p>$/);
    expect(parseFileBlock(element(two.slice('<p>Hi</p>'.length))).links).toEqual([PLANS, FILM]);
    expect(add(two, { links: [FILM], service: { ...CLOUD, name: 'Other' } }).match(/data-file-links="/g)).toHaveLength(2);
  });

  it('counts as the message linking to files, one in the quoted mail does not', () => {
    const block = fileBlockHtml({ links: [PLANS] }, words);
    expect(hasFileLinks(`<p>Hi</p>${block}`)).toBe(true);
    expect(hasFileLinks(`<p>Hi</p><div data-quoted-html="">${block}</div>`)).toBe(false);
  });

  it('is readable as plain text, above the signature line', () => {
    const block: FileBlock = { links: [FILM, PLANS], service: CLOUD };
    const text = [
      'film <1>.mp4 (1.2 GB)', 'https://cloud.example/s/a/download?x=1&y=2', '',
      'plans.zip', 'https://cloud.example/s/b/download', '',
      'Available until "Friday"',
    ].join('\n');
    expect(fileBlockText(block)).toBe(text);
    const body = `<p>Hi</p><p data-signature-block="separator">-- </p><p>Alice</p><p data-signature-block="end"></p>${fileBlockHtml(block, words)}`;
    expect(composerTextPart(body, (alt) => `[Image: ${alt}]`)).toBe(`Hi\n\n${text}\n\n-- \nAlice`);
  });

  it('stays below a signature that comes in later', () => {
    const next = replaceEmbeddedSignature(`<p>Hi</p>${fileBlockHtml({ links: [PLANS] }, words)}`, '<p data-signature-block="start"></p><p>Alice</p>');
    expect(next.indexOf('Alice')).toBeLessThan(next.indexOf('plans'));
  });
});
