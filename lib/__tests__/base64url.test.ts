import { describe, expect, it } from 'vitest';
import { base64UrlToBytes, bytesToBase64, bytesToBase64Url } from '@/lib/base64url';

describe('base64url', () => {
  it('encodes like Node, without padding and in the URL-safe alphabet', () => {
    for (const length of [0, 1, 2, 3, 31, 32, 65]) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 97 + 251) & 0xff);
      expect(bytesToBase64Url(bytes)).toBe(Buffer.from(bytes).toString('base64url'));
      expect(bytesToBase64Url(bytes.buffer)).toBe(Buffer.from(bytes).toString('base64url'));
    }
    expect(bytesToBase64Url(Uint8Array.of(0xfb, 0xff, 0xbf))).toBe('-_-_');
  });

  it('decodes padded and unpadded text', () => {
    const bytes = Uint8Array.of(0xfb, 0xff, 0xbf, 0x01);
    expect([...base64UrlToBytes('-_-_AQ')]).toEqual([...bytes]);
    expect([...base64UrlToBytes('-_-_AQ==')]).toEqual([...bytes]);
    expect(base64UrlToBytes('-_-_AQ').buffer).toBeInstanceOf(ArrayBuffer);
  });

  it('throws on text outside the alphabet', () => {
    expect(() => base64UrlToBytes('a$b')).toThrow();
  });
});

describe('bytesToBase64', () => {
  it('encodes large byte arrays', () => {
    const bytes = new Uint8Array(100_000).map((_, i) => i % 256);
    expect(atob(bytesToBase64(bytes)).length).toBe(100_000);
    expect(bytesToBase64(new Uint8Array([104, 105]))).toBe('aGk=');
  });
});
