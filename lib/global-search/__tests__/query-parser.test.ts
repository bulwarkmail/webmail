import { describe, expect, it } from 'vitest';
import { splitSearchText } from '@/lib/jmap/search-utils';
import { accountMatches, matchesTerms, parseSearchQuery, tokenizeQuery } from '../query-parser';

describe('parseSearchQuery', () => {
  it('treats plain words as free text terms', () => {
    const parsed = parseSearchQuery('  quarterly Report ');
    expect(parsed.text).toBe('quarterly Report');
    expect(parsed.terms).toEqual(['quarterly', 'report']);
    expect(parsed.scope).toBe('all');
    expect(parsed.hasOperators).toBe(false);
  });

  it('keeps quoted phrases intact for the server and lower-cases them for local matching', () => {
    const parsed = parseSearchQuery('"Q3 planning" budget');
    expect(parsed.text).toBe('"Q3 planning" budget');
    expect(parsed.terms).toEqual(['q3 planning', 'budget']);
    // The search paths split the text again, one condition per phrase.
    expect(splitSearchText(parsed.text)).toEqual(['"Q3 planning"', 'budget']);
  });

  it('produces text that splits into the same parts as the typed query', () => {
    const typed = [
      '"annual report" 2024 "draft"',
      'project budg*',
      '"half typed',
      '"a b" c d*',
      "'annual' 2024 'draft'",
      '"" * budget',
      're: meeting 10:30',
    ];
    for (const raw of typed) {
      expect(splitSearchText(parseSearchQuery(raw).text)).toEqual(splitSearchText(raw));
    }
    const withOperators = parseSearchQuery('from:anna "annual report" in:mail 2024 after:2026-01-01 "draft"');
    expect(splitSearchText(withOperators.text)).toEqual(['"annual report"', '2024', '"draft"']);
  });

  it('tolerates an unterminated quote while the user is still typing', () => {
    expect(parseSearchQuery('"half typed').terms).toEqual(['half typed']);
  });

  it('parses in: with aliases, including trash/junk as mail-only roles', () => {
    expect(parseSearchQuery('in:contacts bob').scope).toBe('contacts');
    expect(parseSearchQuery('in:events bob').scope).toBe('calendar');
    expect(parseSearchQuery('in:drive bob').scope).toBe('files');
    const trash = parseSearchQuery('in:trash invoice');
    expect(trash.scope).toBe('mail');
    expect(trash.mailboxRole).toBe('trash');
    expect(parseSearchQuery('in:spam x').mailboxRole).toBe('junk');
  });

  it('maps mail operators onto SearchFilters', () => {
    const parsed = parseSearchQuery('from:alice to:bob subject:"Q3 report" has:attachment is:unread is:starred invoice');
    expect(parsed.mail.from).toBe('alice');
    expect(parsed.mail.to).toBe('bob');
    expect(parsed.mail.subject).toBe('Q3 report');
    expect(parsed.mail.hasAttachment).toBe(true);
    expect(parsed.mail.isUnread).toBe(true);
    expect(parsed.mail.isStarred).toBe(true);
    expect(parsed.text).toBe('invoice');
    expect(parsed.hasOperators).toBe(true);
  });

  it('accepts valid dates and feeds them to both mail and calendar', () => {
    const parsed = parseSearchQuery('after:2026-01-01 before:2026-02-28 sync');
    expect(parsed.after).toBe('2026-01-01');
    expect(parsed.before).toBe('2026-02-28');
    expect(parsed.mail.dateAfter).toBe('2026-01-01');
    expect(parsed.mail.dateBefore).toBe('2026-02-28');
  });

  it('keeps malformed dates and unknown operators as free text', () => {
    const parsed = parseSearchQuery('after:2026-02-31 size:>5MB before:yesterday tag:x hello');
    expect(parsed.after).toBeNull();
    expect(parsed.before).toBeNull();
    expect(parsed.terms).toEqual(['after:2026-02-31', 'size:>5mb', 'before:yesterday', 'tag:x', 'hello']);
    expect(parsed.hasOperators).toBe(false);
  });

  it('parses older_than: shorthand (d, w, m, y) and keeps it mutually exclusive with fixed dates', () => {
    expect(parseSearchQuery('older_than:3m invoice').mail.olderThan).toEqual({ value: 3, unit: 'months' });
    expect(parseSearchQuery('older_than:10d').mail.olderThan).toEqual({ value: 10, unit: 'days' });
    expect(parseSearchQuery('older_than:2w').mail.olderThan).toEqual({ value: 2, unit: 'weeks' });
    expect(parseSearchQuery('older_than:1y').mail.olderThan).toEqual({ value: 1, unit: 'years' });

    // older_than after fixed dates clears fixed dates.
    const olderWins = parseSearchQuery('after:2026-01-01 before:2026-06-01 older_than:3m');
    expect(olderWins.mail.olderThan).toEqual({ value: 3, unit: 'months' });
    expect(olderWins.mail.dateAfter).toBe('');
    expect(olderWins.mail.dateBefore).toBe('');
    expect(olderWins.after).toBeNull();
    expect(olderWins.before).toBeNull();

    // Fixed date after older_than clears older_than.
    const dateWins = parseSearchQuery('older_than:3m before:2026-06-01');
    expect(dateWins.mail.olderThan).toBeNull();
    expect(dateWins.mail.dateBefore).toBe('2026-06-01');

    // Invalid older_than stays free text.
    const bad = parseSearchQuery('older_than:0m older_than:foo hello');
    expect(bad.mail.olderThan).toBeNull();
    expect(bad.hasOperators).toBe(false);
    expect(bad.terms).toEqual(['older_than:0m', 'older_than:foo', 'hello']);
  });

  it('is:untagged and has:notag ask for mail without a tag', () => {
    for (const query of ['is:untagged x', 'has:notag x', 'has:notags x', 'IS:Untagged x']) {
      const parsed = parseSearchQuery(query);
      expect(parsed.mail.untagged).toBe(true);
      expect(parsed.text).toBe('x');
      expect(parsed.hasOperators).toBe(true);
    }
    expect(parseSearchQuery('x').mail.untagged).toBe(false);
  });

  it('is:anything lifts the trash/junk exclusion', () => {
    expect(parseSearchQuery('is:anything x').includeTrashAndJunk).toBe(true);
    expect(parseSearchQuery('x').includeTrashAndJunk).toBe(false);
  });

  it('lower-cases the account operator and supports quoted labels', () => {
    expect(parseSearchQuery('account:Work x').account).toBe('work');
    expect(parseSearchQuery('account:"Linus Rath" x').account).toBe('linus rath');
  });

  it('handles a colon inside an ordinary word', () => {
    const parsed = parseSearchQuery('re: meeting 10:30');
    expect(parsed.terms).toEqual(['re:', 'meeting', '10:30']);
  });
});

describe('tokenizeQuery', () => {
  it('splits operators, quoted values and words', () => {
    expect(tokenizeQuery('a from:"x y" "p q" k:v')).toEqual([
      { key: null, value: 'a', quoted: false, original: 'a' },
      { key: 'from', value: 'x y', quoted: true, original: 'from:"x y"' },
      { key: null, value: 'p q', quoted: true, original: '"p q"' },
      { key: 'k', value: 'v', quoted: false, original: 'k:v' },
    ]);
  });
});

describe('accountMatches', () => {
  const account = { label: 'Work mail', email: 'linus@example.org', localAccountId: 'linus@example.org@mail.example.org' };
  it('matches label substrings, email prefixes and the login id', () => {
    expect(accountMatches(null, account)).toBe(true);
    expect(accountMatches('work', account)).toBe(true);
    expect(accountMatches('linus@', account)).toBe(true);
    expect(accountMatches('linus@example.org', account)).toBe(true);
    expect(accountMatches('other', account)).toBe(false);
  });
});

describe('matchesTerms', () => {
  it('requires every term as a substring of some field', () => {
    expect(matchesTerms(['bob', 'partner'], ['Bob Miller', 'bob@partner.example'])).toBe(true);
    expect(matchesTerms(['bob', 'zzz'], ['Bob Miller'])).toBe(false);
    expect(matchesTerms([], ['x'])).toBe(false);
    expect(matchesTerms(['x'], [null, undefined, ''])).toBe(false);
  });
});
