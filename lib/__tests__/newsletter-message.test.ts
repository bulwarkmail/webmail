import { describe, expect, it } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { canReplyToEmail, isNewsletterEmail, EXCLUDE_NEWSLETTERS_FILTER } from '@/lib/newsletter-message';

const message = (fields: Partial<Email>) => fields as Email;

describe('newsletter reply controls', () => {
  it('does not invite replies to newsletters without Reply-To', () => {
    const newsletterHeaders: Array<Record<string, string>> = [{ 'List-Id': 'Weekly <weekly.example.com>' }, { 'list-unsubscribe': '<mailto:leave@example.com>' }];
    for (const headers of newsletterHeaders) {
      expect(canReplyToEmail(message({ headers }))).toBe(false);
      expect(canReplyToEmail(message({ headers, replyTo: [] }))).toBe(false);
      expect(canReplyToEmail(message({ headers, replyTo: [{ email: '' }] }))).toBe(false);
      expect(canReplyToEmail(message({ headers, replyTo: [{ email: 'editor@example.com' }] }))).toBe(true);
    }
  });

  it('preserves normal mail replies and ignores missing or empty newsletter headers', () => {
    expect(canReplyToEmail(message({ from: [{ email: 'friend@example.com' }] }))).toBe(true);
    expect(isNewsletterEmail(message({ headers: { 'List-Id': [] } }))).toBe(false);
    expect(isNewsletterEmail(message({ headers: { 'List-Id': '' } }))).toBe(false);
    expect(isNewsletterEmail(null)).toBe(false);
  });

  it('excludes either newsletter header from Inbox queries', () => {
    expect(EXCLUDE_NEWSLETTERS_FILTER).toEqual({ operator: 'NOT', conditions: [{ operator: 'OR', conditions: [
      { header: ['List-Id'] }, { header: ['List-Unsubscribe'] },
    ] }] });
  });
});
