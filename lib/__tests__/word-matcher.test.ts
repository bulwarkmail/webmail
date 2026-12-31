import { expect, it } from 'vitest';
import { wordMatcher } from '../word-matcher';

it.each([
  ['lease harbour', 'Harbour lease.pdf', true],
  ['lease boat', 'Harbour lease.pdf', false],
  ['"harbour lease"', 'Harbour lease.pdf', true],
  ['"lease harbour"', 'Harbour lease.pdf', false],
  ['harb*', 'Harbour lease.pdf', true],
  ['arbour ', 'Harbour lease.pdf', true],
  ['ipek', 'İpek.txt', true],
])('%s in %s: %s', (query, name, found) => {
  expect(wordMatcher(query)(name)).toBe(found);
});
