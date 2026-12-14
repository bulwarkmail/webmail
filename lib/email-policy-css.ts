import { decodeCssEscapes, styleElementText } from './email-external-resources';

/** Properties the frame's "No downloads" rules set (NO_SAVE_MEDIA_CSS). */
const POLICY_PROPERTIES = /(^|;)\s*(?:-webkit-user-drag|user-drag|-webkit-touch-callout)\s*:[^;]*/gi;

/**
 * Keep a mail's CSS from lifting the frame's device-policy rules
 * (buildEmailFrameDocument's policy layer). A mail's @layer rules are taken
 * out of its <style>, so none of its rules joins or precedes that layer, and
 * the properties those rules set are taken out of its inline styles, which
 * beat any layer.
 */
export function restrictPolicyCssOnNode(node: Element): void {
  if (node.tagName === 'STYLE') {
    const css = node.textContent || '';
    const decoded = css.includes('\\') ? decodeCssEscapes(css) : css;
    if (/@layer\b/i.test(decoded)) {
      // An unknown at-rule: the browser drops it with its block.
      node.textContent = styleElementText(decoded.replace(/@layer\b/gi, '@bulwark-removed-layer'));
    }
  }
  const style = node.getAttribute('style');
  if (style) {
    const decoded = style.includes('\\') ? decodeCssEscapes(style) : style;
    // Comments out too (an unclosed one runs to the end): `/**/-webkit-user-drag`
    // is the property as the browser reads it.
    const plain = decoded.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '');
    const next = plain.replace(POLICY_PROPERTIES, '$1').replace(/^\s*;/, '');
    if (next !== plain) node.setAttribute('style', next);
  }
}
