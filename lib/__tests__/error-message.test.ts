import { describe, expect, it } from 'vitest';
import { errorMessage, thrownText } from '../error-message';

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

describe('thrownText', () => {
  it('reads the message of an Error made in another frame, and of any object with one', () => {
    expect(thrownText({ name: 'Error', message: 'from the frame' })).toBe('from the frame');
    expect(thrownText({ message: 42 })).toBe('42');
  });

  it('reads anything else as errorMessage does', () => {
    expect(thrownText(new Error('here'))).toBe('here');
    expect(thrownText('plain')).toBe('plain');
    expect(thrownText(undefined)).toBe('undefined');
    expect(thrownText(null)).toBe('null');
    expect(thrownText({ message: null, toString: () => 'no message' })).toBe('no message');
  });

  it('does not throw for a message getter that throws, or a revoked Proxy', () => {
    const getter = Object.defineProperty({ toString: () => 'still readable' }, 'message', { get() { throw new Error('no'); } });
    expect(thrownText(getter)).toBe('still readable');
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(thrownText(proxy)).toBe('Unknown error');
  });
});

describe('shownErrorText', () => {
  it("shows an error's own text, but the fallback for a request that never went out", async () => {
    const { shownErrorText } = await import('../error-message');
    const { RequestNotSentError } = await import('../jmap/core/errors');
    expect(shownErrorText(new Error('Calendar is read-only'), 'Could not share')).toBe('Calendar is read-only');
    expect(shownErrorText(new RequestNotSentError(30_000), 'Could not share')).toBe('Could not share');
    expect(shownErrorText('nope', 'Could not share')).toBe('Could not share');
  });
});
