import { describe, it, expect } from 'vitest';
import en from '@/locales/en/common.json';
import de from '@/locales/de/common.json';
import {
  type SettingsSearchTab,
  matchesAllWords,
  settingsSubResults,
  subResultText,
  tabSearchEntries,
} from '../settings-search';

// settings-p2-3: "identity", "alias", "sender" and "from address" found
// nothing. ui-pass settings-02: each address has its signature with it on
// Account > Addresses and signatures, and these words find both there.
// Composing keeps a row that points there.
const everywhere = (messages: unknown, query: string) => (Object.keys(tabSearchEntries) as SettingsSearchTab[]).flatMap((tab) =>
  settingsSubResults(messages, tab, 'Bulwark')
    .filter((r) => matchesAllWords(subResultText(r), query))
    .map((r) => `${tab}: ${r.label}`));

describe('settings search: addresses, signatures and your name', () => {
  it('finds the signatures on Account, with their addresses', () => {
    for (const query of ['signature', 'identity', 'sender', 'from address']) {
      expect(everywhere(en, query), query).toContain('account: Signature');
    }
    expect(everywhere(en, 'signatures')).toContain('composing: Signatures');
  });

  it('finds the sending addresses on Account for identity and alias', () => {
    for (const query of ['identity', 'alias', 'sender address']) {
      expect(everywhere(en, query), query).toContain('account: Addresses and signatures');
    }
  });

  it('finds "Your name" for display name', () => {
    expect(everywhere(en, 'display name')).toContain('account: Your name');
  });

  it('finds them in German too', () => {
    expect(everywhere(de, 'Absender')).toContain('account: Signatur');
    expect(everywhere(de, 'Identität')).toContain('account: Adressen und Signaturen');
  });
});
