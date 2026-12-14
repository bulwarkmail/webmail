import { decodeCssEscapes } from './email-external-resources';

/**
 * A style attribute's declarations, split at the semicolons that end one:
 * not those inside a string or parentheses, such as the one in
 * `url(data:image/png;base64,...)`.
 */
export function splitDeclarations(style: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < style.length; i++) {
    const c = style[i];
    if (c === '\\') { i++; continue; }
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ';' && depth === 0) {
      parts.push(style.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(style.slice(start));
  return parts;
}

/**
 * A declaration as the browser reads it: CSS escapes decoded and comments
 * taken out (an unclosed one runs to the end), so neither can hide a word.
 */
export function plainDeclaration(declaration: string): string {
  const decoded = declaration.includes('\\') ? decodeCssEscapes(declaration) : declaration;
  return decoded.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '');
}

/**
 * Takes every declaration `drop` says yes to (given its plain text) out of
 * the element's style attribute, and the attribute itself when nothing is
 * left. A style with nothing to drop stays exactly as written.
 */
export function dropStyleDeclarations(node: Element, drop: (plain: string) => boolean): void {
  const style = node.getAttribute('style');
  if (!style) return;
  const parts = splitDeclarations(style);
  const kept = parts.filter((part) => !drop(plainDeclaration(part)));
  if (kept.length === parts.length) return;
  const next = kept.join(';');
  if (next.trim()) node.setAttribute('style', next);
  else node.removeAttribute('style');
}
