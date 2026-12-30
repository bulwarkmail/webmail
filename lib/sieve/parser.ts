import type {
  FilterAction,
  FilterCondition,
  FilterComparator,
  FilterConditionField,
  FilterMetadata,
  FilterRule,
  VacationAudience,
  VacationForward,
  VacationSieveConfig,
} from '@/lib/jmap/sieve-types';
import { debug } from '@/lib/debug';
import { PERIOD_REQUIRES, isPeriodBoundary, periodTests, supportsPeriods } from '@/lib/sieve/period';
import { isValidVacationForward } from '@/lib/sieve/vacation-forward';
import { isValidVacationAudience } from '@/lib/sieve/vacation-audience';
import { findOwnBlocks, isComment, isWritten, sieveTokens, statementOf } from '@/lib/sieve/own-blocks';
import { isServerVacationScript, metadataComment, vacationCommandLine, vacationIncludeLines } from '@/lib/sieve/generator';
import { includedNames, scriptActions } from '@/lib/sieve/script-actions';
import { extractServerRules } from '@/lib/sieve/server-rules';
import { extractPluginSections, type PluginSection } from '@/lib/sieve/plugin-sections';
import { lineAt, pastLine, skipBlockComment, skipHashComment, skipToken, stringValues, topLevelCommentLines } from '@/lib/sieve/scan';
import {
  ATTACHMENT_ANY_TEST_RE,
  ATTACHMENT_NAME_HEADERS,
  EXTERNAL_RULES_HEADER_RE,
  FLAGGED_FLAG,
  METADATA_BEGIN,
  METADATA_END,
  RULE_COMMENT_PREFIX,
  SEEN_FLAG,
  fieldForHeader,
  isConditionField,
  unescapeSieveString,
} from '@/lib/sieve/strings';
import { KEYWORD_PREFIX } from '@/lib/thread-utils';

export interface ParseResult {
  rules: FilterRule[];
  isOpaque: boolean;
  vacation?: VacationSieveConfig;
  externalRequires: string[];
  /** The script runs the server's vacation script ("vacation", or "managed" on Stalwart 1.2) via `include`. */
  includeVacation?: boolean;
  /** The script that include names, as written; read as "vacation" where it is not found. */
  vacationScriptName?: string;
  /** Forwarding from the vacation card, on or off. */
  vacationForward?: VacationForward;
  /** Who gets the auto-reply, when not everyone. */
  vacationAudience?: VacationAudience;
  /**
   * The include stands outside the audience test and runs for every sender:
   * the auto-reply was off when the script was written (see GenerateOptions).
   */
  vacationAudienceIdle?: boolean;
  /** The server rules region, verbatim (see lib/sieve/server-rules). */
  serverRules?: string;
  /**
   * Plugin sections, kept aside verbatim and not read as rules (see
   * lib/sieve/plugin-sections). Only set when the script has any.
   */
  pluginSections?: PluginSection[];
  /** Comments that belong to no row. Only set when the script has any. */
  comments?: ScriptComments;
}

/** Comments someone wrote in the script outside every rule of the list. */
export interface ScriptComments {
  /** Ahead of the first statement that does something. */
  above: string;
  /** Behind the last one, and those next to a rule the generator writes again. */
  below: string;
  /** Notes above or inside a rule, keyed by its metadata id. */
  byRule?: Map<string, string>;
}

const OPAQUE: ParseResult = { rules: [], isOpaque: true, externalRequires: [] };

const NEXTCLOUD_BLOCK_MARKER = "### Nextcloud Mail: Filters ### DON'T EDIT ###";

function isValidCondition(c: unknown): boolean {
  if (!c || typeof c !== 'object') return false;
  const cond = c as Record<string, unknown>;
  // A field this build doesn't know would be written back wrong, or not at
  // all: the script then counts as edited by hand and is kept as it is.
  if (!isConditionField(cond.field) || typeof cond.comparator !== 'string') return false;
  // value may be a string OR a non-empty array of strings (Patch 11
  // multi-value semantics). Accept both.
  if (typeof cond.value === 'string') return true;
  return Array.isArray(cond.value) && cond.value.every((v) => typeof v === 'string');
}

function isValidAction(a: unknown): boolean {
  if (!a || typeof a !== 'object') return false;
  const act = a as Record<string, unknown>;
  return typeof act.type === 'string';
}

function isValidRule(rule: unknown): rule is FilterRule {
  if (!rule || typeof rule !== 'object') return false;
  const r = rule as Record<string, unknown>;
  if (
    typeof r.id !== 'string' ||
    typeof r.name !== 'string' ||
    typeof r.enabled !== 'boolean' ||
    (r.matchType !== 'all' && r.matchType !== 'any') ||
    !Array.isArray(r.conditions) ||
    !Array.isArray(r.actions) ||
    typeof r.stopProcessing !== 'boolean'
  ) return false;

  // A period that cannot be read would be dropped on the next save and the
  // rule would act all the time; treating the script as hand-edited leaves
  // it untouched instead.
  if (r.activeFrom !== undefined && !isPeriodBoundary(r.activeFrom)) return false;
  if (r.activeUntil !== undefined && !isPeriodBoundary(r.activeUntil)) return false;

  return r.conditions.every(isValidCondition) && r.actions.every(isValidAction);
}

/**
 * A script that is nothing but an auto-reply (Stalwart writes one): its
 * requires, one `vacation` command and at most a `keep`, which says what
 * happens anyway. Any other statement, the host's server rules region, or an
 * argument the auto-reply's settings don't hold (:days, :addresses, :from,
 * :handle) would be lost if it were read as that.
 */
function detectVacationOnlyScript(content: string): ParseResult | null {
  if (!/\bvacation\b/i.test(content)) return null;
  if (extractServerRules(content).serverRules) return null;
  const statements = scanTopLevel(content).filter((block) => block.kind !== 'require' && !/^keep\s*;$/i.test(block.statement));
  if (statements.length !== 1 || statements[0].kind !== 'vacation') return null;

  // Without its comments, so that nothing in one is taken for an argument.
  const statement = withoutComments(statements[0].statement);
  if (tagsOf(statement).some((tag) => tag !== ':subject' && tag !== ':mime')) return null;
  const subjectMatch = statement.match(/:subject\s+"((?:[^"\\]|\\[\s\S])*)"/i);
  const subject = subjectMatch ? unescapeSieveString(subjectMatch[1]) : '';

  // The reason comes last. With :mime it is a whole MIME part.
  const reason = stringValues(statement).at(-1) ?? '';
  const mimeBody = reason.match(/Content-Transfer-Encoding:[^\r\n]*\r?\n\r?\n([\s\S]*)$/);

  const vacation = { isEnabled: true, subject, textBody: mimeBody ? mimeBody[1].trim() : reason };
  if (!isWritten(statements[0].statement, [vacationCommandLine(vacation)])) return null;
  const { blocks, trailing } = scanScript(content);
  return {
    rules: [], isOpaque: false, vacation, externalRequires: [],
    ...commentsPart(blocks.flatMap(blockNotes), [trailing]),
  };
}

/** The `:tag` arguments of a statement without comments, lower-cased. Strings are skipped. */
function tagsOf(statement: string): string[] {
  let code = '';
  for (let i = 0; i < statement.length;) {
    const end = skipToken(statement, i);
    code += end === i ? statement[i] : ' ';
    i = end === i ? i + 1 : end;
  }
  return (code.match(/:[a-z_]\w*/gi) ?? []).map((tag) => tag.toLowerCase());
}

/** `s` without its comments, strings kept as written. */
function withoutComments(s: string): string {
  let out = '';
  let from = 0;
  let i = 0;
  while (i < s.length) {
    const end = skipToken(s, i);
    if (end === i) { i++; continue; }
    if (s[i] === '#' || s[i] === '/') {
      out += `${s.slice(from, i)} `;
      from = end;
    }
    i = end;
  }
  return out + s.slice(from);
}

/** Past a statement: its `;`, or the block it ends with. */
function skipStatement(s: string, i: number): number {
  while (i < s.length) {
    const end = skipToken(s, i);
    if (end !== i) { i = end; continue; }
    if (s[i] === '{') return skipBalanced(s, i, '{', '}');
    if (s[i] === ';') return i + 1;
    i++;
  }
  return i;
}

function skipBalanced(s: string, i: number, open: string, close: string): number {
  let depth = 0;
  while (i < s.length) {
    const end = skipToken(s, i);
    if (end !== i) { i = end; continue; }
    const c = s[i];
    if (c === open) { depth++; i++; continue; }
    if (c === close) {
      depth--;
      i++;
      if (depth === 0) return i;
      continue;
    }
    i++;
  }
  return i;
}

/** Past an `if` with the `elsif` and `else` blocks that belong to it. */
function skipIfStatement(s: string, i: number): number {
  for (;;) {
    // positioned after the keyword; skip through condition expression and body braces
    while (i < s.length && s[i] !== '{') {
      const end = skipToken(s, i);
      if (end !== i) { i = end; continue; }
      if (s[i] === '(') { i = skipBalanced(s, i, '(', ')'); continue; }
      i++;
    }
    if (i >= s.length) return i;
    const blockEnd = skipBalanced(s, i, '{', '}');
    let next = blockEnd;
    while (next < s.length) {
      if (/\s/.test(s[next])) { next++; continue; }
      if (s[next] !== '#' && s[next] !== '/') break;
      const end = skipToken(s, next);
      if (end === next) break;
      next = end;
    }
    const branch = /^(?:elsif|else)\b/i.exec(s.slice(next, next + 6));
    if (!branch) return blockEnd;
    i = next + branch[0].length;
  }
}

interface TopBlock {
  kind: 'require' | 'if' | 'vacation' | 'other';
  raw: string;          // from start-of-leading-text to end of statement
  statement: string;    // the statement itself (no leading comments/whitespace)
}

function scanTopLevel(content: string): TopBlock[] {
  return scanScript(content).blocks;
}

/** The top-level statements of `content`, and what stands behind the last one. */
function scanScript(content: string): { blocks: TopBlock[]; trailing: string } {
  const blocks: TopBlock[] = [];
  let i = 0;
  let segmentStart = 0;

  const consume = (kind: TopBlock['kind'], stmtStart: number, stmtEnd: number) => {
    blocks.push({
      kind,
      raw: content.slice(segmentStart, stmtEnd),
      statement: content.slice(stmtStart, stmtEnd),
    });
    segmentStart = stmtEnd;
  };

  while (i < content.length) {
    // Skip whitespace
    while (i < content.length && /\s/.test(content[i])) i++;
    if (i >= content.length) break;

    const c = content[i];

    // Comments (stay attached to next block as leading text)
    if (c === '#') { i = skipHashComment(content, i); continue; }
    if (c === '/' && content[i + 1] === '*') { i = skipBlockComment(content, i); continue; }

    // Identifier
    const m = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(content.slice(i));
    if (!m) { i++; continue; }

    const ident = m[0].toLowerCase();
    const stmtStart = i;
    i += ident.length;

    if (ident === 'if') {
      i = skipIfStatement(content, i);
      consume('if', stmtStart, i);
    } else {
      i = skipStatement(content, i);
      consume(ident === 'require' || ident === 'vacation' ? ident : 'other', stmtStart, i);
    }
  }

  return { blocks, trailing: content.slice(segmentStart) };
}

/** What stands ahead of a block's statement. */
const leadingText = (block: TopBlock): string => block.raw.slice(0, block.raw.length - block.statement.length);

/** `parts` that are comments, with a blank line between them. */
function joinComments(parts: string[]): string {
  return parts.map((part) => part.trim()).filter((part) => part && !withoutComments(part).trim()).join('\n\n');
}

/** Only the heading of the matched rule belongs to the generator. */
function withoutHeading(leading: string, rule?: FilterRule): string {
  const heading = rule && RULE_COMMENT_PREFIX + rule.name.replace(/\s+/g, ' ').trimEnd();
  for (const start of topLevelCommentLines(leading).reverse()) {
    const line = lineAt(leading, start).trim();
    if (heading ? line !== heading.trimEnd() : !/^# (?:Vacation auto-reply|Vacation forwarding|Rule:.*)$/.test(line)) continue;
    return leading.slice(0, start) + leading.slice(pastLine(leading, start));
  }
  return leading;
}

/** A require list is rebuilt from its extensions, so its notes go above it. */
function blockNotes(block: TopBlock): string[] {
  return [leadingText(block), ...sieveTokens(block.statement).filter(isComment)];
}

/** The `comments` of a ParseResult. */
function commentsPart(above: string[], below: string[], byRule?: Map<string, string>): { comments?: ScriptComments } {
  const comments = { above: joinComments(above), below: joinComments(below), ...(byRule?.size ? { byRule } : {}) };
  return comments.above || comments.below || byRule?.size ? { comments } : {};
}

/** The capabilities the top-level `require` statements of `content` name. */
function requiredCapabilities(content: string): string[] {
  return scanTopLevel(content)
    .filter((block) => block.kind === 'require')
    .flatMap((block) => stringValues(block.statement));
}

/**
 * Extract the last contiguous block of comments immediately preceding a
 * statement - comments separated from the statement by a blank line are not
 * considered its leading commentary (they likely belong to the previous
 * block, e.g. a trailing "# Nextcloud Mail - end" marker).
 */
function lastCommentChunk(leading: string): string {
  const parts = leading.split(/\r?\n\s*\r?\n/).map(s => s.trim()).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

function detectOriginLabel(leading: string): string {
  const chunk = lastCommentChunk(leading);
  const lower = chunk.toLowerCase();
  if (/rule:\s*\[/i.test(chunk) || /roundcube|managesieve/.test(lower)) return 'Roundcube';
  if (/nextcloud/.test(lower)) return 'Nextcloud';
  if (/horde|ingo/.test(lower)) return 'Horde';
  if (/kolab/.test(lower)) return 'Kolab';
  if (/dovecot/.test(lower)) return 'Dovecot';
  if (/thunderbird/.test(lower)) return 'Thunderbird';
  return 'External';
}

function extractName(leading: string, fallback: string): string {
  // Roundcube: "# rule:[Name]"
  const rc = leading.match(/#\s*rule:\s*\[([^\]]+)\]/i);
  if (rc) return rc[1].trim();

  // "# Rule: Name"
  const rr = leading.match(/#\s*Rule:\s*(.+?)\s*$/mi);
  if (rr) return rr[1].trim();

  // Last non-empty trimmed comment line
  const lines = leading.split('\n').map(l => l.replace(/^\s*#\s*/, '').trim()).filter(Boolean);
  const last = lines[lines.length - 1];
  if (last && last.length <= 80 && !/^\/\*|\*\/$/.test(last)) return last;

  return fallback;
}

function splitTopLevelComma(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  while (i < s.length) {
    const end = skipToken(s, i);
    if (end !== i) { i = end; continue; }
    const c = s[i];
    if (c === '(' || c === '[' || c === '{') { depth++; i++; continue; }
    if (c === ')' || c === ']' || c === '}') { depth--; i++; continue; }
    if (c === ',' && depth === 0) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
    i++;
  }
  parts.push(s.slice(start));
  return parts.map(p => p.trim()).filter(Boolean);
}

function splitStatements(body: string): string[] {
  const stmts: string[] = [];
  let start = 0;
  let i = 0;
  while (i < body.length) {
    const end = skipToken(body, i);
    if (end !== i) { i = end; continue; }
    if (body[i] === ';') {
      stmts.push(body.slice(start, i));
      start = i + 1;
    }
    i++;
  }
  const tail = body.slice(start).trim();
  if (tail) stmts.push(tail);
  return stmts.map(s => s.trim()).filter(Boolean);
}

function normalizeHeaderName(name: string): { field: FilterConditionField; headerName?: string } {
  const lc = name.toLowerCase();
  const field = fieldForHeader(lc);
  if (field) return { field };
  return { field: 'header', headerName: name };
}

/**
 * The value-tail of a header/body test: either a single quoted string or a
 * Sieve list literal ["a", "b", ...]. Returns the unwrapped value(s),
 * preserving the array shape when present so the caller can detect
 * multi-value conditions.
 */
function parseValueTail(raw: string): string | string[] | null {
  const trimmed = raw.trim();
  // List form
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1);
    const items: string[] = [];
    const re = /"((?:[^"\\]|\\.)*)"/g;
    let mm: RegExpExecArray | null;
    let cursor = 0;
    while ((mm = re.exec(inner)) !== null) {
      // Ensure only whitespace and commas appear between items
      if (inner.slice(cursor, mm.index).replace(/[\s,]/g, '') !== '') return null;
      items.push(unescapeSieveString(mm[1]));
      cursor = mm.index + mm[0].length;
    }
    if (inner.slice(cursor).replace(/[\s,]/g, '') !== '') return null;
    if (items.length === 0) return null;
    return items.length === 1 ? items[0] : items;
  }
  // Single string form
  const single = /^"((?:[^"\\]|\\.)*)"$/.exec(trimmed);
  if (single) return unescapeSieveString(single[1]);
  return null;
}

/**
 * The text of a :matches pattern whose only wildcard is one `*` at its end or
 * its start, unescaped. Null for any other pattern.
 */
function literalAround(pattern: string, side: 'start' | 'end'): string | null {
  const body = side === 'end' ? /^((?:[^*?\\]|\\[\s\S])*)\*$/.exec(pattern) : /^\*((?:[^*?\\]|\\[\s\S])*)$/.exec(pattern);
  return body ? body[1].replace(/\\([\s\S])/g, '$1') : null;
}

/**
 * Classify a :matches value (or values) into starts_with / ends_with /
 * matches by inspecting wildcard positions. For multi-value, all items
 * must share the same shape; otherwise we fall back to 'matches' and
 * keep the wildcards verbatim.
 */
function classifyMatches(
  values: string | string[],
): { comparator: 'starts_with' | 'ends_with' | 'matches'; stripped: string | string[] } {
  const arr = Array.isArray(values) ? values : [values];
  for (const [side, comparator] of [['end', 'starts_with'], ['start', 'ends_with']] as const) {
    const literals = arr.map((v) => literalAround(v, side)).filter((v): v is string => v !== null);
    if (literals.length === arr.length) return { comparator, stripped: Array.isArray(values) ? literals : literals[0] };
  }
  return { comparator: 'matches', stripped: values };
}

/**
 * The builder's comparator for a header or body test's match type. The
 * builder has no "does not match regex" or "does not match the pattern".
 */
function matchComparator(
  tag: string,
  negated: boolean,
  value: string | string[],
): { comparator: FilterComparator; value: string | string[] } | null {
  if ((tag === 'regex' || tag === 'matches') && negated) return null;
  if (tag === 'contains') return { comparator: negated ? 'not_contains' : 'contains', value };
  if (tag === 'is') return { comparator: negated ? 'not_is' : 'is', value };
  if (tag === 'regex') return { comparator: 'regex', value };
  const classified = classifyMatches(value);
  return { comparator: classified.comparator, value: classified.stripped };
}

/**
 * has_type: ":matches <headers> <value-tail>"
 * - Current emit form uses a header-list ["Content-Disposition", "Content-Type"]
 *   to catch senders who put the filename only in Content-Type's name= param
 *   (Microsoft SMTPSVC, PrintToMail.net, etc.).
 * - Legacy emit form used a single "Content-Disposition" header - still
 *   recognised here so rules saved before the fix remain editable.
 * Each value item must be a "*.<ext>*" wildcard pattern.
 */
function parseAttachmentTypeTest(rawHeaders: string, rawValue: string): FilterCondition | null {
  // Header part: accept either a single quoted string or a 2-element list
  // containing exactly Content-Disposition + Content-Type (in any order).
  const single = rawHeaders.trim() === `"${ATTACHMENT_NAME_HEADERS[0]}"`;
  const listForm = /^\[\s*((?:"(?:[^"\\]|\\.)*"\s*,?\s*)+)\]$/.exec(rawHeaders.trim());
  let headersOk = false;
  if (single) {
    headersOk = true;
  } else if (listForm) {
    const inner = listForm[1];
    const items: string[] = [];
    const re = /"((?:[^"\\]|\\.)*)"/g;
    let mm: RegExpExecArray | null;
    while ((mm = re.exec(inner)) !== null) items.push(unescapeSieveString(mm[1]));
    const expected = new Set<string>(ATTACHMENT_NAME_HEADERS);
    const got = new Set(items);
    headersOk =
      items.length === expected.size &&
      [...expected].every((h) => got.has(h));
  }
  if (!headersOk) return null;
  const tail = parseValueTail(rawValue);
  if (tail === null) return null;
  const arr = Array.isArray(tail) ? tail : [tail];
  const exts: string[] = [];
  for (const item of arr) {
    const em = /^\*\.((?:[^*\\]|\\.)+)\*$/.exec(item);
    if (!em) return null;
    exts.push(unescapeSieveString(em[1]));
  }
  return { field: 'attachment', comparator: 'has_type', value: exts.length === 1 ? exts[0] : exts };
}

/**
 * `address [:all|:domain] :is` and `address [:all] :contains` on From/To/Cc,
 * as the generator writes the address_is / domain_is / address_contains
 * comparators. Sieve takes tagged arguments in any order, so the address
 * part may also follow the match type. Anything else about an address test
 * (another part, another match type, a negation) has no builder equivalent
 * and is left for the opaque fallback.
 */
function parseAddressTest(m: RegExpExecArray, negated: boolean): FilterCondition | null {
  const [, partBefore, tag, partAfter, headerName, rawTail] = m;
  if (negated || (partBefore && partAfter)) return null;
  const field = fieldForHeader(unescapeSieveString(headerName));
  const value = parseValueTail(rawTail);
  if (!field || field === 'subject' || value === null) return null;
  const domain = (partBefore ?? partAfter) === ':domain';
  if (tag === 'contains') return domain ? null : { field, comparator: 'address_contains', value };
  return { field, comparator: domain ? 'domain_is' : 'address_is', value };
}

/**
 * `envelope "to"` as the generator writes "Delivered to": `:is` on the
 * whole address, `:domain :is`, or `:contains`. The address part and the
 * match type may come in either order. Another envelope part (from), the
 * local part, a negation or another match type stay opaque.
 */
function parseEnvelopeTest(m: RegExpExecArray, negated: boolean): FilterCondition | null {
  const [, partBefore, tag, partAfter, envelopePart, rawTail] = m;
  if (negated || (partBefore && partAfter)) return null;
  if (unescapeSieveString(envelopePart).toLowerCase() !== 'to') return null;
  const value = parseValueTail(rawTail);
  if (value === null) return null;
  const domain = (partBefore ?? partAfter) === ':domain';
  if (tag === 'contains') return domain ? null : { field: 'delivered_to', comparator: 'contains', value };
  return { field: 'delivered_to', comparator: domain ? 'domain_is' : 'address_is', value };
}

function parseHeaderTest(m: RegExpExecArray, negated: boolean): FilterCondition | null {
  const [, tag, headerName, rawTail] = m;
  const value = parseValueTail(rawTail);
  if (value === null) return null;
  const match = matchComparator(tag, negated, value);
  if (!match) return null;
  const { field, headerName: customHeaderName } = normalizeHeaderName(unescapeSieveString(headerName));
  const cond: FilterCondition = { field, comparator: match.comparator, value: match.value };
  if (customHeaderName !== undefined) cond.headerName = customHeaderName;
  return cond;
}

function parseBodyTest(m: RegExpExecArray, negated: boolean): FilterCondition | null {
  const [, tag, rawTail] = m;
  const value = parseValueTail(rawTail);
  if (value === null) return null;
  const match = matchComparator(tag, negated, value);
  return match && { field: 'body', comparator: match.comparator, value: match.value };
}

function parseAtom(raw: string): FilterCondition | null {
  let s = raw.trim();
  let negated = false;

  if (/^not\b/.test(s)) {
    negated = true;
    s = s.replace(/^not\s*/, '').trim();
    if (s.startsWith('(') && s.endsWith(')')) {
      s = s.slice(1, -1).trim();
    }
  }

  // Match attachment-aware :mime :anychild tests before the generic header
  // pattern - emitted by our own generator for field === 'attachment'.
  // has_any: ":contains Content-Disposition attachment"
  // The builder has no "not" for attachment and size tests.
  let m = ATTACHMENT_ANY_TEST_RE.exec(s);
  if (m) {
    if (negated) return null;
    return { field: 'attachment', comparator: 'has_any', value: '' };
  }
  m = /^header\s+:mime\s+:anychild\s+:matches\s+(\[[\s\S]+?\]|"[^"]+")\s+([\s\S]+)$/.exec(s);
  if (m && !negated) {
    const result = parseAttachmentTypeTest(m[1], m[2]);
    if (result) return result;
  }
  // Unknown :mime :anychild pattern (e.g. from external scripts) - bail to
  // opaque rendering so we don't silently misrepresent the script.
  if (/^header\s+:mime\s+:anychild\b/.test(s)) {
    return null;
  }

  m = /^address\s+(?:(:all|:domain)\s+)?:(is|contains)\s+(?:(:all|:domain)\s+)?"((?:[^"\\]|\\.)*)"\s+([\s\S]+)$/.exec(s);
  if (m) return parseAddressTest(m, negated);

  m = /^envelope\s+(?:(:all|:domain)\s+)?:(is|contains)\s+(?:(:all|:domain)\s+)?"((?:[^"\\]|\\.)*)"\s+([\s\S]+)$/.exec(s);
  if (m) return parseEnvelopeTest(m, negated);

  m = /^header\s+:(contains|is|matches|regex)\s+"((?:[^"\\]|\\.)*)"\s+([\s\S]+)$/.exec(s);
  if (m) return parseHeaderTest(m, negated);

  m = /^body\s+:(contains|is|matches|regex)\s+([\s\S]+)$/.exec(s);
  if (m) return parseBodyTest(m, negated);

  m = /^size\s+:(over|under)\s+(\d+)$/.exec(s);
  if (m && !negated) {
    return { field: 'size', comparator: m[1] === 'over' ? 'greater_than' : 'less_than', value: m[2] };
  }

  return null;
}

function parseCondition(raw: string): { matchType: 'all' | 'any'; conditions: FilterCondition[] } | null {
  const s = raw.trim();
  if (!s) return null;

  const allMatch = /^allof\s*\(([\s\S]*)\)$/.exec(s);
  const anyMatch = /^anyof\s*\(([\s\S]*)\)$/.exec(s);
  let matchType: 'all' | 'any' = 'all';
  let inner: string;
  if (allMatch) { matchType = 'all'; inner = allMatch[1]; }
  else if (anyMatch) { matchType = 'any'; inner = anyMatch[1]; }
  else inner = s;

  const parts = splitTopLevelComma(inner);
  const conditions: FilterCondition[] = [];
  for (const part of parts) {
    const atom = parseAtom(part);
    if (!atom) return null;
    conditions.push(atom);
  }
  return { matchType, conditions };
}

function parseAction(raw: string): FilterAction | null {
  const s = raw.trim();

  let m = /^fileinto\s+:copy\s+"((?:[^"\\]|\\.)*)"$/.exec(s);
  if (m) return { type: 'copy', value: unescapeSieveString(m[1]) };

  m = /^fileinto\s+"((?:[^"\\]|\\.)*)"$/.exec(s);
  if (m) return { type: 'move', value: unescapeSieveString(m[1]) };

  m = /^fileinto\s+(:copy\s+)?:mailboxid\s+"((?:[^"\\]|\\.)*)"\s+"((?:[^"\\]|\\.)*)"$/.exec(s);
  if (m) {
    return {
      type: m[1] ? 'copy' : 'move',
      value: unescapeSieveString(m[3]),
      mailboxId: unescapeSieveString(m[2]),
    };
  }

  m = /^redirect\s+(:copy\s+)?"((?:[^"\\]|\\.)*)"$/.exec(s);
  if (m) {
    const action: FilterAction = { type: 'forward', value: unescapeSieveString(m[2]) };
    if (m[1]) action.keepCopy = true;
    return action;
  }

  m = /^addflag\s+"((?:[^"\\]|\\.)*)"$/.exec(s);
  if (m) {
    const flag = unescapeSieveString(m[1]);
    if (flag === SEEN_FLAG) return { type: 'mark_read' };
    if (flag === FLAGGED_FLAG) return { type: 'star' };
    if (flag.startsWith(KEYWORD_PREFIX)) return { type: 'add_label', value: flag.slice(KEYWORD_PREFIX.length) };
    return null;
  }

  m = /^reject\s+"((?:[^"\\]|\\.)*)"$/.exec(s);
  if (m) return { type: 'reject', value: unescapeSieveString(m[1]) };

  if (/^discard$/.test(s)) return { type: 'discard' };
  if (/^keep$/.test(s)) return { type: 'keep' };
  if (/^stop$/.test(s)) return { type: 'stop' };

  return null;
}

function findBodyOpenBrace(s: string): number {
  // Locate the first `{` that introduces the if-block body, skipping over
  // strings and comments. A naive indexOf('{') would otherwise pick
  // up braces inside condition values (e.g. `:contains "{foo}"`).
  let i = 0;
  while (i < s.length) {
    const end = skipToken(s, i);
    if (end !== i) { i = end; continue; }
    if (s[i] === '{') return i;
    i++;
  }
  return -1;
}

function parseIfBlockToRule(block: TopBlock, idPrefix: string, index: number): FilterRule | null {
  const stmt = block.statement;
  const afterIf = stmt.replace(/^if\s+/, '');
  const braceIdx = findBodyOpenBrace(afterIf);
  // scanTopLevel's skipIfStatement uses balanced-brace scanning, so the
  // statement always terminates at the matching `}`.
  const lastBraceIdx = afterIf.length - 1;
  if (braceIdx === -1 || afterIf[lastBraceIdx] !== '}' || lastBraceIdx < braceIdx) return null;

  const condStr = afterIf.slice(0, braceIdx).trim();
  const bodyStr = afterIf.slice(braceIdx + 1, lastBraceIdx).trim();

  const cond = parseCondition(condStr);
  if (!cond || cond.conditions.length === 0) return null;

  const actionStmts = splitStatements(bodyStr);
  const actions: FilterAction[] = [];
  for (const st of actionStmts) {
    const a = parseAction(st);
    if (!a) return null;
    actions.push(a);
  }
  if (actions.length === 0) return null;

  let stopProcessing = false;
  if (actions.length > 0 && actions[actions.length - 1].type === 'stop') {
    const hasNonStop = actions.some(a => a.type !== 'stop');
    if (hasNonStop) {
      stopProcessing = true;
      actions.pop();
    }
  }

  const leading = leadingText(block);
  const originLabel = detectOriginLabel(leading);
  const name = extractName(leading, `Rule ${index + 1}`);

  return {
    id: `${idPrefix}-${index}`,
    name,
    enabled: true,
    matchType: cond.matchType,
    conditions: cond.conditions,
    actions,
    stopProcessing,
    origin: 'external',
    originLabel,
    rawBlock: block.raw,
  };
}

function makeOpaqueRule(block: TopBlock, idPrefix: string, index: number): FilterRule {
  const leading = leadingText(block);
  const originLabel = detectOriginLabel(leading);
  const name = extractName(leading, `External rule ${index + 1}`);
  return {
    id: `${idPrefix}-${index}`,
    name,
    enabled: true,
    matchType: 'all',
    conditions: [],
    actions: [],
    stopProcessing: false,
    origin: 'opaque',
    originLabel,
    rawBlock: block.raw,
  };
}

/**
 * Nextcloud Mail wraps its managed filter region with a pair of
 * `### Nextcloud Mail: Filters ### DON'T EDIT ###` markers and typically
 * emits two such regions - one enclosing its own `require [...]` line and
 * another enclosing the if-blocks it generates from its `# FILTER: [...]`
 * JSON comments. Parsing the interior blocks individually loses the outer
 * markers (causing later rules to fall back to "External") and mis-attaches
 * them to neighboring blocks on round-trip.
 *
 * Treat each marker-pair as one opaque external rule so the whole region
 * round-trips verbatim, merge any require tokens into the top-level list,
 * and drop regions that carry nothing but a require (their extensions are
 * already represented in the merged require line).
 */
function extractNextcloudRegions(content: string): {
  cleaned: string;
  rules: FilterRule[];
  requires: string[];
} {
  const marker = NEXTCLOUD_BLOCK_MARKER;
  // Only a comment line counts. The same text inside a string (a rule's value,
  // an auto-reply) is data, and taken for a region it would be written back
  // as live Sieve.
  const positions = topLevelCommentLines(content).filter((start) => content.startsWith(marker, start));

  if (positions.length < 2) {
    return { cleaned: content, rules: [], requires: [] };
  }

  const rules: FilterRule[] = [];
  const requires: string[] = [];

  let cleaned = '';
  let cursor = 0;

  for (let i = 0; i + 1 < positions.length; i += 2) {
    const start = positions[i];
    const closeStart = positions[i + 1];
    const lineEnd = content.indexOf('\n', closeStart + marker.length);
    const end = lineEnd === -1 ? content.length : lineEnd + 1;

    cleaned += content.slice(cursor, start);
    const raw = content.slice(start, end);

    // Read as statements: a value or an auto-reply may hold the word as well.
    for (const capability of requiredCapabilities(raw)) {
      if (!requires.includes(capability)) requires.push(capability);
    }

    if (scanTopLevel(raw).some((block) => block.kind !== 'require')) {
      rules.push({
        id: `nextcloud-${rules.length}`,
        name: 'Nextcloud Mail filters',
        enabled: true,
        matchType: 'all',
        conditions: [],
        actions: [],
        stopProcessing: false,
        origin: 'opaque',
        originLabel: 'Nextcloud',
        rawBlock: raw,
      });
    }

    cursor = end;
  }

  cleaned += content.slice(cursor);
  return { cleaned, rules, requires };
}

function parseExternalRules(
  content: string,
  idPrefix: string,
): {
  rules: FilterRule[]; externalRequires: string[]; hasContent: boolean;
  /** Comments ahead of a `require`, and behind the last statement. */
  loose: { above: string[]; trailing: string };
} {
  const { blocks, trailing } = scanScript(content);
  const above: string[] = [];
  const rules: FilterRule[] = [];
  const externalRequires: string[] = [];
  let index = 0;

  for (const block of blocks) {
    if (block.kind === 'require') {
      for (const tok of stringValues(block.statement)) {
        if (!externalRequires.includes(tok)) externalRequires.push(tok);
      }
      above.push(...blockNotes(block));
      continue;
    }

    if (block.kind === 'if') {
      const rule = parseIfBlockToRule(block, idPrefix, index);
      rules.push(rule ?? makeOpaqueRule(block, idPrefix, index));
      index++;
      continue;
    }

    // vacation/other: treat as opaque preserved block
    rules.push(makeOpaqueRule(block, idPrefix, index));
    index++;
  }

  return { rules, externalRequires, hasContent: blocks.length > 0, loose: { above, trailing } };
}

/** The metadata block, if it is complete and valid, and the script after it. */
function readMetadata(content: string, beginIdx: number): {
  metadata: FilterMetadata; afterMetadata: string; belowExternalHeader: string;
} | null {
  const endIdx = content.indexOf(METADATA_END, beginIdx);
  if (endIdx === -1) return null;
  // The comment ends at its first "*/". Anything between that and the end
  // marker would be live script that nothing here reads.
  if (content.indexOf('*/', beginIdx + 2) !== endIdx + METADATA_END.indexOf('*/')) return null;

  const jsonStart = beginIdx + METADATA_BEGIN.length;
  const jsonStr = content.slice(jsonStart, endIdx).trim();

  let metadata: FilterMetadata;
  try {
    metadata = JSON.parse(jsonStr);
  } catch (e) {
    debug.warn('filters', 'Failed to parse Sieve metadata JSON:', e);
    return null;
  }

  // Version 2 only marks fields older builds do not know (see FilterMetadata).
  if (!metadata || (metadata.version !== 1 && metadata.version !== 2)) return null;
  if (!Array.isArray(metadata.rules)) return null;

  for (const rule of metadata.rules) {
    if (!isValidRule(rule)) return null;
  }
  if (metadata.vacation !== undefined) {
    const reply = metadata.vacation;
    if (!reply || typeof reply.isEnabled !== 'boolean' || typeof reply.textBody !== 'string') return null;
    if (reply.subject === undefined) reply.subject = '';
    if (typeof reply.subject !== 'string') return null;
  }
  // Forwarding that cannot be read could be written back without its
  // period; as with a rule, the script then counts as edited by hand.
  if (metadata.vacationForward !== undefined && !isValidVacationForward(metadata.vacationForward)) {
    return null;
  }
  if (metadata.vacationAudience !== undefined && !isValidVacationAudience(metadata.vacationAudience)) {
    return null;
  }

  // Scan the portion AFTER the metadata block for external rules. A prior
  // Bulwark save may have emitted its "External rules" header here; strip
  // it so it does not get re-attached to the first external rule's rawBlock
  // and written out twice on the next save.
  const body = content.slice(endIdx + METADATA_END.length);
  const header = EXTERNAL_RULES_HEADER_RE.exec(body);
  return {
    metadata,
    afterMetadata: body.replace(EXTERNAL_RULES_HEADER_RE, ''),
    belowExternalHeader: header ? body.slice(header.index + header[0].length) : '',
  };
}

/** Whether activating `content` may add or update Bulwark's own vacation include. */
export function canAddVacationInclude(content: string, parsed: Pick<ParseResult, 'isOpaque' | 'vacationScriptName'>): boolean {
  if (parsed.isOpaque) return false;
  if (scriptActions(content).some((action) => action.type === 'reply')) return false;
  if (!parsed.vacationScriptName && includedNames(content).some(isServerVacationScript)) return false;
  return true;
}

/** Add the active reply to an idle script without moving any of its rules. */
export function withVacationInclude(
  content: string,
  name: string,
  options?: { vacationAudienceIdle?: boolean; extensions?: readonly string[] },
): string {
  const start = content.indexOf(METADATA_BEGIN);
  const end = start < 0 ? 0 : content.indexOf(METADATA_END, start) + METADATA_END.length;
  const metadata = start < 0
    ? { version: 1 as const, rules: [], vacation: detectVacationOnlyScript(content)?.vacation }
    : readMetadata(content, start)?.metadata;
  if (!metadata) return content;

  const audience = !options?.vacationAudienceIdle ? metadata.vacationAudience : undefined;
  const audiencePeriod = audience && supportsPeriods(options?.extensions) ? periodTests(audience) : null;

  const previous = parseScript(content).vacationScriptName;
  if (previous) {
    if (previous === name) return content;
    const shapes = [
      vacationIncludeLines(previous, undefined, null),
      ...(metadata.vacationAudience ? [
        vacationIncludeLines(previous, metadata.vacationAudience, null),
        vacationIncludeLines(previous, metadata.vacationAudience, periodTests(metadata.vacationAudience)),
      ] : []),
    ];
    let offset = 0;
    for (const block of scanTopLevel(content)) {
      offset += block.raw.length;
      if (offset <= end || !shapes.some((lines) => isWritten(block.statement, lines))) continue;
      // The included script name is the last string token in the block,
      // after any envelope or date tests wrapping it.
      const blockStart = offset - block.statement.length;
      let stringAt: [number, number] | null = null;
      for (let i = blockStart; i < offset;) {
        const next = skipToken(content, i);
        if (content.charCodeAt(i) === 34) stringAt = [i, next];
        i = next > i ? next : i + 1;
      }
      if (stringAt) return content.slice(0, stringAt[0]) + JSON.stringify(name) + content.slice(stringAt[1]);
    }
  }

  let reqEnd = 0;
  const requires: string[] = [];
  for (const block of scanTopLevel(content)) {
    if (block.kind !== 'require') break;
    reqEnd += block.raw.length;
    requires.push(...stringValues(block.statement));
  }
  const needed = [
    'include',
    ...(audience ? ['envelope'] : []),
    ...(audiencePeriod?.length ? PERIOD_REQUIRES : []),
  ].filter((ext) => !requires.includes(ext));
  const requireLines = needed.length === 0 ? []
    : needed.length === 1 ? [`require "${needed[0]}";`]
      : [`require [${needed.map((ext) => `"${ext}"`).join(', ')}];`];
  const includeLines = vacationIncludeLines(name, audience, audiencePeriod);
  const header = metadataComment({ ...metadata, includeVacation: true });

  // Server rules or a plugin section may stand above the metadata block.
  // Any added `require` must precede them (RFC 5228 §3.2), while the include
  // stays below the metadata block so Bulwark reads it back as its own.
  if (start > 0 && reqEnd <= start && scanTopLevel(content.slice(reqEnd, start)).length > 0) {
    const beforeMeta = requireLines.length === 0
      ? content.slice(0, start)
      : reqEnd === 0
        ? [...requireLines, content.slice(0, start)].join('\n')
        : [content.slice(0, reqEnd), ...requireLines, content.slice(reqEnd, start)].join('\n');
    return [beforeMeta + header, ...includeLines, content.slice(end)].join('\n');
  }

  // Nextcloud wraps its `require` line in a marker pair: step past the
  // closing marker so the include is not swallowed into that region.
  let at = Math.max(reqEnd, end);
  if (start < 0 && reqEnd > 0) {
    const openMarkers = topLevelCommentLines(content.slice(0, reqEnd))
      .filter((pos) => content.startsWith(NEXTCLOUD_BLOCK_MARKER, pos)).length;
    if (openMarkers % 2 === 1) {
      const nextLine = pastLine(content, at);
      if (lineAt(content, nextLine).trim() === NEXTCLOUD_BLOCK_MARKER) at = pastLine(content, nextLine);
    }
  }

  const prefix = start < 0 ? header + '\n' : content.slice(0, start) + header;
  return [
    prefix + content.slice(end, at),
    ...requireLines,
    ...includeLines,
    content.slice(at),
  ].join('\n');
}

/** A script with Bulwark's metadata block. */
function parseBulwarkScript(content: string, beginIdx: number): ParseResult {
  const read = readMetadata(content, beginIdx);
  if (!read) return OPAQUE;
  const { metadata, afterMetadata, belowExternalHeader } = read;
  const above = readPreamble(content.slice(0, beginIdx));
  // The server rules region is the host's, kept as it is (server-rules.ts).
  // Plugin sections are kept aside as they are; the save decides on each.
  const plugin = extractPluginSections(afterMetadata);
  const server = extractServerRules(plugin.cleaned);
  // Statements above the block run before Bulwark's rules, and a save has no
  // place for them there. A second server rules region has none either.
  if (above.hasStatements || (above.serverRules && server.serverRules)) return OPAQUE;
  const serverRules = above.serverRules || server.serverRules;
  const nextcloud = extractNextcloudRegions(server.cleaned);
  const external = parseExternalRules(nextcloud.cleaned, 'ext');

  // Parsed bulwark rules intentionally omit an explicit `origin` field so
  // round-trip equality with metadata-only callers holds. Absence of origin
  // is treated as 'bulwark' everywhere downstream.
  // Values only: a row that is kept as it is comes from the script itself.
  const bulwarkRules: FilterRule[] = metadata.rules.map((rule) => {
    const { origin: _origin, originLabel: _originLabel, rawBlock: _rawBlock, ...values } = rule;
    return values;
  });

  const own = findOwnBlocks(external.rules, metadata, belowExternalHeader);
  if (!own || (metadata.includeVacation === true && !own.include)) return OPAQUE;
  const byRule = new Map<string, string>();
  const loose: string[] = [];
  for (const block of own.own) {
    const rule = own.byBlock.get(block);
    const raw = block.rawBlock ?? '';
    const statement = statementOf(raw);
    const leading = withoutHeading(raw.slice(0, raw.length - statement.length), rule);
    const notes = joinComments([leading, ...sieveTokens(statement).filter(isComment)]);
    if (!notes) continue;
    if (rule) byRule.set(rule.id, notes);
    else loose.push(notes);
  }
  const filteredExternal = external.rules.filter(r => !own.own.has(r));

  // The include a save keeps, by the name it was written with: "vacation", or
  // "managed" on Stalwart 1.2. Written outside the audience test, as while the
  // auto-reply is off, it stays outside.
  const vacationScriptName = own.include?.scriptName;
  const vacationAudienceIdle = !!own.include && !!metadata.vacationAudience && !own.include.narrowed;

  const otherRules = [...nextcloud.rules, ...filteredExternal];
  // Someone who adds a rule may put its `require` at the top of the script.
  const aboveRequires = serverRules || otherRules.length > 0 ? above.requires : [];
  let externalRequires = [...new Set([...external.externalRequires, ...nextcloud.requires, ...aboveRequires])];

  // "include" belongs to the vacation include and the server rules, which
  // the generator adds back on its own; keep it only if an external rule
  // uses it too, so that turning the auto-reply off drops it from the
  // script.
  if (!otherRules.some(r => /\binclude\b/i.test(r.rawBlock || ''))) {
    externalRequires = externalRequires.filter(r => r !== 'include');
  }

  return {
    rules: [...bulwarkRules, ...otherRules],
    isOpaque: false,
    vacation: metadata.vacation,
    externalRequires,
    ...(metadata.includeVacation === true ? { includeVacation: true, ...(vacationScriptName ? { vacationScriptName } : {}) } : {}),
    ...(metadata.vacationForward ? { vacationForward: metadata.vacationForward } : {}),
    ...(metadata.vacationAudience ? { vacationAudience: metadata.vacationAudience } : {}),
    ...(vacationAudienceIdle ? { vacationAudienceIdle: true } : {}),
    ...(serverRules ? { serverRules } : {}),
    ...sectionsPart([...above.sections, ...plugin.sections], above.requires),
    ...commentsPart([...above.comments, ...external.loose.above], [...loose, external.loose.trailing], byRule),
  };
}

/**
 * What stands above Bulwark's metadata block: the server rules region and
 * plugin sections, which have a place of their own on a save, the
 * capabilities required there, and whether there is any other statement.
 * Comments and `require` lines are none.
 */
function readPreamble(preamble: string): {
  sections: PluginSection[]; serverRules: string; requires: string[]; hasStatements: boolean; comments: string[];
} {
  const plugin = extractPluginSections(preamble);
  const server = extractServerRules(plugin.cleaned);
  const { blocks, trailing } = scanScript(server.cleaned);
  return {
    sections: plugin.sections,
    serverRules: server.serverRules,
    requires: requiredCapabilities(preamble),
    hasStatements: blocks.some((block) => block.kind !== 'require'),
    comments: [...blocks.flatMap(blockNotes), trailing],
  };
}

/**
 * The kept plugin sections for a ParseResult. A plugin puts the `require`
 * its section needs at the top of the script, before Bulwark's metadata:
 * those capabilities go with the sections, on top of what each section is
 * seen to use.
 */
function sectionsPart(sections: PluginSection[], preambleRequires: string[]): { pluginSections?: PluginSection[] } {
  if (sections.length === 0) return {};
  return {
    pluginSections: sections.map((section) => ({
      ...section,
      requires: [...new Set([...section.requires, ...preambleRequires])],
    })),
  };
}

export function parseScript(content: string): ParseResult {
  const beginIdx = content.indexOf(METADATA_BEGIN);

  if (beginIdx !== -1) return parseBulwarkScript(content, beginIdx);

  // No metadata - check vacation-only first
  const vacationOnly = detectVacationOnlyScript(content);
  if (vacationOnly) return vacationOnly;

  // Extract Nextcloud-managed marker regions first so their interior is not
  // parsed as a series of loose if-blocks (which would lose the outer markers
  // and mis-label later blocks as generic "External").
  const plugin = extractPluginSections(content);
  const server = extractServerRules(plugin.cleaned);
  const nextcloud = extractNextcloudRegions(server.cleaned);
  const external = parseExternalRules(nextcloud.cleaned, 'ext');
  const serverPart = {
    ...(server.serverRules ? { serverRules: server.serverRules } : {}),
    ...sectionsPart(plugin.sections, []),
    ...(external.hasContent
      ? commentsPart(external.loose.above, [external.loose.trailing])
      : commentsPart([external.loose.trailing], [])),
  };

  const allRules = [...nextcloud.rules, ...external.rules];
  const allRequires = [...new Set([...external.externalRequires, ...nextcloud.requires])];

  if (allRules.length === 0 && (!external.hasContent || server.serverRules || plugin.sections.length > 0)) {
    // Entirely empty or whitespace/comments only - treat as empty, editable.
    // Preserve any require tokens lifted out of Nextcloud marker regions so
    // they can be re-emitted in the top-level require line. So is a script
    // with nothing but its requires and the server rules region: a host
    // made it to run its own rules, and left the filters to the user.
    return { rules: [], isOpaque: false, externalRequires: allRequires, ...serverPart };
  }

  if (allRules.length > 0) {
    return { rules: allRules, isOpaque: false, externalRequires: allRequires, ...serverPart };
  }

  return OPAQUE;
}
