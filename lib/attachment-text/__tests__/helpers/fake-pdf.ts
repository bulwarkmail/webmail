import type { PdfLib } from '@/lib/attachment-text/pdf';

/** What was asked of the fake pdf.js. */
export const calls = { pages: 0, sources: [] as unknown[], destroyed: 0 };

/** pdf.js stood in for: each page is a list of text lines. */
export function fakePdf(pages: string[][], { hang = false, error }: { hang?: boolean; error?: Error } = {}): PdfLib {
  return {
    getDocument: (src) => {
      calls.sources.push(src);
      return {
        promise: error ? Promise.reject(error) : hang ? new Promise(() => {}) : Promise.resolve({
          numPages: pages.length,
          getPage: async (n: number) => {
            calls.pages++;
            return { getTextContent: async () => ({ items: pages[n - 1].map((str, i, all) => ({ str, hasEOL: i < all.length - 1 })) }) };
          },
        }),
        destroy: async () => { calls.destroyed++; },
      };
    },
  };
}
