import { styleElementText } from './email-external-resources';
import { atKeywordSpans, dropStyleDeclarations } from './style-declarations';

/** Properties the frame's "No downloads" rules set (NO_SAVE_MEDIA_CSS). */
const POLICY_PROPERTIES = new Set(['-webkit-user-drag', 'user-drag', '-webkit-touch-callout']);

/**
 * Keep a mail's CSS from lifting the frame's device-policy rules
 * (buildEmailFrameDocument's policy layer). A mail's @layer rules are taken
 * out of its <style>, so none of its rules joins or precedes that layer, and
 * the properties those rules set are taken out of its inline styles, which
 * beat any layer. Both are found as the browser tokenizes the CSS (escapes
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
}
