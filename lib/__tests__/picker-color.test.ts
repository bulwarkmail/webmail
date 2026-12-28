import { describe, expect, it } from 'vitest';
import { parseHexInput, toHex, toHSV } from '../picker-color';

describe('colour picker', () => {
  it('accepts hex with or without a hash and rejects incomplete and invalid codes', () => {
    expect(parseHexInput('aBc')).toBe('#aabbcc');
    expect(parseHexInput('FF79C6')).toBe('#ff79c6');
    expect(parseHexInput('#bd93f9')).toBe('#bd93f9');
    expect(parseHexInput('ff79')).toBeNull();
    expect(parseHexInput('xyz')).toBeNull();
  });

  it.each(['#000000', '#ffffff', '#808080', '#ff0000', '#00ff00', '#0000ff', '#bd93f9', '#ff79c6', '#0b57d0'])('round trips %s', (hex) => {
    expect(toHex(toHSV(hex))).toBe(hex);
  });

  it('keeps the previous hue through grey and the saturation through black', () => {
    const blue = toHSV('#004080');
    expect(toHSV('#cccccc', blue)).toEqual({ h: 210, s: 0, v: 0.8 });
    expect(toHSV('#000000', blue)).toEqual({ h: 210, s: 1, v: 0 });
  });

  it('meets red at both ends of the hue strip', () => {
    expect(toHex({ h: 360, s: 1, v: 1 })).toBe('#ff0000');
  });
});
