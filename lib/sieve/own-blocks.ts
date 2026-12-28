/**
 * Which blocks under the metadata are the page's own. A block is one only when
 * its statement is exactly what the generator writes for the values in the
 * metadata, apart from blanks and line ends. Its comments and names have no
 * say. The generator writes those again; every other block is shown as a row
 * and kept as it is.
 */
import type { FilterMetadata, FilterRule } from '@/lib/jmap/sieve-types';
import { isServerVacationScript, ruleLines, vacationCommandLine, vacationForwardLines, vacationIncludeLines } from '@/lib/sieve/generator';
import { periodTests } from '@/lib/sieve/period';
import { skipToken, stringValues } from '@/lib/sieve/scan';
import { escapeMatchPattern, valueList } from '@/lib/sieve/strings';
import { normalizeVacationForward } from '@/lib/sieve/vacation-forward';

/** The source as its words, strings, comments and signs, each as written. */
export function sieveTokens(source: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < source.length) {
    let end = skipToken(source, i);
    if (end === i) {
      if (' \t\r\n'.includes(source[i])) { i++; continue; }
      const word = /:?[A-Za-z0-9_]+/y;
      word.lastIndex = i;
      end = word.test(source) ? word.lastIndex : i + 1;
    }
    tokens.push(source.slice(i, end).replace(/\r\n/g, '\n').replace(/\r$/, ''));
    i = end;
  }
  return tokens;
}

/** `source` without the comments and blank lines ahead of its first statement. */
export function statementOf(source: string): string {
  let i = 0;
  while (i < source.length) {
    if (' \t\r\n'.includes(source[i])) { i++; continue; }
    if (source[i] !== '#' && source[i] !== '/') break;
    const end = skipToken(source, i);
    if (end === i) break;
    i = end;
  }
  return source.slice(i);
}

/** Whether `statement` is what `lines`, as the generator returns them, say. */
export function isWritten(statement: string, lines: string[] | null): boolean {
  if (!lines) return false;
  const own = sieveTokens(statement);
  const written = sieveTokens(statementOf(lines.join('\n')));
  return own.length === written.length && own.every((token, i) => token === written[i]);
}

// What the server offers changes what a rule is written as.
const SERVERS = [[], ['mailboxid'], ['spamtestplus', 'relational'], ['mailboxid', 'spamtestplus', 'relational']];

/** 1.22.4 and 1.25.2 wrote "starts with" and "ends with" without escaping `*`, `?` and `\`. */
function oldWildcards(rule: FilterRule): FilterRule {
  return {
    ...rule,
    conditions: rule.conditions.map((c) => {
      if (c.comparator !== 'starts_with' && c.comparator !== 'ends_with') return c;
      // Only a value with such a character was written differently.
      if (valueList(c.value).every((v) => escapeMatchPattern(v) === v)) return c;
      const values = valueList(c.value).map((v) => (c.comparator === 'starts_with' ? `${v}*` : `*${v}`));
      return { ...c, comparator: 'matches', value: values };
    }),
  };
}

function writesRule(statement: string, rule: FilterRule): boolean {
  try {
    return [rule, oldWildcards(rule)].some((r) => SERVERS.some((extensions) =>
      isWritten(statement, ruleLines(r, extensions, extensions.includes('mailboxid')))));
  } catch {
    // Values the generator cannot write have no block of their own.
    return false;
  }
}

export interface OwnBlocks {
  own: Set<FilterRule>;
  /** The include of the server's vacation script, when it is the page's own. */
  include?: { scriptName: string; narrowed: boolean };
}

/**
 * The blocks of `blocks` the generator writes again from `metadata`: one for
 * each rule that is on, one include, one auto-reply and one forwarding. A
 * second one is a row like any other block.
 */
export function findOwnBlocks(blocks: FilterRule[], metadata: FilterMetadata): OwnBlocks {
  const own = new Set<FilterRule>();
  const found: OwnBlocks = { own };
  const { vacation, vacationAudience: audience, vacationForward: forward } = metadata;
  const waiting = metadata.rules.filter((r) => r.enabled);
  let reply = vacation?.isEnabled ? vacation : null;
  let forwarding = forward?.enabled ? forward : null;

  for (const block of blocks) {
    const statement = statementOf(block.rawBlock ?? '');

    const name = stringValues(statement).at(-1) ?? '';
    if (
      !found.include && metadata.includeVacation === true && isServerVacationScript(name) &&
      [
        vacationIncludeLines(name, undefined, null),
        ...(audience ? [vacationIncludeLines(name, audience, null), vacationIncludeLines(name, audience, periodTests(audience))] : []),
      ].some((lines) => isWritten(statement, lines))
    ) {
      found.include = { scriptName: name, narrowed: /^if\b/i.test(statement) };
      own.add(block);
      continue;
    }

    if (reply && isWritten(statement, [vacationCommandLine(reply)])) {
      reply = null;
      own.add(block);
      continue;
    }

    if (forwarding) {
      const period = periodTests(forwarding);
      const to = normalizeVacationForward(forwarding);
      if (period && [true, false].some((guard) => isWritten(statement, vacationForwardLines(to, period, guard)))) {
        forwarding = null;
        own.add(block);
        continue;
      }
    }

    const at = waiting.findIndex((r) => writesRule(statement, r));
    if (at !== -1) {
      waiting.splice(at, 1);
      own.add(block);
    }
  }
  return found;
}
