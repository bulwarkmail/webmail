import { describe, expect, it } from 'vitest';
import { errorMessage } from '../error-message';

describe('errorMessage', () => {
  it('gives an Error its message', () => {
    expect(errorMessage(new TypeError('Failed to fetch'))).toBe('Failed to fetch');
  });

  it('gives an Error with no message an empty text, not its name', () => {
    expect(errorMessage(new Error())).toBe('');
  });

  it('gives a thrown string as it is', () => {
    expect(errorMessage('quota exceeded')).toBe('quota exceeded');
  });

  it('turns an object into a string the way String() does, its message field aside', () => {
    expect(errorMessage({ message: 'nope' })).toBe('[object Object]');
    expect(errorMessage({ toString: () => 'custom' })).toBe('custom');
  });

  it('names null and undefined instead of throwing', () => {
    expect(errorMessage(null)).toBe('null');
    expect(errorMessage(undefined)).toBe('undefined');
  });

  it('does not throw for a value whose toString throws', () => {
    const hostile = { toString() { throw new Error('no'); } };
    expect(errorMessage(hostile)).toBe('Unknown error');
    expect(errorMessage(Object.create(null))).toBe('Unknown error');
  });
});

