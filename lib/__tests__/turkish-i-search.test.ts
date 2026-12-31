import { afterEach, describe, expect, it } from 'vitest';
import type { ContactCard } from '@/lib/jmap/types';
import { EMPTY_FILTERS, filterContacts } from '../contacts/contact-list-order';
import { matchRank } from '../contacts/recipient-suggestions';
import { matchOrganizationNames } from '../contacts/organization-names';
import { findInMessage } from '../find-in-message';
import { buildSearchSuggestions, listSenderMatches, splitHighlight } from '../search-suggestions';
import { filterTemplates } from '../template-utils';
import type { EmailTemplate } from '../template-types';

const ipek = {
  name: { full: 'İpek Yılmaz' },
  emails: { e: { address: 'iy@example.com' } },
  organizations: { o: { name: 'IŞIL' } },
} as unknown as ContactCard;

afterEach(() => { document.body.innerHTML = ''; });

describe('search with Turkish dotted and dotless i', () => {
  it('finds contacts and applies their filters', () => {
    expect(filterContacts([ipek], 'ipek')).toEqual([ipek]);
    expect(filterContacts([ipek], 'YILMAZ')).toEqual([ipek]);
    expect(filterContacts([ipek], '', { ...EMPTY_FILTERS, organization: 'ışıl' })).toEqual([ipek]);
    expect(filterContacts([ipek], 'anna')).toEqual([]);
  });

  it('suggests recipients and organizations', () => {
    expect(matchRank('ipek', 'İpek Yılmaz')).toBe(0);
    expect(matchRank('ışıl', 'A IŞIL')).toBe(0);
    expect(matchRank('ipek', 'Anna')).toBe(-1);
    expect(matchOrganizationNames(['İpek Ltd', 'Other'], 'ipek')).toEqual(['İpek Ltd']);
  });

  it('finds senders and recent searches and highlights the original text', () => {
    expect(buildSearchSuggestions('ipek', ['İpek meeting'], [])).toEqual([
      { kind: 'recent', query: 'İpek meeting' },
    ]);
    expect(listSenderMatches([{ from: [{ name: 'İpek', email: 'iy@example.com' }] }], 'ipek'))
      .toEqual([{ name: 'İpek', email: 'iy@example.com' }]);
    expect(listSenderMatches([{ from: [{ name: '', email: 'İpek@example.com' }] }], 'ipek'))
      .toEqual([{ name: '', email: 'İpek@example.com' }]);
    expect(splitHighlight('Hello IŞIL and İpek', 'ipek')).toEqual([
      { text: 'Hello IŞIL and ', match: false },
      { text: 'İpek', match: true },
    ]);
    expect(splitHighlight('Hello IŞIL', 'ışıl')).toEqual([
      { text: 'Hello ', match: false },
      { text: 'IŞIL', match: true },
    ]);
  });

  it('finds templates', () => {
    const template = { id: '1', name: 'İpek', subject: 'IŞIL', category: 'work' } as EmailTemplate;
    expect(filterTemplates([template], 'ipek')).toEqual([template]);
    expect(filterTemplates([template], 'ışıl')).toEqual([template]);
  });

  it('keeps searching a paragraph that contains İ', () => {
    document.body.innerHTML = '<p>İpek sent the <b>Offer</b> to IŞIL</p>';
    expect(findInMessage(document.body, 'offer').map(String)).toEqual(['Offer']);
    expect(findInMessage(document.body, 'ipek').map(String)).toEqual(['İpek']);
    expect(findInMessage(document.body, 'ışıl').map(String)).toEqual(['IŞIL']);
  });
});
