/**
 * Which blocks under the metadata are the page's own. A block is one only when
 * its statement is exactly what the generator writes for the values in the
 * metadata, or what one earlier version wrote for them, apart from blanks and
 * line ends. Its comments and names have no say. The generator writes those
 * again; every other block is shown as a row and kept as it is.
 */
import type { FilterMetadata, FilterRule } from '@/lib/jmap/sieve-types';
import { isServerVacationScript, vacationCommandLine, vacationForwardLines, vacationIncludeLines } from '@/lib/sieve/generator';
import { EARLIER, PRESENT, holdLineBreaks, withLineBreaks, type Version } from '@/lib/sieve/old-forms';
import { periodTests } from '@/lib/sieve/period';
import { skipToken, stringValues } from '@/lib/sieve/scan';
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

export const isComment = (token: string) => token.startsWith('#') || token.startsWith('/*');

/** White space and comments do not change what the statement does. */
const statementKey = (source: string): string => sieveTokens(statementOf(source)).filter(t => !isComment(t)).join('\0');

/** Whether the statement matches the lines the generator writes. */
export function isWritten(statement: string, lines: string[] | null): boolean {
  return lines !== null && statementKey(statement) === statementKey(lines.join('\n'));
}

/** The blocks that are what `version` wrote for one of `rules` each. */
function rulesWritten(blocks: Map<FilterRule, string>, rules: FilterRule[], version: Version): Map<FilterRule, FilterRule> {
  const waiting = rules.map((rule) => ({
    rule, keys: new Set(version(rule).map((lines) => statementKey(lines.join('\n')))),
  }));
  const own = new Map<FilterRule, FilterRule>();
  for (const [block, key] of blocks) {
    const at = waiting.findIndex(({ keys }) => keys.has(key));
    if (at === -1) continue;
    own.set(block, waiting[at].rule);
    waiting.splice(at, 1);
  }
  return own;
}

/** A block letter for letter, but for line ends and the blanks in its name, which older versions wrote as they were. */
function blockText(source: string): string {
  const [name, ...lines] = source.replace(/\r\n?/g, '\n').trim().split('\n');
  return [name.replace(/\s+/g, ' ').trimEnd(), ...lines].join('\n');
}

/**
 * 1.26.1 took a rule block in an earlier form for someone else's: it wrote the
 * rule again and moved the old block below the header of the external rules.
 * Such a block goes: its name line and its layout are Bulwark's, letter for
 * letter, for a rule that is still in the metadata, and it is not what the
 * generator writes today. Anything else below that header stays.
 */
function leftBehind(blocks: FilterRule[], rules: FilterRule[], belowExternalHeader: string): FilterRule[] {
  const candidates = blocks.filter((block) => {
    const text = block.rawBlock?.trim();
    return !!text && belowExternalHeader.includes(text);
  });
  if (candidates.length === 0) return [];
  const waiting = rules.map((rule) => {
    const present = new Set(PRESENT(rule).map((lines) => statementKey(lines.join('\n'))));
    return new Set(EARLIER.flatMap((version) => version(rule))
      .map((lines) => lines.join('\n'))
      .filter((text) => !present.has(statementKey(text)))
      .map(blockText));
  });
  return candidates.filter((block) => {
    const at = waiting.findIndex((texts) => texts.has(blockText(block.rawBlock!)));
    if (at !== -1) waiting.splice(at, 1);
    return at !== -1;
  });
}

export interface OwnBlocks {
  own: Set<FilterRule>;
  /** The metadata rule for each matched block, so its notes follow it when moved. */
  byBlock: Map<FilterRule, FilterRule>;
  /** The include of the server's vacation script, when it is the page's own. */
  include?: { scriptName: string; narrowed: boolean };
}

/**
 * The blocks of `blocks` the generator writes again from `metadata`: one for
 * each rule that is on, one include, one auto-reply and one forwarding. A
 * second one is a row like any other block, unless 1.26.1 left it behind.
 */
export function findOwnBlocks(blocks: FilterRule[], metadata: FilterMetadata, belowExternalHeader = ''): OwnBlocks | null {
  const own = new Set<FilterRule>();
  const found: OwnBlocks = { own, byBlock: new Map() };
  const { vacation, vacationAudience: audience, vacationForward: forward } = metadata;
  const ruleBlocks = new Map<FilterRule, string>();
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

    // Before 1.24.0 a line break in the subject was written as it is.
    if (reply && [reply, { ...reply, subject: holdLineBreaks(reply.subject) }].some((r) =>
      isWritten(statement, [withLineBreaks(vacationCommandLine(r))]))) {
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

    ruleBlocks.set(block, statementKey(statement));
  }

  // A rule the generator leaves out has no block of its own.
  const written = metadata.rules.filter((r) => PRESENT(r).length > 0);
  const waiting = written.filter((r) => r.enabled);
  // One version writes the whole script, so the blocks are taken as one
  // version's: the one that wrote most of them, the newest of several. A block
  // that only another version would have written was changed since.
  found.byBlock = rulesWritten(ruleBlocks, waiting, PRESENT);
  // Only recent versions write this marker. A missing or edited block for an
  // enabled rule means the script was changed by hand; leave it in the raw
  // editor instead of rebuilding the old rule alongside or in place of the edit.
  if (metadata.externalRulesChecked && found.byBlock.size < waiting.length) return null;
  const most = Math.min(waiting.length, ruleBlocks.size);
  for (const version of EARLIER) {
    if (metadata.externalRulesChecked || found.byBlock.size === most) break;
    const then = rulesWritten(ruleBlocks, waiting, version);
    if (then.size > found.byBlock.size) found.byBlock = then;
  }
  const rules = found.byBlock.keys();
  for (const block of rules) own.add(block);
  // A save also moves hand-written blocks below the header. From then on
  // even a letter-for-letter match can be one the user meant to keep.
  if (!metadata.externalRulesChecked) {
    for (const block of leftBehind(blocks.filter((b) => !own.has(b)), written, belowExternalHeader)) own.add(block);
  }
  return found;
}
