import { withBasePath } from '@/lib/browser-navigation';
import { liteMountedAssetUrl } from '@/lib/lite';

/**
 * pdf.js, loaded when a PDF is opened or read. The legacy build: the other one
 * calls functions only the newest browsers have (Map.getOrInsertComputed).
 */
export async function loadPdfJs() {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = liteMountedAssetUrl(new URL(
    'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
    import.meta.url,
  ).toString());
  return pdfjs;
}

/** pdf.js with its viewer parts, which look for the library on the global object. */
export async function loadPdfViewer() {
  const pdfjs = await loadPdfJs();
  const viewer = await import('pdfjs-dist/legacy/web/pdf_viewer.mjs');
  return { pdfjs, viewer };
}

/** Where a document's maps, fonts and decoders are (scripts/copy-pdfjs-data.mjs). */
export function pdfDataUrls(version: string) {
  const folder = (name: string) => new URL(withBasePath(`/pdfjs/${version}/${name}/`), window.location.href).href;
  return {
    cMapUrl: folder('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: folder('standard_fonts'),
    wasmUrl: folder('wasm'),
    iccUrl: folder('iccs'),
  };
}
