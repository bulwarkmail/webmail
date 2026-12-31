import { afterEach, describe, expect, it, vi } from 'vitest';
import { processImageFile } from '../contact-photo-file';

/** jsdom has no canvas: a stand-in whose JPEG takes `bytesPerPixel` at full quality. */
function pictures(width: number, height: number, bytesPerPixel: number) {
  const made: Array<{ width: number; height: number; quality: number }> = [];
  vi.stubGlobal('Image', class {
    width = width;
    height = height;
    onload: (() => void) | null = null;
    set src(_: string) { queueMicrotask(() => this.onload?.()); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => {} } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement, _type, quality) {
    made.push({ width: this.width, height: this.height, quality: quality as number });
    const bytes = this.width * this.height * bytesPerPixel * (quality as number);
    return `data:image/jpeg;base64,${'A'.repeat(Math.ceil(bytes / 3) * 4)}`;
  });
  return made;
}

const process = () => processImageFile(new File(['x'], 'photo.png', { type: 'image/png' }));
const bytesOf = (uri: string) => (uri.length - uri.indexOf(',') - 1) * 3 / 4;

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('processImageFile', () => {
  it('keeps 512 pixels and the usual quality for a photo that is small enough', async () => {
    const made = pictures(2048, 1024, 0.2);
    await process();
    expect(made).toEqual([{ width: 512, height: 256, quality: 0.85 }]);
  });

  it('takes a picture without a size of its own', async () => {
    const made = pictures(0, 0, 0.2);
    await process();
    expect(made).toEqual([{ width: 1, height: 1, quality: 0.85 }]);
  });

  it('lowers the quality before the size', async () => {
    const made = pictures(1024, 1024, 0.2);
    expect(bytesOf((await process()).uri)).toBeLessThanOrEqual(36_000);
    expect(made.at(-1)).toEqual({ width: 512, height: 512, quality: 0.65 });
  });

  it('makes a photo that is still too large smaller until it fits, in its shape', async () => {
    const made = pictures(1024, 512, 2);
    expect(bytesOf((await process()).uri)).toBeLessThanOrEqual(36_000);
    const last = made.at(-1)!;
    expect(last.quality).toBe(0.45);
    expect(last.width).toBeLessThan(512);
    expect(last.width / last.height).toBeCloseTo(2, 1);
  });
});
