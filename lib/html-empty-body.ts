/** `html` without its `<style ...>...</style>` blocks. One that never closes stays. */
function withoutStyleBlocks(html: string): string {
  const open = /<style/gi;
  const close = /<\/style>/gi;
  let out = '';
  let from = 0;
  for (let start = open.exec(html); start; start = open.exec(html)) {
    const tagEnd = html.indexOf('>', open.lastIndex);
    if (tagEnd === -1) break;
    // Each search starts where the one before ended, and the first that finds
    // nothing is the last: no part of the text is read twice.
    close.lastIndex = tagEnd + 1;
    if (!close.exec(html)) break;
    out += html.slice(from, start.index);
    from = close.lastIndex;
    open.lastIndex = from;
  }
  return out + html.slice(from);
}

/** `html` without its tags. A `<` that no `>` follows is text. */
function withoutTags(html: string): string {
  let out = '';
  let from = 0;
  for (let start = html.indexOf('<'); start !== -1; start = html.indexOf('<', from)) {
    const end = html.indexOf('>', start + 1);
    if (end === -1) break;
    // `<>` is no tag.
    out += html.slice(from, end === start + 1 ? end : start);
    from = end === start + 1 ? end : end + 1;
  }
  return out + html.slice(from);
}

/** Not shown, or no more than a pixel, by the tag's own style. */
const HIDDEN_BY_STYLE = /\sstyle=[^>]{0,2000}?(?:["';\s](?:max-)?(?:width|height)\s*:\s*[01](?:px)?\s*(?:[;"'!]|$)|display\s*:\s*none|visibility\s*:\s*hidden)/i;

/** Whether one of the tags is a picture to look at, which a tracking pixel isn't. */
function hasPicture(html: string): boolean {
  for (let start = html.indexOf('<'); start !== -1; ) {
    const end = html.indexOf('>', start + 1);
    if (end === -1) return false;
    const tag = html.slice(start, end);
    if (/^<img\s/i.test(tag) && !/\s(?:width|height)=["']?[01](?:px)?(?:["'\s/]|$)/i.test(tag) && !HIDDEN_BY_STYLE.test(tag)) return true;
    start = html.indexOf('<', end + 1);
  }
  return false;
}

/**
 * Whether an HTML body holds nothing to read or look at (only boilerplate and blanks).
 * Outlook often writes HTML bodies with Word CSS + &nbsp; but no text.
 */
export function isHtmlBodyEffectivelyEmpty(html: string): boolean {
  const body = withoutStyleBlocks(html);
  return withoutTags(body)
    .replace(/&nbsp;|&#160;|\s+/gi, '')
    .length === 0 && !hasPicture(body);
}
