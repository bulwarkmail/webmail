import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MarkdownImpl, parseBlocks } from '@/lib/plugin-sandbox/ui-kit/markdown';
import { inlineTokens } from '@/lib/plugin-sandbox/ui-kit/markdown-inline';

const shape = (text: string) => inlineTokens(text).map((t) => (t.kind === 'break' ? 'br' : t.kind === 'link' ? `link(${t.text}|${t.href})` : t.kind === 'text' ? t.text : `${t.kind}(${t.text})`));

describe('the kit\'s Markdown', () => {
  it.each([
    ['a **b** c', ['a ', 'bold(b)', ' c']],
    ['__b__ a__b__ _i_ snake_case_name', ['bold(b)', ' a__b__ ', 'italic(i)', ' snake_case_name']],
    ['**a *b* c**', ['bold(a *b* c)']],
    ['*a **b** c*', ['italic(a **b** c)']],
    ['*a **b***', ['italic(a **b**)']],
    ['_a __b__ c_', ['italic(a __b__ c)']],
    ['***a***', ['bold(*a)', '*']],
    ['* a* *a * b', ['* a* *a * b']],
    ['~~x~~ ~y~', ['strike(x)', ' ~y~']],
    ['`a` ``b`c`` `d', ['code(a)', ' ', 'code(b`c)', ' `d']],
    ['``a`', ['code(`a)']],
    ['[a](https://x.example "t") [b](', ['link(a|https://x.example)', ' [b](']],
    ['<https://x.example> https://y.example.', ['url(https://x.example)', ' ', 'url(https://y.example)', '.']],
    ['a\nb', ['a', 'br', 'b']],
  ])('reads the marks of %j', (text, expected) => {
    expect(shape(text)).toEqual(expected);
  });

  it('reads a code block right under a list item, with an empty line in it', () => {
    expect(parseBlocks('1. Install:\n   ```bash\n   npm ci\n\n   npm test\n   ```\n2. Open the app')).toEqual([
      { type: 'list', ordered: true, start: 1, items: [
        { text: 'Install:', children: [{ type: 'code', text: 'npm ci\n\nnpm test', lang: 'bash' }] },
        { text: 'Open the app' },
      ] },
    ]);
  });

  it('reads headings and code fences with and without their closing marks', () => {
    expect(parseBlocks('# One\n## Two ##  \n### C# #\n#no\n```ts  \nx\n```')).toEqual([
      { type: 'h', level: 1, text: 'One' }, { type: 'h', level: 2, text: 'Two' }, { type: 'h', level: 3, text: 'C#' },
      { type: 'p', text: '#no' }, { type: 'code', text: 'x', lang: 'ts' },
    ]);
  });

  it('keeps everything under a list item, in order', () => {
    expect(parseBlocks('- a\n  - b\n  1. c\n  ```\n  if x:\n\n      y\n  ```\n- d\n\nend')).toEqual([
      { type: 'list', ordered: false, start: 1, items: [
        { text: 'a', children: [
          { type: 'list', ordered: false, start: 1, items: [{ text: 'b' }] },
          { type: 'list', ordered: true, start: 1, items: [{ text: 'c' }] },
          { type: 'code', text: 'if x:\n\n    y' },
        ] },
        { text: 'd' },
      ] },
      { type: 'p', text: 'end' },
    ]);
  });

  it('shows text nested deeper than it draws', () => {
    const { container } = render(<MarkdownImpl text={`${'> '.repeat(3000)}deep`} />);
    expect(container.textContent).toContain('deep');
    expect(container.querySelectorAll('blockquote').length).toBeLessThan(50);
  });

  // Each reads in a few milliseconds; reading them position by position to the
  // end each time takes minutes.
  it.each([
    ['openers of every mark that never close', '**a ~~b *c _d __e `f'.repeat(20_000)],
    ['backtick runs of many lengths', Array.from({ length: 600 }, (_, i) => `${'`'.repeat(i + 1)} `).join('')],
    ['stars and spaces', ' *a'.repeat(60_000)],
    ['a heading with spaces inside', `# a${' '.repeat(100_000)}b`],
    ['a fence line that is none', `\`\`\`${' '.repeat(100_000)}!`],
    ['a line of #', `# ${'#'.repeat(100_000)}x`],
  ])('reads %s in step with their length', (_name, text) => {
    const started = performance.now();
    parseBlocks(text).forEach((block) => { if (block.type === 'p' || block.type === 'h') inlineTokens(block.text); });
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it.each([
    ['**[https://bank.example](https://evil.example/x)**'],
    ['*[Sign in](<https://evil.example/x>)*'],
    ['~~[Sign in]( https://evil.example/x "bank.example")~~'],
    ['**see\n[bank.example](\nHTTPS://evil.example/x)**'],
    ['~~~\n```\n~~~\n[bank.example](https://evil.example/x)'],
    ['# [**bank.example**](https://evil.example/x)'],
    ['https://bank.example@evil.example/x'],
  ])('shows the host a link leads to when its text says something else: %j', (text) => {
    const { container } = render(<MarkdownImpl text={text} />);
    expect(container.querySelector('a')!.parentElement!.textContent).toContain('(evil.example)');
  });

  it('adds nothing to a link whose text is its address, or whose host a plugin already wrote', () => {
    const { container } = render(<MarkdownImpl text={'https://a.example/x [a.example](https://a.example/) [docs](https://b.example) \u2066(b.example)\u2069'} />);
    expect(container.textContent).toBe('https://a.example/x a.example docs \u2066(b.example)\u2069');
  });

  it('keeps a link and its host out of reach of direction characters', () => {
    const { container } = render(<MarkdownImpl text={'\u202e[\u202eelpmaxe.knab](https://evil.example/x)'} />);
    const link = container.querySelector('a')!;
    expect(link.textContent).toBe('elpmaxe.knab');
    expect(link.parentElement!.tagName).toBe('BDI');
    expect(link.parentElement!.textContent).toBe('elpmaxe.knab (evil.example)');
  });
});
