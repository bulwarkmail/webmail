import { parseColor } from '@/lib/color-transform';

/**
 * Takes the text nobody would see out of a parsed mail body: what its inline
 * styles hide, shrink to nothing, move off the page or draw in the colour
 * behind it. A mail's own style is all there is to judge by; a sheet never
 * leaves the composer.
 */

type Rgb = NonNullable<ReturnType<typeof parseColor>>;

interface Seen {
  tiny: boolean;
  hidden: boolean;
  color: Rgb;
  /** Null behind a picture: nothing to compare with. */
  background: Rgb | null;
}

const PAGE: Seen = { tiny: false, hidden: false, color: { r: 0, g: 0, b: 0 }, background: { r: 255, g: 255, b: 255 } };
const LINK: Rgb = { r: 0, g: 0, b: 238 };
/** Never drawn as text in the message. */
const NOT_SHOWN = new Set(['TEMPLATE', 'NOSCRIPT', 'SCRIPT', 'STYLE', 'TITLE', 'TEXTAREA', 'SELECT', 'OBJECT', 'IFRAME', 'VIDEO', 'AUDIO', 'CANVAS']);

const isZero = (value: string) => /^-?0*\.?0*(?:[a-z]+|%)?$/i.test(value) && /0/.test(value);
const offPage = (value: string) => parseFloat(value) <= -500;

/** Smaller than anyone reads, whatever the unit; null when the size isn't a length. */
function isTiny(size: string): boolean | null {
  const match = /^([\d.]+)(px|pt|em|rem|ex|ch|%|mm|cm|in|pc|vw|vh)?$/i.exec(size.trim());
  if (!match) return null;
  const value = parseFloat(match[1]);
  const unit = (match[2] ?? 'px').toLowerCase();
  if (unit === 'px' || unit === 'pt') return value < 4;
  if (unit === '%') return value < 25;
  if (unit === 'mm') return value < 1;
  return value < (unit === 'cm' || unit === 'in' ? 0.1 : 0.25);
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
  const tiny = style.fontSize ? isTiny(style.fontSize) : null;
  if (tiny !== null) seen.tiny = tiny;
  else if (style.fontSize) seen.tiny = false;
  if (style.visibility) seen.hidden = style.visibility === 'hidden' || style.visibility === 'collapse';
  if (el.tagName === 'A' && el.hasAttribute('href')) seen.color = LINK;
  seen.color = parseColor(style.color || (el.tagName === 'FONT' ? el.getAttribute('color') ?? '' : '')) ?? seen.color;
  const behind = parseColor(style.backgroundColor || el.getAttribute('bgcolor') || '');
  if (behind && (behind.a ?? 1) > 0.5) seen.background = behind;
  if ((style.backgroundImage && style.backgroundImage !== 'none') || el.hasAttribute('background')) seen.background = null;
  return seen;
}

function canBeRead({ tiny, hidden, color, background }: Seen): boolean {
  if (tiny || hidden || (color.a ?? 1) < 0.1) return false;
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
