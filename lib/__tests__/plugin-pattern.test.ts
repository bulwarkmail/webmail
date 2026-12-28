import { describe, it, expect } from 'vitest';
import { MAX_TESTED_LENGTH, compilePluginPattern } from '../plugin-pattern';

// A plugin's settings pattern runs on the server (the manifest check tests
// a field's defaults) and on every keystroke in the settings form. On the
// native engine `(a+)+` against forty characters ran for hours and stopped
// the whole server.

const native = (source: string, text: string) => new RegExp(`^(?:${source})$`, 'u').test(text);

describe('plugin patterns', () => {
  const cases: Array<[string, string[]]> = [
    ['abc', ['abc', 'ab', 'abcd', '']],
    ['a|bc', ['a', 'bc', 'b', 'abc']],
    ['[a-z]+', ['hello', 'Hello', '', 'a1']],
    ['\\d{3}-\\d{4}', ['555-1234', '55-1234', '5555-1234']],
    ['(foo|bar)+baz', ['foobaz', 'barfoobaz', 'baz', 'foobarbazz']],
    ['^x$', ['x', 'xx']],
    ['\\bab\\b', ['ab']],
    ['a\\Bb', ['ab']],
    ['a{2,3}', ['a', 'aa', 'aaa', 'aaaa']],
    ['a{2,}', ['a', 'aa', 'aaaaa']],
    ['a*?b', ['b', 'aaab', 'aaa']],
    ['.*', ['', 'anything at all']],
    ['[^,]+', ['one', 'one,two', '']],
    ['\\p{L}+', ['Grüße', 'abc1']],
    ['(?<n>a)b', ['ab', 'a']],
    ['é+', ['ééé', 'e']],
    ['x?', ['', 'x', 'xx']],
    ['[\\w.-]+@[\\w-]+\\.[a-z]{2,}', ['a.b@c-d.org', 'a@b', '@b.org']],
    ['https?://[^/\\s]+(/.*)?', ['https://example.org', 'http://x.y/z?q=1', 'ftp://x']],
    ['\\u{1F600}|\\x41|\\u0042', ['\u{1F600}', 'A', 'B', 'C']],
    ['[\\]a]+', [']a]', 'b']],
    ['()|a', ['', 'a']],
  ];
  it.each(cases)('%s matches as the native engine does', (source, texts) => {
    const pattern = compilePluginPattern(source);
    expect(pattern).not.toBeNull();
    for (const text of texts) expect([text, pattern!.test(text)]).toEqual([text, native(source, text)]);
  });

  it.each([
    ['(a)\\1', 'a backreference'],
    ['(?<n>a)\\k<n>', 'a named backreference'],
    ['(?=a)a', 'a lookahead'],
    ['(?!b)a', 'a negative lookahead'],
    ['(?<=a)b', 'a lookbehind'],
    ['a{1001}', 'a repeat over 1000'],
    ['((a{100}){100}){10}', 'a pattern too large once its repeats are written out'],
    ['(', 'a syntax error'],
    ['a)|(.*', 'a pattern that only compiles inside the wrapper'],
    ['', 'an empty pattern'],
    ['a'.repeat(501), 'a pattern over 500 characters'],
  ])('refuses %s (%s)', (source) => {
    expect(compilePluginPattern(source)).toBeNull();
  });

  it.each([
    ['(a+)+', 'a'.repeat(1990) + '!'],
    ['(a|a)*b', 'a'.repeat(1990)],
    ['(\\w*)*\\w*\\w*\\w*!', 'w'.repeat(1990)],
    ['(.*a){20}', 'a'.repeat(1990) + 'b'],
  ])('runs %s in linear time', (source, text) => {
    // On a backtracking engine this runs for hours: the test's timeout fails it.
    expect(compilePluginPattern(source)!.test(text)).toBe(false);
  });

  it.each([
    ['((((){1000}){1000}){1000}){1000}', '', 'x'],
    ['((((x{0}){1000}){1000}){1000}){1000}', '', 'x'],
    ['((((()()){1000}){1000}){1000}){1000}a', 'a', 'aa'],
  ])('compiles %s without writing out repeats of nothing', (source, match, other) => {
    // Written out, these take hours: the test's timeout fails them.
    const pattern = compilePluginPattern(source)!;
    expect([pattern.test(match), pattern.test(other)]).toEqual([true, false]);
  });

  it('refuses text longer than the cap', () => {
    const pattern = compilePluginPattern('a*')!;
    expect(pattern.test('a'.repeat(MAX_TESTED_LENGTH))).toBe(true);
    expect(pattern.test('a'.repeat(MAX_TESTED_LENGTH + 1))).toBe(false);
  });
});
