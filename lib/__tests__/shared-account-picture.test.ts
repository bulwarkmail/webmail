import { describe, expect, it, vi } from 'vitest';
import { clearContactPhotoCache, peekContactPhoto, requestContactPhoto } from '@/lib/contact-photo-cache';
import {
  MAX_SHARED_PICTURE_CHARS,
  rememberSharedPicture,
  rememberedSharedPicture,
} from '@/lib/shared-account-picture';

describe('shared account pictures', () => {
  it("keeps a picture for its own login only", async () => {
    await rememberSharedPicture('login-a', 'Sales@Example.org', 'data:image/png;base64,SALES');
    expect(rememberedSharedPicture('login-a', 'sales@example.org')).toBe('data:image/png;base64,SALES');
    expect(rememberedSharedPicture('login-b', 'sales@example.org')).toBeUndefined();
  });

  it('keeps a downloaded photo from the photo cache, without fetching its blob: URL', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch');
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    requestContactPhoto('|p1', async () => new Blob(['team'], { type: 'image/png' }));
    await vi.waitFor(() => expect(peekContactPhoto('|p1')).toBe('blob:photo'));
    await rememberSharedPicture('login-a', 'team@example.org', 'blob:photo');
    expect(rememberedSharedPicture('login-a', 'team@example.org')).toBe(`data:image/png;base64,${btoa('team')}`);
    expect(fetched).not.toHaveBeenCalled();
    clearContactPhotoCache();
    vi.restoreAllMocks();
  });

  it('keeps no picture that is too big or not an image URI', async () => {
    await rememberSharedPicture('login-a', 'big@example.org', `data:image/png;base64,${'A'.repeat(MAX_SHARED_PICTURE_CHARS)}`);
    await rememberSharedPicture('login-a', 'script@example.org', 'javascript:alert(1)');
    expect(rememberedSharedPicture('login-a', 'big@example.org')).toBeUndefined();
    expect(rememberedSharedPicture('login-a', 'script@example.org')).toBeUndefined();
  });
});
