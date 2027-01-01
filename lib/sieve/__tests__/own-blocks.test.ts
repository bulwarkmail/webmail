/**
 * A block is one of Bulwark's only when it does what the metadata says. What
 * its comment claims is not enough: every other block gets a row and stays.
 */
import { describe, it, expect } from 'vitest';
import { generateScript } from '../generator';
import { parseScript } from '../parser';
import type { FilterRule } from '@/lib/jmap/sieve-types';

const NEWSLETTER: FilterRule = {
  id: 'r1', name: 'Newsletter', enabled: true, matchType: 'all', stopProcessing: false,
  conditions: [{ field: 'from', comparator: 'contains', value: 'news@' }],
  actions: [{ type: 'mark_read' }],
};

const FORWARD = { enabled: true, to: 'me@example.org', keepCopy: true };

const script = generateScript([NEWSLETTER], undefined, { includeVacation: true, vacationForward: FORWARD });
const unmarked = (content: string) => content.replace('"externalRulesChecked":true,', '');
const REDIRECT = 'redirect :copy "other@example.net";';

/** The rows a script has beside Bulwark's own, as they are written back. */
function otherBlocks(content: string): string[] {
  const parsed = parseScript(content);
  return parsed.rules.filter((rule) => rule.origin).map((rule) => rule.rawBlock!.trim());
}

function savedAgain(content: string): string {
  const parsed = parseScript(content);
  return generateScript(parsed.rules, parsed.vacation, {
    externalRequires: parsed.externalRequires,
    includeVacation: parsed.includeVacation,
    vacationForward: parsed.vacationForward,
  });
}

describe('blocks under the metadata', () => {
  it('takes what the generator wrote as its own', () => {
    expect(otherBlocks(script)).toEqual([]);
  });

  it.each([
    ['a second block with the name of a rule', `# Rule: Newsletter\nif true {\n    ${REDIRECT}\n}`],
    ['a block under the comment of the auto-reply', `# Vacation auto-reply\nif true {\n    ${REDIRECT}\n}`],
    ['a block under the comment of the forwarding', `# Vacation forwarding\nif true {\n    ${REDIRECT}\n}`],
    ['an include of another script', '# Vacation auto-reply\ninclude :personal :optional "mine";'],
    ['a name inside a value', 'if header :contains "Subject" "# Vacation auto-reply" {\n    discard;\n}'],
  ])('shows %s and keeps it on a save', (_what, block) => {
    const content = `${script}\n${block}\n`;
    expect(otherBlocks(content)).toEqual([block]);
    expect(savedAgain(content)).toContain(block);
  });

  it('shows a rule block that does something else than its rule', () => {
    const changed = script.replace('addflag "\\\\Seen";', `addflag "\\\\Seen";\n    ${REDIRECT}`);
    expect(parseScript(changed).isOpaque).toBe(true);
    expect(otherBlocks(unmarked(changed))).toHaveLength(1);
    expect(savedAgain(unmarked(changed))).toContain(REDIRECT);
  });

  it('shows a rule block that tests something else than its rule', () => {
    const changed = script.replace('header :contains "From" "news@"', 'true');
    expect(parseScript(changed).isOpaque).toBe(true);
    expect(otherBlocks(unmarked(changed))).toHaveLength(1);
  });

  it.each([
    ['a value that reads like further commands', { type: 'move', value: 'INBOX', mailboxId: 'x "INBOX;redirect :copy "bob@example.org;fileinto' },
      'fileinto :mailboxid "x" "INBOX";\n    redirect :copy "bob@example.org";\n    fileinto "INBOX";'],
  ] as const)('shows %s', (_what, action, body) => {
    const own = generateScript([{ ...NEWSLETTER, actions: [{ ...action }] }], undefined, { extensions: ['mailboxid'] });
    const changed = own.replace(/\{\n[^}]*\n\}/, `{\n    ${body}\n}`);
    expect(changed).not.toBe(own);
    expect(parseScript(changed).isOpaque).toBe(true);
    expect(otherBlocks(unmarked(changed))).toHaveLength(1);
  });

  it('shows a test that was widened inside "any of"', () => {
    const own = generateScript([{ ...NEWSLETTER, matchType: 'any', conditions: [
      { field: 'from', comparator: 'contains', value: 'billing, true' },
      { field: 'subject', comparator: 'contains', value: 'Invoice' },
    ] }]);
    const changed = own.replace(':contains "From" "billing, true"', ':contains "From" "billing", true');
    expect(changed).not.toBe(own);
    expect(parseScript(changed).isOpaque).toBe(true);
    expect(otherBlocks(unmarked(changed))).toHaveLength(1);
  });

  it('shows the spam test added to "any of", which widens the rule', () => {
    const changed = script.replace('header :contains "From" "news@"', 'anyof(header :contains "From" "news@", not spamtest :percent :value "ge" :comparator "i;ascii-numeric" "50")');
    expect(parseScript(changed).isOpaque).toBe(true);
    expect(otherBlocks(unmarked(changed))).toHaveLength(1);
  });

  it.each([
    ['another pattern', 'header :matches "From" "\\\\*@acme"', 'header :matches "From" "*@acme"'],
  ])('shows %s than the rule has', (_what, written, changed) => {
    const own = generateScript([{ ...NEWSLETTER, conditions: [{ field: 'from', comparator: 'matches', value: '\\*@acme' }] }]);
    expect(own).toContain(written);
    const edited = own.replace(written, changed);
    expect(parseScript(edited).isOpaque).toBe(true);
    expect(otherBlocks(unmarked(edited))).toHaveLength(1);
  });

  it('reads "starts with" as 1.22.4 and 1.25.2 wrote it', () => {
    const own = unmarked(generateScript([{ ...NEWSLETTER, conditions: [{ field: 'subject', comparator: 'starts_with', value: '[x]?' }] }]));
    const old = own.replace('"[x]\\\\?*"', '"[x]?*"');
    expect(old).not.toBe(own);
    expect(parseScript(old).isOpaque).toBe(false);
    expect(otherBlocks(old)).toEqual([]);
  });

  it('knows its own blocks without their comments and with other blanks', () => {
    const bare = script.replace(/^# (Rule|Vacation).*\n/gm, '').replace(/\n {4}/g, ' \r\n\t');
    expect(bare).not.toBe(script);
    expect(otherBlocks(bare)).toEqual([]);
  });

  it('shows a second copy of a rule block', () => {
    const own = generateScript([NEWSLETTER]);
    const copy = own.slice(own.indexOf('# Rule:'));
    expect(otherBlocks(`${own}\n${copy}`)).toHaveLength(1);
  });

  it('shows the block of a rule that is switched off', () => {
    const off = generateScript([{ ...NEWSLETTER, enabled: false }]);
    const block = '# Rule: Newsletter\nif header :contains "From" "news@" {\n    addflag "\\\\Seen";\n}';
    expect(otherBlocks(`${off}\n${block}\n`)).toEqual([block]);
  });

  it('leaves a script alone whose metadata comment ends early', () => {
    const early = generateScript([NEWSLETTER]).replace('"name":"Newsletter"', '"name":"*/ discard; /*"');
    expect(parseScript(early).isOpaque).toBe(true);
  });
});

describe('scripts of other programs', () => {
  it.each([
    ['Roundcube', 'require ["fileinto"];\n# rule:[Work]\nif allof (header :contains "from" "work@x")\n{\n\tfileinto "Work";\n}\n', 'fileinto "Work";'],
    ['Thunderbird', 'require ["fileinto"];\r\n# Lists\r\nif anyof (header :contains "subject" "[list]")\r\n{\r\n fileinto "Lists";\r\n}\r\n', 'fileinto "Lists";'],
    ['KMail', 'require ["fileinto"];\nif header :is "to" "a@x" {\n fileinto "A";\n} elsif header :is "to" "b@x" {\n fileinto "B";\n}\n', 'fileinto "B";'],
    ['a person', 'require ["variables", "copy"];\nset "boss" "boss@x";\n# Vacation auto-reply is elsewhere\nif header :contains "from" "${boss}" {\n redirect :copy "me@x";\n}\n', 'redirect :copy "me@x";'],
  ])('keep every command when a rule is added: %s', (_program, theirs, command) => {
    const before = parseScript(theirs);
    const saved = generateScript([NEWSLETTER, ...before.rules], before.vacation, { externalRequires: before.externalRequires });
    expect(saved).toContain(command);
    expect(otherBlocks(saved).join('\n')).toContain(command);
  });
});
