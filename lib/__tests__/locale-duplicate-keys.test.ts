import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// JSON.parse keeps the last of two equal keys in one object, so a key added
// again further down silently loses to the old one (notifications.removed_from_folder
// once drew as its raw path). Read the files as text and refuse any repeat.

const LOCALES = join(process.cwd(), 'locales');

/** Every "path.key" that appears twice in one object of `text`. */
function repeatedKeys(text: string): string[] {
  const repeats: string[] = [];
  const stack: Array<{ keys: Set<string>; path: string; isObject: boolean; pendingKey: string | null }> = [];
  let i = 0;
  const readString = (): string => {
    let out = '';
    i++; // opening quote
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\\') { out += text[i] + text[i + 1]; i += 2; continue; }
      out += text[i++];
    }
    i++; // closing quote
    return out;
  };
  while (i < text.length) {
    const c = text[i];
    const top = stack[stack.length - 1];
    if (c === '{' || c === '[') {
      const path = top?.isObject && top.pendingKey !== null ? (top.path ? `${top.path}.${top.pendingKey}` : top.pendingKey) : top?.path ?? '';
      if (top) top.pendingKey = null;
      stack.push({ keys: new Set(), path, isObject: c === '{', pendingKey: null });
      i++;
    } else if (c === '}' || c === ']') {
      stack.pop();
      i++;
    } else if (c === '"') {
      const value = readString();
      let j = i;
      while (/\s/.test(text[j] ?? '')) j++;
      if (top?.isObject && text[j] === ':' && top.pendingKey === null) {
        if (top.keys.has(value)) repeats.push(top.path ? `${top.path}.${value}` : value);
        top.keys.add(value);
        top.pendingKey = value;
        i = j + 1;
      } else if (top) {
        top.pendingKey = null;
      }
    } else if (c === ',') {
      if (top) top.pendingKey = null;
      i++;
    } else {
      i++;
    }
  }
  return repeats;
}

describe('the locale files', () => {
  it('finds a repeated key, and not keys of the same name in different objects', () => {
    expect(repeatedKeys('{"a": {"x": "1", "y": "2", "x": "3"}, "b": {"x": "4"}}')).toEqual(['a.x']);
    expect(repeatedKeys('{"a": "say \\"a\\": twice", "b": ["a", "a"]}')).toEqual([]);
  });

  it.each(readdirSync(LOCALES))('%s holds no key twice in one object', (locale) => {
    for (const file of readdirSync(join(LOCALES, locale)).filter((f) => f.endsWith('.json'))) {
      expect(repeatedKeys(readFileSync(join(LOCALES, locale, file), 'utf8')), `${locale}/${file}`).toEqual([]);
    }
  });
});
