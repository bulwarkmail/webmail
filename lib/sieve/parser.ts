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
import { isPeriodBoundary, periodTests } from '@/lib/sieve/period';
import { VACATION_FORWARD_MARKER_RE, isValidVacationForward } from '@/lib/sieve/vacation-forward';
import { isValidVacationAudience } from '@/lib/sieve/vacation-audience';
import { extractServerRules } from '@/lib/sieve/server-rules';
import { extractPluginSections, type PluginSection } from '@/lib/sieve/plugin-sections';
import { SPAM_GUARD, ruleStatementVariants } from '@/lib/sieve/generator';
import { skipBlockComment, skipHashComment, skipToken, stringValues, topLevelCommentLines } from '@/lib/sieve/scan';
import {
  ATTACHMENT_ANY_TEST_RE,
  ATTACHMENT_NAME_HEADERS,
  EXTERNAL_RULES_HEADER_RE,
  FLAGGED_FLAG,
  METADATA_BEGIN,
  METADATA_END,
  RULE_COMMENT_RE,
  SEEN_FLAG,
  VACATION_COMMENT_RE,
  fieldForHeader,
  isConditionField,
  singleLine,
  unescapeSieveString,
  valueList,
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

  return {
    rules: [],
    isOpaque: false,
    vacation: { isEnabled: true, subject, textBody: mimeBody ? mimeBody[1].trim() : reason },
    externalRequires: [],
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

function scanTopLevelWithTrailing(content: string): { blocks: TopBlock[]; trailing: string } {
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

function scanTopLevel(content: string): TopBlock[] {
  return scanTopLevelWithTrailing(content).blocks;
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

  const leading = block.raw.slice(0, block.statement ? block.raw.length - block.statement.length : 0);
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
  const leading = block.raw.slice(0, block.raw.length - block.statement.length);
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

function makeCommentRule(raw: string, idPrefix: string, index: number): FilterRule {
  const trimmed = raw.trim();
  return {
    id: `${idPrefix}-${index}`,
    name: extractName(trimmed, `External comment ${index + 1}`),
    enabled: true,
    matchType: 'all',
    conditions: [],
    actions: [],
    stopProcessing: false,
    origin: 'opaque',
    originLabel: detectOriginLabel(trimmed),
    rawBlock: trimmed,
  };
}

function parseExternalRules(
  content: string,
  idPrefix: string,
): { rules: FilterRule[]; statements: string[]; externalRequires: string[]; hasContent: boolean } {
  const { blocks, trailing } = scanTopLevelWithTrailing(content);
  const rules: FilterRule[] = [];
  const statements: string[] = [];
  const externalRequires: string[] = [];
  let index = 0;

  for (const block of blocks) {
    if (block.kind === 'require') {
      for (const tok of stringValues(block.statement)) {
        if (!externalRequires.includes(tok)) externalRequires.push(tok);
      }
      const leading = block.raw.slice(0, block.raw.length - block.statement.length);
      if (leading.trim().length > 0) {
        rules.push(makeCommentRule(leading, idPrefix, index));
        statements.push('');
        index++;
      }
      continue;
    }

    if (block.kind === 'if') {
      const rule = parseIfBlockToRule(block, idPrefix, index);
      rules.push(rule ?? makeOpaqueRule(block, idPrefix, index));
      statements.push(block.statement);
      index++;
      continue;
    }

    // vacation/other: treat as opaque preserved block
    rules.push(makeOpaqueRule(block, idPrefix, index));
    statements.push(block.statement);
    index++;
  }

  if (blocks.length > 0 && trailing.trim().length > 0) {
    rules.push(makeCommentRule(trailing, idPrefix, index));
    statements.push('');
  }

  return { rules, statements, externalRequires, hasContent: blocks.length > 0 };
}

/** The metadata block, if it is complete and valid, and the script after it. */
function readMetadata(content: string, beginIdx: number): { metadata: FilterMetadata; afterMetadata: string } | null {
  const endIdx = content.indexOf(METADATA_END, beginIdx);
  if (endIdx === -1) return null;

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
  const afterMetadata = content.slice(endIdx + METADATA_END.length).replace(EXTERNAL_RULES_HEADER_RE, '');
  return { metadata, afterMetadata };
}

const FLAG_ACTION_TYPES = new Set<FilterAction['type']>(['mark_read', 'star', 'add_label']);
const ADDRESS_COMPARATORS = new Set<FilterComparator>(['address_is', 'domain_is', 'address_contains']);
const collapseWs = (s: string) => s.replace(/\s+/g, ' ').trim();

function parseIfParts(
  statement: string,
): { condStr: string; actions: FilterAction[]; stopProcessing: boolean } | null {
  const afterIf = statement.replace(/^if\s+/i, '');
  if (afterIf === statement) return null;
  const braceIdx = findBodyOpenBrace(afterIf);
  if (braceIdx === -1) return null;
  // Require a single if { ... } block (no trailing elsif/else branch).
  if (skipBalanced(afterIf, braceIdx, '{', '}') !== afterIf.length) return null;

  const condStr = afterIf.slice(0, braceIdx).trim();
  const bodyStr = afterIf.slice(braceIdx + 1, afterIf.length - 1).trim();
  if (!condStr) return null;

  const actionStmts = splitStatements(bodyStr);
  const actions: FilterAction[] = [];
  for (const st of actionStmts) {
    const a = parseAction(st);
    if (!a) return null;
    actions.push(a);
  }
  if (actions.length === 0) return null;

  let stopProcessing = false;
  if (actions[actions.length - 1].type === 'stop' && actions.some(a => a.type !== 'stop')) {
    stopProcessing = true;
    actions.pop();
  }
  return { condStr, actions, stopProcessing };
}

function unwrapAllof(condStr: string): string[] | null {
  const m = /^allof\s*\(([\s\S]*)\)$/i.exec(condStr.trim());
  if (!m) return null;
  return splitTopLevelComma(m[1]);
}

function joinConditionParts(parts: string[]): string {
  return parts.length === 1 ? parts[0] : `allof(${parts.join(', ')})`;
}

/**
 * Removes generator-added period and spam guards from a block's condition so
 * older variants (e.g. `keep;`, legacy single-header attachment tests, or
 * pre-flag-reordering action order) can still be compared by meaning.
 */
function stripKnownGuards(condStr: string, rule: FilterRule): string | null {
  let inner = condStr.trim();
  const period = periodTests(rule);
  if (period === null) return null;
  if (period.length > 0) {
    const parts = unwrapAllof(inner);
    if (!parts || parts.length <= period.length) return null;
    for (let i = 0; i < period.length; i++) {
      if (collapseWs(parts[i]) !== collapseWs(period[i])) return null;
    }
    inner = joinConditionParts(parts.slice(period.length));
  }
  if (!rule.includeSpam) {
    const parts = unwrapAllof(inner);
    if (parts && parts.length > 1 && collapseWs(parts[parts.length - 1]) === collapseWs(SPAM_GUARD)) {
      inner = joinConditionParts(parts.slice(0, -1));
    }
  }
  return inner;
}

function parseRuleCondition(raw: string): { matchType: 'all' | 'any'; conditions: FilterCondition[] } | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^true$/i.test(s)) {
    return { matchType: 'all', conditions: [{ field: 'all', comparator: 'any', value: '' }] };
  }
  const direct = parseCondition(s);
  if (direct) return direct;

  // Handle atoms the generator emits that parseAtom leaves opaque (`true`,
  // `size :over/:under <N>[KMG]`) without changing external rule parsing.
  const allMatch = /^allof\s*\(([\s\S]*)\)$/i.exec(s);
  const anyMatch = /^anyof\s*\(([\s\S]*)\)$/i.exec(s);
  let matchType: 'all' | 'any' = 'all';
  let inner: string;
  if (allMatch) { matchType = 'all'; inner = allMatch[1]; }
  else if (anyMatch) { matchType = 'any'; inner = anyMatch[1]; }
  else inner = s;

  const conditions: FilterCondition[] = [];
  for (const part of splitTopLevelComma(inner)) {
    const t = part.trim();
    if (/^true$/i.test(t)) {
      conditions.push({ field: 'all', comparator: 'any', value: '' });
      continue;
    }
    const sizeMatch = /^size\s+:(over|under)\s+(\d+[KMG]?)$/i.exec(t);
    if (sizeMatch) {
      conditions.push({
        field: 'size',
        comparator: sizeMatch[1].toLowerCase() === 'over' ? 'greater_than' : 'less_than',
        value: sizeMatch[2].toUpperCase(),
      });
      continue;
    }
    const atom = parseAtom(t);
    if (!atom) return null;
    conditions.push(atom);
  }
  return conditions.length > 0 ? { matchType, conditions } : null;
}

function normalizeConditionKey(cond: FilterCondition): string {
  let field: FilterConditionField = cond.field;
  let headerName = '';
  if (field === 'header') {
    const rawHeader = singleLine(cond.headerName?.trim() || 'X-Unknown');
    const known = !ADDRESS_COMPARATORS.has(cond.comparator) ? fieldForHeader(rawHeader) : undefined;
    if (known) field = known;
    else headerName = rawHeader.toLowerCase();
  }
  let value: string | string[];
  if (field === 'all') {
    value = '';
  } else if (field === 'size') {
    const raw = String((Array.isArray(cond.value) ? cond.value[0] : cond.value) ?? '').trim();
    value = /^\d+[KMG]?$/i.test(raw) ? raw.toUpperCase() : '0';
  } else if (field === 'attachment' && cond.comparator === 'has_any') {
    value = '';
  } else if (field === 'attachment' && cond.comparator === 'has_type') {
    value = valueList(cond.value)
      .map(v => singleLine(v.replace(/^[.*]+/, '').trim()))
      .filter(Boolean)
      .sort();
  } else {
    value = valueList(cond.value).map(singleLine).sort();
  }
  return JSON.stringify([field, headerName, cond.comparator, value]);
}

function conditionsMatch(
  parsedMatchType: 'all' | 'any',
  parsedConditions: FilterCondition[],
  rule: FilterRule,
): boolean {
  if (rule.conditions.length === 0 || parsedConditions.length !== rule.conditions.length) return false;
  if (rule.conditions.length > 1 && parsedMatchType !== rule.matchType) return false;
  const expected = rule.conditions.map(normalizeConditionKey).sort();
  const actual = parsedConditions.map(normalizeConditionKey).sort();
  return expected.every((key, i) => key === actual[i]);
}

function actionMatches(actual: FilterAction, expected: FilterAction): boolean {
  if (expected.type === 'keep') {
    if (actual.type === 'keep') return true;
    // Older generators wrote bare `keep;`, while current ones write `fileinto "INBOX";` (#1027).
    return actual.type === 'move' && actual.value === 'INBOX' && !actual.mailboxId;
  }
  if (actual.type !== expected.type) return false;
  switch (expected.type) {
    case 'move':
    case 'copy': {
      const expectedPath = singleLine(expected.value || '');
      if ((actual.value || '') !== expectedPath) return false;
      if (!actual.mailboxId) return true;
      return Boolean(expected.mailboxId) && actual.mailboxId === singleLine(expected.mailboxId!);
    }
    case 'forward':
      return (actual.value || '') === singleLine(expected.value || '') &&
        Boolean(actual.keepCopy) === Boolean(expected.keepCopy);
    case 'add_label':
      return (actual.value || '') === singleLine(expected.value || '');
    case 'reject':
      return (actual.value || '') === (expected.value || '');
    case 'mark_read':
    case 'star':
    case 'discard':
    case 'stop':
      return true;
  }
}

function matchActionsOneToOne(expected: FilterAction[], actual: FilterAction[]): boolean {
  if (expected.length !== actual.length) return false;
  const used = new Array<boolean>(actual.length).fill(false);
  // Match stricter actions first (move/copy with mailboxId before flexible keep).
  const order = [...expected.keys()].sort((a, b) => {
    const score = (act: FilterAction) =>
      act.type === 'keep' ? 2 : (act.type === 'move' || act.type === 'copy') && act.mailboxId ? 0 : 1;
    return score(expected[a]) - score(expected[b]);
  });
  const dfs = (pos: number): boolean => {
    if (pos === order.length) return true;
    const exp = expected[order[pos]];
    for (let j = 0; j < actual.length; j++) {
      if (used[j] || !actionMatches(actual[j], exp)) continue;
      used[j] = true;
      if (dfs(pos + 1)) return true;
      used[j] = false;
    }
    return false;
  };
  return dfs(0);
}

function actionsMatch(actualActions: FilterAction[], actualStop: boolean, rule: FilterRule): boolean {
  const ordered = [
    ...rule.actions.filter(a => FLAG_ACTION_TYPES.has(a.type)),
    ...rule.actions.filter(a => !FLAG_ACTION_TYPES.has(a.type)),
  ];
  let expectedStop = rule.stopProcessing && !ordered.some(a => a.type === 'stop');
  if (ordered.length > 0 && ordered[ordered.length - 1].type === 'stop' && ordered.some(a => a.type !== 'stop')) {
    expectedStop = true;
    ordered.pop();
  }
  return actualStop === expectedStop && matchActionsOneToOne(ordered, actualActions);
}

function statementMatchesRule(statement: string, rule: FilterRule): boolean {
  if (!rule.enabled) return false;
  const normalizedStatement = statement.replace(/\r\n/g, '\n').trim();
  if (!normalizedStatement) return false;
  if (ruleStatementVariants(rule).includes(normalizedStatement)) return true;

  const parts = parseIfParts(normalizedStatement);
  if (!parts) return false;
  const coreCond = stripKnownGuards(parts.condStr, rule);
  if (!coreCond) return false;
  const cond = parseRuleCondition(coreCond);
  if (!cond) return false;
  return conditionsMatch(cond.matchType, cond.conditions, rule) &&
    actionsMatch(parts.actions, parts.stopProcessing, rule);
}

/**
 * A block after the metadata that is really one of Bulwark's if-blocks or
 * its vacation block, recognizable by the leading comment "# Rule: <name>"
 * (together with matching the metadata rule's generated statement or parsed
 * conditions and actions, so hand-edited blocks stay external while output
 * from older generators is still recognised) or "# Vacation auto-reply".
 */
function isBulwarkBlock(
  raw: string,
  statement: string,
  metadata: FilterMetadata,
  bulwarkRules: FilterRule[],
): boolean {
  // The name ends with its line, and may be empty.
  const match = raw.match(RULE_COMMENT_RE);
  if (match) {
    // The generator writes the name on one line, its whitespace runs
    // collapsed; compared as written, "Foo  Bar" would come back as
    // someone else's rule, and as one more copy on every save.
    const oneLine = (name: string) => name.replace(/\s+/g, ' ').trim();
    const name = oneLine(match[1]);
    if (bulwarkRules.some(b => oneLine(b.name) === name && statementMatchesRule(statement, b))) {
      return true;
    }
  }
  if (VACATION_COMMENT_RE.test(raw)) return true;
  // The generator writes the forwarding block from the metadata again.
  // Only written while switched on, so only then is such a block Bulwark's.
  if (metadata.vacationForward?.enabled && VACATION_FORWARD_MARKER_RE.test(raw)) return true;
  return false;
}

/**
 * The script the vacation block includes, so that a save keeps it:
 * "vacation", or "managed" on Stalwart 1.2. And whether that include stands
 * outside the audience test, as it is written while the auto-reply is off,
 * so that a save keeps that as well.
 */
function findVacationInclude(
  blocks: FilterRule[],
  metadata: FilterMetadata,
): { vacationScriptName?: string; vacationAudienceIdle: boolean } {
  if (metadata.includeVacation !== true) return { vacationAudienceIdle: false };
  for (const r of blocks) {
    const raw = r.rawBlock || '';
    if (!VACATION_COMMENT_RE.test(raw)) continue;
    // The statement on its own line: an audience domain like
    // "include.example" on the test above it is not one.
    const statement = raw.match(/^[ \t]*include\b[^;"]*"((?:[^"\\]|\\.)*)"[ \t]*;/m);
    if (statement?.[1]) {
      return {
        vacationScriptName: unescapeSieveString(statement[1]),
        // The audience test opens its block right before the statement.
        vacationAudienceIdle: !!metadata.vacationAudience && !/\{\s*$/.test(raw.slice(0, statement.index)),
      };
    }
  }
  return { vacationAudienceIdle: false };
}

/** A script with Bulwark's metadata block. */
function parseBulwarkScript(content: string, beginIdx: number): ParseResult {
  const read = readMetadata(content, beginIdx);
  if (!read) return OPAQUE;
  const { metadata, afterMetadata } = read;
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
  const bulwarkRules: FilterRule[] = metadata.rules;

  const filteredExternal = external.rules.filter(
    (r, i) => !isBulwarkBlock(r.rawBlock || '', external.statements[i] || '', metadata, bulwarkRules),
  );

  const { vacationScriptName, vacationAudienceIdle } = findVacationInclude(external.rules, metadata);

  const otherRules = [...nextcloud.rules, ...filteredExternal];
  // Someone who adds a rule may put its `require` at the top of the script.
  const aboveRequires = serverRules || otherRules.length > 0 ? above.requires : [];
  let externalRequires = [...new Set([...external.externalRequires, ...nextcloud.requires, ...aboveRequires])];

  // "include" belongs to the vacation include and the server rules, which
  // the generator adds back on its own; keep it only if an external rule
  // uses it too, so that turning the auto-reply off drops it from the
  // script.
  if (!otherRules.some(r => /\binclude\b/.test(r.rawBlock || ''))) {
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
  };
}

/**
 * What stands above Bulwark's metadata block: the server rules region and
 * plugin sections, which have a place of their own on a save, the
 * capabilities required there, and whether there is any other statement.
 * Comments and `require` lines are none.
 */
function readPreamble(preamble: string): {
  sections: PluginSection[]; serverRules: string; requires: string[]; hasStatements: boolean;
} {
  const plugin = extractPluginSections(preamble);
  const server = extractServerRules(plugin.cleaned);
  return {
    sections: plugin.sections,
    serverRules: server.serverRules,
    requires: requiredCapabilities(preamble),
    hasStatements: scanTopLevel(server.cleaned).some((block) => block.kind !== 'require'),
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
