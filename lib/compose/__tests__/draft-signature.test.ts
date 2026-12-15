import { describe, expect, it } from 'vitest';
import { draftSignatureAtEnd, draftSignatureProperty } from '../draft-signature';

// #2130: a plain-text draft says whether its end is the composer's signature.
describe('the draft signature header', () => {
  it('goes on a plain-text draft only, and is read back', () => {
    expect(draftSignatureProperty(undefined)).toEqual({});
    expect(draftSignatureProperty(true)).toEqual({ 'header:X-Bulwark-Signature:asText': 'end' });
    expect(draftSignatureAtEnd({ 'x-bulwark-signature': ' end' })).toBe(true);
    expect(draftSignatureAtEnd({ 'X-Bulwark-Signature': ['none'] })).toBe(false);
    expect(draftSignatureAtEnd({ 'X-Bulwark-Signature': 'maybe' })).toBeUndefined();
    expect(draftSignatureAtEnd({})).toBeUndefined();
  });
});
