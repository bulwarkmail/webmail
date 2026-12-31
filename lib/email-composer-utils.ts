import { leavesTextOut } from "@/lib/body-parts";
import { allPartsShown } from "@/lib/all-parts-shown";
import { toAsciiEmail } from "@/lib/idn";
import { isValidRecipient } from "@/lib/validation";
import { splitMailbox, unquoteDisplayName } from "@/lib/rfc5322-mailbox";
import { boundNesting } from "@/lib/html-nesting";
import { parseHtmlSafely } from "@/lib/email-text";
import { htmlToPlainText } from "@/lib/html-to-text";
import { hasMeaningfulHtmlBody } from "@/lib/meaningful-html";
import { joinedBody, type JoinedBody } from "@/lib/email-body-selection";
import { isPlainQuoteLine } from "@/lib/compose/plain-quote";
import { Ellipsis, Lock, TriangleAlert } from "@/components/icons";
import type { Email } from "@/lib/jmap/types";
import { blobToDataUri } from "@/lib/data-uri";

/**
 * Picks the plain-text and HTML bodies of an original message for seeding a
 * reply/forward quote.
 *
 * Per RFC 8621 § 4.1.4 a message with only one body variant exposes that
 * single part in BOTH `textBody` and `htmlBody`. So for an HTML-only message
 * `textBody[0]` is the raw text/html source, and for a plain-text-only
 * message `htmlBody[0]` is the text/plain part. Quoting either verbatim
 * breaks the reply (#649): raw HTML tags end up in a plain-text quote, and
 * plain text rendered as HTML collapses all newlines. Route by each part's
 * actual MIME type instead: HTML listed under textBody is converted to
 * readable text, and plain text listed under htmlBody is dropped so the
 * composer's text path (escape + <br>) renders it. A message with several
 * parts to show is quoted whole (joinedBody). A forward has the photos between
 * its parts at their place; a reply leaves them out rather than send them back.
 */
export function getQuoteBodies(
  email: Pick<Email, "textBody" | "htmlBody" | "bodyValues" | "preview"> & Partial<Pick<Email, "attachments" | "bodyStructure">>,
  mode: "reply" | "forward" = "reply",
): { body: string; htmlBody?: string; signedTextOnly?: boolean } {
  const joined = joinedBody(email);
  if (joined) {
    const quote = quoteOfJoinedBody(joined, mode === "forward", email.preview);
    if (mode === "reply" && !allPartsShown(email) && leavesTextOut(email)) {
      return { ...quote, signedTextOnly: true };
    }
    return quote;
  }

  const textPart = email.textBody?.[0];
  const htmlPart = email.htmlBody?.[0];
  const textValue = textPart ? email.bodyValues?.[textPart.partId]?.value : undefined;
  const htmlValue = htmlPart ? email.bodyValues?.[htmlPart.partId]?.value : undefined;

  // The mail view asks again on each of its renders while a reply is open;
  // for an HTML-only mail each answer parsed the whole mail.
  const cached = quoteBodiesCache.get(email);
  if (cached && cached.textPart === textPart && cached.htmlPart === htmlPart
    && cached.textValue === textValue && cached.htmlValue === htmlValue && cached.preview === email.preview) {
    return { ...cached.result };
  }
  const result = quoteBodiesOf(textPart, htmlPart, textValue, htmlValue, email.preview);
  quoteBodiesCache.set(email, { textPart, htmlPart, textValue, htmlValue, preview: email.preview, result });
  return { ...result };
}

const joinedQuotes = { reply: new WeakMap<JoinedBody, { body: string; htmlBody?: string }>(), forward: new WeakMap<JoinedBody, { body: string; htmlBody?: string }>() };

function quoteOfJoinedBody(joined: JoinedBody, forward: boolean, preview: string | undefined): { body: string; htmlBody?: string } {
  const known = forward ? joinedQuotes.forward : joinedQuotes.reply;
  let quote = known.get(joined);
  if (!quote) {
    const html = forward ? joined.html : joined.htmlWithoutPictures;
    quote = {
      body: joined.text ?? (html ? htmlToPlainText(html, { paragraphSpacing: true }) : ""),
      htmlBody: html ? boundNesting(html) : undefined,
    };
    known.set(joined, quote);
  }
  return { ...quote, body: quote.body || preview || "" };
}

type BodyPart = NonNullable<Email["textBody"]>[number];
const quoteBodiesCache = new WeakMap<object, {
  textPart?: BodyPart; htmlPart?: BodyPart; textValue?: string; htmlValue?: string; preview?: string;
  result: { body: string; htmlBody?: string };
}>();

function quoteBodiesOf(
  textPart: BodyPart | undefined,
  htmlPart: BodyPart | undefined,
  textValue: string | undefined,
  htmlValue: string | undefined,
  preview: string | undefined,
): { body: string; htmlBody?: string } {
  const textPartIsHtml = textPart?.type?.toLowerCase() === "text/html";
  // A missing type is treated as HTML, matching the viewer's rendering path.
  const htmlPartIsHtml = !htmlPart?.type || htmlPart.type.toLowerCase() === "text/html";

  const body = textValue
    ? (textPartIsHtml ? htmlToPlainText(textValue, { paragraphSpacing: true }) : textValue)
    : (preview || "");
  // Like the viewer (getRenderableHtmlBody): an HTML part that is only a bare
  // wrapper around the text, next to a real text part, often has no <br>, so
  // quoting it would run every line together. Quote the text part instead.
  const bareHtmlBesideText = !!htmlValue && !!textValue && !textPartIsHtml
    && textPart?.partId !== htmlPart?.partId && !hasMeaningfulHtmlBody(htmlValue);
  return {
    body,
    // The composer and the editor parse it: a quote, or a draft another client wrote.
    htmlBody: htmlPartIsHtml && !bareHtmlBesideText && htmlValue ? boundNesting(htmlValue) : undefined,
  };
}

// Transparent 1x1 GIF used as a stand-in src while the real inline image is
// being fetched from JMAP. Browsers cannot render `cid:` URLs directly, so
// without this swap the editor would show a broken-image icon (issue #163).
export const INLINE_IMAGE_PLACEHOLDER =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/**
 * Sniffs the real image MIME type from a blob's leading magic bytes, returning
 * null when the bytes aren't a recognizable image.
 *
 * Some clients (notably Foxmail 7.2) embed inline images as
 * `Content-Type: application/octet-stream` with no `Content-Disposition:
 * inline` - the cid reference in the HTML is the only signal they're meant to
 * render in-body (#543). The declared type can't be trusted in that case, so
 * the composer looks at the bytes themselves to build a usable data URL and to
 * re-attach the part with a correct `image/*` type when the reply is sent.
 */
export function sniffImageMime(bytes: Uint8Array): string | null {
  if (!bytes || bytes.length < 4) return null;
  // PNG: 89 50 4E 47
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  // GIF: 47 49 46 38 ("GIF8")
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return "image/gif";
  }
  // WebP: "RIFF" ....  "WEBP"
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  // BMP: 42 4D ("BM")
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "image/bmp";
  }
  return null;
}

/**
 * The bytes of an inline image part as a data: URL, with the type to send it
 * under again: the declared one when it is image/*, else the one sniffed from
 * the bytes (#543). Null when the bytes are no image.
 */
export async function inlineImageDataUrl(
  buffer: ArrayBuffer,
  declaredType: string | undefined,
): Promise<{ dataUrl: string; type: string } | null> {
  const type = (declaredType || "").startsWith("image/")
    ? declaredType!
    : sniffImageMime(new Uint8Array(buffer));
  if (!type) return null;
  return { dataUrl: await blobToDataUri(new Blob([buffer], { type })), type };
}

/**
 * Rewrites `<img src="cid:xxx">` references into `<img src="<placeholder>" data-cid="xxx">`
 * so TipTap can render the editor (the original cid: URL would 404) while still
 * carrying the cid through edits. The placeholder is swapped to the actual
 * image data once the corresponding inline blob has been fetched.
 */
export function rewriteCidImagesForEditor(html: string): string {
  if (!html || html.indexOf("cid:") === -1) return html;
  const doc = parseHtmlSafely(`<body>${html}</body>`);
  let touched = false;
  doc.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") || "";
    if (!/^cid:/i.test(src)) return;
    const cid = src.slice(4);
    if (!cid) return;
    if (!img.getAttribute("data-cid")) {
      img.setAttribute("data-cid", cid);
    }
    img.setAttribute("src", INLINE_IMAGE_PLACEHOLDER);
    touched = true;
  });
  return touched ? doc.body.innerHTML : html;
}

/**
 * Collects the cids of every `<img data-cid="...">` in a composer body, i.e.
 * exactly the inline images the quoted original actually renders.
 *
 * Used to decide which cid attachments are worth fetching (and, on forward,
 * which ones are already embedded in the body and so must not be listed as
 * separate attachments too). Matching on the body rather than on the part's
 * declared type/disposition is what makes Foxmail-style
 * `application/octet-stream` inline images work.
 */
export function collectInlineImageCids(html: string): Set<string> {
  const cids = new Set<string>();
  if (!html || html.indexOf("data-cid") === -1) return cids;
  const doc = parseHtmlSafely(`<body>${html}</body>`);
  doc.querySelectorAll("img[data-cid]").forEach((img) => {
    const cid = img.getAttribute("data-cid");
    if (cid) cids.add(cid);
  });
  return cids;
}

/**
 * Reduce a composer body to just the user-authored text for the attachment
 * reminder's keyword scan, dropping the quoted original of a reply/forward.
 *
 * Scanning the whole body triggered false positives whenever the quoted message
 * mentioned an attachment - common, since the original often did carry one, and
 * the default keyword list is broad and multilingual (#570). We strip:
 *   - HTML mode: the block of linked files (file names), the QuotedHtml island ([data-quoted-html]) and any <blockquote>
 *     (the wrapper used when the original had no HTML part), then convert to text.
 *   - Plain-text mode: quote lines (isPlainQuoteLine), the reply quote.
 *   - Both modes: everything from the "Forwarded message" separator onward, which
 *     also removes the forwarded From/Date/Subject header lines and the bare
 *     forwarded original (which carries no blockquote/island wrapper).
 *
 * `forwardedSeparator` is the localized quote_header.forwarded_separator string;
 * pass it so the forward cut works in the active locale.
 */
export function extractUserAuthoredText(
  body: string,
  options: { plainTextMode: boolean; forwardedSeparator?: string }
): string {
  const { plainTextMode, forwardedSeparator } = options;

  let text: string;
  if (plainTextMode) {
    text = body
      .split("\n")
      .filter((line) => !isPlainQuoteLine(line))
      .join("\n");
  } else {
    const doc = parseHtmlSafely(`<body>${body}</body>`);
    doc
      .querySelectorAll("[data-quoted-html], blockquote, [data-file-links]")
      .forEach((el) => el.remove());
    text = htmlToPlainText(doc.body.innerHTML, { paragraphSpacing: true });
  }

  // Cut everything from the forwarded-message separator onward. htmlToPlainText
  // collapses the separator's internal whitespace, so match with a
  // whitespace-flexible, regex-escaped pattern rather than an exact string.
  const trimmedSeparator = forwardedSeparator?.trim();
  if (trimmedSeparator) {
    const pattern = trimmedSeparator
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "\\s+");
    const match = text.match(new RegExp(pattern));
    if (match && match.index !== undefined) {
      text = text.slice(0, match.index);
    }
  }

  return text;
}

/**
 * Used for hook to let plugins enrich recipient chips with colors and icons. 
 * The icon is a key into ICON_MAP, which maps to an icon component.
 */
export const ICON_MAP = {
  'lock': Lock,
  'triangle-alert': TriangleAlert,
  'ellipsis': Ellipsis,
};
type IconName = keyof typeof ICON_MAP;

/**
 * A composer recipient. Display name is optional; email is required - except
 * for contact-group chips, which carry their already-resolved members and an
 * empty email. Group chips are expanded into their members when the message
 * is sent or saved as a draft (see {@link expandRecipients}).
 */
export type Recipient = {
  name?: string;
  email: string;
  group?: { members: Array<{ name?: string; email: string }> };
  extra?: {
    color?: "success" | "destructive" | "warning"; // optional color for display purposes. May be populated by plugins via the onRecipientChipsChange hook.
    icon?: IconName; // optional icon for display purposes. May be populated by plugins via the onRecipientChipsChange hook.
    enriched?: boolean; // optional flag to indicate if the recipient has been enriched by plugins via the onRecipientChipsChange hook.
  };
};

/**
 * True when the angle run that is open at `from` closes before the next one
 * opens. `from` is the index of the character under test (a separator, or the
 * opening `<` itself); the scan starts after it either way. A `>` inside a
 * quoted display name does not close anything, and a `<` with no `>` of its own
 * (or whose `>` sits past a later `<`) can never be an address delimiter, so
 * separators after it must stay separators.
 */
function angleRunCloses(value: string, from: number): boolean {
  let inQuotes = false;
  for (let i = from + 1; i < value.length; i++) {
    const ch = value[i];
    if (inQuotes && ch === '\\') i++;
    else if (ch === '"') inQuotes = !inQuotes;
    else if (inQuotes) continue;
    else if (ch === '>') return true;
    else if (ch === '<') return false;
  }
  return false;
}

/**
 * Splits a recipient string into individual entries on any character in
 * `separators`, treating those characters as literal when they sit inside a
 * quoted display name (`"Doo, John" <john@doo.org>`) or angle brackets
 * (`<a,b@x>`). Trims each part and drops empties.
 *
 * Defaults to comma-only, the (de)serialization boundary used by the composer
 * state and mailto handling. Pasted lists pass a wider set (see
 * {@link splitPasteEntries}) because they also use `;` and line breaks.
 */
export function splitRecipients(value: string, separators = ','): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  let inAngle = false;
  let inGroup = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (inQuotes && ch === '\\' && i + 1 < value.length) {
      // A quoted-pair: formatRecipient writes a `"` in a display name as
      // `\"`. Taking it as the closing quote let a sender's name like
      // `Support", ceo@corp.example, "x` split into an extra recipient.
      current += ch + value[i + 1];
      i++;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === '<' && !inQuotes) {
      inAngle = true;
      current += ch;
    } else if (ch === '>' && !inQuotes) {
      inAngle = false;
      current += ch;
    } else if (separators.includes(ch) && inAngle && !inQuotes && !inGroup && !angleRunCloses(value, i)) {
      // An unclosed `<` would otherwise swallow every later separator, folding
      // the whole list into one entry that is not an address at all. Inside a
      // group the separators belong to the group, so `inGroup` still wins.
      inAngle = false;
      const trimmed = current.trim();
      if (trimmed) result.push(trimmed);
      current = '';
    } else if (ch === ':' && !inQuotes && !inAngle) {
      // RFC 5322 group syntax ("Team: a@x, b@y;") - keep the whole group,
      // separators inside it included, as a single entry. A colon inside a
      // display name is always quoted (see NAME_NEEDS_QUOTING), so a bare
      // colon reliably opens a group.
      inGroup = true;
      current += ch;
    } else if (ch === ';' && inGroup && !inQuotes && !inAngle) {
      inGroup = false;
      current += ch;
    } else if (separators.includes(ch) && !inQuotes && !inAngle && !inGroup) {
      const trimmed = current.trim();
      if (trimmed) result.push(trimmed);
      current = '';
    } else {
      current += ch;
    }
  }
  const trimmed = current.trim();
  if (trimmed) result.push(trimmed);
  return result;
}

// Display names containing any of these must be wrapped in a quoted-string so
// they survive comma-splitting at the serialization boundary and round-trip.
const NAME_NEEDS_QUOTING = /[,<>"@;:]/;

/**
 * Formats a recipient as a string. Bare email when there's no distinct name;
 * otherwise `Name <email>`, RFC 5322 quoting the name when it contains a comma
 * or other special character.
 */
export function formatRecipient(name: string | undefined, email: string): string {
  const trimmedName = name?.trim();
  if (!trimmedName || trimmedName === email) return email;
  const quoted = NAME_NEEDS_QUOTING.test(trimmedName)
    ? `"${trimmedName.replace(/(["\\])/g, '\\$1')}"`
    : trimmedName;
  return `${quoted} <${email}>`;
}

/** Index of the first colon outside quotes/angle brackets, or -1. */
function findTopLevelColon(value: string): number {
  let inQuotes = false;
  let inAngle = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (inQuotes && ch === '\\') i++;
    else if (ch === '"') inQuotes = !inQuotes;
    else if (ch === '<' && !inQuotes) inAngle = true;
    else if (ch === '>' && !inQuotes) inAngle = false;
    else if (ch === ':' && !inQuotes && !inAngle) return i;
  }
  return -1;
}

/**
 * Parses a single recipient string (`Name <email>`, `"Quoted, Name" <email>`,
 * or bare `email`) into a {@link Recipient}. The display name is unquoted.
 * RFC 5322 group syntax (`Team: a@x, b@y;`) parses into a group chip - it is
 * how contact groups round-trip through the composer's string boundaries.
 */
export function parseRecipient(s: string): Recipient {
  const trimmed = s.trim();
  if (trimmed.endsWith(';')) {
    const colon = findTopLevelColon(trimmed);
    if (colon !== -1) {
      const members = splitRecipients(trimmed.slice(colon + 1, -1))
        .map(parseRecipient)
        .filter((m) => m.email && !m.group);
      // Only accept the group form when at least one member is an address -
      // typed garbage like "Subject: hello;" stays a plain (invalid) recipient.
      if (members.some((m) => isValidRecipient(m.email))) {
        return { name: unquoteDisplayName(trimmed.slice(0, colon)), email: '', group: { members } };
      }
    }
  }
  const angleMatch = trimmed.match(/^(.+?)\s*<([^>]+)>$/);
  if (angleMatch) {
    return { name: unquoteDisplayName(angleMatch[1]), email: angleMatch[2].trim() };
  }
  return { email: trimmed };
}

/**
 * The autocomplete suggestion Enter or Tab takes when the user has not moved
 * the highlight with the arrow keys. A complete address the user typed wins:
 * its own suggestion when one matches (so the display name comes along),
 * otherwise -1, meaning "add what was typed". Anything else takes the top
 * suggestion, so "user" + Enter never becomes a recipient called "user".
 */
export function defaultSuggestionIndex(input: string, suggestions: Array<{ email: string }>): number {
  const typed = input.trim();
  if (!typed || suggestions.length === 0) return -1;
  const { email } = parseRecipient(typed);
  if (isValidRecipient(email)) {
    const key = recipientKey(email);
    return suggestions.findIndex((s) => recipientKey(s.email) === key);
  }
  return 0;
}

/** Parses a serialized comma-separated recipient string into an array. */
export function parseRecipientList(value: string): Recipient[] {
  return splitRecipients(value).map(parseRecipient);
}

/**
 * One address as an entry of a recipient list that stays one recipient, for
 * an address anyone may have written (a contact card). One that reads as
 * several, or as a group, goes in angle brackets: the composer then shows it
 * whole and marks it as not valid.
 */
export function soleRecipient(address: string): string {
  // eslint-disable-next-line no-control-regex
  const entry = address.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  const read = parseRecipientList(entry);
  if (read.length <= 1 && !read[0]?.group) return entry;
  return `<${entry.replace(/[<>]/g, '')}>`;
}

/**
 * Formats a single composer recipient, using RFC 5322 group syntax for
 * contact-group chips so they survive the composer's string boundaries
 * (draft data, dirty compare, the contacts-page hand-off).
 */
export function formatRecipientEntry(r: Recipient): string {
  if (r.group) {
    const name = r.name?.trim() || 'Group';
    const quoted = NAME_NEEDS_QUOTING.test(name)
      ? `"${name.replace(/(["\\])/g, '\\$1')}"`
      : name;
    const members = r.group.members.map((m) => formatRecipient(m.name, m.email)).join(', ');
    return `${quoted}: ${members};`;
  }
  return formatRecipient(r.name, r.email);
}

/** A recipient list with every address put through `convert` (toAsciiEmail to store it, toUnicodeEmail to show it). */
export function withRecipientAddresses(entries: readonly string[] | undefined, convert: (address: string) => string): string[] {
  return (entries ?? []).map((entry) => {
    const r = parseRecipient(entry);
    const addresses = (r.group?.members ?? [r]).map((m) => m.email);
    if (addresses.every((address) => convert(address) === address)) return entry;
    const members = r.group?.members.map((m) => ({ ...m, email: convert(m.email) }));
    return formatRecipientEntry(members ? { ...r, group: { members } } : { ...r, email: convert(r.email) });
  });
}

/** Serializes a recipient array into a comma-separated string. */
export function formatRecipientList(recipients: Recipient[]): string {
  return recipients.map(formatRecipientEntry).join(', ');
}

/** An address as two recipients compare, whichever way its domain is written. */
const recipientKey = (email: string) => toAsciiEmail(email.trim()).toLowerCase();

/** The chips with every domain in ASCII form, for plugins: the form a message is sent in. An unchanged chip stays the same object. */
export function asciiRecipients(recipients: Recipient[]): Recipient[] {
  return recipients.map((r) => {
    if (r.group) {
      const members = r.group.members.map((m) => ({ ...m, email: toAsciiEmail(m.email) }));
      return members.some((m, i) => m.email !== r.group!.members[i].email) ? { ...r, group: { ...r.group, members } } : r;
    }
    const email = toAsciiEmail(r.email);
    return email === r.email ? r : { ...r, email };
  });
}

/** What plugins made of asciiRecipients(typed), its addresses as the user typed them where plugins left them. */
export function recipientsAsTyped(answered: Recipient[], typed: Recipient[]): Recipient[] {
  const identity = (r: Recipient) => JSON.stringify(r.group ?? r.email);
  // Each typed chip answers for one: the same address can be there twice, written differently.
  const left = asciiRecipients(typed).map((asked, i) => ({ asked: identity(asked), typed: typed[i] }));
  return answered.map((chip) => {
    const at = left.findIndex(({ asked }) => asked === identity(chip));
    if (at < 0) return chip;
    const [{ typed: before }] = left.splice(at, 1);
    return before.group ? { ...chip, group: before.group } : { ...chip, email: before.email };
  });
}

/**
 * Expands contact-group chips into their members for sending and
 * draft-saving. Deduplicates case-insensitively by address across the whole
 * list, keeping the first occurrence - an explicitly added individual wins
 * over the same address arriving again via a group. Domains come out in ASCII
 * form, the one the checks, plugins and the server go by.
 */
export function expandRecipients(recipients: Recipient[]): Recipient[] {
  const seen = new Set<string>();
  const out: Recipient[] = [];
  for (const r of recipients) {
    for (const entry of r.group ? r.group.members : [r]) {
      const email = toAsciiEmail(entry.email);
      const key = recipientKey(email);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ name: entry.name, email });
    }
  }
  return out;
}

/**
 * The entries of `recipients` that are not email addresses, group members
 * included. Sending any of them puts a malformed mailbox into the header,
 * which relays reject only after the whole message went through (#795).
 */
export function invalidRecipientAddresses(recipients: Recipient[]): string[] {
  return recipients
    .flatMap((r) => (r.group ? r.group.members : [r]))
    .filter((r) => !isValidRecipient(r.email))
    .map((r) => r.email);
}

/**
 * Top-level split of a pasted block into recipient entries on commas,
 * semicolons and newlines (separators inside a quoted name or angle brackets
 * stay literal). Broader than the comma-only default of {@link splitRecipients}
 * because pasted lists also use `;` and line breaks as separators.
 */
function splitPasteEntries(value: string): string[] {
  return splitRecipients(value.replace(HEADER_LABEL, ''), ',;\n\r');
}

/** The label of a copied header line ("To:", "Cc:", "An:", "mailto:"): a word and a colon ahead of an address. */
const HEADER_LABEL = /^[ \t]*[\p{L}\p{M}-]+[ \t\u00a0]*:(?=[^\n\r]*@)/gmu;

/** True when a whitespace/semicolon token of `value` is an address in its own right. */
function carriesAddress(value: string): boolean {
  return value.split(/[\s;]+/).some((t) => isValidRecipient(t.trim().replace(/^<|>$/g, '')));
}

/**
 * Splits pasted text into recipient candidates and partitions them: valid email
 * addresses become `Recipient`s (deduped case-insensitively against
 * `existingEmails` and within the paste), and everything else is returned as
 * `invalid` for the caller to drop back into the input field.
 *
 * Handles both structured and bare lists, preserving display names:
 * - `"Name <email>"` (the whole recipient quoted), `Name <email>`, and
 *   `"Doe, John" <email>` entries are kept intact with their display name.
 * - Bare-address dumps (`a@x.com b@y.com`, spreadsheet columns, comma/space/
 *   semicolon/newline separated) split into one chip per address.
 * - A token wrapped in angle brackets (`<a@x.com>`) is unwrapped before
 *   validating, so an `a <a@x.com>` fragment still yields the address.
 * - `Name <email` entries that lost their closing bracket keep both the name
 *   and the address instead of falling apart into bare words.
 */
export function splitPastedRecipients(
  text: string,
  existingEmails: string[] = [],
): { valid: Recipient[]; invalid: string[] } {
  const seen = new Set(existingEmails.map(recipientKey));
  const valid: Recipient[] = [];
  const invalid: string[] = [];

  // Adds a recipient if its address is valid and unseen. Returns true when the
  // entry is fully handled (valid or a known duplicate) so the caller can stop.
  const tryAdd = (r: Recipient): boolean => {
    if (!isValidRecipient(r.email)) return false;
    const key = recipientKey(r.email);
    if (!seen.has(key)) {
      seen.add(key);
      valid.push(r.name ? { name: r.name, email: r.email } : { email: r.email });
    }
    return true;
  };

  // Split on commas, semicolons and newlines in a quote/angle-aware way so a
  // `"Doe, John" <j@x.com>` or fully-quoted `"Name <email>"` entry stays a
  // single recipient (separators inside the name or the address are literal).
  for (const entry of splitPasteEntries(text)) {
    // 1. Structured: `Name <email>`, a bare address, or the whole
    //    `Name <email>` wrapped in quotes (unwrap once and retry).
    if (tryAdd(parseRecipient(entry))) continue;
    const unwrapped = unquoteDisplayName(entry);
    if (unwrapped !== entry && tryAdd(parseRecipient(unwrapped))) continue;

    // 2. `Name <email` with the closing bracket lost - splitMailbox tolerates
    //    the missing `>`, so the display name survives the paste. It keeps the
    //    last angle run only, so everything ahead of it would become display
    //    name: skip this step when that prefix carries an address of its own
    //    (`a@x.com <b@y.com`) rather than silently swallowing it.
    const lastOpenAngle = entry.lastIndexOf('<');
    if (
      lastOpenAngle !== -1 &&
      !carriesAddress(entry.slice(0, lastOpenAngle)) &&
      tryAdd(splitMailbox(entry))
    ) continue;

    // 3. Fallback: a bare-address run (`a@x.com b@y.com`) or a
    //    `John Doe <j@x.com>` fragment where only the <addr> is valid.
    //    Tokenize at whitespace and separators; leftover tokens stay behind.
    for (const token of entry.split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean)) {
      if (!tryAdd({ email: token.replace(/^<|>$/g, '') })) invalid.push(token);
    }
  }

  return { valid, invalid };
}

/**
 * Replaces the placeholder src on `<img data-cid="...">` elements with the
 * resolved data URL once the inline blob has been fetched. Leaves images
 * whose src has been edited away from the placeholder/cid alone.
 */
export function replaceInlineImagePlaceholders(
  html: string,
  cidToDataUrl: Map<string, string>,
  names?: ReadonlyMap<string, string>,
): string {
  if (!html || cidToDataUrl.size === 0) return html;
  if (html.indexOf("data-cid") === -1) return html;
  const doc = parseHtmlSafely(`<body>${html}</body>`);
  let changed = false;
  doc.querySelectorAll("img[data-cid]").forEach((img) => {
    const cid = img.getAttribute("data-cid");
    if (!cid) return;
    const dataUrl = cidToDataUrl.get(cid);
    if (!dataUrl) return;
    const currentSrc = img.getAttribute("src") || "";
    if (currentSrc !== INLINE_IMAGE_PLACEHOLDER && !/^cid:/i.test(currentSrc)) return;
    img.setAttribute("src", dataUrl);
    const name = names?.get(cid);
    if (name) img.setAttribute("data-inline-name", name);
    changed = true;
  });
  return changed ? doc.body.innerHTML : html;
}

export type PendingUploadLike = {
  uploading?: boolean;
  error?: boolean;
};

export type PendingUploadWaitResult = "completed" | "cancelled" | "failed";

/**
 * Wait for in-flight attachment uploads to settle before sending.
 *
 * Polls `getAttachments` until nothing is `uploading`, checking
 * `isCancelled` between polls (composer closed / draft discarded).
 * Resolves:
 * - "cancelled" - cancellation was signalled while waiting
 * - "failed"    - uploads settled but at least one attachment errored;
 *                 the caller must NOT auto-send (the user may not be
 *                 looking at the composer to notice the failed chip)
 * - "completed" - all uploads finished cleanly, safe to proceed
 */
export async function waitForPendingUploads(
  getAttachments: () => readonly PendingUploadLike[],
  isCancelled: () => boolean,
  pollMs = 150
): Promise<PendingUploadWaitResult> {
  while (getAttachments().some((att) => att.uploading)) {
    if (isCancelled()) return "cancelled";
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  // Completion/removal can race cancellation between polls. Closing the
  // composer still wins, even when there is nothing left to wait for.
  if (isCancelled()) return "cancelled";
  return getAttachments().some((att) => att.error) ? "failed" : "completed";
}
