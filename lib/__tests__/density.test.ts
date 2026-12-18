import { describe, it, expect } from 'vitest';
import { densityShowsAttachmentChips, densityShowsAvatar, type Density } from '@/lib/density';

describe('densityShowsAvatar', () => {
  it.each([
    ['extra-compact', false],
    ['compact', true],
    ['regular', true],
    ['regular-no-avatars', false],
    ['comfortable', true],
  ] as [Density, boolean][])('%s -> %s', (density, shown) => {
    expect(densityShowsAvatar(density)).toBe(shown);
  });
});

describe('regular-no-avatars', () => {
  it('keeps the attachment chips, as regular does', () => {
    expect(densityShowsAttachmentChips('regular-no-avatars')).toBe(true);
  });
});
