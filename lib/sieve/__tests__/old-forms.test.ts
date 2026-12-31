/**
 * The blocks earlier versions wrote, letter for letter. Each one is still on
 * some server and has to be taken for Bulwark's own: kept as someone else's,
 * it would run beside the rule as it is written now (#2582).
 */
import { describe, it, expect } from 'vitest';
import { generateScript } from '../generator';
import { parseScript } from '../parser';
import type { FilterAction, FilterCondition, FilterRule, VacationSieveConfig } from '@/lib/jmap/sieve-types';

const EXTERNAL_HEADER = '# --- External rules (managed outside Bulwark) ---';

function rule(over: Partial<FilterRule>): FilterRule {
  return {
    id: 'r1', name: 'Old rule', enabled: true, matchType: 'all', stopProcessing: false,
    conditions: [{ field: 'subject', comparator: 'contains', value: 'x' }],
    actions: [{ type: 'mark_read' }],
    ...over,
  };
}
const testing = (...conditions: FilterCondition[]) => rule({ conditions });
const doing = (actions: FilterAction[], stopProcessing = false) => rule({ actions, stopProcessing });

function script(rules: FilterRule[], blocks: string[], vacation?: VacationSieveConfig): string {
  const metadata = JSON.stringify({ version: 1, rules, ...(vacation ? { vacation } : {}) });
  return ['/* @metadata:begin', metadata, '@metadata:end */', '', ...blocks.flatMap((b) => [b, ''])].join('\n');
}
const block = (test: string, ...commands: string[]) =>
  ['# Rule: Old rule', `if ${test} {`, ...commands.map((c) => `    ${c}`), '}'].join('\n');

function foreign(content: string): string[] {
  const parsed = parseScript(content);
  expect(parsed.isOpaque).toBe(false);
  return parsed.rules.filter((r) => r.origin).map((r) => r.rawBlock!.trim());
}
function saved(content: string): string {
  const parsed = parseScript(content);
  return generateScript(parsed.rules, parsed.vacation, { externalRequires: parsed.externalRequires });
}

const SEEN = 'addflag "\\\\Seen";';
const body = (comparator: FilterCondition['comparator'], value: string | string[] = 'word') =>
  testing({ field: 'body', comparator, value });

/** What it is, the last releases that wrote it, the rule, its block then and what stands for it now. */
const FORMS: [form: string, versions: string, rule: FilterRule, then: string, now: string][] = [
  ['a wildcard in "starts with"', 'up to 1.25.2 and 1.22.5', testing({ field: 'subject', comparator: 'starts_with', value: '[x]?' }),
    block('header :matches "Subject" "[x]?*"', SEEN), '"[x]\\\\?*"'],
  ['a wildcard in "ends with" on the body', '1.21.3 to 1.25.2', body('ends_with', ['a*', 'b']),
    block('body :matches ["*a*", "*b"]', SEEN), '["*a\\\\*", "*b"]'],
  ['"address contains" saved by a version without it', 'up to 1.25.2', testing({ field: 'from', comparator: 'address_contains', value: 'example' }),
    block('header :contains "From" "example"', SEEN), 'address :contains "From" "example"'],
  ['a line break in a value', 'up to 1.23.0', testing({ field: 'subject', comparator: 'contains', value: 'one\r\ntwo' }),
    block('header :contains "Subject" "one\r\ntwo"', SEEN), '"one two"'],
  ['a line break in a folder', 'up to 1.23.0', doing([{ type: 'move', value: 'A\nB' }]),
    block('header :contains "Subject" "x"', 'fileinto "A\nB";'), 'fileinto "A B";'],
  ['the body "does not contain"', 'up to 1.21.2', body('not_contains'), block('body :contains "word"', SEEN), 'if not body :contains "word"'],
  ['the body "is not"', 'up to 1.21.2', body('not_is'), block('body :contains "word"', SEEN), 'if not body :is "word"'],
  ['the body "starts with"', 'up to 1.21.2', body('starts_with'), block('body :contains "word"', SEEN), 'if body :matches "word*"'],
  ['the body "ends with"', 'up to 1.21.2', body('ends_with'), block('body :contains "word"', SEEN), 'if body :matches "*word"'],
  ['the body "matches"', 'up to 1.21.2', body('matches', 'w*d'), block('body :contains "w*d"', SEEN), 'if body :matches "w*d"'],
  ['a regular expression saved by a version without them', 'up to 1.19.1', testing({ field: 'subject', comparator: 'regex', value: 'a|b' }),
    block('header :contains "Subject" "a|b"', SEEN), 'header :regex "Subject" "a|b"'],
  ['"Delete silently" and "Stop processing"', 'up to 1.12.0', doing([{ type: 'discard' }], true),
    block('header :contains "Subject" "x"', 'discard;'), 'discard;\n    stop;'],
  ['"Reject" and "Stop processing"', 'up to 1.12.0', doing([{ type: 'reject', value: 'No' }], true),
    block('header :contains "Subject" "x"', 'reject "No";'), 'reject "No";\n    stop;'],
  ['"is the address" saved by a version without it', 'up to 1.11.2', testing({ field: 'to', comparator: 'address_is', value: 'a@x.org' }),
    block('header :contains "To" "a@x.org"', SEEN), 'address :is "To" "a@x.org"'],
  ['a flag behind a move', 'up to 1.10.0', doing([{ type: 'move', value: 'A' }, { type: 'mark_read' }]),
    block('header :contains "Subject" "x"', 'fileinto "A";', SEEN), `${SEEN}\n    fileinto "A";`],
  ['a forward without the copy its version did not know', 'up to 1.10.0', doing([{ type: 'forward', value: 'a@x.org', keepCopy: true }]),
    block('header :contains "Subject" "x"', 'redirect "a@x.org";'), 'redirect :copy "a@x.org";'],
  ['"Keep"', 'up to 1.9.2', doing([{ type: 'keep' }]), block('header :contains "Subject" "x"', 'keep;'), 'fileinto "INBOX";'],
  ['an attachment type looked for in one header', 'test builds before 1.7.3', testing({ field: 'attachment', comparator: 'has_type', value: ['.pdf', 'xml'] }),
    block('header :mime :anychild :matches "Content-Disposition" ["*.pdf*", "*.xml*"]', SEEN), '["Content-Disposition", "Content-Type"] ["*.pdf*", "*.xml*"]'],
  ['a tag without its prefix', 'up to 1.4.13', doing([{ type: 'add_label', value: 'work' }]),
    block('header :contains "Subject" "x"', 'addflag "$work";'), 'addflag "$label:work";'],
  ['several of these in one rule', '1.3.0', rule({
    matchType: 'any', stopProcessing: true,
    conditions: [{ field: 'body', comparator: 'not_contains', value: 'word' }, { field: 'subject', comparator: 'ends_with', value: '?' }],
    actions: [{ type: 'keep' }, { type: 'add_label', value: 'work' }, { type: 'discard' }],
  }), block('anyof(body :contains "word", header :matches "Subject" "*?")', 'keep;', 'addflag "$work";', 'discard;'), 'not body :contains "word"'],
];

describe.each(FORMS)('%s (%s)', (_form, _versions, own, then, now) => {
  it('is Bulwark\'s own and gives way to the present form', () => {
    const old = script([own], [then]);
    expect(foreign(old)).toEqual([]);
    const next = saved(old);
    expect(next).toContain(now);
    expect(next.match(/^if /gm)).toHaveLength(1);
  });

  it('goes where 1.26.1 left it below the external rules, and nothing else there does', () => {
    const present = script([own], [generateScript([own]).split('@metadata:end */')[1]]);
    const byHand = '# Rule: Mine\nif true {\n    stop;\n}';
    const doubled = `${present}\n${EXTERNAL_HEADER}\n${then}\n\n${byHand}\n`;
    expect(foreign(doubled)).toEqual([byHand]);
  });
});

it('takes the subject of an auto-reply with a line break as its own (up to 1.23.0)', () => {
  const vacation = { isEnabled: true, subject: 'Away\nuntil May', textBody: 'Bye' };
  const old = script([], ['# Vacation auto-reply\nvacation :subject "Away\nuntil May" "Bye";'], vacation);
  expect(foreign(old)).toEqual([]);
});

describe('a block changed by hand', () => {
  const NOT_WORD = body('not_contains');
  const OLD = block('body :contains "word"', SEEN);

  it('leaves a hand-edited or removed discard rule in the raw editor', () => {
    const current = generateScript([{ ...NOT_WORD, actions: [{ type: 'discard' }] }]);
    expect(parseScript(current.replace('not body :contains', 'body :contains')).isOpaque).toBe(true);
    expect(parseScript(current.replace('not body :contains "word"', 'body :contains "spam"')).isOpaque).toBe(true);
    expect(parseScript(current.slice(0, current.indexOf('# Rule:'))).isOpaque).toBe(true);
  });

  it('stays when the rest of an unmarked script is in the present form', () => {
    // Escaped since 1.26.0, long after the body test took its present form.
    const wildcard = { ...testing({ field: 'subject', comparator: 'starts_with', value: 'a?' }), id: 'r2' };
    const other = { ...testing({ field: 'subject', comparator: 'ends_with', value: 'b*' }), id: 'r3' };
    const present = generateScript([NOT_WORD, wildcard, other]).replace('"externalRulesChecked":true,', '');
    const changed = present.replace('not body :contains', 'body :contains');
    expect(foreign(changed)).toEqual([OLD]);
    expect(saved(changed)).toContain('if body :contains "word"');
  });

  it('stays when it mixes the forms of two versions', () => {
    const own = doing([{ type: 'keep' }, { type: 'add_label', value: 'work' }]);
    // "$label:" came before "Keep" was a move, never the other way round.
    const mixed = block('header :contains "Subject" "x"', 'addflag "$work";', 'fileinto "INBOX";');
    expect(foreign(script([own], [mixed]))).toEqual([mixed]);
  });

  it.each([
    ['another name', OLD.replace('Old rule', 'My rule')],
    ['another layout', OLD.replace(/\n {4}/, '\n  ')],
    ['a comment of its own', `# mine\n${OLD}`],
    ['another command', OLD.replace(SEEN, 'stop;')],
  ])('stays below the external rules with %s', (_what, theirs) => {
    const doubled = script([NOT_WORD], [current, EXTERNAL_HEADER, theirs]);
    expect(foreign(doubled)).toEqual([theirs]);
  });

  const current = block('not body :contains "word"', SEEN);

  it('keeps a hand-written old form beside the present one across three saves', () => {
    let source = script([NOT_WORD], [current, OLD]);
    for (let save = 0; save < 3; save++) {
      source = saved(source);
      expect(foreign(source)).toEqual([OLD]);
      expect(source).toContain(current);
    }
  });

  it('removes a duplicate left by 1.26.1 and keeps the current rule across three saves', () => {
    let source = script([NOT_WORD], [current, EXTERNAL_HEADER, OLD]);
    for (let save = 0; save < 3; save++) {
      source = saved(source);
      expect(source).toContain(current);
      expect(source).not.toContain(OLD);
      expect(foreign(source)).toEqual([]);
    }
  });

  it('keeps the rule readable by a reader that only knows version and rules', () => {
    const source = generateScript([NOT_WORD]);
    const json = source.split('/* @metadata:begin')[1].split('@metadata:end */')[0];
    const { version, rules } = JSON.parse(json);
    expect(version).toBe(1);
    expect(parseScript(script(rules, [current])).rules).toEqual([NOT_WORD]);
  });
});

it('also takes away what 1.26.1 left of a rule that was switched off since', () => {
  const off = { ...body('not_contains'), enabled: false };
  const doubled = script([off], [EXTERNAL_HEADER, block('body :contains "word"', SEEN)]);
  expect(foreign(doubled)).toEqual([]);
});
