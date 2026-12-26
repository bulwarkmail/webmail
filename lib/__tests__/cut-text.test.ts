import { describe, expect, it } from 'vitest';
import { cutText } from '../cut-text';

describe('cutText', () => {
  it('keeps text that fits and counts the ellipsis into the limit', () => {
    expect(cutText('12345', 5)).toBe('12345');
    expect(cutText('123456', 5)).toBe('1234…');
  });

  it('leaves out an emoji that would be cut in half', () => {
    expect(cutText('ab😀cd', 4)).toBe('ab…');
    expect(cutText('a😀bcd', 4)).toBe('a😀…');
  });
});
