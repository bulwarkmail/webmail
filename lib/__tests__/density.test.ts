import { describe, it, expect } from 'vitest';
import { densityShowsAttachmentChips } from '@/lib/density';

describe('regular-no-avatars', () => {
  it('keeps the attachment chips, as regular does', () => {
    expect(densityShowsAttachmentChips('regular-no-avatars')).toBe(true);
  });
});
