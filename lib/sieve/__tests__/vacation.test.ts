import { describe, expect, it } from 'vitest';
import type { FilterRule, VacationAudience, VacationForward } from '@/lib/jmap/sieve-types';
import { generateScript } from '../generator';
import { parseScript, withVacationInclude } from '../parser';
import { ownDomains } from '../vacation-audience';
import { periodTests } from '../period';

const rule: FilterRule = {
  id: 'r1',
  name: 'Boersen',
  enabled: true,
  matchType: 'all',
  conditions: [{ field: 'from', comparator: 'contains', value: 'autoscout24' }],
  actions: [{ type: 'mark_read' }],
  stopProcessing: false,
};

/** The script as the filters page saves it after reading it. */
function readAndWrite(script: string, extensions: string[]) {
  const parsed = parseScript(script);
  return {
    parsed,
    script: generateScript(parsed.rules, parsed.vacation, {
      comments: parsed.comments,
      includeVacation: parsed.includeVacation,
      vacationAudience: parsed.vacationAudience,
      vacationForward: parsed.vacationForward,
      externalRequires: parsed.externalRequires,
      extensions,
    }),
  };
}

describe('vacation metadata', () => {
  const script = (vacation: unknown) =>
    '/* @metadata:begin\n' + JSON.stringify({ version: 1, rules: [], vacation }) + '\n@metadata:end */\nrequire "vacation";\nvacation "Away";';

  it('treats a missing subject as empty and writes the reply once', () => {
    const { parsed, script: saved } = readAndWrite(script({ isEnabled: true, textBody: 'Away' }), ['vacation']);
    expect(parsed.vacation?.subject).toBe('');
    expect(saved.match(/vacation "Away";/g)).toHaveLength(1);
  });

  it.each([null, { isEnabled: true, subject: 4, textBody: 'Away' }, { isEnabled: true, textBody: [] }])(
    'leaves malformed vacation metadata in the raw editor (%j)', vacation => {
      expect(parseScript(script(vacation)).isOpaque).toBe(true);
    },
  );
});

describe('comments inside vacation commands', () => {
  const extensions = ['include', 'envelope', 'date', 'relational', 'copy'];
  const reply = generateScript([], { isEnabled: true, subject: 'Away', textBody: 'Back soon' });
  const narrowed = generateScript([], undefined, {
    extensions, includeVacation: true, vacationAudience: { only: 'external', domains: ['example.org'] },
  });
  const forwarding = generateScript([], undefined, {
    extensions, vacationForward: {
      enabled: true, to: 'team@example.org', keepCopy: true, activeFrom: '2026-10-05T06:00:00.000Z',
    },
  });

  it.each([
    ['forwarding', forwarding, 'redirect :copy'],
    ['a restricted include', narrowed, 'include :personal'],
    ['an inline reply', reply, 'vacation :subject'],
    ['a standalone reply', 'vacation "Away";', 'vacation "Away"'],
  ])('keeps the note and only one command for %s', (_what, source, command) => {
    let script = source.replace(command, command.replace(' ', ' /* away note */ '));
    for (let save = 0; save < 3; save++) {
      const result = readAndWrite(script, extensions);
      expect(result.parsed.rules).toHaveLength(0);
      script = result.script;
      expect(script.split('/* away note */')).toHaveLength(2);
      expect(script.split(command)).toHaveLength(2);
    }
  });
});

describe('who gets the auto-reply', () => {
  const EXTENSIONS = ['fileinto', 'imap4flags', 'include', 'envelope'];
  const INCLUDE = 'include :personal :optional "vacation";';

  const audience = (only: VacationAudience['only'], domains = ['example.com', 'example.org']): VacationAudience => ({ only, domains });

  const generate = (vacationAudience: VacationAudience | null, includeVacation = true) =>
    generateScript([rule], undefined, { includeVacation, vacationAudience, extensions: EXTENSIONS });

  /** The auto-reply block: its marker comment up to the first rule. */
  function replyBlock(script: string): string {
    const start = script.indexOf('# Vacation auto-reply');
    return script.slice(start, script.indexOf('\n\n', start));
  }

  describe('who gets the auto-reply (generator)', () => {
    it('answers only senders from the own domains', () => {
      // Judged by the envelope sender, whom the reply goes to: a From header
      // naming a colleague on mail from outside gets no reply meant for colleagues.
      const script = generate(audience('internal'));
      expect(replyBlock(script)).toBe([
        '# Vacation auto-reply',
        'if envelope :domain :is "from" ["example.com", "example.org"] {',
        `    ${INCLUDE}`,
        '}',
      ].join('\n'));
      expect(script).toMatch(/^require \["envelope", "imap4flags", "include"\];$/m);
    });

    it('answers only senders from elsewhere', () => {
      expect(replyBlock(generate(audience('external')))).toBe([
        '# Vacation auto-reply',
        'if not envelope :domain :is "from" ["example.com", "example.org"] {',
        `    ${INCLUDE}`,
        '}',
      ].join('\n'));
    });

    it('keeps the choice while the auto-reply is off', () => {
      const script = generate(audience('external'), false);
      expect(script).not.toContain('include');
      expect(script).not.toContain('envelope');
      expect(parseScript(script).vacationAudience).toEqual(audience('external'));
    });

    it('lets an include that stays while the auto-reply is off run for every sender, and keeps the choice', () => {
      // Stalwart 1.2 keeps its own rules and sender lists in "managed" next to
      // the auto-reply: inside the test they would run for those senders only.
      const script = generateScript([rule], undefined, {
        includeVacation: true,
        vacationScriptName: 'managed',
        vacationAudience: audience('external'),
        vacationAudienceIdle: true,
        extensions: EXTENSIONS,
      });
      expect(replyBlock(script)).toBe(['# Vacation auto-reply', 'include :personal :optional "managed";'].join('\n'));
      expect(script).toMatch(/^require \["imap4flags", "include"\];$/m);
      expect(parseScript(script)).toMatchObject({
        includeVacation: true,
        vacationScriptName: 'managed',
        vacationAudience: audience('external'),
        vacationAudienceIdle: true,
      });
    });

    it('keeps to the period the choice carries: outside it the include runs for every sender', () => {
      // Around Stalwart's "managed", which answers nobody outside the
      // auto-reply's period and runs the rules kept in Stalwart itself.
      const now = 'currentdate :zone "+0000"';
      const from = `anyof(${now} :value "gt" "date" "2026-12-24", allof(${now} :is "date" "2026-12-24", ${now} :value "ge" "time" "08:00:00"))`;
      const until = `anyof(${now} :value "lt" "date" "2027-01-06", allof(${now} :is "date" "2027-01-06", ${now} :value "le" "time" "17:30:00"))`;
      const senders = 'envelope :domain :is "from" ["example.com", "example.org"]';
      const write = (period: Partial<VacationAudience>, extensions = [...EXTENSIONS, 'date', 'relational']) =>
        generateScript([rule], undefined, {
          includeVacation: true,
          vacationScriptName: 'managed',
          vacationAudience: { ...audience('internal'), ...period },
          extensions,
        });
      const block = (test: string) => ['# Vacation auto-reply', `if ${test} {`, '    include :personal :optional "managed";', '}'].join('\n');
      const both = { activeFrom: '2026-12-24T09:00:00+01:00', activeUntil: '2027-01-06T17:30:00Z' };

      const script = write(both);
      expect(replyBlock(script)).toBe(block(`anyof(${senders}, not allof(${from}, ${until}))`));
      expect(script).toMatch(/^require \["date", "envelope", "imap4flags", "include", "relational"\];$/m);
      // Read back as its own, and written the same again.
      const parsed = parseScript(script);
      expect(parsed).toMatchObject({ includeVacation: true, vacationScriptName: 'managed', vacationAudience: { ...audience('internal'), ...both } });
      expect(parsed.vacationAudienceIdle).toBeUndefined();
      expect(parsed.rules.map((r) => r.origin ?? 'bulwark')).toEqual(['bulwark']);
      expect(generateScript(parsed.rules, parsed.vacation, {
        includeVacation: parsed.includeVacation,
        vacationScriptName: parsed.vacationScriptName,
        vacationAudience: parsed.vacationAudience,
        externalRequires: parsed.externalRequires,
        extensions: [...EXTENSIONS, 'date', 'relational'],
      })).toBe(script);

      // One end left open.
      expect(replyBlock(write({ activeFrom: both.activeFrom }))).toBe(block(`anyof(${senders}, not ${from})`));
      expect(replyBlock(write({ activeUntil: both.activeUntil }))).toBe(block(`anyof(${senders}, not ${until})`));
      // A server that cannot test the date: narrowed throughout, the period kept.
      const untested = write(both, EXTENSIONS);
      expect(replyBlock(untested)).toBe(block(senders));
      expect(parseScript(untested).vacationAudience).toEqual({ ...audience('internal'), ...both });
      // While the auto-reply is off, for every sender, whatever the period.
      const off = generateScript([rule], undefined, {
        includeVacation: true,
        vacationScriptName: 'managed',
        vacationAudience: { ...audience('internal'), ...both },
        vacationAudienceIdle: true,
        extensions: [...EXTENSIONS, 'date', 'relational'],
      });
      expect(replyBlock(off)).toBe(['# Vacation auto-reply', 'include :personal :optional "managed";'].join('\n'));
      expect(parseScript(off)).toMatchObject({ vacationAudience: { ...audience('internal'), ...both }, vacationAudienceIdle: true });
    });

    it('never writes a choice it cannot read back', () => {
      for (const unusable of [
        audience('external', []),
        audience('external', ['example.com"; discard; "']),
        { only: 'everyone', domains: ['example.com'] } as unknown as VacationAudience,
        { ...audience('external'), activeFrom: 'next week' },
      ]) {
        const script = generate(unusable);
        expect(replyBlock(script)).toBe(['# Vacation auto-reply', INCLUDE].join('\n'));
        expect(script).not.toContain('vacationAudience');
      }
    });
  });

  describe('who gets the auto-reply (parser)', () => {
    it('reads its own narrowed include back as its own', () => {
      const first = readAndWrite(generate(audience('internal')), EXTENSIONS);
      expect(first.parsed.isOpaque).toBe(false);
      expect(first.parsed.includeVacation).toBe(true);
      expect(first.parsed.vacationAudience).toEqual(audience('internal'));
      expect(first.parsed.rules.map((r) => r.origin ?? 'bulwark')).toEqual(['bulwark']);
      expect(readAndWrite(first.script, EXTENSIONS).script).toBe(first.script);
      expect(first.script.split(INCLUDE).length).toBe(2);
      expect(first.parsed.vacationAudienceIdle).toBeUndefined();
    });

    it('reads an include for every sender back as one, with the choice that waits', () => {
      const write = (parsed: ReturnType<typeof parseScript>) => generateScript(parsed.rules, parsed.vacation, {
        includeVacation: parsed.includeVacation,
        vacationAudience: parsed.vacationAudience,
        vacationAudienceIdle: parsed.vacationAudienceIdle,
        externalRequires: parsed.externalRequires,
        extensions: EXTENSIONS,
      });
      const idle = generateScript([rule], undefined, {
        includeVacation: true, vacationAudience: audience('internal'), vacationAudienceIdle: true, extensions: EXTENSIONS,
      });
      expect(replyBlock(idle)).toBe(['# Vacation auto-reply', INCLUDE].join('\n'));
      expect(parseScript(idle)).toMatchObject({ vacationAudience: audience('internal'), vacationAudienceIdle: true });
      expect(write(parseScript(idle))).toBe(idle);

      // Narrowed from it, and read back as narrowed.
      const narrowed = write({ ...parseScript(idle), vacationAudienceIdle: false });
      expect(replyBlock(narrowed)).toContain('if envelope :domain :is "from" ["example.com", "example.org"] {');
      expect(parseScript(narrowed).vacationAudienceIdle).toBeUndefined();
      // Nothing waits where everyone gets the auto-reply.
      expect(parseScript(generate(null)).vacationAudienceIdle).toBeUndefined();
    });

    it('treats a choice it cannot read as a hand-edited script', () => {
      const script = generate({ ...audience('internal'), activeUntil: '2027-01-06T17:30:00Z' });
      for (const [from, to] of [
        ['"only":"internal"', '"only":"intern"'],
        ['"domains":["example.com","example.org"]', '"domains":[]'],
        ['"domains":["example.com","example.org"]', '"domains":["example com"]'],
        ['"activeUntil":"2027-01-06T17:30:00Z"', '"activeUntil":"2027-01-06"'],
      ]) {
        expect(script).toContain(from);
        expect(parseScript(script.replace(from, to)).isOpaque).toBe(true);
      }
    });
  });

  describe('ownDomains', () => {
    it('takes each domain of the addresses once, lower-cased, skipping what is not one', () => {
      expect(ownDomains(['Max@Example.com', 'info@example.com', 'shop@example.org', 'broken', 'x@localhost'])).toEqual([
        'example.com',
        'example.org',
      ]);
    });
  });
});

describe('vacation forwarding', () => {
  const EXTENSIONS = ['fileinto', 'imap4flags', 'include', 'copy', 'date', 'relational', 'spamtestplus', 'comparator-i;ascii-numeric'];
  const SPAM_GUARD = 'not spamtest :percent :value "ge" :comparator "i;ascii-numeric" "50"';

  const forward = (extra: Partial<VacationForward> = {}): VacationForward => ({
    enabled: true,
    to: 'kollege@example.com',
    keepCopy: false,
    activeFrom: '2026-10-05T06:00:00.000Z',
    activeUntil: '2026-10-16T16:00:00.000Z',
    ...extra,
  });

  const generate = (vacationForward: VacationForward | null, includeVacation = true, extensions = EXTENSIONS) =>
    generateScript([rule], undefined, { includeVacation, vacationForward, extensions });

  /** The lines of the forwarding block, from its marker to its closing brace. */
  function forwardBlock(script: string): string[] | null {
    const lines = script.split('\n');
    const start = lines.indexOf('# Vacation forwarding');
    if (start === -1) return null;
    return lines.slice(start, lines.indexOf('}', start) + 1);
  }

  describe('vacation forwarding (generator)', () => {
    it('forwards ahead of the rules, within the period, without spam, and stops', () => {
      const script = generate(forward());
      const [from, until] = periodTests(forward())!;
      expect(forwardBlock(script)).toEqual([
        '# Vacation forwarding',
        `if allof(${from}, ${until}, ${SPAM_GUARD}) {`,
        '    redirect "kollege@example.com";',
        '    stop;',
        '}',
      ]);
      // After the auto-reply runs, before any rule can file the message.
      expect(script.indexOf('include :personal :optional "vacation";')).toBeLessThan(script.indexOf('# Vacation forwarding'));
      expect(script.indexOf('# Vacation forwarding')).toBeLessThan(script.indexOf('# Rule: Boersen'));
      expect(script).toMatch(/^require \["comparator-i;ascii-numeric", "date", "imap4flags", "include", "relational", "spamtestplus"\];$/m);
    });

    it('keeps a copy and lets the rules run when asked to', () => {
      const script = generate(forward({ keepCopy: true }));
      const block = forwardBlock(script)!;
      expect(block).toContain('    redirect :copy "kollege@example.com";');
      expect(block).not.toContain('    stop;');
      expect(script).toMatch(/^require \[.*"copy".*\];$/m);
    });

    it('forwards without a period when the vacation has none', () => {
      expect(forwardBlock(generate(forward({ activeFrom: undefined, activeUntil: undefined })))![1]).toBe(`if ${SPAM_GUARD} {`);
      const noSpamTest = generate(forward({ activeFrom: undefined, activeUntil: undefined }), true, ['include']);
      expect(forwardBlock(noSpamTest)![1]).toBe('if true {');
    });

    it('forwards without the auto-reply too', () => {
      const script = generate(forward(), false);
      expect(script).not.toContain('include');
      expect(forwardBlock(script)).toEqual(forwardBlock(generate(forward())));
      expect(script.indexOf('# Vacation forwarding')).toBeLessThan(script.indexOf('# Rule: Boersen'));
      expect(parseScript(script).vacationForward).toEqual(forward());
    });

    it('does not forward while forwarding is switched off', () => {
      const script = generate(forward({ enabled: false }));
      expect(forwardBlock(script)).toBeNull();
      expect(script).not.toContain('redirect');
      expect(parseScript(script).vacationForward).toEqual(forward({ enabled: false }));
    });

    it('never writes forwarding it cannot read back, and never forwards without its period', () => {
      for (const unusable of [
        forward({ to: 'not an address' }),
        forward({ activeUntil: '16.10.2026' }),
        { ...forward(), keepCopy: 'yes' } as unknown as VacationForward,
      ]) {
        const script = generate(unusable);
        expect(forwardBlock(script)).toBeNull();
        expect(script).not.toContain('redirect');
        expect(script).not.toContain('vacationForward');
      }
    });
  });

  describe('vacation forwarding (parser)', () => {
    it('reads its own block back as its own, not as an external rule', () => {
      const external = '# Hand\nif header :contains "subject" "hand" {\n    keep;\n}\n';
      const first = readAndWrite(`${generate(forward())}\n${external}`, EXTENSIONS);
      expect(first.parsed.isOpaque).toBe(false);
      expect(first.parsed.vacationForward).toEqual(forward());
      expect(first.parsed.rules.map((r) => r.origin ?? 'bulwark')).toEqual(['bulwark', 'external']);
      // Read and written again, nothing is lost or doubled.
      const second = readAndWrite(first.script, EXTENSIONS);
      expect(second.script).toBe(first.script);
      expect(second.parsed.vacationForward).toEqual(forward());
      expect(second.script.split('# Vacation forwarding').length).toBe(2);
      expect(second.script.split('if header :contains "subject" "hand"').length).toBe(2);
    });

    it('treats forwarding it cannot read as a hand-edited script', () => {
      const script = generate(forward());
      for (const [from, to] of [
        ['"to":"kollege@example.com"', '"to":"kollege"'],
        ['"activeUntil":"2026-10-16T16:00:00.000Z"', '"activeUntil":"bald"'],
        ['"enabled":true', '"enabled":"true"'],
      ]) {
        expect(script).toContain(from);
        expect(parseScript(script.replace(from, to)).isOpaque).toBe(true);
      }
    });

    it('keeps a block of someone else that only looks like its own', () => {
      const team = '# Vacation forwarding of the team inbox (set up by IT)\nif address :is "to" "team@example.com" {\n    redirect :copy "archive@example.com";\n}\n';
      const exact = '# Vacation forwarding\nif true {\n    redirect "x@example.com";\n}\n';
      const kept = (script: string, raw: string) =>
        parseScript(script).rules.some((r) => r.origin !== undefined && r.origin !== 'bulwark' && r.rawBlock?.includes(raw));
      // A comment that only begins like the marker, while forwarding is on.
      expect(kept(`${generate(forward())}\n${team}`, 'archive@example.com')).toBe(true);
      // The exact marker while forwarding is off: Bulwark wrote no block then.
      expect(kept(`${generate(forward({ enabled: false }))}\n${exact}`, 'x@example.com')).toBe(true);
      // Its own block it still takes back, and writes once.
      const own = parseScript(generate(forward()));
      expect(own.rules.every((r) => (r.origin ?? 'bulwark') === 'bulwark')).toBe(true);
    });
  });

  describe('withVacationInclude', () => {
    it.each([
      ['without a period', { only: 'internal' as const, domains: ['example.org'] }],
      ['with a period', { only: 'internal' as const, domains: ['example.org'], activeFrom: '2026-10-01T00:00:00Z', activeUntil: '2026-10-05T00:00:00Z' }],
    ])('replaces a narrowed vacation include in place with managed (%s)', (_label, vacationAudience) => {
      const extensions = ['include', 'envelope', 'date', 'relational', 'imap4flags'];
      const source = generateScript([rule], undefined, {
        includeVacation: true,
        vacationScriptName: 'vacation',
        vacationAudience,
        extensions,
      });
      const updated = withVacationInclude(source, 'managed');
      expect(updated).toContain('envelope :domain :is "from" ["example.org"]');
      expect(updated).toContain('include :personal :optional "managed";');
      expect(updated).not.toContain('"vacation"');
      expect(updated.match(/include :personal :optional/g)).toHaveLength(1);
      const parsed = parseScript(updated);
      expect(parsed.vacationScriptName).toBe('managed');
      expect(parsed.vacationAudienceIdle).toBeUndefined();
      expect(parsed.rules.map((r) => r.origin ?? 'bulwark')).toEqual(['bulwark']);
    });

    it('narrows an added include when the script remembers a vacation audience', () => {
      const extensions = ['include', 'envelope', 'date', 'relational', 'imap4flags'];
      const vacationAudience = { only: 'external' as const, domains: ['example.org'] };
      const source = generateScript([rule], undefined, { includeVacation: false, vacationAudience, extensions });
      const updated = withVacationInclude(source, 'managed');
      expect(updated).toContain('not envelope :domain :is "from" ["example.org"]');
      expect(updated).toContain('include :personal :optional "managed";');
      expect(updated).toContain('"envelope"');
      const parsed = parseScript(updated);
      expect(parsed.includeVacation).toBe(true);
      expect(parsed.vacationScriptName).toBe('managed');
      expect(parsed.vacationAudienceIdle).toBeUndefined();
    });

    it('does not add a second include when the script already includes that name', () => {
      const extensions = ['include', 'envelope', 'date', 'relational', 'imap4flags'];
      const script = generateScript([rule], undefined, {
        includeVacation: true,
        vacationScriptName: 'managed',
        vacationAudience: { only: 'external', domains: ['example.org'] },
        extensions,
      });
      expect(withVacationInclude(script, 'managed')).toBe(script);
    });

    it.each([
      ['with an existing require', 'require ["fileinto", "imap4flags"];\n'],
      ['without an existing require', ''],
    ])('places added require ahead of server rules above the metadata (%s)', (_label, topRequire) => {
      const extensions = ['fileinto', 'imap4flags', 'include', 'envelope', 'date', 'relational'];
      const own = generateScript([rule], undefined, { extensions });
      const serverRules = '# --- Server rules (managed outside Bulwark) ---\nif true { addflag "seen"; }\n# --- End of server rules ---\n';
      const script = `${topRequire}${serverRules}${own}`;
      const updated = withVacationInclude(script, 'vacation');
      const requireInclude = updated.indexOf('require "include";');
      expect(requireInclude).toBeGreaterThanOrEqual(0);
      expect(requireInclude).toBeLessThan(updated.indexOf('if true { addflag "seen"; }'));
      expect(updated.indexOf('include :personal :optional "vacation";')).toBeGreaterThan(updated.indexOf('@metadata:end */'));
      const parsed = parseScript(updated);
      expect(parsed.isOpaque).toBe(false);
      expect(parsed.includeVacation).toBe(true);
      expect(parsed.vacationScriptName).toBe('vacation');
      expect(parsed.serverRules).toContain('if true { addflag "seen"; }');
      expect(parsed.rules.map((r) => r.name)).toEqual(['Boersen']);
    });

    it('places the include outside a Nextcloud require marker region', () => {
      const marker = "### Nextcloud Mail: Filters ### DON'T EDIT ###";
      const script = [
        marker,
        'require ["fileinto"];',
        marker,
        marker,
        'if header :is "Subject" "x" { fileinto "X"; }',
        marker,
        '',
      ].join('\n');
      const updated = withVacationInclude(script, 'vacation');
      const parsed = parseScript(updated);
      expect(parsed.isOpaque).toBe(false);
      expect(parsed.includeVacation).toBe(true);
      expect(parsed.vacationScriptName).toBe('vacation');
      expect(parsed.externalRequires).toEqual(['fileinto']);
      expect(parsed.rules).toHaveLength(1);
      expect(parsed.rules[0].rawBlock).toContain('fileinto "X";');
    });
  });
});
