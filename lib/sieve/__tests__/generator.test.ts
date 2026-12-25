import { describe, it, expect } from 'vitest';
import { generateScript, isValidSieveHeaderName } from '../generator';
import { parseScript } from '../parser';
import type { FilterCondition, FilterRule } from '@/lib/jmap/sieve-types';

function makeRule(overrides: Partial<FilterRule> = {}): FilterRule {
  return {
    id: 'rule-1',
    name: 'Test Rule',
    enabled: true,
    matchType: 'all',
    conditions: [{ field: 'from', comparator: 'contains', value: 'test@example.com' }],
    actions: [{ type: 'move', value: 'Archive' }],
    stopProcessing: false,
    ...overrides,
  };
}

describe('generateScript', () => {
  it('outputs metadata and no require for empty rules', () => {
    const script = generateScript([]);
    expect(script).toContain('/* @metadata:begin');
    expect(script).toContain('@metadata:end */');
    expect(script).not.toContain('require');
  });

  describe('text that could break out of a comment', () => {
    it('escapes */ inside the metadata comment so the JSON cannot end it early', () => {
      const script = generateScript(
        [makeRule({
          name: 'Invoices */ keep',
          conditions: [{ field: 'subject', comparator: 'contains', value: ['a*/b', '*/'] }],
          actions: [{ type: 'move', value: 'Bills*/2026' }],
        })],
        { isEnabled: true, subject: 'Away */', textBody: 'Back soon */ promise' },
      );
      const comment = script.slice(script.indexOf('/* @metadata:begin'), script.indexOf('@metadata:end */'));
      expect(comment).not.toContain('*/');
      expect(comment).toContain('Invoices *\\/ keep');
      // `\/` is a JSON escape, so the JSON reads back exactly as written.
      const json = script.match(/@metadata:begin\n(.*)\n@metadata:end/)![1];
      const metadata = JSON.parse(json);
      expect(metadata.rules[0].name).toBe('Invoices */ keep');
      expect(metadata.rules[0].conditions[0].value).toEqual(['a*/b', '*/']);
      expect(metadata.vacation.textBody).toBe('Back soon */ promise');
    });

    it('keeps the metadata byte-identical when nothing needs escaping', () => {
      const rules = [makeRule({ name: 'Plain / slash and * star' })];
      const json = generateScript(rules).match(/@metadata:begin\n(.*)\n@metadata:end/)![1];
      expect(json).toBe(JSON.stringify({ version: 1, rules }));
    });
  });

  describe('condition fields', () => {
    // sieve-rs (Stalwart 0.16 and 1.0) accepts only [A-Za-z0-9_-]+ and refuses
    // the whole script otherwise, taking every other rule down with it.
    it.each(['X-Spam Flag', 'X-Foo.Bar', 'X-Foo:', 'X-"Quoted"', 'Überschrift'])(
      'skips a rule whose header name %j Stalwart would refuse, keeping the others',
      (headerName) => {
        const script = generateScript([
          makeRule({ id: 'bad', name: 'Bad header', conditions: [{ field: 'header', comparator: 'contains', value: 'yes', headerName }] }),
          makeRule({ id: 'good', name: 'Good rule' }),
        ]);
        const code = script.slice(script.indexOf('@metadata:end */'));
        expect(code).not.toContain('Bad header');
        expect(code).not.toContain('"yes"');
        expect(code).toContain('# Rule: Good rule');
        // Kept in the metadata, so the rule can still be corrected in the UI.
        expect(parseScript(script).rules.map((r) => r.id)).toEqual(['bad', 'good']);
      },
    );

    it('accepts letters, digits, hyphens and underscores, trimming stray spaces', () => {
      const script = generateScript([makeRule({
        conditions: [{ field: 'header', comparator: 'is', value: 'yes', headerName: ' X-Spam_Flag-2 ' }],
      })]);
      expect(script).toContain('header :is "X-Spam_Flag-2" "yes"');
    });

    it('validates header names with the same rule the server applies', () => {
      expect(isValidSieveHeaderName('X-Spam-Flag')).toBe(true);
      expect(isValidSieveHeaderName('x_custom_2')).toBe(true);
      expect(isValidSieveHeaderName('')).toBe(false);
      expect(isValidSieveHeaderName('X-Spam Flag')).toBe(false);
      expect(isValidSieveHeaderName('X-Foo.Bar')).toBe(false);
    });

    it('acts on mail whose body does not contain the text, as "does not contain" says', () => {
      const script = generateScript([makeRule({
        conditions: [{ field: 'body', comparator: 'not_contains', value: 'unsubscribe' }],
      })]);
      expect(script).toContain('not body :contains "unsubscribe"');
    });
  });

  describe('actions', () => {
    it('generates keep as an explicit fileinto "INBOX" (#1027)', () => {
      // A bare `keep;` lets Stalwart's spam verdict decide the folder, so a
      // "Keep in inbox" allow-list rule must file into INBOX explicitly.
      const script = generateScript([makeRule({ actions: [{ type: 'keep' }] })]);
      expect(script).toContain('fileinto "INBOX";');
      expect(script).not.toMatch(/^\s*keep;/m);
      const requireLine = script.split('\n').find(l => l.startsWith('require'))!;
      expect(requireLine).toContain('"fileinto"');
    });
  });

  describe('all messages', () => {
    const ALL = { field: 'all', comparator: 'any', value: '' } as const;

    it('matches every message', () => {
      const script = generateScript([makeRule({ conditions: [ALL], actions: [{ type: 'mark_read' }] })]);
      expect(script).toContain('if true {\n    addflag "\\\\Seen";\n}');
      // Nothing to require for it.
      expect(script).toMatch(/^require \["imap4flags"\];$/m);
    });

    it('still leaves spam out of a move to a folder', () => {
      const script = generateScript(
        [makeRule({ conditions: [ALL], actions: [{ type: 'move', value: 'Archive' }] })],
        undefined,
        { extensions: ['fileinto', 'spamtestplus', 'relational'] },
      );
      expect(script).toContain('if allof(true, not spamtest :percent :value "ge" :comparator "i;ascii-numeric" "50") {');
    });

    it('stands next to other conditions', () => {
      const subject = { field: 'subject', comparator: 'contains', value: 'Rechnung' } as const;
      expect(generateScript([makeRule({ conditions: [ALL, subject] })]))
        .toContain('if allof(true, header :contains "Subject" "Rechnung") {');
      expect(generateScript([makeRule({ matchType: 'any', conditions: [subject, ALL] })]))
        .toContain('if anyof(header :contains "Subject" "Rechnung", true) {');
      // Any of them, and still no spam into a folder.
      expect(generateScript(
        [makeRule({ matchType: 'any', conditions: [subject, ALL] })],
        undefined,
        { extensions: ['fileinto', 'spamtestplus', 'relational'] },
      )).toContain('if allof(anyof(header :contains "Subject" "Rechnung", true), not spamtest :percent :value "ge" :comparator "i;ascii-numeric" "50") {');
    });
  });

  describe('stopProcessing', () => {
    // discard and reject only cancel the implicit keep (RFC 5228 4.4,
    // RFC 5429): without a stop, the rules below still act on the message.
    it('appends stop after discard', () => {
      const script = generateScript([makeRule({
        actions: [{ type: 'discard' }],
        stopProcessing: true,
      })]);
      expect(script).toContain('    discard;\n    stop;\n}');
      expect(script.match(/stop;/g)).toHaveLength(1);
    });

    it('appends stop after reject', () => {
      const script = generateScript([makeRule({
        actions: [{ type: 'reject', value: 'No' }],
        stopProcessing: true,
      })]);
      expect(script).toContain('    reject "No";\n    stop;\n}');
      expect(script.match(/stop;/g)).toHaveLength(1);
    });

    it('leaves a rule that does not stop processing open after discard', () => {
      const script = generateScript([makeRule({
        actions: [{ type: 'discard' }],
        stopProcessing: false,
      })]);
      expect(script).not.toContain('stop;');
    });

    it('writes one stop when the stop action ends up last behind the flags', () => {
      // Flags are written first, so the stop action placed before a flag in
      // the list still comes last.
      const script = generateScript([makeRule({
        actions: [{ type: 'stop' }, { type: 'mark_read' }],
        stopProcessing: true,
      })]);
      expect(script).toContain('    addflag "\\\\Seen";\n    stop;\n}');
      expect(script.match(/stop;/g)).toHaveLength(1);
    });

    it('adds no second stop behind a stop action earlier in the block', () => {
      // The block runs straight through, so that stop ends the script.
      const script = generateScript([makeRule({
        actions: [{ type: 'stop' }, { type: 'discard' }],
        stopProcessing: true,
      })]);
      expect(script).toContain('    stop;\n    discard;\n}');
      expect(script.match(/stop;/g)).toHaveLength(1);
    });
  });

  describe('action order and targets', () => {
    it('sets flags before the move so the moved message keeps them', () => {
      const script = generateScript([makeRule({
        actions: [{ type: 'move', value: 'Archive' }, { type: 'star' }, { type: 'mark_read' }],
      })]);
      const flagged = script.indexOf('addflag "\\\\Flagged";');
      const seen = script.indexOf('addflag "\\\\Seen";');
      const move = script.indexOf('fileinto "Archive";');
      expect(flagged).toBeGreaterThan(-1);
      expect(flagged).toBeLessThan(move);
      expect(seen).toBeLessThan(move);
    });

    it('falls back to the path without mailboxid support', () => {
      const rules = [makeRule({ actions: [{ type: 'copy', value: 'Work', mailboxId: 'm42' }] })];
      const script = generateScript(rules, undefined, { extensions: ['fileinto', 'copy'] });
      expect(script).toContain('fileinto :copy "Work";');
      expect(script).not.toContain('mailboxid');
    });

    it('parses the new action forms from external scripts', () => {
      const parsed = parseScript(
        'require ["fileinto", "copy", "mailbox", "mailboxid"];\n' +
        'if header :contains "From" "x" { fileinto :copy :mailboxid "m1" "A"; redirect :copy "a@b.c"; }',
      );
      expect(parsed.rules[0].actions).toEqual([
        { type: 'copy', value: 'A', mailboxId: 'm1' },
        { type: 'forward', value: 'a@b.c', keepCopy: true },
      ]);
    });
  });

  describe('spam guard', () => {
    const exts = ['fileinto', 'relational', 'spamtest', 'spamtestplus'];
    const guard = 'not spamtest :percent :value "ge" :comparator "i;ascii-numeric" "50"';

    it('keeps spam out of folder moves', () => {
      const script = generateScript([makeRule()], undefined, { extensions: exts });
      expect(script).toContain(`if allof(header :contains "From" "test@example.com", ${guard}) {`);
      expect(script).toContain('require ["comparator-i;ascii-numeric", "fileinto", "relational", "spamtestplus"];');
    });

    it('extends an allof and wraps an anyof', () => {
      const conditions = [
        { field: 'from' as const, comparator: 'contains' as const, value: 'a' },
        { field: 'subject' as const, comparator: 'contains' as const, value: 'b' },
      ];
      const all = generateScript([makeRule({ conditions })], undefined, { extensions: exts });
      expect(all).toContain(`if allof(header :contains "From" "a", header :contains "Subject" "b", ${guard}) {`);
      const any = generateScript([makeRule({ conditions, matchType: 'any' })], undefined, { extensions: exts });
      expect(any).toContain(`if allof(anyof(header :contains "From" "a", header :contains "Subject" "b"), ${guard}) {`);
    });

    it('leaves keep rules, opted-in rules and servers without spamtestplus alone', () => {
      const keep = makeRule({ actions: [{ type: 'keep' }] });
      const optIn = makeRule({ id: 'r2', name: 'Opt in', includeSpam: true });
      expect(generateScript([keep, optIn], undefined, { extensions: exts })).not.toContain('spamtest');
      expect(generateScript([makeRule()], undefined, { extensions: ['fileinto'] })).not.toContain('spamtest');
    });

    it('round-trips the opt-in', () => {
      const parsed = parseScript(generateScript([makeRule({ includeSpam: true })], undefined, { extensions: exts }));
      expect(parsed.rules[0].includeSpam).toBe(true);
    });
  });

  describe('vacation include', () => {
    it('includes the server vacation script before the rules', () => {
      const script = generateScript([makeRule()], undefined, { includeVacation: true });
      expect(script).toContain('require ["fileinto", "include"];');
      const include = script.indexOf('include :personal :optional "vacation";');
      expect(include).toBeGreaterThan(-1);
      expect(include).toBeLessThan(script.indexOf('# Rule: Test Rule'));
    });

    it('round-trips the flag and drops "include" once it is turned off', () => {
      const parsed = parseScript(generateScript([makeRule()], undefined, { includeVacation: true }));
      expect(parsed.includeVacation).toBe(true);
      expect(parsed.rules).toHaveLength(1);
      expect(parsed.externalRequires).not.toContain('include');

      const off = generateScript(parsed.rules, parsed.vacation, { externalRequires: parsed.externalRequires });
      expect(off).not.toContain('include');
      expect(parseScript(off).includeVacation).toBeUndefined();
    });
  });

  describe('disabled rules', () => {
    it('handles mixed enabled and disabled rules', () => {
      const rules = [
        makeRule({ id: '1', name: 'Active', enabled: true }),
        makeRule({ id: '2', name: 'Inactive', enabled: false }),
        makeRule({ id: '3', name: 'Also Active', enabled: true }),
      ];
      const script = generateScript(rules);
      expect(script).toContain('# Rule: Active');
      expect(script).not.toContain('# Rule: Inactive');
      expect(script).toContain('# Rule: Also Active');
    });
  });

  describe('require extensions', () => {
    it('includes fileinto and copy for copy action', () => {
      const script = generateScript([makeRule({ actions: [{ type: 'copy', value: 'X' }] })]);
      expect(script).toContain('"copy"');
      expect(script).toContain('"fileinto"');
    });

    it('only considers enabled rules for requires', () => {
      const script = generateScript([
        makeRule({ id: '1', enabled: false, actions: [{ type: 'reject', value: 'X' }] }),
        makeRule({ id: '2', enabled: true, actions: [{ type: 'move', value: 'Y' }] }),
      ]);
      const requireLine = script.split('\n').find(l => l.startsWith('require'));
      expect(requireLine).not.toContain('reject');
      expect(requireLine).toContain('fileinto');
    });
  });

  describe('escaping', () => {
    it('escapes double quotes in values', () => {
      const script = generateScript([makeRule({
        conditions: [{ field: 'subject', comparator: 'contains', value: 'say "hello"' }],
      })]);
      expect(script).toContain('say \\"hello\\"');
    });

    it('escapes backslashes in values', () => {
      const script = generateScript([makeRule({
        conditions: [{ field: 'subject', comparator: 'contains', value: 'path\\to\\file' }],
      })]);
      expect(script).toContain('path\\\\to\\\\file');
    });

    it('escapes folder names in actions', () => {
      const script = generateScript([makeRule({
        actions: [{ type: 'move', value: 'My "Folder"' }],
      })]);
      expect(script).toContain('fileinto "My \\"Folder\\"";');
    });
  });

  describe('edge cases', () => {
    it('skips rules with empty conditions', () => {
      const script = generateScript([makeRule({ name: 'Empty', conditions: [], actions: [{ type: 'keep' }] })]);
      expect(script).not.toContain('# Rule: Empty');
      expect(script).not.toContain('if ');
    });

    it('skips rules with empty actions', () => {
      const script = generateScript([makeRule({ name: 'NoAction', actions: [] })]);
      expect(script).not.toContain('# Rule: NoAction');
      expect(script).not.toContain('if ');
    });

    it('uses X-Unknown for header field without headerName', () => {
      const script = generateScript([makeRule({
        conditions: [{ field: 'header', comparator: 'contains', value: 'test' }],
      })]);
      expect(script).toContain('header :contains "X-Unknown" "test"');
    });

    it('generates no require line when only discard/stop/forward actions', () => {
      const script = generateScript([makeRule({
        actions: [{ type: 'forward', value: 'a@b.com' }, { type: 'stop' }],
      })]);
      expect(script).not.toContain('require');
    });
  });
});

describe('conditions on a field this build does not know', () => {
  const unknown = (field: string) => makeRule({
    id: `r-${field}`,
    name: `Unknown ${field}`,
    conditions: [{ field, comparator: 'contains', value: 'x' } as unknown as FilterCondition],
  });

  it('skips that rule instead of failing the save, and writes the others', () => {
    for (const field of ['constructor', 'toString', '__proto__', 'priority']) {
      const script = generateScript([unknown(field), makeRule({ id: 'ok', name: 'Kept' })]);
      expect(script).not.toContain(`# Rule: Unknown ${field}`);
      expect(script).toContain('# Rule: Kept');
      // The rule stays in the metadata, so nothing the user made is lost.
      expect(script).toContain(`"field":"${field}"`);
    }
  });

  it('reads such a script back as one edited by hand, kept as it is', () => {
    const script = generateScript([unknown('constructor'), makeRule({ id: 'ok', name: 'Kept' })]);
    expect(parseScript(script).isOpaque).toBe(true);
  });
});

describe('conditions without a value', () => {
  it('skips the rule, which stays in the metadata, and writes the others', () => {
    const empty: FilterCondition[] = [
      { field: 'subject', comparator: 'contains', value: '' },
      { field: 'from', comparator: 'address_is', value: [''] },
      { field: 'attachment', comparator: 'has_type', value: '.*' },
    ];
    for (const condition of empty) {
      const script = generateScript([
        makeRule({ id: 'empty', name: 'Empty', conditions: [condition] }),
        makeRule({ id: 'ok', name: 'Kept' }),
      ]);
      expect(script).not.toContain('# Rule: Empty');
      expect(script).toContain('# Rule: Kept');
      const parsed = parseScript(script);
      expect(parsed.isOpaque).toBe(false);
      expect(parsed.rules.map((r) => r.id)).toEqual(['empty', 'ok']);
    }
  });
});
