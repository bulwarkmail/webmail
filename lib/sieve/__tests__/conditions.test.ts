import { describe, it, expect } from 'vitest';
import { generateScript } from '../generator';
import { parseScript } from '../parser';
import type { FilterCondition, FilterRule } from '@/lib/jmap/sieve-types';
import { isValidSieveRegex, supportsRegex } from '../regex';

describe('address comparators', () => {
  function makeRule(conditions: FilterCondition[], overrides: Partial<FilterRule> = {}): FilterRule {
    return {
      id: 'rule-1',
      name: 'Quick',
      enabled: true,
      matchType: 'all',
      conditions,
      actions: [{ type: 'move', value: 'News', mailboxId: 'mb-news' }],
      stopProcessing: true,
      ...overrides,
    };
  }

  /** The if-block the generator writes for the rule. */
  function ruleBlock(script: string): string {
    const start = script.indexOf('# Rule:');
    return script.slice(start).trim();
  }

  describe('address comparators in the generator', () => {
    it('writes address_is as an exact address test on the parsed From', () => {
      const script = generateScript([makeRule([{ field: 'from', comparator: 'address_is', value: 'anna@acme.com' }])]);
      expect(script).toContain('if address :is "From" "anna@acme.com" {');
      expect(script).not.toContain('header :contains "From"');
    });

    it('writes several senders as one address test with a string list', () => {
      const script = generateScript([
        makeRule([{ field: 'from', comparator: 'address_is', value: ['anna@acme.com', 'bob@example.org'] }]),
      ]);
      expect(script).toContain('if address :is "From" ["anna@acme.com", "bob@example.org"] {');
    });

    it('writes domain_is as an address :domain test', () => {
      const script = generateScript([makeRule([{ field: 'from', comparator: 'domain_is', value: 'acme.com' }])]);
      expect(script).toContain('if address :domain :is "From" "acme.com" {');
    });

    it('uses the right header for To and Cc', () => {
      const script = generateScript([
        makeRule([
          { field: 'to', comparator: 'address_is', value: 'me@acme.com' },
          { field: 'cc', comparator: 'domain_is', value: 'acme.com' },
        ]),
      ]);
      expect(script).toContain('allof(address :is "To" "me@acme.com", address :domain :is "Cc" "acme.com")');
    });

    it('escapes quotes and backslashes in addresses', () => {
      const script = generateScript([makeRule([{ field: 'from', comparator: 'address_is', value: 'a"b\\c@acme.com' }])]);
      expect(script).toContain('address :is "From" "a\\"b\\\\c@acme.com"');
    });

    it('keeps an address comparator on a non-address field readable, as header :contains', () => {
      const script = generateScript([makeRule([{ field: 'subject', comparator: 'address_is', value: 'x' }])]);
      expect(script).toContain('if header :contains "Subject" "x" {');
      expect(script).not.toContain('address ');
    });

    it('needs no extra require for the address test', () => {
      const script = generateScript([
        makeRule([{ field: 'from', comparator: 'address_is', value: 'anna@acme.com' }], {
          actions: [{ type: 'mark_read' }],
        }),
      ]);
      expect(script).toContain('require ["imap4flags"];');
    });

    it('writes the whole quick rule: mailbox id, stop and the spam guard', () => {
      const script = generateScript(
        [makeRule([{ field: 'from', comparator: 'address_is', value: 'anna@acme.com' }])],
        undefined,
        { extensions: ['fileinto', 'mailbox', 'mailboxid', 'spamtestplus', 'relational', 'imap4flags'] },
      );
      expect(ruleBlock(script)).toBe([
        '# Rule: Quick',
        'if allof(address :is "From" "anna@acme.com", not spamtest :percent :value "ge" :comparator "i;ascii-numeric" "50") {',
        '    fileinto :mailboxid "mb-news" "News";',
        '    stop;',
        '}',
      ].join('\n'));
    });

    it('leaves the spam guard off a block rule (includeSpam)', () => {
      const script = generateScript(
        [makeRule([{ field: 'from', comparator: 'address_is', value: 'spam@acme.com' }], {
          actions: [{ type: 'move', value: 'Junk', mailboxId: 'mb-junk' }],
          includeSpam: true,
        })],
        undefined,
        { extensions: ['fileinto', 'mailbox', 'mailboxid', 'spamtestplus', 'relational'] },
      );
      expect(ruleBlock(script)).toBe([
        '# Rule: Quick',
        'if address :is "From" "spam@acme.com" {',
        '    fileinto :mailboxid "mb-junk" "Junk";',
        '    stop;',
        '}',
      ].join('\n'));
    });
  });

  describe('address comparators in the parser', () => {
    it('round-trips through the metadata block', () => {
      const rules = [
        makeRule([{ field: 'from', comparator: 'address_is', value: ['anna@acme.com', 'bob@example.org'] }]),
        makeRule([{ field: 'from', comparator: 'domain_is', value: 'acme.com' }], { id: 'rule-2', name: 'Domain' }),
      ];
      const parsed = parseScript(generateScript(rules));
      expect(parsed.isOpaque).toBe(false);
      expect(parsed.rules).toEqual(rules);
    });

    it('keeps a rule with an unknown comparator, which the generator writes as header :contains', () => {
      const script = generateScript([]).replace(
        '"rules":[]',
        JSON.stringify({ rules: [makeRule([{ field: 'from', comparator: 'is_similar_to' as never, value: 'anna' }])] }).slice(1, -1),
      );
      const parsed = parseScript(script);
      expect(parsed.isOpaque).toBe(false);
      expect(parsed.rules[0].conditions[0].comparator).toBe('is_similar_to');
      expect(generateScript(parsed.rules)).toContain('if header :contains "From" "anna" {');
    });

    it('reads address tests in a script without metadata', () => {
      const parsed = parseScript([
        'require ["fileinto"];',
        '# Rule: Hand made',
        'if address :is "from" ["anna@acme.com", "bob@example.org"] {',
        '    fileinto "News";',
        '}',
        'if address :domain :is "From" "acme.com" {',
        '    fileinto "Acme";',
        '}',
        'if address :is :domain "to" "example.org" {',
        '    fileinto "Example";',
        '}',
      ].join('\n'));
      expect(parsed.isOpaque).toBe(false);
      expect(parsed.rules.map(r => r.conditions[0])).toEqual([
        { field: 'from', comparator: 'address_is', value: ['anna@acme.com', 'bob@example.org'] },
        { field: 'from', comparator: 'domain_is', value: 'acme.com' },
        { field: 'to', comparator: 'domain_is', value: 'example.org' },
      ]);
      expect(parsed.rules.every(r => r.origin === 'external')).toBe(true);
    });

    it('leaves address tests it has no builder form for as preserved blocks', () => {
      const parsed = parseScript([
        'if not address :is "from" "anna@acme.com" { discard; }',
        'if address :localpart :is "from" "anna" { discard; }',
        'if address :is "subject" "anna" { discard; }',
      ].join('\n'));
      expect(parsed.rules.map(r => r.origin)).toEqual(['opaque', 'opaque', 'opaque']);
    });
  });

  describe('address_contains (#2227)', () => {
    function metadataVersion(script: string): number {
      return JSON.parse(script.slice(script.indexOf('{'), script.indexOf('\n@metadata:end'))).version;
    }

    it('writes an address :contains test, which leaves the display name out', () => {
      const script = generateScript([
        makeRule([{ field: 'from', comparator: 'address_contains', value: 'example' }]),
        makeRule([{ field: 'cc', comparator: 'address_contains', value: ['one', 'two'] }], { id: 'rule-2', name: 'Cc' }),
      ]);
      expect(script).toContain('if address :contains "From" "example" {');
      expect(script).toContain('if address :contains "Cc" ["one", "two"] {');
      expect(script).not.toContain('header :contains');
    });

    it('stays version 1: an older version writes it as header :contains, only less strictly', () => {
      expect(metadataVersion(generateScript([makeRule([{ field: 'to', comparator: 'address_contains', value: 'x' }])]))).toBe(1);
    });

    it('round-trips through the metadata block', () => {
      const rules = [makeRule([{ field: 'to', comparator: 'address_contains', value: ['sales', 'example.org'] }])];
      const parsed = parseScript(generateScript(rules));
      expect(parsed.isOpaque).toBe(false);
      expect(parsed.rules).toEqual(rules);
    });

    it('reads address :contains in a script without metadata, with :all on either side', () => {
      const parsed = parseScript([
        'require ["fileinto"];',
        'if address :contains "from" "example" { fileinto "A"; }',
        'if address :all :contains "To" ["sales", "billing"] { fileinto "B"; }',
        'if address :contains :all "cc" "example.org" { fileinto "C"; }',
      ].join('\n'));
      expect(parsed.rules.map(r => r.conditions[0])).toEqual([
        { field: 'from', comparator: 'address_contains', value: 'example' },
        { field: 'to', comparator: 'address_contains', value: ['sales', 'billing'] },
        { field: 'cc', comparator: 'address_contains', value: 'example.org' },
      ]);
      expect(parsed.rules.every(r => r.origin === 'external')).toBe(true);
    });

    it('leaves the address :contains forms it has no builder form for as preserved blocks', () => {
      const parsed = parseScript([
        'if address :domain :contains "from" "example" { discard; }',
        'if not address :contains "from" "example" { discard; }',
        'if address :contains "subject" "example" { discard; }',
      ].join('\n'));
      expect(parsed.rules.map(r => r.origin)).toEqual(['opaque', 'opaque', 'opaque']);
    });
  });
});

describe('Delivered to', () => {
  function makeRule(conditions: FilterCondition[], overrides: Partial<FilterRule> = {}): FilterRule {
    return {
      id: 'rule-1',
      name: 'Alias',
      enabled: true,
      matchType: 'all',
      conditions,
      actions: [{ type: 'add_label', value: 'shop' }],
      stopProcessing: false,
      ...overrides,
    };
  }

  function metadataVersion(script: string): number {
    return JSON.parse(script.slice(script.indexOf('{'), script.indexOf('\n@metadata:end'))).version;
  }

  describe('"Delivered to" in the generator (#726)', () => {
    it('writes "is the address" as an envelope test on the recipient and requires envelope', () => {
      const script = generateScript([makeRule([{ field: 'delivered_to', comparator: 'address_is', value: 'shop@example.com' }])]);
      expect(script).toContain('if envelope :is "to" "shop@example.com" {');
      expect(script).toContain('require ["envelope", "imap4flags"];');
    });

    it('writes "has the domain" as envelope :domain :is, with several values as a list', () => {
      const script = generateScript([makeRule([{ field: 'delivered_to', comparator: 'domain_is', value: ['example.com', 'example.org'] }])]);
      expect(script).toContain('if envelope :domain :is "to" ["example.com", "example.org"] {');
    });

    it('writes "contains" as envelope :contains, escaping quotes and backslashes', () => {
      const script = generateScript([makeRule([{ field: 'delivered_to', comparator: 'contains', value: 'a"b\\c' }])]);
      expect(script).toContain('if envelope :contains "to" "a\\"b\\\\c" {');
    });

    it('marks the metadata as version 2, which older builds leave alone', () => {
      expect(metadataVersion(generateScript([makeRule([{ field: 'from', comparator: 'contains', value: 'x' }])]))).toBe(1);
      expect(metadataVersion(generateScript([makeRule([{ field: 'delivered_to', comparator: 'address_is', value: 'x@example.com' }])]))).toBe(2);
    });

    it('does not require envelope for a disabled rule', () => {
      const script = generateScript([
        makeRule([{ field: 'delivered_to', comparator: 'address_is', value: 'x@example.com' }], { enabled: false }),
      ]);
      expect(script).not.toContain('"envelope"');
    });
  });

  describe('"Delivered to" in the parser (#726)', () => {
    it('round-trips through the metadata block, and a second save writes the same script', () => {
      const rules = [
        makeRule([{ field: 'delivered_to', comparator: 'address_is', value: ['shop@example.com', 'news@example.com'] }]),
        makeRule([{ field: 'delivered_to', comparator: 'domain_is', value: 'example.org' }], { id: 'rule-2', name: 'Domain' }),
        makeRule(
          [{ field: 'delivered_to', comparator: 'contains', value: '+lists' }, { field: 'subject', comparator: 'contains', value: 'x' }],
          { id: 'rule-3', name: 'Mixed', matchType: 'any' },
        ),
      ];
      const script = generateScript(rules);
      const parsed = parseScript(script);
      expect(parsed.isOpaque).toBe(false);
      expect(parsed.rules).toEqual(rules);
      expect(generateScript(parsed.rules, undefined, { externalRequires: parsed.externalRequires })).toBe(script);
    });

    it('reads envelope tests on the recipient in a script without metadata', () => {
      const parsed = parseScript([
        'require ["envelope", "fileinto"];',
        'if envelope :is "to" ["shop@example.com", "news@example.com"] {',
        '    fileinto "Shop";',
        '}',
        'if envelope :domain :is "To" "example.org" {',
        '    fileinto "Org";',
        '}',
        'if envelope :is :domain "to" "example.net" {',
        '    fileinto "Net";',
        '}',
        'if envelope :all :contains "to" "+lists" {',
        '    fileinto "Lists";',
        '}',
      ].join('\n'));
      expect(parsed.isOpaque).toBe(false);
      expect(parsed.rules.map(r => r.conditions[0])).toEqual([
        { field: 'delivered_to', comparator: 'address_is', value: ['shop@example.com', 'news@example.com'] },
        { field: 'delivered_to', comparator: 'domain_is', value: 'example.org' },
        { field: 'delivered_to', comparator: 'domain_is', value: 'example.net' },
        { field: 'delivered_to', comparator: 'contains', value: '+lists' },
      ]);
      expect(parsed.rules.every(r => r.origin === 'external')).toBe(true);
    });

    it('leaves envelope tests it has no builder form for as preserved blocks', () => {
      const parsed = parseScript([
        'if envelope :is "from" "anna@acme.com" { discard; }',
        'if not envelope :is "to" "shop@example.com" { discard; }',
        'if envelope :localpart :is "to" "shop" { discard; }',
        'if envelope :domain :contains "to" "example" { discard; }',
        'if envelope :matches "to" "*@example.com" { discard; }',
      ].join('\n'));
      expect(parsed.rules.map(r => r.origin)).toEqual(['opaque', 'opaque', 'opaque', 'opaque', 'opaque']);
    });
  });
});

describe('regex conditions', () => {
  function makeRule(conditions: FilterCondition[], overrides: Partial<FilterRule> = {}): FilterRule {
    return {
      id: 'rule-1',
      name: 'Cron mail',
      enabled: true,
      matchType: 'any',
      conditions,
      actions: [{ type: 'move', value: 'wartung' }],
      stopProcessing: true,
      ...overrides,
    };
  }

  function requireLine(script: string): string {
    return script.split('\n').find((l) => l.startsWith('require ')) ?? '';
  }

  function metadataVersion(script: string): number {
    const json = script.split('\n')[1];
    return JSON.parse(json).version;
  }

  describe('regex conditions in the generator', () => {
    it('writes header :regex and requires "regex"', () => {
      const script = generateScript([
        makeRule([{ field: 'subject', comparator: 'regex', value: '^Cron.*|^Anacron.*Job.*|.*mailman.*moderator.*request.*' }]),
      ]);
      expect(script).toContain('if header :regex "Subject" "^Cron.*|^Anacron.*Job.*|.*mailman.*moderator.*request.*" {');
      expect(requireLine(script)).toContain('"regex"');
    });

    it('doubles backslashes so Sieve hands the server the expression as typed', () => {
      const script = generateScript([
        makeRule([{ field: 'from', comparator: 'regex', value: '@(onedomain\\.com|otherdomain\\.de)' }]),
      ]);
      expect(script).toContain('header :regex "From" "@(onedomain\\\\.com|otherdomain\\\\.de)"');
    });

    it('writes a custom header and the body with :regex', () => {
      const script = generateScript([
        makeRule([
          { field: 'header', headerName: 'List-Id', comparator: 'regex', value: 'dev-[0-9]+' },
          { field: 'body', comparator: 'regex', value: 'inv[0-9]{4,6}' },
        ]),
      ]);
      expect(script).toContain('header :regex "List-Id" "dev-[0-9]+"');
      expect(script).toContain('body :regex "inv[0-9]{4,6}"');
      expect(requireLine(script)).toContain('"body"');
      expect(requireLine(script)).toContain('"regex"');
    });

    it('requires "regex" only when an enabled rule uses it', () => {
      const plain = generateScript([makeRule([{ field: 'subject', comparator: 'contains', value: 'Cron' }])]);
      expect(requireLine(plain)).not.toContain('"regex"');
      const disabled = generateScript([
        makeRule([{ field: 'subject', comparator: 'regex', value: '^Cron' }], { enabled: false }),
      ]);
      expect(requireLine(disabled)).not.toContain('"regex"');
      expect(disabled).not.toContain(':regex');
    });

    it('marks the metadata version 2 so older builds leave the rule alone', () => {
      expect(metadataVersion(generateScript([makeRule([{ field: 'subject', comparator: 'contains', value: 'Cron' }])]))).toBe(1);
      expect(metadataVersion(generateScript([makeRule([{ field: 'subject', comparator: 'regex', value: '^Cron' }])]))).toBe(2);
    });
  });

  describe('regex conditions in the parser', () => {
    it('reads a saved regex rule back unchanged', () => {
      const rule = makeRule([
        { field: 'from', comparator: 'regex', value: '@(onedomain\\.com|otherdomain\\.de)' },
        { field: 'body', comparator: 'regex', value: 'a{1,3}' },
      ]);
      const parsed = parseScript(generateScript([rule]));
      expect(parsed.isOpaque).toBe(false);
      expect(parsed.rules[0].conditions).toEqual(rule.conditions);
    });

    it('imports a hand-written header :regex rule as a regex condition', () => {
      const parsed = parseScript([
        'require ["fileinto", "regex"];',
        'if anyof(header :regex "Subject" "^Cron.*|^Anacron.*Job.*") {',
        '    fileinto "wartung";',
        '    stop;',
        '}',
      ].join('\n'));
      expect(parsed.isOpaque).toBe(false);
      expect(parsed.rules[0].conditions).toEqual([
        { field: 'subject', comparator: 'regex', value: '^Cron.*|^Anacron.*Job.*' },
      ]);
    });

    it('does not read "not header :regex" as a positive match', () => {
      const parsed = parseScript([
        'require ["fileinto", "regex"];',
        'if not header :regex "Subject" "^Cron" {',
        '    fileinto "wartung";',
        '}',
      ].join('\n'));
      const conditions = parsed.rules.flatMap((r) => r.conditions);
      expect(conditions).not.toContainEqual({ field: 'subject', comparator: 'regex', value: '^Cron' });
    });
  });

  describe('regex helpers', () => {
    it('needs the server to list the extension', () => {
      expect(supportsRegex(['fileinto', 'regex'])).toBe(true);
      expect(supportsRegex(['fileinto'])).toBe(false);
      expect(supportsRegex(undefined)).toBe(false);
    });

    it('accepts expressions the server compiles, including Rust inline flags', () => {
      expect(isValidSieveRegex('^Cron.*|mailman')).toBe(true);
      expect(isValidSieveRegex('a{1,3}')).toBe(true);
      expect(isValidSieveRegex('(?i)^cron')).toBe(true);
      expect(isValidSieveRegex('(?i:cron)job')).toBe(true);
      expect(isValidSieveRegex('(?P<user>[a-z]+)@')).toBe(true);
    });

    it('rejects expressions the server refuses', () => {
      expect(isValidSieveRegex('(unclosed')).toBe(false);
      expect(isValidSieveRegex('[abc')).toBe(false);
      expect(isValidSieveRegex('*abc')).toBe(false);
      expect(isValidSieveRegex('')).toBe(false);
    });
  });
});
