import { describe, expect, it } from 'vitest';
import { cleanPreview } from '@/lib/preview-text';

describe('stripHtmlMarkup in cleanPreview', () => {
  it('strips mid-string HTML comments and tags from GitHub bot previews', () => {
    const raw = 'kritika-xnilsit[bot] left a comment (xnilsit/home-ops#1662)\n\n<!-- kritika:pr-1662 -->\n## <a href="https://example.test"><picture><img src="x" /></picture></a> Summary';
    expect(cleanPreview(raw)).toBe('kritika-xnilsit[bot] left a comment (xnilsit/home-ops#1662) ## Summary');
  });

  it('strips doctype, head, title, style, and script blocks and decodes entities', () => {
    const raw = '<!doctype html><html><head><title>Ignored</title><style>body{color:red}</style><script>alert(1)</script></head><body><p>Hello &amp; welcome&#33; &#x27;Friend&apos; &lt;ok&gt; &quot;hi&quot;&nbsp;now</p></body></html>';
    expect(cleanPreview(raw)).toBe('Hello & welcome! \'Friend\' <ok> "hi" now');
  });

  it('strips truncated trailing comments and tags', () => {
    expect(cleanPreview('Hello <!-- unclosed')).toBe('Hello');
    expect(cleanPreview('Hello <a href="https://example.test/very-long')).toBe('Hello');
    expect(cleanPreview('<p>Hello</p> <td cla')).toBe('Hello');
    expect(cleanPreview('Hello <style>body{color:red')).toBe('Hello');
  });

  it('preserves non-HTML angle brackets in prose', () => {
    for (const text of [
      'Thanks <3',
      'Contact <a@example.test> today',
      'See <https://example.org> for details',
      'Check a < b && b > c',
      'Check that a<b before you ship',
    ]) expect(cleanPreview(text)).toBe(text);
  });
});
