// Test helper: a window of `px` CSS pixels for the app's width queries
// (`(width < 37.5rem)`, `(width >= 37.5rem) and (width < 64rem)`), so the
// device type the app derives from them is a phone, a tablet or a desktop.
import { vi } from 'vitest';

export function stubViewportWidth(px: number): void {
  const rem = px / 16;
  vi.stubGlobal('matchMedia', (query: string) => {
    const parts = [...query.matchAll(/width\s*(<|>=)\s*([\d.]+)rem/g)];
    const matches = parts.length > 0 && parts.every(([, op, n]) => (op === '<' ? rem < Number(n) : rem >= Number(n)));
    return {
      matches, media: query, onchange: null,
      addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
    };
  });
}
