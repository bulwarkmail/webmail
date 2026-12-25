import { cssStatements, type CssStatement } from './style-declarations';

/** At-rules that name no element. They work only outside of @scope and can't hide or move anything by themselves. */
const NAMES_NO_ELEMENT = /^(?:font-face|counter-style|property|(?:-webkit-|-moz-)?keyframes)$/;
/** At-rules with rules of their own inside. */
const HOLDS_RULES = /^(?:media|supports|container)$/;
/** A whole selector that means the document: in a part, that is the part. */
const DOCUMENT_SELECTOR = /(^|,)(\s*)(?:html\s*>?\s*)?(?:html|body)(?=\s*(?:,|$))/gi;

function scopedRule(css: string, rule: CssStatement): string {
  if (!rule.block) return css.slice(rule.start, rule.end);
  const head = css.slice(rule.start, rule.block.start);
  const tail = css.slice(rule.block.end, rule.end);
  const block = css.slice(rule.block.start, rule.block.end);
  if (!rule.atRule) return head.replace(DOCUMENT_SELECTOR, '$1$2:where(:scope)') + block + tail;
  if (!HOLDS_RULES.test(rule.atRule)) return head + block + tail;
  // Without the `{`, which stays with the head.
  return `${head}{${cssStatements(block.slice(1)).map((inner) => scopedRule(block.slice(1), inner)).join('')}${tail}`;
}

/**
 * The style sheet of one part among several, made to reach that part only:
 * `body > div + div { display: none }` in one would hide another. Its rules
 * go into an @scope, whose root is the element the <style> stands in. A
 * browser without @scope drops them: the part then shows with its inline
 * styles alone. A rule after a stray `}`, which would end the @scope, goes,
 * and so does @import, which the frame's CSP never loads.
 */
export function scopeSheetToPart(css: string): string {
  const outside: string[] = [];
  const inside: string[] = [];
  for (const rule of cssStatements(css)) {
    if (rule.stray || rule.atRule === 'import' || rule.atRule === 'charset' || rule.atRule === 'namespace') continue;
    if (!NAMES_NO_ELEMENT.test(rule.atRule)) inside.push(scopedRule(css, rule));
    else if (rule.closed) outside.push(css.slice(rule.start, rule.end));
  }
  return `${outside.map((rule) => `${rule}\n`).join('')}${inside.length > 0 ? `@scope {\n${inside.join('\n')}\n}` : ''}`;
}
