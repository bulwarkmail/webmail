import { iconForegroundColor } from '@/lib/shared-account-contact';

export const MAX_AVATAR_FILE_BYTES = 10 * 1024 * 1024;
export const ICON_PNG_SIZE = 256;
export const MAX_IMAGE_DIM = 512;

const TRANSPARENT_OR_SVG_TYPES = new Set([
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/svg+xml',
]);

/** Rasterizes a rendered Tabler SVG icon on a solid background square to a PNG data URI. */
export async function renderIconSvgToPng(
  svgElement: SVGSVGElement,
  backgroundColor: string,
  size = ICON_PNG_SIZE,
): Promise<{ uri: string; mediaType: 'image/png' }> {
  if (svgElement.children.length === 0) {
    throw new Error('icon-not-ready');
  }
  const fg = iconForegroundColor(backgroundColor);
  const iconSize = Math.round(size * 0.66);
  const offset = Math.round((size - iconSize) / 2);

  const clone = svgElement.cloneNode(true) as SVGSVGElement;
  clone.removeAttribute('class');
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('viewBox', clone.getAttribute('viewBox') || '0 0 24 24');
  clone.setAttribute('width', String(iconSize));
  clone.setAttribute('height', String(iconSize));
  clone.setAttribute('fill', 'none');
  clone.setAttribute('stroke', fg);
  clone.setAttribute('stroke-width', '2.2');
  clone.setAttribute('stroke-linecap', 'round');
  clone.setAttribute('stroke-linejoin', 'round');

  for (const el of clone.querySelectorAll('*')) {
    if (el.getAttribute('stroke') === 'currentColor') el.setAttribute('stroke', fg);
    if (el.getAttribute('fill') === 'currentColor') el.setAttribute('fill', fg);
  }

  const svgString = new XMLSerializer().serializeToString(clone);
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgString)}`;

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('canvas-unsupported'));
        return;
      }
      ctx.fillStyle = backgroundColor;
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(img, offset, offset, iconSize, iconSize);
      resolve({ uri: canvas.toDataURL('image/png'), mediaType: 'image/png' });
    };
    img.onerror = () => reject(new Error('icon-render-failed'));
    img.src = dataUrl;
  });
}

/**
 * Scales an uploaded image to MAX_IMAGE_DIM. Preserves transparency and safely
 * rasterizes SVG uploads as PNG; exports other photos as JPEG.
 */
export async function processAvatarImageFile(
  file: File,
): Promise<{ uri: string; mediaType: string }> {
  const preservePng = TRANSPARENT_OR_SVG_TYPES.has(file.type.toLowerCase());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const ratio = Math.min(1, MAX_IMAGE_DIM / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * ratio));
        const h = Math.max(1, Math.round(img.height * ratio));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('canvas-unsupported'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        if (preservePng) {
          resolve({ uri: canvas.toDataURL('image/png'), mediaType: 'image/png' });
        } else {
          resolve({ uri: canvas.toDataURL('image/jpeg', 0.85), mediaType: 'image/jpeg' });
        }
      };
      img.onerror = () => reject(new Error('invalid-image'));
      img.src = reader.result as string;
    };
    reader.onerror = () => reject(new Error('read-failed'));
    reader.readAsDataURL(file);
  });
}
