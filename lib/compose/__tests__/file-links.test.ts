import { describe, expect, it } from 'vitest';
import { addFileLinksToHtml, fileLinksHtml, hasFileLinks, parseFileLinks, readFileLinks, type FileLink } from '../file-links';
import { composerTextPart, replaceEmbeddedSignature } from '@/components/email/compose-format';

const FILM: FileLink = { name: 'film <1>.mp4', url: 'https://cloud.example/s/a/download?x=1&y=2', details: '1.2 GB, "until" Friday' };
const PLANS: FileLink = { name: 'plans.zip', url: 'https://cloud.example/s/b/download' };

const element = (html: string) => {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host.firstElementChild!;
};

describe('the block of linked files', () => {
  it('reads back what it wrote', () => {
    expect(parseFileLinks(element(fileLinksHtml([FILM, PLANS], 'Download')))).toEqual({ links: [FILM, PLANS], label: 'Download' });
  });

  it('takes only web addresses and names from a plugin', () => {
    expect(() => readFileLinks([{ name: 'x', url: 'javascript:alert(1)' }], 'links')).toThrow(/http/);
    expect(() => readFileLinks([{ name: ' \n', url: 'https://a.example' }], 'links')).toThrow(/name/);
    expect(() => readFileLinks([], 'links')).toThrow(/list/);
    expect(readFileLinks([{ name: 'cod\u202egpj.exe', url: 'https://a.example/x', details: 'a\nb' }], 'links'))
      .toEqual([{ name: 'cod gpj.exe', url: 'https://a.example/x', details: 'a b' }]);
  });

  it('drops a dangerous address from a stored block', () => {
    const html = fileLinksHtml([PLANS], 'Download').replace('https://cloud.example/s/b/download', 'javascript:alert(1)');
    expect(parseFileLinks(element(html)).links).toEqual([]);
  });

  it('goes above the quote in a body without an editor, and into the block already there', () => {
    const one = addFileLinksToHtml('<p>Hi</p><p data-reply-quote-start="true">Bob wrote:</p>', [PLANS], 'Download', '[data-reply-quote-start]');
    const two = addFileLinksToHtml(one, [FILM, PLANS], 'Download', '[data-reply-quote-start]');
    expect(two).toMatch(/^<p>Hi<\/p><div data-file-links/);
    expect(two).toMatch(/<\/div><p data-reply-quote-start="true">Bob wrote:<\/p>$/);
    expect(parseFileLinks(element(two.slice('<p>Hi</p>'.length))).links).toEqual([PLANS, FILM]);
  });

  it('counts as the message linking to files, one in the quoted mail does not', () => {
    const block = fileLinksHtml([PLANS], 'Download');
    expect(hasFileLinks(`<p>Hi</p>${block}`)).toBe(true);
    expect(hasFileLinks(`<p>Hi</p><div data-quoted-html="">${block}</div>`)).toBe(false);
  });

  it('is readable in the plain-text part, above the signature line', () => {
    const body = `<p>Hi</p><p data-signature-block="separator">-- </p><p>Alice</p><p data-signature-block="end"></p>${fileLinksHtml([{ ...FILM, details: '1.2 GB' }, PLANS], 'Download')}`;
    expect(composerTextPart(body)).toBe([
      'Hi', '',
      'film <1>.mp4', '1.2 GB', 'Download <https://cloud.example/s/a/download?x=1&y=2>', '',
      'plans.zip', 'Download <https://cloud.example/s/b/download>', '',
      '-- ', 'Alice',
    ].join('\n'));
  });

  it('stays below a signature that comes in later', () => {
    const next = replaceEmbeddedSignature(`<p>Hi</p>${fileLinksHtml([PLANS], 'Download')}`, '<p data-signature-block="start"></p><p>Alice</p>');
    expect(next.indexOf('Alice')).toBeLessThan(next.indexOf('plans.zip'));
  });
});
