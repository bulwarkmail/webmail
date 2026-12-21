import { describe, expect, it } from 'vitest';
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

  it('keeps no picture that is too big or not an image URI', async () => {
    await rememberSharedPicture('login-a', 'big@example.org', `data:image/png;base64,${'A'.repeat(MAX_SHARED_PICTURE_CHARS)}`);
    await rememberSharedPicture('login-a', 'script@example.org', 'javascript:alert(1)');
    expect(rememberedSharedPicture('login-a', 'big@example.org')).toBeUndefined();
    expect(rememberedSharedPicture('login-a', 'script@example.org')).toBeUndefined();
  });
});
