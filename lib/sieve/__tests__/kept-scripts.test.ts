import { describe, expect, it } from 'vitest';
import { generateScript } from '../generator';
import { parseScript } from '../parser';

// A script another program or the user wrote by hand: what a save writes
// back has to do the same, however often it is saved.
function save(script: string): string {
  const parsed = parseScript(script);
  expect(parsed.isOpaque).toBe(false);
  return generateScript(parsed.rules, parsed.vacation, {
    externalRequires: parsed.externalRequires,
    serverRules: parsed.serverRules,
    pluginSections: parsed.pluginSections,
    extensions: ['fileinto'],
  });
}

const required = (script: string) => /^require \[(.*)\];$/m.exec(script)?.[1] ?? '';

describe('a script from elsewhere on a save', () => {
  it.each<[string, string]>([
    ['a text: reject with a semicolon and braces', 'if header :contains "subject" "offer" {\n  reject text:\nNo thanks;.\nif true { discard; }\n.\n;\n}'],
    ['a text: auto-reply next to a rule', 'vacation text:\nI am away; back on Monday;.\nstop; discard;\n"quoted\n# not a comment\n..dots\n.\n;'],
    ['a text: string with a comment behind the tag and CR LF', 'vacation :days 3 text: # until Monday\r\nAway; sorry }\r\n.\r\n;'],
    ['a text: string inside a test', 'if header :is "subject" text:\n{ discard; }\n.\n{\n  keep;\n}'],
    ['an if with elsif and else', 'if header :contains "from" "a" {\n  fileinto "A";\n} elsif header :contains "from" "b" {\n  fileinto "B";\n}\n# the rest\nelse {\n  fileinto "C";\n  stop;\n}'],
    ['commands in capitals', 'IF header :contains "from" "a" {\n  fileinto "A";\n} ELSE {\n  fileinto "C";\n}'],
    ['a block that is no if', 'foreverypart {\n  if header :mime :contains "Content-Type" "x" {\n    fileinto "X";\n    break;\n  }\n}'],
  ])('keeps %s as it is', (_name, statement) => {
    const script = `require ["fileinto", "reject", "vacation"];\n\n${statement}\n\nif header :contains "from" "last" {\n  fileinto "Last";\n}\n`;
    const once = save(script);
    expect(once).toContain(statement);
    expect(once).toContain('fileinto "Last"');
    const twice = save(once);
    expect(twice).toBe(once);
  });

  it('keeps a forward next to an auto-reply', () => {
    const out = save('require ["vacation", "copy"];\nredirect :copy "boss@corp.example";\nvacation :subject "Away" "I am away";\n');
    expect(out).toContain('redirect :copy "boss@corp.example";');
    expect(out).toContain('vacation :subject "Away" "I am away";');
    expect(required(out)).toContain('"copy"');
  });

  it('keeps every argument of a script that is only an auto-reply', () => {
    const vacation = 'vacation :days 3 :addresses ["info@corp.example"] :from "me@corp.example" :subject "Away" "I am away";';
    const once = save(`require "vacation";\n${vacation}\n`);
    expect(once).toContain(vacation);
    expect(required(once)).toBe('"vacation"');
    expect(save(once)).toBe(once);
  });

  it('keeps the server rules region next to an auto-reply', () => {
    const region = '# --- Server rules (managed outside Bulwark) ---\ninclude :personal "host-rules";\n# --- End of server rules ---';
    const out = save(`require ["include", "vacation"];\n${region}\nvacation "I am away";\n`);
    expect(out).toContain(region);
    expect(out).toContain('vacation "I am away";');
  });

  it('takes the required extensions from the require lines only', () => {
    const marker = "### Nextcloud Mail: Filters ### DON'T EDIT ###";
    const out = save([
      marker, 'require["fileinto"];', marker,
      marker, '# FILTER: [{"name":"require [\\"b\\"];"}]',
      'if header :contains "Subject" ["require [\\"a\\", \\"]; discard; #\\"];"] {', '  fileinto "Offers";', '}', marker, '',
    ].join('\n'));
    expect(required(out)).toBe('"fileinto"');
    expect(save(out)).toBe(out);
  });
});

describe('a script that is only an auto-reply', () => {
  const vacationOf = (script: string) => parseScript(script).vacation;

  it('is read as one, with a keep and comments', () => {
    expect(vacationOf('# "Away" from the panel\nrequire "vacation";\nvacation # "note"\n :subject "Away" "Ticket #5; see you";\nkeep;\n'))
      .toEqual({ isEnabled: true, subject: 'Away', textBody: 'Ticket #5; see you' });
  });

  it('is read with a text: reason', () => {
    expect(vacationOf('require ["vacation"];\nvacation :subject "Away" text:\nBack; on Monday\n..\n.\n;\n'))
      .toEqual({ isEnabled: true, subject: 'Away', textBody: 'Back; on Monday\n.\n' });
  });
});

// Someone adds statements to Bulwark's script in another editor, at the top.
describe('statements above the rules Bulwark wrote', () => {
  const own = generateScript([{
    id: 'a', name: 'Invoices', enabled: true, matchType: 'all', stopProcessing: false,
    conditions: [{ field: 'subject', comparator: 'contains', value: 'invoice' }],
    actions: [{ type: 'move', value: 'Invoices' }],
  }], undefined, { extensions: ['fileinto'] });

  it.each<[string, string]>([
    ['a rule', '# my own rule, runs first\nif header :contains "from" "boss@corp.example" {\n  fileinto "Boss";\n  stop;\n}'],
    ['a single command', 'redirect :copy "archive@corp.example";'],
    ['a rule of Nextcloud', "### Nextcloud Mail: Filters ### DON'T EDIT ###\nif header :is \"Subject\" \"x\" { fileinto \"X\"; }\n### Nextcloud Mail: Filters ### DON'T EDIT ###"],
  ])('leave the script to the user, with %s', (_name, statement) => {
    expect(parseScript(`require ["fileinto", "copy"];\n\n${statement}\n\n${own}`).isOpaque).toBe(true);
  });

  it('are not comments, blank lines or a require', () => {
    const parsed = parseScript(`# Filters of alice\n\n/* if true { discard; } */\nrequire ["fileinto"];\r\n\n${own}`);
    expect(parsed.isOpaque).toBe(false);
    expect(parsed.rules.map((r) => r.name)).toEqual(['Invoices']);
  });

  it('are kept where they are the server rules or a section of a plugin', () => {
    const server = 'include :personal :optional "host-rules";';
    const section = '# BEGIN my-plugin (managed by My Plugin)\nif true { addflag "$seen-by-me"; }\n# END my-plugin';
    const once = save(`require ["include", "imap4flags"];\n# --- Server rules (managed outside Bulwark) ---\n${server}\n# --- End of server rules ---\n${section}\n${own}`);
    expect(once).toContain(server);
    expect(once).toContain(section);
    expect(save(once)).toBe(once);
  });

  it.each<[string, string, string]>([
    ['server rules above', '# --- Server rules (managed outside Bulwark) ---\nif true { addflag "seen"; }\n# --- End of server rules ---\n', ''],
    ['server rules below', '', '\n# --- Server rules (managed outside Bulwark) ---\nif true { addflag "seen"; }\n# --- End of server rules ---\n'],
    ['a rule of their own below', '', '\nif header :contains "from" "x" {\n  addflag "seen";\n}\n'],
  ])('leave the extensions they require to %s', (_name, above, below) => {
    const once = save(`require ["fileinto", "imap4flags"];\n${above}${own}${below}`);
    expect(once).toContain('addflag "seen";');
    expect(required(once)).toBe('"fileinto", "imap4flags"');
    expect(save(once)).toBe(once);
  });

  it('are not dropped for a second server rules region below', () => {
    const region = (name: string) => `# --- Server rules (managed outside Bulwark) ---\ninclude :personal "${name}";\n# --- End of server rules ---\n`;
    expect(parseScript(`require ["include"];\n${region('one')}${own}\n${region('two')}`).isOpaque).toBe(true);
  });
});

// Regression tests for #2511: hand-written comments and edits survive a save.
describe('hand-written comments and edits around rules', () => {
  it('keeps comments above require, behind require, and after the last rule', () => {
    const script = [
      '# Top note above require',
      'require ["fileinto"]; # inline note behind require',
      '',
      'if header :contains "from" "a" {',
      '  fileinto "A";',
      '}',
      '',
      '# Trailing note after last rule',
      '',
    ].join('\n');
    const once = save(script);
    expect(once).toContain('# Top note above require');
    expect(once).toContain('# inline note behind require');
    expect(once).toContain('# Trailing note after last rule');
    expect(once).toContain('fileinto "A";');
    expect(save(once)).toBe(once);
  });

  it('keeps a comment behind require when no other statement follows', () => {
    const script = '# Header\nrequire ["fileinto"]; # only require\n';
    const once = save(script);
    expect(once).toContain('# Header');
    expect(once).toContain('# only require');
    expect(save(once)).toBe(once);
  });

  it('keeps an action added by hand inside a Bulwark rule block', () => {
    const own = generateScript([{
      id: '1', name: 'One', enabled: true, matchType: 'all', stopProcessing: false,
      conditions: [{ field: 'subject', comparator: 'contains', value: 'hello' }],
      actions: [{ type: 'mark_read' }],
    }], undefined, { extensions: ['fileinto', 'imap4flags'] });
    const edited = own.replace(
      '    addflag "\\\\Seen";\n}',
      '    addflag "\\\\Seen";\n    fileinto "Trash";\n}',
    );
    const once = save(edited);
    expect(once).toContain('fileinto "Trash";');
    expect(save(once)).toBe(once);
  });

  it('keeps a hand-written rule sharing the name of an existing or disabled Bulwark rule', () => {
    const own = generateScript([
      {
        id: '1', name: 'One', enabled: true, matchType: 'all', stopProcessing: false,
        conditions: [{ field: 'subject', comparator: 'contains', value: 'hello' }],
        actions: [{ type: 'mark_read' }],
      },
      {
        id: '2', name: 'Off', enabled: false, matchType: 'all', stopProcessing: false,
        conditions: [{ field: 'subject', comparator: 'contains', value: 'bye' }],
        actions: [{ type: 'mark_read' }],
      },
    ], undefined, { extensions: ['fileinto', 'imap4flags'] });
    const hand = [
      '# Rule: One',
      'if header :contains "from" "custom@example.com" {',
      '    fileinto "Custom";',
      '}',
      '',
      '# Rule: Off',
      'if header :contains "from" "keep@example.com" {',
      '    fileinto "Kept";',
      '}',
    ].join('\n');
    const once = save(`${own}\n${hand}\n`);
    expect(once).toContain('fileinto "Custom";');
    expect(once).toContain('fileinto "Kept";');
    expect(save(once)).toBe(once);
  });

  it('recognises an older bare keep; rule instead of duplicating it as external', () => {
    const own = generateScript([{
      id: '1', name: 'Allowlist', enabled: true, matchType: 'all', stopProcessing: false,
      conditions: [{ field: 'from', comparator: 'contains', value: 'friend@example.com' }],
      actions: [{ type: 'keep' }],
    }], undefined, { extensions: ['fileinto'] });
    const legacy = own.replace('    fileinto "INBOX";', '    keep;');
    const parsed = parseScript(legacy);
    expect(parsed.isOpaque).toBe(false);
    expect(parsed.rules).toHaveLength(1);
    expect(parsed.rules.some((r) => r.origin === 'external' || r.origin === 'opaque')).toBe(false);
    const once = save(legacy);
    expect(once.split('# Rule: Allowlist').length).toBe(2);
    expect(once).toContain('fileinto "INBOX";');
    expect(once).not.toMatch(/^\s*keep;/m);
    expect(save(once)).toBe(once);
  });

  it('recognises legacy keep; with spam guard, single-header attachment test, and reordered flags', () => {
    const rule = {
      id: '1', name: 'Legacy', enabled: true, matchType: 'all' as const, stopProcessing: true,
      conditions: [
        { field: 'attachment' as const, comparator: 'has_type' as const, value: 'pdf' },
        { field: 'subject' as const, comparator: 'contains' as const, value: 'invoice' },
      ],
      actions: [
        { type: 'keep' as const },
        { type: 'copy' as const, value: 'Archive', mailboxId: 'mb-arch' },
        { type: 'mark_read' as const },
      ],
    };
    const meta = JSON.stringify({ version: 1, rules: [rule] });
    const legacy = [
      '/* @metadata:begin',
      meta,
      '@metadata:end */',
      '',
      'require ["copy", "fileinto", "imap4flags", "mime"];',
      '',
      '# Rule: Legacy',
      'if allof(header :mime :anychild :matches "Content-Disposition" "*.pdf*", header :contains "Subject" "invoice", not spamtest :percent :value "ge" :comparator "i;ascii-numeric" "50") {',
      '  keep;',
      '  fileinto :copy "Archive";',
      '  addflag "\\\\Seen";',
      '  stop;',
      '}',
      '',
    ].join('\n');
    const parsed = parseScript(legacy);
    expect(parsed.isOpaque).toBe(false);
    expect(parsed.rules).toHaveLength(1);
    expect(save(legacy).split('# Rule: Legacy').length).toBe(2);
  });

  it('still keeps a hand-edited keep; rule with an extra action', () => {
    const own = generateScript([{
      id: '1', name: 'Allowlist', enabled: true, matchType: 'all', stopProcessing: false,
      conditions: [{ field: 'from', comparator: 'contains', value: 'friend@example.com' }],
      actions: [{ type: 'keep' }],
    }], undefined, { extensions: ['fileinto'] });
    const edited = own.replace(
      '    fileinto "INBOX";\n}',
      '    keep;\n    fileinto "Trash";\n}',
    );
    const once = save(edited);
    expect(once).toContain('fileinto "Trash";');
    expect(save(once)).toBe(once);
  });

  it('still keeps a move to INBOX rule hand-edited down to bare keep;', () => {
    const own = generateScript([{
      id: '1', name: 'InboxMove', enabled: true, matchType: 'all', stopProcessing: false,
      conditions: [{ field: 'from', comparator: 'contains', value: 'news@example.com' }],
      actions: [{ type: 'move', value: 'INBOX' }],
    }], undefined, { extensions: ['fileinto'] });
    const edited = own.replace('    fileinto "INBOX";', '    keep;');
    const once = save(edited);
    expect(once).toMatch(/^\s*keep;/m);
    expect(once.split('# Rule: InboxMove').length).toBe(3);
    expect(save(once)).toBe(once);
  });
});
