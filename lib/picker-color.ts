import { parseColor } from './color-transform';
import { normalizeHexColor } from './theme-custom-tokens';

/** Accept pasted swatches with or without the leading hash. */
export function parseHexInput(input: string): string | null {
  const value = input.trim();
  return normalizeHexColor(value.startsWith('#') ? value : `#${value}`);
}

export interface HSV {
  h: number; // Degrees
  s: number; // 0..1
  v: number; // 0..1
}

export function toHSV(hex: string, previous?: HSV): HSV {
  const { r, g, b } = parseColor(hex)!;
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  // A grey has no hue, and black has no saturation. Keep the last slider
  // positions so lifting the cursor back out of black restores the colour.
  if (!delta) return { h: previous?.h ?? 0, s: max ? 0 : previous?.s ?? 0, v: max / 255 };
  const sector = max === r ? (g - b) / delta : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
  return { h: (sector * 60 + 360) % 360, s: delta / max, v: max / 255 };
}

export function toHex({ h, s, v }: HSV): string {
  const channel = (offset: number) => {
    const k = (offset + h / 60) % 6;
    const value = v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
    return Math.round(value * 255).toString(16).padStart(2, '0');
  };
  return '#' + channel(5) + channel(3) + channel(1);
}
