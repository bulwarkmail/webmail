// Marketing emails pad the preheader with whitespace, format chars (soft
// hyphens, zero-width chars, BOM, directional marks) and combining marks
// (e.g. U+034F) to push real content past the preview window. Strip them all.
// \p{Cf} = Format, \p{Mn} = combining marks; \s covers figure space, NBSP, etc.
const LEADING_INVISIBLE_RE = /^[\s\p{Cf}\p{Mn}]+/u;
// After stripping, a server-side truncation indicator like "..." may be all
// that's left. Treat that as no preview so callers can fall back.
const ONLY_PUNCTUATION_RE = /^[.\u2026\s]+$/;

export function stripInvisibleLeading(text: string): string {
  const stripped = text.replace(LEADING_INVISIBLE_RE, '');
  if (ONLY_PUNCTUATION_RE.test(stripped)) return '';
  return stripped;
}

// A style sheet at the start of the text: an at-rule, or a selector opening a
// rule. Plain prose does not start like this - "@" or "#" followed by a word
// and then, before any sentence ends, a "{".
const DECLARATIONS_RE = /^\s*(?:[-\w]+\s*:|[.#@a-z*][^{}]*\{)/i;
// At-rule names are matched case-sensitively: style sheets write them in lower
// case, while "@Page …" at the start of a preview is a mention. A selector's
// colon is a pseudo-class ("a:hover"), never followed by a space as in
// "Reminder: your appointment {date: …}".
const AT_RULE_RE = /^@(?:media|font-face|import|supports|keyframes|charset|page)\b/;
const SELECTOR_RE = /^[.#]?[a-z*](?:[\w\-.#,>~+*\s[\]="']|:(?!\s))*\{/i;

/**
 * Drops a style sheet from the start of a text preview.
 *
 * Some servers build the preview from an HTML body without skipping its
 * <style> element, so a marketing mail's preview can begin with
 * "@media screen and (min-width:600px){.hide{display:none!important;…" and
 * never reach the text. Whole leading rules are removed; a preview that ends
 * inside one was nothing but CSS and becomes empty, so callers fall back to
 * their "no preview" text.
 */
export function stripLeadingCss(text: string): string {
  let rest = text.trimStart();
  for (let guard = 0; guard < 100 && (AT_RULE_RE.test(rest) || SELECTOR_RE.test(rest)); guard++) {
    const brace = rest.indexOf('{');
    const semicolon = rest.indexOf(';');
    // `@import url(...);` and `@charset "x";` end without a block.
    if (semicolon >= 0 && (brace < 0 || semicolon < brace) && /^@(?:import|charset)\b/.test(rest)) {
      rest = rest.slice(semicolon + 1).trimStart();
      continue;
    }
    // An at-rule word with no block after it ("@media team, …", "@page 3 …")
    // starts prose, not a style sheet.
    if (brace < 0) return rest;
    let depth = 0;
    let end = -1;
    for (let i = brace; i < rest.length; i++) {
      if (rest[i] === '{') depth++;
      else if (rest[i] === '}' && --depth === 0) { end = i; break; }
    }
    if (end < 0) return rest.startsWith('@') || DECLARATIONS_RE.test(rest.slice(brace + 1)) ? '' : rest;
    // A rule's block holds declarations ("color: red") or further rules; a
    // brace in prose ("at {time} tomorrow") holds neither and ends the strip.
    if (!rest.startsWith('@') && !DECLARATIONS_RE.test(rest.slice(brace + 1, end))) return rest;
    rest = rest.slice(end + 1).trimStart();
  }
  return rest;
}

// Plain-text emphasis: "*bold*", "**bold**", "_italic_", "__bold__". The
// markers sit at word edges, so "2 * 3 * 4", "a*b*c", "snake_case_name" and
// "__init__.py" are left alone.
const EMPHASIS_RE = /(^|[\s([{"'])(\*\*|__|\*|_)([^\s*_]|[^\s*_].*?[^\s])\2(?=$|[\s)\]}"']|[.,;:!?](?!\w))/g;

/**
 * Drops plain-text emphasis markers. The server builds the preview from the
 * text/plain part, where senders like GitHub write "*@user* mentioned you"
 * while the HTML part shows it in bold.
 */
export function stripEmphasisMarkers(text: string): string {
  return text.replace(EMPHASIS_RE, '$1$3');
}

const HTML_COMMENT_RE = /<!--[\s\S]*?(?:-->|$)/g;
const HTML_DOCTYPE_RE = /<!doctype\b[^>]*(?:>|$)/gi;
const HTML_IGNORED_BLOCK_RE = /<(style|script|title|head)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
const HTML_BLOCK_TAG_NAMES =
  'html|body|meta|link|table|tbody|thead|tfoot|tr|td|th|div|p|br|hr|section|article|header|footer|nav|main|aside|h[1-6]|ul|ol|li|pre|blockquote|center|figure|figcaption|details|summary|dl|dt|dd';
const HTML_INLINE_TAG_NAMES =
  'span|a|img|picture|source|code|strong|b|em|i|u|s|small|sub|sup|font';
const HTML_TAG_RE = new RegExp(
  `<\\/?(?:(${HTML_BLOCK_TAG_NAMES})|(${HTML_INLINE_TAG_NAMES}))(?=[\\s/>]|$)(?:[^>"']|"[^"]*(?:"|$)|'[^']*(?:'|$))*(?:>|$)`,
  'gi',
);
/** An unclosed tag with an attribute: markup, not a "<" in a sentence ("a<b before"). */
const TAG_WITH_ATTRIBUTE_RE = /^<[a-z0-9]+\s+[^\s=<>"'/]+\s*=/i;
const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};
const HTML_ENTITY_RE = /&(#x[0-9a-f]+|#[0-9]+|nbsp|amp|lt|gt|quot|apos);/gi;

/** The numeric entities and the six names above as characters; `&nbsp;` as a plain space. */
export function decodeHtmlEntities(text: string): string {
  return text.replace(HTML_ENTITY_RE, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/**
 * Strips HTML comments, doctypes, ignored head/style/script/title blocks, and
 * allowlisted HTML tags (including truncated trailing markup) from a preview,
 * keeping prose angle-bracket text like `<3` and `<a@example.test>` intact.
 */
export function stripHtmlMarkup(text: string): string {
  if (!text.includes('<')) return text;
  let hasMarkup = false;
  let out = text.replace(HTML_COMMENT_RE, () => {
    hasMarkup = true;
    return ' ';
  });
  out = out.replace(HTML_DOCTYPE_RE, () => {
    hasMarkup = true;
    return ' ';
  });
  out = out.replace(HTML_IGNORED_BLOCK_RE, () => {
    hasMarkup = true;
    return ' ';
  });
  out = out.replace(HTML_TAG_RE, (match, blockTag: string | undefined) => {
    // Without a ">" it is a tag that was cut off only when it looks like one, or in a text that has others.
    if (!match.endsWith('>') && !hasMarkup && !TAG_WITH_ATTRIBUTE_RE.test(match)) return match;
    hasMarkup = true;
    return blockTag ? ' ' : '';
  });
  if (!hasMarkup) return text;
  return decodeHtmlEntities(out.replace(/&#(?:x0+|0+);/gi, '')).replace(/\s+/g, ' ').trim();
}

/** A message preview ready to show: no leading padding, HTML markup, style sheet or emphasis markers. */
export function cleanPreview(text: string | null | undefined): string {
  const withoutHtml = stripHtmlMarkup(stripInvisibleLeading(text ?? ''));
  return stripEmphasisMarkers(stripInvisibleLeading(stripLeadingCss(stripInvisibleLeading(withoutHtml))));
}