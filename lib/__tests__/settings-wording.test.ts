import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import en from '@/locales/en/common.json';
import { getByPath } from '../settings-search';

// SET-23 / R10: sentence case for labels in Settings.

const text = (key: string) => getByPath(en, key) as string;

// Words that keep their capital inside a sentence-case label.
const PROPER = /^(ASCII-armored|JMAP|Sieve|HTML|PGP|S\/MIME|TOTP|API|IPs|ASCII|BCC|Pro|Junk|Trash|Bulwark|Stalwart|Webmail|Siege|Spam|ID|URL|OAuth\/OIDC\)|\(OAuth\/OIDC\)|Mountain|View|Cc|To|ALL|ANY|Z|→|&)$/;

// Every word after the first, and each part of a hyphenated word after its
// first part: "Sub-Addressing" counts "Addressing".
function titleCaseWords(value: string): string[] {
  const words = value.split(/\s+/).flatMap((word, i) => {
    const parts = word.split('-');
    return i === 0 ? parts.slice(1) : parts;
  });
  return words.filter((w) => /^[A-Z]/.test(w) && !PROPER.test(w.replace(/[(),.?!]/g, '')));
}

describe('settings wording', () => {
  it('uses sentence case for labels and titles', () => {
    const offenders: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (typeof node === 'string') {
        const last = path.split('.').pop() ?? '';
        if (!/(^|_)(label|title)$/.test(last) || node.includes('{')) return;
        if (path.startsWith('settings.files.')) return; // moved by the Files work
        if (titleCaseWords(node).length > 0) offenders.push(`${path}: ${node}`);
        return;
      }
      if (node && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) walk(value, path ? `${path}.${key}` : key);
      }
    };
    walk((en as Record<string, unknown>).settings, 'settings');
    walk((en as Record<string, unknown>).identities, 'identities');
    expect(offenders).toEqual([]);
  });

  // R5: every editor asks the same question with the same buttons, in every
  // language: Settings and Contacts say what Calendar says.
  it('asks "Discard changes?" with Keep editing / Discard everywhere', () => {
    expect(text('calendar.discard.title')).toBe('Discard changes?');
    const mismatches: string[] = [];
    for (const locale of readdirSync(join(process.cwd(), 'locales'))) {
      const messages = JSON.parse(readFileSync(join(process.cwd(), 'locales', locale, 'common.json'), 'utf8'));
      const ref = getByPath(messages, 'calendar.discard') as Record<string, string>;
      const expected: Record<string, string> = {
        'settings.discard_changes': ref.title,
        'settings.unsaved_changes': ref.message,
        'settings.keep_editing': ref.keep,
        'settings.discard': ref.confirm,
        'contacts.form.discard_title': ref.title,
        'contacts.form.discard_message': ref.message,
        'contacts.form.keep_editing': ref.keep,
        'contacts.form.discard': ref.confirm,
      };
      for (const [key, value] of Object.entries(expected)) {
        if (getByPath(messages, key) !== value) mismatches.push(`${locale} ${key}`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('counts every word of a hyphenated label', () => {
    expect(titleCaseWords('Sub-Addressing')).toEqual(['Addressing']);
    expect(titleCaseWords('Sub-addressing')).toEqual([]);
  });

});
