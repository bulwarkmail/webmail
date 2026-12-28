import { describe, expect, it } from 'vitest';
import { joinBytes } from '../bytes';

describe('joinBytes', () => {
  it('puts the parts one after another', () => {
    expect(joinBytes([Uint8Array.of(1, 2), Uint8Array.of(), Uint8Array.of(3)])).toEqual(Uint8Array.of(1, 2, 3));
    expect(joinBytes([])).toEqual(Uint8Array.of());
  });

  it('hands a single part back without copying it', () => {
    const part = Uint8Array.of(1, 2);
    expect(joinBytes([part])).toBe(part);
  });
});
