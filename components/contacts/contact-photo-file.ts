// A picked photo, scaled down to fit the card and stored as a JPEG data: URI.

export const MAX_CONTACT_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_PHOTO_DIM = 512;
const PHOTO_QUALITY = 0.85;
/**
 * What a photo may take, in bytes. ActiveSync leaves out a picture over 48 KB
 * of base64 (MS-ASCNTC 2.2.2.58), so a phone synced that way would show none.
 */
const MAX_STORED_PHOTO_BYTES = 36_000;
const LOWER_QUALITIES = [0.75, 0.65, 0.55, 0.45];
const SHRINK_STEP = 0.8;
const MIN_PHOTO_DIM = 64;

const fits = (uri: string) => (uri.length - uri.indexOf(",") - 1) * 3 / 4 <= MAX_STORED_PHOTO_BYTES;

export async function processImageFile(file: File): Promise<{ uri: string; mediaType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("canvas-unsupported"));
          return;
        }
        // An SVG without a size reports 0.
        const width = Math.max(1, img.width);
        const height = Math.max(1, img.height);
        const draw = (maxDim: number) => {
          const ratio = Math.min(1, maxDim / Math.max(width, height));
          canvas.width = Math.max(1, Math.round(width * ratio));
          canvas.height = Math.max(1, Math.round(height * ratio));
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        };
        let dim = Math.min(MAX_PHOTO_DIM, Math.max(width, height));
        draw(dim);
        let uri = canvas.toDataURL("image/jpeg", PHOTO_QUALITY);
        // Too large: a lower quality first, then a smaller picture.
        let quality = PHOTO_QUALITY;
        for (const lower of LOWER_QUALITIES) {
          if (fits(uri)) break;
          quality = lower;
          uri = canvas.toDataURL("image/jpeg", quality);
        }
        while (!fits(uri) && dim > MIN_PHOTO_DIM) {
          dim = Math.max(MIN_PHOTO_DIM, Math.round(dim * SHRINK_STEP));
          draw(dim);
          uri = canvas.toDataURL("image/jpeg", quality);
        }
        resolve({ uri, mediaType: "image/jpeg" });
      };
      img.onerror = () => reject(new Error("invalid-image"));
      img.src = reader.result as string;
    };
    reader.onerror = () => reject(new Error("read-failed"));
    reader.readAsDataURL(file);
  });
}
