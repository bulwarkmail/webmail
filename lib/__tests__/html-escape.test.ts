import { describe, expect, it } from 'vitest';
import { escapeHtml, escapeHtmlText, textToHtmlLines } from '../html-escape';

describe('escapeHtml', () => {
  it('escapes the five characters with a meaning in markup', () => {
    expect(escapeHtml(`<a href="x" title='y'>Tom & Jerry</a>`)).toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;Tom &amp; Jerry&lt;/a&gt;');
  });

  it('escapes an ampersand once', () => {
    expect(escapeHtml('&amp;')).toBe('&amp;amp;');
  });
});

describe('escapeHtmlText', () => {
  it('escapes & < > and keeps quotes', () => {
    expect(escapeHtmlText(`"Tom" & 'Jerry' <3`)).toBe(`"Tom" &amp; 'Jerry' &lt;3`);
  });
});

describe('textToHtmlLines', () => {
  it('turns each line break into <br> after escaping', () => {
    expect(textToHtmlLines('Hi <b>\n\nBye & "so long"')).toBe('Hi &lt;b&gt;<br><br>Bye &amp; "so long"');
  });
});
