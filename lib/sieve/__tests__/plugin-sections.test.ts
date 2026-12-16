import { describe, it, expect } from 'vitest';
import { parseScript } from '../parser';
import { generateScript } from '../generator';
import { stripPluginSections } from '../plugin-sections';
import type { FilterRule } from '@/lib/jmap/sieve-types';

// A plugin's section (onSieveScriptGenerate) is written again on every save.
// Read back as external rules, the category-tabs chain came out split, its
// end marker and its require gone, and the next save was refused with
// "Undeclared capability 'imap4flags'".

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

describe('plugin sections in the filters script', () => {
  it('are left out when the script is read, so the next save has no broken copy of them', () => {
    const written = `require ["imap4flags"];\n${generateScript([rule], undefined, { extensions: EXTENSIONS })}\n${SECTION}\n`;
    const parsed = parseScript(written);
    expect(parsed.isOpaque).toBe(false);
    expect(parsed.rules.map((r) => r.name)).toEqual(['Invoices']);
    const again = generateScript(parsed.rules, parsed.vacation, { extensions: EXTENSIONS, externalRequires: parsed.externalRequires });
    expect(again).not.toContain('setflag');
    expect(again).not.toContain('External rules');
    expect(again).toContain('fileinto "Invoices"');
  });

  it('keep the rules around them, and a section without its end marker stays as it is', () => {
    const before = 'if header :contains "subject" "a" { keep; }\n';
    const after = 'if header :contains "subject" "b" { discard; }\n';
    expect(stripPluginSections(`${before}${SECTION}\n${after}`)).toBe(`${before}${after}`);
    const open = `${before}${SECTION.split('\n').slice(0, -1).join('\n')}\n`;
    expect(stripPluginSections(open)).toBe(open);
  });

  it('match only a BEGIN and END with the same name', () => {
    const other = SECTION.replace('# END category-tabs', '# END something-else');
    expect(stripPluginSections(other)).toBe(other);
  });
});
