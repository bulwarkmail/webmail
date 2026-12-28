import { parseColor } from '@/lib/color-transform';

/**
 * Takes the text nobody would see out of a parsed mail body: what its inline
 * styles hide, shrink to nothing, move off the page or draw in the colour
 * behind it. A mail's own style is all there is to judge by; a sheet never
 * leaves the composer.
 */

type Rgb = NonNullable<ReturnType<typeof parseColor>>;

interface Seen {
  /** The font size in pixels. */
  size: number;
  hidden: boolean;
  color: Rgb;
  /** Null behind a picture: nothing to compare with. */
  background: Rgb | null;
}

const PAGE: Seen = { size: 16, hidden: false, color: { r: 0, g: 0, b: 0 }, background: { r: 255, g: 255, b: 255 } };
const LINK: Rgb = { r: 0, g: 0, b: 238 };
/** Never drawn as text in the message. */
const NOT_SHOWN = new Set(['TEMPLATE', 'NOSCRIPT', 'SCRIPT', 'STYLE', 'TITLE', 'TEXTAREA', 'SELECT', 'OBJECT', 'IFRAME', 'VIDEO', 'AUDIO', 'CANVAS']);

const isZero = (value: string) => /^-?0*\.?0*(?:[a-z]+|%)?$/i.test(value) && /0/.test(value);
const offPage = (value: string) => parseFloat(value) <= -500;

/** Smaller than anyone reads, in pixels: 4 pt and less. */
const TINY = 5.5;
const ROOT_SIZE = 16;
/** Pixels per unit; the viewport ones for a large window. */
const PIXELS: Record<string, number> = { px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, rem: ROOT_SIZE, vw: 16, vh: 16 };
/** Shares of the size around it; a unit that isn't listed counts as em. */
const SHARES: Record<string, number> = { '%': 0.01, ex: 0.5, ch: 0.5 };

/** Pixels of `amount` in `unit` inside text of `outer` pixels. */
const inPixels = (amount: string, unit: string, outer: number) => parseFloat(amount) * (PIXELS[unit] ?? (SHARES[unit] ?? 1) * outer);

const FUNCTIONS: Record<string, (args: number[]) => number> = {
  '': ([value]) => value,
  calc: ([value]) => value,
  min: (args) => Math.min(...args),
  max: (args) => Math.max(...args),
  clamp: ([low, value, high]) => Math.max(low, Math.min(value, high)),
};

/** The pixels a calc(), min(), max() or clamp() comes to; NaN for anything else in it. */
function calculated(size: string, outer: number): number {
  const tokens = size.match(/[a-z-]*\(|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:[a-z]+|%)?|[^\s]/g) ?? [];
  let at = 0;
  const value = (): number => {
    const token = tokens[at++] ?? '';
    if (token === '-') return -value();
    if (token === '+') return value();
    if (token.endsWith('(')) {
      const args = [sum()];
      while (tokens[at] === ',') { at++; args.push(sum()); }
      return tokens[at++] === ')' ? FUNCTIONS[token.slice(0, -1)]?.(args) ?? NaN : NaN;
    }
    const [, amount, unit] = /^([\d.]+(?:e[+-]?\d+)?)([a-z]+|%)?$/.exec(token) ?? [];
    if (amount === undefined) return NaN;
    return unit ? inPixels(amount, unit, outer) : parseFloat(amount);
  };
  const product = (): number => {
    let result = value();
    while (tokens[at] === '*' || tokens[at] === '/') result = tokens[at++] === '*' ? result * value() : result / value();
    return result;
  };
  const sum = (): number => {
    let result = product();
    while (tokens[at] === '+' || tokens[at] === '-') result = tokens[at++] === '+' ? result + product() : result - product();
    return result;
  };
  const result = sum();
  return at === tokens.length ? result : NaN;
}

/** The size in pixels that a font-size gives inside text of `outer` pixels. */
function sizeIn(value: string, outer: number): number {
  const size = value.trim().toLowerCase();
  const match = /^([\d.]+)([a-z]+|%)?$/.exec(size);
  if (match) {
    return inPixels(match[1], match[2] ?? 'px', outer);
  }
  // Not worked out (a variable, another function): not taken for readable.
  if (size.includes('(')) return calculated(size, outer) || 0;
  // A keyword that builds on the size around it.
  if (/^(?:inherit|unset|revert|revert-layer|smaller|larger)$/.test(size)) return outer;
  return ROOT_SIZE;
}

/** Gone with everything in it, whatever the elements inside say. */
function isGone(el: Element, style: CSSStyleDeclaration): boolean {
  if (NOT_SHOWN.has(el.tagName) || el.hasAttribute('hidden')) return true;
  if (style.display === 'none' || style.getPropertyValue('content-visibility') === 'hidden') return true;
  if (style.opacity !== '' && parseFloat(style.opacity) < 0.1) return true;
  const clips = /hidden|clip/.test(`${style.overflow} ${style.overflowX} ${style.overflowY}`);
  if (clips && [style.height, style.maxHeight, style.width, style.maxWidth].some((value) => value !== '' && isZero(value))) return true;
  if ([style.left, style.top, style.right, style.bottom, style.textIndent, style.marginLeft, style.marginTop].some(offPage)) return true;
  if (/scale[xy]?\(\s*0*\.?0*\s*[,)]/i.test(style.transform)) return true;
  const clip = style.getPropertyValue('clip');
  return (clip !== '' && clip !== 'auto') || /inset\(\s*(?:[5-9]\d|100)/i.test(style.getPropertyValue('clip-path'));
}

function seenIn(el: HTMLElement, style: CSSStyleDeclaration, outer: Seen): Seen {
  const seen = { ...outer };
  if (style.fontSize) seen.size = sizeIn(style.fontSize, outer.size);
  if (style.visibility) seen.hidden = style.visibility === 'hidden' || style.visibility === 'collapse';
  if (el.tagName === 'A' && el.hasAttribute('href')) seen.color = LINK;
  seen.color = parseColor(style.color || (el.tagName === 'FONT' ? el.getAttribute('color') ?? '' : '')) ?? seen.color;
  const behind = parseColor(style.backgroundColor || el.getAttribute('bgcolor') || '');
  if (behind && (behind.a ?? 1) > 0.5) seen.background = behind;
  if ((style.backgroundImage && style.backgroundImage !== 'none') || el.hasAttribute('background')) seen.background = null;
  return seen;
}

function canBeRead({ size, hidden, color, background }: Seen): boolean {
  if (size < TINY || hidden || (color.a ?? 1) < 0.1) return false;
  return !background || Math.max(Math.abs(color.r - background.r), Math.abs(color.g - background.g), Math.abs(color.b - background.b)) > 16;
}

export function dropUnseenText(root: Element, outer: Seen = PAGE): void {
  const { style } = root as HTMLElement;
  const seen = style ? seenIn(root as HTMLElement, style, outer) : outer;
  const folded = root.tagName === 'DETAILS' && !root.hasAttribute('open');
  for (const node of Array.from(root.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (folded || !canBeRead(seen)) node.remove();
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      if ((folded && el.tagName !== 'SUMMARY') || (el.style && isGone(el, el.style))) el.remove();
      else dropUnseenText(el, seen);
    }
  }
}
