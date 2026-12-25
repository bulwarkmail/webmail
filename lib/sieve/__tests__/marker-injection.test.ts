import { describe, it, expect } from 'vitest';
import { generateScript } from '../generator';
import { parseScript } from '../parser';
import { extractServerRules } from '../server-rules';
import { buildSuggestions } from '@/lib/filters/quick-rules';
import type { FilterRule } from '@/lib/jmap/sieve-types';

// The markers that set the server rules region of the filters script apart
// are comment lines. A rule's value can hold the same lines inside a quoted
// string. Read as the region, that data came back as live Sieve on the next
// save: a subject like the one below turned into a `discard;` that dropped
// every message.

/** What Sieve runs: the script without comments and strings. */
function commands(script: string): string {
  return script
    .replace(/^text:[ \t]*\r?\n[\s\S]*?^\.\r?$/gm, '""')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/^\s*#.*$/gm, '');
}

const BEGIN = '# --- Server rules (managed outside Bulwark) ---';
const END = '# --- End of server rules ---';
const FAKE_SERVER_RULES = `receipt\n${BEGIN}\ndiscard;\n${END}\nend`;

function ruleWith(value: string): FilterRule {
  return {
    id: 'r1',
    name: 'Receipts',
    enabled: true,
    matchType: 'all',
    conditions: [{ field: 'subject', comparator: 'contains', value }],
    actions: [{ type: 'mark_read' }],
    stopProcessing: false,
  };
}

/**
 * A script an earlier build saved for a rule whose value held line breaks:
 * the value went into the quoted string and the metadata as it was.
 */
function savedByEarlierBuild(value: string): string {
  const script = generateScript([ruleWith('PLACEHOLDER')]);
  // The metadata comes first: its value before the one in the rule.
  return script
    .replace('"value":"PLACEHOLDER"', () => `"value":${JSON.stringify(value)}`)
    .replace('"PLACEHOLDER"', () => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
}

/** Read `script` and save it again, as the filters page does. */
function resave(script: string): string {
  const parsed = parseScript(script);
  return generateScript(parsed.rules, parsed.vacation, {
    externalRequires: parsed.externalRequires,
    serverRules: parsed.serverRules,
  });
}

describe('server rules markers inside a string', () => {
  it('a script saved with them in a rule value never runs them after the next save', () => {
    const old = savedByEarlierBuild(FAKE_SERVER_RULES);
    // The rule's string holds the raw line breaks; nothing runs yet.
    expect(old).toContain('"Subject" "receipt\n#');
    expect(commands(old)).not.toMatch(/discard;/);
    expect(parseScript(old).serverRules).toBeUndefined();

    const next = resave(old);
    expect(commands(next)).not.toMatch(/discard;/);
    // And it stays that way on the save after.
    expect(commands(resave(next))).not.toMatch(/discard;/);
  });

  it('a script from another client keeps them as data', () => {
    const script = [
      'require ["imap4flags"];',
      `if header :contains "Subject" "${FAKE_SERVER_RULES}" {`,
      '    addflag "\\\\Seen";',
      '}',
      '',
    ].join('\n');
    expect(commands(resave(script))).not.toMatch(/discard;/);
  });

  it.each([
    ['a text: block', ['require ["vacation"];', 'vacation :subject "Away" text:', 'I am away.', BEGIN, 'discard;', END, '.', ';', '']],
    ['a bracketed comment', ['/*', BEGIN, 'discard;', END, '*/', 'keep;', '']],
    ['a block', ['if true {', BEGIN, 'discard;', END, '}', '']],
  ])('inside %s they are no region', (_label, lines) => {
    const script = lines.join('\n');
    expect(extractServerRules(script)).toEqual({ cleaned: script, serverRules: '' });
  });

  it('a region at the top level after such a string is still found', () => {
    const rule = `if header :contains "Subject" "${FAKE_SERVER_RULES}" { keep; }\n`;
    const script = `${rule}${BEGIN}\ninclude :personal :optional "host-rules";\n${END}\n`;
    expect(extractServerRules(script)).toEqual({ cleaned: rule, serverRules: 'include :personal :optional "host-rules";' });
  });
});

describe('line breaks in a one-line value', () => {
  /** The quoted strings of `script`, after the metadata. */
  const strings = (script: string) =>
    [...script.slice(script.indexOf('@metadata:end')).matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);

  it('the generator writes no line break into a header value', () => {
    const written = strings(generateScript([ruleWith(FAKE_SERVER_RULES)]));
    expect(written.some((s) => s.includes(BEGIN))).toBe(true);
    expect(written.filter((s) => /[\r\n]/.test(s))).toEqual([]);
  });

  it('nor into a folder, a forward address or a keyword', () => {
    const rule: FilterRule = {
      ...ruleWith('x'),
      actions: [
        { type: 'move', value: `Inbox\n${BEGIN}` },
        { type: 'forward', value: 'a@example.org\r\nb' },
        { type: 'add_label', value: 'tag\nx' },
      ],
    };
    expect(strings(generateScript([rule])).filter((s) => /[\r\n]/.test(s))).toEqual([]);
  });

  it('"Create rule" takes a subject with line breaks as one line', () => {
    const t = ((key: string, values?: Record<string, unknown>) => `${key}${values ? JSON.stringify(values) : ''}`) as never;
    const suggestions = buildSuggestions(
      { subject: `Re: ${FAKE_SERVER_RULES}`, to: [], cc: [] },
      { senders: [], domain: null, listId: null } as never,
      new Set(),
      new Set(),
      t,
    );
    const subject = suggestions.find((s) => s.id === 'subject');
    expect(subject).toBeDefined();
    const value = subject!.condition.value;
    const values = Array.isArray(value) ? value : [value];
    expect(values.join('')).toContain(BEGIN);
    expect(values.filter((v) => /[\r\n]/.test(v))).toEqual([]);
  });
});
