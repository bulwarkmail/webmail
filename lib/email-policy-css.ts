import { styleElementText } from './email-external-resources';
import { atKeywordSpans, dropStyleDeclarations, scanDeclarations } from './style-declarations';

/** Properties the frame's "No downloads" rules set (NO_SAVE_MEDIA_CSS). */
const POLICY_PROPERTIES = new Set(['-webkit-user-drag', 'user-drag', '-webkit-touch-callout']);

/**
 * Written after an inline `all`, which resets those properties too: each
 * rolls back to what the sheets give it, so the frame's policy layer wins
 * where "No downloads" is on and the mail's own value stays where it is
 * off. The mail keeps its `all` for everything else.
 */
const AFTER_ALL = [...POLICY_PROPERTIES].map((property) => `${property}:revert-layer!important`).join(';');

/**
 * Keep a mail's CSS from lifting the frame's device-policy rules
 * (buildEmailFrameDocument's policy layer). A mail's @layer rules are taken
 * out of its <style>, so none of its rules joins or precedes that layer, and
 * the properties those rules set are taken out of its inline styles, which
 * beat any layer; an inline `all` gets them back from the sheets
 * (AFTER_ALL). All of it is found as the browser tokenizes the CSS (escapes
 * read, comments and strings skipped), and the rest stays as written.
 */
export function restrictPolicyCssOnNode(node: Element): void {
  if (node.tagName === 'STYLE') {
    const css = node.textContent || '';
    const layers = atKeywordSpans(css, 'layer');
    if (layers.length > 0) {
      // An unknown at-rule: the browser drops it with its block. The
      // keyword is a whole token, so the new name runs into nothing.
      let next = '';
      let from = 0;
      for (const span of layers) {
        next += `${css.slice(from, span.start)}@bulwark-removed-layer`;
        from = span.end;
      }
      node.textContent = styleElementText(next + css.slice(from));
    }
  }
  dropStyleDeclarations(node, (declaration) => POLICY_PROPERTIES.has(declaration.property));
  const style = node.getAttribute('style');
  if (!style) return;
  const declarations = scanDeclarations(style);
  if (!declarations.some((declaration) => declaration.property === 'all')) return;
  // What is written after must stand as declarations of its own: one left
  // open (a string, comment, bracket or block that runs to the end) would
  // take it in, so such a declaration goes; a line break keeps a trailing
  // `\` from escaping the `;`.
  const complete = declarations.some((declaration) => declaration.incomplete)
    ? declarations.filter((declaration) => !declaration.incomplete).map((declaration) => declaration.text).join(';')
    : style;
  node.setAttribute('style', `${complete}\n;${AFTER_ALL}`);
}
