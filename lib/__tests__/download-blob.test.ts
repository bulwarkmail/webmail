import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadBlob, downloadObjectUrl, revokeAfterDownload } from '../download-blob';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; rv:130.0) Gecko/20100101 Firefox/130.0';

let created: Blob[];
let revoked: string[];
let clicks: Array<{ href: string; download: string; inDocument: boolean }>;

beforeEach(() => {
  vi.useFakeTimers();
  created = [];
  revoked = [];
  clicks = [];
  URL.createObjectURL = vi.fn((blob: Blob) => {
    created.push(blob);
    return `blob:test/${created.length}`;
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn((url: string) => { revoked.push(url); });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicks.push({ href: this.getAttribute('href') ?? '', download: this.download, inDocument: this.isConnected });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function withAgent(agent: string) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
}

describe('downloadBlob', () => {
  it('clicks a link in the document for the file and leaves none behind', () => {
    withAgent(CHROME);
    downloadBlob(new Blob(['BEGIN:VCARD'], { type: 'text/vcard' }), 'Jürgen.vcf');
    expect(clicks).toEqual([{ href: 'blob:test/1', download: 'Jürgen.vcf', inDocument: true }]);
    expect(document.querySelector('a[download]')).toBeNull();
  });

  it('saves the file with its own type', () => {
    withAgent(CHROME);
    const blob = new Blob(['BEGIN:VCALENDAR'], { type: 'text/calendar;charset=utf-8' });
    downloadBlob(blob, 'Meeting.ics');
    expect(created[0]).toBe(blob);
  });

  it('gives saveBlobAs an octet-stream URL for files from mail, with the same bytes', async () => {
    downloadObjectUrl(new Blob(['<html>'], { type: 'text/html' }));
    expect(created[0].type).toBe('application/octet-stream');
    expect(await created[0].text()).toBe('<html>');
  });

  it('never revokes the URL in the click task, and right after it in Chromium and Firefox', () => {
    for (const agent of [CHROME, FIREFOX]) {
      vi.restoreAllMocks();
      withAgent(agent);
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      revoked = [];
      downloadBlob(new Blob(['x']), 'x.txt');
      expect(revoked).toEqual([]);
      vi.advanceTimersByTime(0);
      expect(revoked).toHaveLength(1);
    }
  });

  it('keeps the URL for a minute in WebKit, which may start the download later', () => {
    withAgent(SAFARI);
    downloadBlob(new Blob(['x']), 'x.ics');
    vi.advanceTimersByTime(59_999);
    expect(revoked).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(revoked).toEqual(['blob:test/1']);
  });
});

describe('revokeAfterDownload', () => {
  it('takes another delay when given one', () => {
    withAgent(SAFARI);
    revokeAfterDownload('blob:test/9', 5);
    vi.advanceTimersByTime(4);
    expect(revoked).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(revoked).toEqual(['blob:test/9']);
  });
});
