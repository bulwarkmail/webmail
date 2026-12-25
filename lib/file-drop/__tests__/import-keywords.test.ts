import { describe, expect, it } from 'vitest';
import { isImportedMessage } from '@/lib/email-headers';
import type { Email } from '@/lib/jmap/types';
import { getStructuredMailTrust } from '@/lib/structured-mail/trust';
import { importKeywords } from '../import-keywords';

// #1535: an .eml imported into Drafts had no $draft keyword, so it showed
// as a received message that could be neither edited nor sent.
describe('importKeywords', () => {
  it('marks every message as one from a file, so its own headers vouch for nobody', () => {
    const vouched = { authenticationResults: { dmarc: { result: 'pass', domain: 'shop.example' } }, authenticationResultsOnReceipt: true };
    for (const role of ['inbox', 'drafts', null]) {
      expect(isImportedMessage({ keywords: importKeywords(role) })).toBe(true);
      const email = { from: [{ email: 'orders@shop.example' }], subject: 'x', ...vouched, keywords: importKeywords(role) } as unknown as Email;
      expect(getStructuredMailTrust(email)).toEqual({ trusted: false, reason: 'imported' });
    }
  });

  it('marks a message imported into Drafts as a draft', () => {
    expect(importKeywords('drafts')).toEqual({ $seen: true, $draft: true, $imported: true });
  });

  it('imports into any other folder as a read message', () => {
    for (const role of ['inbox', 'archive', 'sent', null, undefined]) {
      expect(importKeywords(role)).toEqual({ $seen: true, $imported: true });
    }
  });
});
