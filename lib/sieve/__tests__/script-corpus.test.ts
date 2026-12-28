/**
 * Pins how the parser reads every Sieve script the tests know (scripts older
 * Bulwark versions wrote, scripts from other clients, hand-edited ones) and
 * what the generator writes back for them, plus the generator's output for
 * every condition and action the rule builder offers. A change in a string the
 * generator writes or the parser reads shows up as a snapshot diff.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import corpus from './fixtures/script-corpus.json';
import { parseScript } from '../parser';
import { generateScript } from '../generator';
import type { FilterAction, FilterCondition, FilterRule } from '@/lib/jmap/sieve-types';

const mixedOrigins = readFileSync(path.join(__dirname, 'fixtures', 'mixed-origins.sieve'), 'utf8');
const scripts = [mixedOrigins, ...(corpus as string[])];

const EXTENSIONS = [
  'fileinto', 'mailbox', 'mailboxid', 'copy', 'imap4flags', 'body', 'mime', 'envelope', 'regex',
  'reject', 'vacation', 'include', 'date', 'relational', 'spamtestplus', 'comparator-i;ascii-numeric',
];

function roundTrip(script: string): string | null {
  const parsed = parseScript(script);
  if (parsed.isOpaque) return null;
  return generateScript(parsed.rules, parsed.vacation, {
    externalRequires: parsed.externalRequires,
    includeVacation: parsed.includeVacation,
    vacationScriptName: parsed.vacationScriptName,
    vacationForward: parsed.vacationForward,
    vacationAudience: parsed.vacationAudience,
    vacationAudienceIdle: parsed.vacationAudienceIdle,
    serverRules: parsed.serverRules,
    extensions: EXTENSIONS,
  });
}

describe('Sieve script corpus', () => {
  it('has scripts to read', () => {
    expect(scripts.length).toBeGreaterThan(100);
  });

  it.each(scripts.map((script, i) => [i, script] as const))('script %i parses and writes back as before', (_i, script) => {
    const written = roundTrip(script);
    expect({ parsed: parseScript(script), written, reparsed: written === null ? null : parseScript(written) }).toMatchSnapshot();
  });
});

const CONDITIONS: FilterCondition[] = [];
for (const field of ['from', 'to', 'cc', 'subject', 'header', 'body'] as const) {
  for (const comparator of ['contains', 'not_contains', 'is', 'not_is', 'starts_with', 'ends_with', 'matches', 'regex', 'address_is', 'domain_is'] as const) {
    CONDITIONS.push({ field, comparator, value: 'a "quoted" \\ value', ...(field === 'header' ? { headerName: 'X-Custom' } : {}) });
    CONDITIONS.push({ field, comparator, value: ['one', 'two*'], ...(field === 'header' ? { headerName: 'X-Custom' } : {}) });
  }
}
CONDITIONS.push(
  { field: 'size', comparator: 'greater_than', value: '10M' },
  { field: 'size', comparator: 'less_than', value: 'not a size' },
  { field: 'attachment', comparator: 'has_any', value: '' },
  { field: 'attachment', comparator: 'has_type', value: ['.pdf', '*.xml'] },
  { field: 'delivered_to', comparator: 'address_is', value: 'me@example.com' },
  { field: 'delivered_to', comparator: 'domain_is', value: 'example.com' },
  { field: 'delivered_to', comparator: 'contains', value: 'me' },
  { field: 'all', comparator: 'any', value: '' },
  { field: 'header', comparator: 'contains', value: 'x' },
);
for (const field of ['from', 'to', 'cc', 'subject'] as const) {
  CONDITIONS.push({ field, comparator: 'address_contains', value: ['one', 'two*'] });
}

const ACTIONS: FilterAction[] = [
  { type: 'move', value: 'Inbox/News "x"', mailboxId: 'm1' },
  { type: 'copy', value: 'Archive' },
  { type: 'forward', value: 'a@example.com', keepCopy: true },
  { type: 'forward', value: 'b@example.com' },
  { type: 'mark_read' },
  { type: 'star' },
  { type: 'add_label', value: 'red' },
  { type: 'discard' },
  { type: 'reject', value: 'No "thanks"' },
  { type: 'keep' },
  { type: 'stop' },
];

function rule(id: string, conditions: FilterCondition[], actions: FilterAction[], extra: Partial<FilterRule> = {}): FilterRule {
  return { id, name: `Rule ${id}`, enabled: true, matchType: 'all', conditions, actions, stopProcessing: false, ...extra };
}

describe('Sieve generator output', () => {
  it('writes every condition', () => {
    const rules = CONDITIONS.map((c, i) => rule(`c${i}`, [c], [{ type: 'mark_read' }]));
    const script = generateScript(rules, undefined, { extensions: EXTENSIONS });
    expect(script).toMatchSnapshot();
    expect(parseScript(script)).toMatchSnapshot();
  });

  it('writes every action, with and without mailbox ids and the spam guard', () => {
    const rules = ACTIONS.map((a, i) => rule(`a${i}`, [{ field: 'from', comparator: 'contains', value: 'x' }], [a], { stopProcessing: i % 2 === 0 }));
    rules.push(rule('multi', CONDITIONS.slice(0, 3), ACTIONS, { matchType: 'any', name: 'Multi\nline  name */' }));
    rules.push(rule('spam', [{ field: 'from', comparator: 'is', value: 'y' }], [{ type: 'move', value: 'X' }], { includeSpam: true }));
    rules.push(rule('period', [{ field: 'subject', comparator: 'contains', value: 'z' }], [{ type: 'forward', value: 'c@example.com' }], { activeFrom: '2026-01-01T00:00:00Z', activeUntil: '2026-02-01T00:00:00Z' }));
    rules.push(rule('off', [{ field: 'subject', comparator: 'contains', value: 'z' }], [{ type: 'discard' }], { enabled: false }));
    for (const extensions of [EXTENSIONS, ['fileinto'], undefined]) {
      expect(generateScript(rules, undefined, { extensions })).toMatchSnapshot();
    }
  });

  it('writes the vacation parts', () => {
    const rules = [rule('r', [{ field: 'from', comparator: 'contains', value: 'x' }], [{ type: 'move', value: 'X' }])];
    const vacation = { isEnabled: true, subject: 'Away "now"', textBody: 'Back \\ soon' };
    expect(generateScript(rules, vacation as never, { extensions: EXTENSIONS })).toMatchSnapshot();
    expect(generateScript(rules, undefined, {
      extensions: EXTENSIONS,
      includeVacation: true,
      vacationScriptName: 'managed',
      vacationForward: { enabled: true, to: 'fwd@example.com', keepCopy: false },
      vacationAudience: { only: 'external', domains: ['example.com', 'example.org'] },
      serverRules: '',
      externalRequires: ['variables'],
    } as never)).toMatchSnapshot();
  });
});
