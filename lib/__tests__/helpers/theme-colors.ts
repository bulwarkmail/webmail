import { getLuminance } from '@/lib/color-transform';

/** The custom properties `css` sets in its rule for `selector`, as written. */
export function cssTokens(css: string, selector: string): Record<string, string> {
  const rule = new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css);
  return Object.fromEntries([...(rule?.[1] ?? '').matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
}

type Rgb = readonly [number, number, number];

/** The WCAG contrast of two opaque colours. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const [low, high] = [getLuminance(...a), getLuminance(...b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}
