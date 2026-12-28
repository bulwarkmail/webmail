import { describe, it, expect } from 'vitest';
import { parseScript } from '../parser';
import { generateScript } from '../generator';
import { dropPluginSections, extractPluginSections, sectionRequires } from '../plugin-sections';
import type { FilterRule } from '@/lib/jmap/sieve-types';

// A plugin's section (onSieveScriptGenerate) is kept aside when the script is
// read. Read back as external rules, the category-tabs chain came out split,
// its end marker and its require gone, and the next save was refused with
// "Undeclared capability 'imap4flags'". Dropped instead, it vanished from the
// server with any save made while its plugin was not running.

const SECTION = [
  '# BEGIN category-tabs (managed by the Inbox Category Tabs plugin)',
  'if anyof (',
  '    header :contains "from" ["friendbook.example"],',
  '    header :contains "subject" ["tagged you"]',
  ') {',
  '    setflag "$category-social";',
  '}',
  'elsif anyof (',
  '    header :contains "from" ["deals"],',
  '    exists "list-unsubscribe"',
  ') {',
  '    setflag "$category-promotions";',
  '}',
  '# END category-tabs',
].join('\n');

const HAND_WRITTEN = [
  '# BEGIN my-archive (managed by me)',
  'if header :contains "subject" "old" { fileinto "Archive"; }',
  '# END my-archive',
].join('\n');

const rule: FilterRule = {
  id: 'a',
  name: 'Invoices',
  enabled: true,
  matchType: 'all',
  conditions: [{ field: 'subject', comparator: 'contains', value: 'invoice' }],
  actions: [{ type: 'move', value: 'Invoices' }],
  stopProcessing: false,
};

const EXTENSIONS = ['fileinto', 'mailbox', 'imap4flags'];

/** The script as category-tabs leaves it: its require on top, its section last. */
const written = () => `require ["imap4flags"];\n${generateScript([rule], undefined, { extensions: EXTENSIONS })}\n${SECTION}\n`;

/** The require line Bulwark writes after its metadata. */
const requireLine = (script: string) => script.split('\n').find((l) => l.startsWith('require ['));

describe('plugin sections in the filters script', () => {
  it('are kept aside verbatim when the script is read, not read as rules', () => {
    const parsed = parseScript(written());
    expect(parsed.isOpaque).toBe(false);
    expect(parsed.rules.map((r) => r.name)).toEqual(['Invoices']);
    expect(parsed.pluginSections).toEqual([
      { id: 'category-tabs', text: SECTION, requires: ['imap4flags'] },
    ]);
  });

  it('are written back verbatim with the require they need, and read the same way again', () => {
    const parsed = parseScript(written());
    // Without imap4flags among the server's extensions or the rules' needs,
    // the section's require is what puts it into the script.
    const again = generateScript(parsed.rules, parsed.vacation, {
      extensions: ['fileinto'],
      pluginSections: parsed.pluginSections,
    });
    expect(again).toContain(`\n${SECTION}\n`);
    expect(again.trimEnd().endsWith(SECTION)).toBe(true);
    expect(requireLine(again)).toContain('"imap4flags"');
    expect(again).not.toContain('External rules');
    expect(again).toContain('fileinto "Invoices"');

    const reread = parseScript(again);
    expect(reread.pluginSections?.map((s) => s.text)).toEqual([SECTION]);
    expect(reread.rules.map((r) => r.name)).toEqual(['Invoices']);
  });

  it('take along the require a plugin put on top of the script', () => {
    const vendor = SECTION.replace('setflag "$category-social";', 'vnd_tag "social";');
    const script = `require ["vnd.example.tag"];\n${generateScript([rule], undefined, { extensions: EXTENSIONS })}\n${vendor}\n`;
    const parsed = parseScript(script);
    expect(parsed.pluginSections?.[0].requires).toEqual(['imap4flags', 'vnd.example.tag']);
    const again = generateScript(parsed.rules, parsed.vacation, { pluginSections: parsed.pluginSections });
    expect(requireLine(again)).toContain('"vnd.example.tag"');
  });

  it('keep a hand-written block that looks like one, verbatim', () => {
    const script = `${generateScript([rule], undefined, { extensions: EXTENSIONS })}\n${HAND_WRITTEN}\n`;
    const parsed = parseScript(script);
    expect(parsed.pluginSections?.map((s) => [s.id, s.text])).toEqual([['my-archive', HAND_WRITTEN]]);
    const again = generateScript(parsed.rules, parsed.vacation, { pluginSections: parsed.pluginSections });
    expect(again).toContain(HAND_WRITTEN);
    expect(requireLine(again)).toContain('"fileinto"');
  });

  it('are kept aside in a script Bulwark did not write, which stays editable', () => {
    const script = `require ["imap4flags"];\n\n${SECTION}\n`;
    const parsed = parseScript(script);
    expect(parsed.isOpaque).toBe(false);
    expect(parsed.rules).toEqual([]);
    expect(parsed.externalRequires).toEqual(['imap4flags']);
    expect(parsed.pluginSections?.map((s) => s.text)).toEqual([SECTION]);
  });

  it('leave the rules around them, and a section without its end marker stays as it is', () => {
    const before = 'if header :contains "subject" "a" { keep; }\n';
    const after = 'if header :contains "subject" "b" { discard; }\n';
    expect(extractPluginSections(`${before}${SECTION}\n${after}`).cleaned).toBe(`${before}${after}`);
    const open = `${before}${SECTION.split('\n').slice(0, -1).join('\n')}\n`;
    expect(extractPluginSections(open).cleaned).toBe(open);
    expect(extractPluginSections(open).sections).toEqual([]);
  });

  it('match only a BEGIN and END with the same name', () => {
    const other = SECTION.replace('# END category-tabs', '# END something-else');
    expect(extractPluginSections(other).cleaned).toBe(other);
  });

  it('come out one by one, with the blank line before them', () => {
    const script = `require ["imap4flags"];\n\nkeep;\n\n${SECTION}\n\n${HAND_WRITTEN}\n`;
    expect(dropPluginSections(script, (id) => id === 'category-tabs'))
      .toBe(`require ["imap4flags"];\n\nkeep;\n\n${HAND_WRITTEN}\n`);
    expect(dropPluginSections(script, (id) => id === 'my-archive'))
      .toBe(`require ["imap4flags"];\n\nkeep;\n\n${SECTION}\n`);
    expect(dropPluginSections(script, () => false)).toBe(script);
    expect(dropPluginSections(`${SECTION}\nkeep;\n`, () => true)).toBe('keep;\n');
  });

  it('name the capabilities a section uses, not words in its strings or comments', () => {
    expect(sectionRequires(SECTION)).toEqual(['imap4flags']);
    expect(sectionRequires('# fileinto here\nif header :contains "subject" "vacation" { fileinto :copy "A"; }'))
      .toEqual(['fileinto', 'copy']);
    expect(sectionRequires('if body :contains "x" { addflag "\\\\Seen"; }')).toEqual(['imap4flags', 'body']);
  });

  it('ends a section at its nearest BEGIN, so a stray one takes nothing with it', () => {
    const script = '# BEGIN a (managed by a)\ndiscard;\n# BEGIN a (managed by a)\nkeep;\n# END a\n';
    expect(extractPluginSections(script).sections.map((x) => x.text)).toEqual(['# BEGIN a (managed by a)\nkeep;\n# END a']);
    expect(dropPluginSections(script, () => true)).toContain('discard;');
  });

  it('knows what a section needs in whatever case its commands are written', () => {
    expect(sectionRequires('Include "a"; REDIRECT :COPY "b@example.org";').sort()).toEqual(['copy', 'include']);
  });
});
