/**
 * Parsing helpers for RFC 5322 mailboxes (`Display Name <addr@example.com>`).
 *
 * Address data reaches us from places that do not keep the display name and
 * the address apart: vCard `FN` fields that hold the whole mailbox, Sent-folder
 * headers, `Identity.name` on some servers. Handing such a string back to a
 * server as a structured display name produces a doubled, invalid mailbox
 * (`"Jane <j@x.com>" <j@x.com>`), which mail servers then re-parse into a
 * broken envelope recipient (#672). These helpers reduce any of those forms to
 * a clean name/address pair.
 */

/** An address as two addresses compare: trimmed and lowercased. */
export function comparableAddress(email: string | null | undefined): string {
  return (email ?? '').trim().toLowerCase();
}

/** The addresses of all `groups`, trimmed, each once whatever its case (the first spelling stays). Blanks are dropped. */
export function uniqueAddresses(...groups: Array<ReadonlyArray<string | null | undefined>>): string[] {
  const byKey = new Map<string, string>();
  for (const raw of groups.flat()) {
    const address = raw?.trim();
    if (address && !byKey.has(comparableAddress(address))) byKey.set(comparableAddress(address), address);
  }
  return [...byKey.values()];
}

/**
 * comparableAddress without a `+tag` sub-address in the local part, so
 * info+news@ compares equal to info@ whatever delimiter the user set.
 */
export function comparableBaseAddress(email: string): string {
  const normalized = comparableAddress(email);
  const at = normalized.indexOf('@');
  if (at <= 0) return normalized;
  const local = normalized.slice(0, at);
  const plus = local.indexOf('+');
  return `${plus >= 0 ? local.slice(0, plus) : local}@${normalized.slice(at + 1)}`;
}

/** Strips a surrounding quoted-string (and its escapes) from a display name. */
export function unquoteDisplayName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(["\\])/g, '$1').trim();
  }
  return trimmed;
}

/**
 * The last angle-bracketed run at the end of `value`: where it starts and
 * what it holds. The closing bracket is optional, so a truncated
 * `Jane<j@x.com` still resolves. Null when something else ends the value.
 */
function trailingAngle(value: string): { start: number; content: string } | null {
  const start = value.lastIndexOf('<');
  if (start === -1) return null;
  const rest = value.slice(start + 1);
  const close = rest.indexOf('>');
  if (close === -1) return { start, content: rest };
  return rest.slice(close + 1).trim() === '' ? { start, content: rest.slice(0, close) } : null;
}

/**
 * Reduces a display name to just the name: unquotes it and drops an address it
 * carries inline, whether or not the angle brackets are balanced
 * (`Jane <j@x.com>`, `Jane<j@x.com` → `Jane`).
 */
export function sanitizeDisplayName(name: string | undefined | null): string {
  if (!name) return '';
  const plain = unquoteDisplayName(name);
  const angle = trailingAngle(plain);
  return unquoteDisplayName(angle ? plain.slice(0, angle.start) : plain);
}

/** The addr-spec a mailbox string carries, or '' when it has none. */
function extractAddrSpec(value: string): string {
  // Prefer the last angle-bracketed run - a display name that embeds an
  // address puts an earlier, redundant copy in front of the real one.
  const angle = trailingAngle(value);
  if (angle) return angle.content.trim();
  // No brackets: the whole string is the address, if it looks like one at all.
  return value.includes('@') ? value : '';
}

/**
 * Splits an RFC 5322 mailbox into its display name and addr-spec. Accepts the
 * malformed shapes above; the returned name never contains an address and the
 * returned email is always a bare addr-spec. `name` is omitted when there is
 * no display name distinct from the address.
 */
export function splitMailbox(value: string): { name?: string; email: string } {
  const trimmed = value.trim();
  const email = extractAddrSpec(trimmed);
  if (!email) return { email: trimmed };

  // Everything ahead of the address is the display name.
  const nameSource = trimmed.slice(0, trimmed.lastIndexOf(email)).replace(/<\s*$/, '');
  const name = sanitizeDisplayName(nameSource);
  return name && name !== email ? { name, email } : { email };
}
