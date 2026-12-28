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
    expect(vacationOf('# "Away" from the panel\nrequire "vacation";\nvacation :subject "Away"\n  "Ticket #5; see you";\nkeep;\n'))
      .toEqual({ isEnabled: true, subject: 'Away', textBody: 'Ticket #5; see you' });
  });

  // The page would write these otherwise, so they stay as they are.
  it.each([
    'vacation # "note"\n :subject "Away" "See you";',
    'vacation :subject "Away" text:\nBack; on Monday\n..\n.\n;',
  ])('keeps one written another way', (statement) => {
    const script = `require ["vacation"];\n${statement}\n`;
    expect(vacationOf(script)).toBeUndefined();
    expect(save(script)).toContain(statement);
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
