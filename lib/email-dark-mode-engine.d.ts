export interface Rgba { r: number; g: number; b: number; a: number }

export interface EmailDarkModeEngineOptions {
  canvas?: Rgba | string;
  /**
   * The user allowed remote content for this message. Only then may a remote
   * image be fetched a second time (with CORS) to look at its pixels.
   */
  remoteContentAllowed?: boolean;
  /**
   * The mail's own dark styles are switched on (resolveColorSchemeMedia). The
   * dark fills right on its page are then its dark page, and stay one colour
   * with the dark tables inside them.
   */
  ownDarkStyles?: boolean;
}

export interface EmailDarkModeEngine {
  parseComputedColor(value: string): Rgba | null;
  parseColor(value: string, doc?: Document): Rgba | null;
  formatColor(color: Rgba): string;
  contrastRatio(x: Rgba, y: Rgba): number;
  darkenBackground(color: Rgba, canvas?: Rgba): Rgba;
  adaptTextColor(color: Rgba, bg: Rgba, bgOriginal: Rgba): Rgba;
  readSurfaceColor(el: Element, fallback?: Rgba): Rgba;
  judgeImagePixels(data: Uint8ClampedArray, bg: Rgba): 'flip' | 'fine';
  flipFilterMatrix(canvas: Rgba): number[];
  apply(doc: Document, options?: EmailDarkModeEngineOptions): Promise<void>;
  /** Puts the mail's own values back on what apply changed; returns a function that brings the dark ones back. */
  showAsSent(doc: Document): () => void;
}

declare const createEmailDarkModeEngine: () => EmailDarkModeEngine;
export default createEmailDarkModeEngine;
