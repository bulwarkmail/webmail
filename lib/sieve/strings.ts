import type { FilterConditionField } from '@/lib/jmap/sieve-types';

/**
 * The strings the generator writes into a script and the parser looks for
 * when it reads one back. Scripts saved by every earlier version carry them,
 * so a change here has to keep those readable.
 */

/** The JSON metadata block the visual editor reads its rules from. */
export const METADATA_BEGIN = '/* @metadata:begin';
export const METADATA_END = '@metadata:end */';

/** The comment above each rule the generator writes: `# Rule: <name>`. */
export const RULE_COMMENT_PREFIX = '# Rule: ';
/** Finds that comment in a block and captures the name, which may be empty. */
export const RULE_COMMENT_RE = /#\s*Rule:[ \t]*(.*?)[ \t]*$/m;

/** The comment above the vacation include and the vacation command. */
export const VACATION_COMMENT = '# Vacation auto-reply';
export const VACATION_COMMENT_RE = /#\s*Vacation auto-reply/i;

/** The line above the rules kept from other clients. */
export const EXTERNAL_RULES_HEADER = '# --- External rules (managed outside Bulwark) ---';
export const EXTERNAL_RULES_HEADER_RE =
  /^[ \t]*#[ \t]*---[ \t]*External rules \(managed outside Bulwark\)[ \t]*---[ \t]*\r?\n/m;

/**
 * The condition fields this build writes and reads. A record over the type,
 * so a field added to FilterConditionField fails the build until it is
 * listed here.
 */
const CONDITION_FIELD_KEYS = {
  from: true, to: true, cc: true, subject: true, header: true, size: true, body: true,
  attachment: true, delivered_to: true, all: true,
} as const satisfies Record<FilterConditionField, true>;
const CONDITION_FIELDS: ReadonlySet<string> = new Set(Object.keys(CONDITION_FIELD_KEYS));

/** A field this build knows; one written by a newer build or by hand may not be. */
export function isConditionField(field: unknown): field is FilterConditionField {
  return typeof field === 'string' && CONDITION_FIELDS.has(field);
}

/** The header each address and subject field tests. */
export const HEADER_BY_FIELD = {
  from: 'From',
  to: 'To',
  cc: 'Cc',
  subject: 'Subject',
} as const satisfies Partial<Record<FilterConditionField, string>>;

/** The field a header stands for, compared without case; undefined for any other header. */
export function fieldForHeader(name: string): keyof typeof HEADER_BY_FIELD | undefined {
  const lc = name.toLowerCase();
  return Object.hasOwn(HEADER_BY_FIELD, lc) ? (lc as keyof typeof HEADER_BY_FIELD) : undefined;
}

/** A condition's value as a list, without empty entries. */
export function valueList(value: string | string[]): string[] {
  return (Array.isArray(value) ? value : [value]).filter(v => typeof v === 'string' && v.length > 0);
}

/** The flags "Mark as read" and "Star" set (imap4flags). */
export const SEEN_FLAG = '\\Seen';
export const FLAGGED_FLAG = '\\Flagged';

/** "Has an attachment": any MIME part with an attachment disposition (RFC 5703). */
export const ATTACHMENT_ANY_TEST = 'header :mime :anychild :contains "Content-Disposition" "attachment"';
export const ATTACHMENT_ANY_TEST_RE = /^header\s+:mime\s+:anychild\s+:contains\s+"Content-Disposition"\s+"attachment"$/;

/**
 * The headers an attachment-type condition matches the file name in. Scripts
 * from before Content-Type was added name the first one alone.
 */
export const ATTACHMENT_NAME_HEADERS = ['Content-Disposition', 'Content-Type'] as const;

/** A value as a Sieve quoted string's content: backslash and quote escaped. */
export function escapeSieveString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** Text as itself in a `:matches` pattern, where `*`, `?` and `\` say something else (RFC 5228 §2.7.1). */
export function escapeMatchPattern(value: string): string {
  return value.replace(/[*?\\]/g, '\\$&');
}

/**
 * A value that names one line: a header or address to compare, a folder, an
 * address to forward to, a keyword. Line breaks become one space. A header
 * holds none after unfolding, so such a value never matched as it was; and
 * a script carrying it would show the next reader lines that are no part of
 * any rule.
 */
export function singleLine(value: string): string {
  return value.replace(/[\r\n\u0085\u2028\u2029]+/g, ' ');
}

/** A quoted string's content as its value (RFC 5228 2.4.2). */
export function unescapeSieveString(s: string): string {
  return s.replace(/\\([\s\S])/g, '$1');
}
