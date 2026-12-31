/**
 * What earlier versions wrote for a rule where it differs from what the
 * generator writes. Their scripts stay on the server until the next save, so
 * the parser has to know these blocks as Bulwark's own: a block it doesn't
 * know is kept beside the rewritten rule, and both run.
 *
 * Whoever changes what the generator writes for a rule adds the form it had
 * at the top of OLD_FORMS. A script marked `externalRulesChecked` is compared with
 * the present form only (own-blocks.ts), so the marker has to change along with it:
 * otherwise every script saved before counts as edited by hand.
 */
import { actionLine, flagsFirst, ruleLines } from '@/lib/sieve/generator';
import { ATTACHMENT_NAME_HEADERS, escapeSieveString, singleLine, valueList } from '@/lib/sieve/strings';
import type { FilterAction, FilterCondition, FilterRule } from '@/lib/jmap/sieve-types';

interface OldForm {
  /** The first release that writes the present form. */
  until: string;
  /** The condition that is written today as this one was then. */
  condition?: (condition: FilterCondition) => FilterCondition;
  /** The command an action was then, if it was another one. */
  action?: (action: FilterAction) => string | undefined;
  /** A line of the block as it was then. */
  line?: (line: string) => string;
  /** Actions in the order of the editor, a flag also behind a move. */
  actionsAsListed?: true;
  /** "Stop processing" without a stop behind a last "Delete silently" or "Reject". */
  noStopAfterDrop?: true;
  /** Line breaks inside a value as they are. */
  rawLineBreaks?: true;
  /** The same block on every server: no folder ids and no spam test. */
  anyServer?: true;
}

/** Written as "contains", which a version made of every comparator it did not know. */
const asContains = (c: FilterCondition): FilterCondition => ({ ...c, comparator: 'contains' });

const NAME_HEADER_LIST = `[${ATTACHMENT_NAME_HEADERS.map((h) => `"${h}"`).join(', ')}]`;

/**
 * Newest first. A version wrote every form that ended after it, so each
 * entry goes together with all those above it. The mobile app's generator is
 * a port and wrote the same forms in the same order; 1.22.3 to 1.22.5 wrote
 * what 1.25 did.
 */
export const OLD_FORMS: OldForm[] = [
  {
    until: '1.26.0',
    condition: (c) => {
      if (c.comparator === 'address_contains') return asContains(c);
      if (c.comparator !== 'starts_with' && c.comparator !== 'ends_with') return c;
      // `*`, `?` and `\` in the text stood unescaped in the pattern.
      const value = valueList(c.value).map((v) => (c.comparator === 'starts_with' ? `${v}*` : `*${v}`));
      return { ...c, comparator: 'matches', value };
    },
  },
  { until: '1.24.0', rawLineBreaks: true },
  // Every comparison of the body but "is" was "contains", also the negated ones.
  { until: '1.21.3', condition: (c) => (c.field === 'body' && c.comparator !== 'is' && c.comparator !== 'regex' ? asContains(c) : c) },
  { until: '1.20.0', condition: (c) => (c.comparator === 'regex' ? asContains(c) : c) },
  { until: '1.13.0', noStopAfterDrop: true },
  { until: '1.12.0', condition: (c) => (c.comparator === 'address_is' || c.comparator === 'domain_is' ? asContains(c) : c) },
  {
    until: '1.11.0',
    actionsAsListed: true,
    anyServer: true,
    // "Keep a copy" was not known.
    action: (a) => (a.type === 'forward' ? actionLine({ ...a, keepCopy: false }, false) : undefined),
  },
  { until: '1.10.0', action: (a) => (a.type === 'keep' ? 'keep;' : undefined) },
  // The file name in one header only: test builds from before the attachment condition was released.
  { until: '1.7.3', line: (line) => line.replaceAll(NAME_HEADER_LIST, `"${ATTACHMENT_NAME_HEADERS[0]}"`) },
  { until: '1.4.14', action: (a) => (a.type === 'add_label' ? `addflag "$${escapeSieveString(singleLine(a.value || ''))}";` : undefined) },
];

// The generator makes one space of a line break. These private characters
// stand in for one while it writes.
const LINE_BREAKS = '\r\n\u0085\u2028\u2029';
const STAND_IN = 0xf8f0;

/** `text` as the generator leaves it alone; `withLineBreaks` puts the line breaks back. */
export function holdLineBreaks(text: string): string {
  return text.replace(/[\r\n\u0085\u2028\u2029]/g, (c) => String.fromCharCode(STAND_IN + LINE_BREAKS.indexOf(c)));
}

export function withLineBreaks(text: string): string {
  return text.replace(/[\uf8f0-\uf8f4]/g, (c) => LINE_BREAKS[c.charCodeAt(0) - STAND_IN]);
}

function heldRule(rule: FilterRule): FilterRule {
  return {
    ...rule,
    conditions: rule.conditions.map((c) => ({
      ...c, value: Array.isArray(c.value) ? c.value.map(holdLineBreaks) : holdLineBreaks(c.value),
    })),
    actions: rule.actions.map((a) => ({
      ...a,
      ...(a.value === undefined ? {} : { value: holdLineBreaks(a.value) }),
      ...(a.mailboxId === undefined ? {} : { mailboxId: holdLineBreaks(a.mailboxId) }),
    })),
  };
}

// What the server offers changes what a rule is written as.
const SERVERS = [[], ['mailboxid'], ['spamtestplus', 'relational'], ['mailboxid', 'spamtestplus', 'relational']];

/** The blocks one version wrote for a rule, one for each kind of server; none for a rule it left out. */
export type Version = (rule: FilterRule) => string[][];

function version(forms: OldForm[]): Version {
  const is = (key: 'actionsAsListed' | 'noStopAfterDrop' | 'rawLineBreaks' | 'anyServer') => forms.some((f) => f[key]);
  const actionLines = (rule: FilterRule, useMailboxId: boolean) => {
    const lines = (is('actionsAsListed') ? rule.actions : flagsFirst(rule.actions)).map((a) =>
      forms.map((f) => f.action?.(a)).find((line) => line !== undefined) ?? actionLine(a, useMailboxId));
    const ends = is('noStopAfterDrop')
      ? ['stop', 'discard', 'reject'].includes(rule.actions.at(-1)?.type ?? '')
      : lines.includes('stop;');
    if (rule.stopProcessing && !ends) lines.push('stop;');
    return lines;
  };
  return (rule) => {
    // The oldest form decides first: "starts with" on the body was "contains", never a pattern.
    const conditions = rule.conditions.map((c) => forms.reduceRight((was, f) => f.condition?.(was) ?? was, c));
    const then = is('rawLineBreaks') ? heldRule({ ...rule, conditions }) : { ...rule, conditions };
    return (is('anyServer') ? [[]] : SERVERS).flatMap((extensions) => {
      const lines = ruleLines(then, extensions, extensions.includes('mailboxid'), actionLines);
      if (!lines) return [];
      return [lines.map((line) => forms.reduce((was, f) => f.line?.(was) ?? was, is('rawLineBreaks') ? withLineBreaks(line) : line))];
    });
  };
}

/** What the generator writes today. */
export const PRESENT: Version = (rule) =>
  SERVERS.flatMap((extensions) => {
    const lines = ruleLines(rule, extensions, extensions.includes('mailboxid'));
    return lines ? [lines] : [];
  });

/** What each earlier version wrote, newest first. */
export const EARLIER: Version[] = OLD_FORMS.map((_form, i) => version(OLD_FORMS.slice(0, i + 1)));
