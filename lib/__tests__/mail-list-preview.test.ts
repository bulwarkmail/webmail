import { describe, expect, it, vi } from 'vitest';
import { cleanMailListPreview } from '@/lib/mail-list-preview';

describe('cleanMailListPreview', () => {
  it('extracts readable text when the server returns an HTML document', () => {
    const preview = '\u200b <!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.0 Transitional//EN"><html><head><title>Monthly notice</title></head><body><p>Submit your meter reading &amp; check your bill.</p><p>Due August 26.</p></body></html>';

    expect(cleanMailListPreview(preview)).toBe('Submit your meter reading & check your bill. Due August 26.');
  });

  it('does not show source code when the preview ends before the body', () => {
    const preview = '<!DOCTYPE html><html><head><title>Monthly notice</title><meta name="viewport"';

    expect(cleanMailListPreview(preview)).toBe('');
  });

  it('omits markup and link destinations from an HTML fragment', () => {
    const preview = '<div><style>.note{color:red}</style><p>View <a href="https://example.com/">your bill</a> online.</p><img src="https://example.com/pixel.png"></div>';

    expect(cleanMailListPreview(preview)).toBe('View your bill online.');
  });

  it('still cleans plain-text previews without treating angle brackets as markup', () => {
    expect(cleanMailListPreview('<3 Thanks for your help')).toBe('<3 Thanks for your help');
    expect(cleanMailListPreview('<a@example.test> confirmed')).toBe('<a@example.test> confirmed');
    expect(cleanMailListPreview('\u034f \u200b.x{color:red} **Real text**')).toBe('Real text');
  });

  it('parses each HTML preview once, however often a row renders', () => {
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString');
    try {
      const preview = '<p>Your parcel is on its way.</p>';
      for (let i = 0; i < 5; i++) expect(cleanMailListPreview(preview)).toBe('Your parcel is on its way.');
      expect(parse).toHaveBeenCalledTimes(1);
    } finally {
      parse.mockRestore();
    }
  });

  it('strips mid-string HTML comments and tags after plain text', () => {
    const preview = 'kritika-xnilsit[bot] left a comment (xnilsit/home-ops#1662)\n\n<!-- kritika:pr-1662 -->\n## <a href="https://example.test"><picture><img src="x" /></picture></a> Summary';
    expect(cleanMailListPreview(preview)).toBe('kritika-xnilsit[bot] left a comment (xnilsit/home-ops#1662) ## Summary');
  });

  it('strips truncated trailing comments and tags', () => {
    expect(cleanMailListPreview('Hello <!-- unclosed')).toBe('Hello');
    expect(cleanMailListPreview('Hello <a href="https://example.test/very-long')).toBe('Hello');
  });

  it('keeps prose angle brackets intact', () => {
    for (const text of [
      'Thanks <3',
      'Contact <a@example.test> today',
      'See <https://example.org> for details',
      'Check a < b && b > c',
    ]) expect(cleanMailListPreview(text)).toBe(text);
  });
});
