import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { processAvatarImageFile, renderIconSvgToPng } from '../shared-account-avatar';

describe('shared-account-avatar', () => {
  const fillRect = vi.fn();
  const drawImage = vi.fn();
  const toDataURL = vi.fn((type?: string) => `data:${type || 'image/png'};base64,MOCK`);
  let lastCtx: { fillStyle: string; fillRect: typeof fillRect; drawImage: typeof drawImage };
  let lastImgSrc = '';

  class FakeImage {
    width = 1000;
    height = 500;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(value: string) {
      lastImgSrc = value;
      queueMicrotask(() => this.onload?.());
    }
  }

  class FakeFileReader {
    result: string | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL(file: File) {
      this.result = `data:${file.type};base64,SRC`;
      queueMicrotask(() => this.onload?.());
    }
  }

  beforeEach(() => {
    fillRect.mockClear();
    drawImage.mockClear();
    toDataURL.mockClear();
    lastImgSrc = '';
    lastCtx = { fillStyle: '', fillRect, drawImage };
    vi.stubGlobal('Image', FakeImage);
    vi.stubGlobal('FileReader', FakeFileReader);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(lastCtx as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(toDataURL as never);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rejects empty SVG stubs (unloaded lazy icon)', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    await expect(renderIconSvgToPng(svg, '#2563eb')).rejects.toThrow('icon-not-ready');
  });

  it('rasterizes an SVG icon with contrast foreground and solid background fill', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M5 12h14');
    path.setAttribute('stroke', 'currentColor');
    svg.appendChild(path);

    const result = await renderIconSvgToPng(svg, '#facc15', 256);

    expect(result).toEqual({ uri: 'data:image/png;base64,MOCK', mediaType: 'image/png' });
    const decodedSvg = decodeURIComponent(lastImgSrc.replace('data:image/svg+xml;charset=utf-8,', ''));
    expect(decodedSvg).toContain('stroke="#000000"');
    expect(decodedSvg).toContain('stroke-width="2.2"');
    expect(lastCtx.fillStyle).toBe('#facc15');
    expect(fillRect).toHaveBeenCalledWith(0, 0, 256, 256);
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(toDataURL).toHaveBeenCalledWith('image/png');
  });

  it('exports PNG for transparent and SVG uploads, and JPEG for photos', async () => {
    const pngFile = new File(['x'], 'logo.png', { type: 'image/png' });
    expect(await processAvatarImageFile(pngFile)).toEqual({
      uri: 'data:image/png;base64,MOCK',
      mediaType: 'image/png',
    });

    const svgFile = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });
    expect(await processAvatarImageFile(svgFile)).toEqual({
      uri: 'data:image/png;base64,MOCK',
      mediaType: 'image/png',
    });

    const avifFile = new File(['x'], 'logo.avif', { type: 'image/avif' });
    expect((await processAvatarImageFile(avifFile)).mediaType).toBe('image/png');

    const jpgFile = new File(['x'], 'photo.jpg', { type: 'image/jpeg' });
    expect(await processAvatarImageFile(jpgFile)).toEqual({
      uri: 'data:image/jpeg;base64,MOCK',
      mediaType: 'image/jpeg',
    });
    expect(toDataURL).toHaveBeenLastCalledWith('image/jpeg', 0.85);
  });
});
