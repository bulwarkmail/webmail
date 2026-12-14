import { describe, expect, it } from 'vitest';
import {
  buildDepartmentTree,
  buildDirectoryProfiles,
  departmentKey,
  departmentPathOf,
  inDepartment,
  matchesDirectorySearch,
  profileKey,
} from '../employee-directory';
import type { ContactCard } from '@/lib/jmap/types';

function card(id: string, extra: Partial<ContactCard>): ContactCard {
  return { id, addressBookIds: { 'acc-org:book': true }, isShared: true, accountId: 'acc-org', kind: 'individual', ...extra };
}

const ana = card('c-ana', {
  emails: { e: { address: 'Ana@Example.org' } },
  titles: { t: { name: 'Platform engineer' }, r: { name: 'On-call lead', kind: 'role' } },
  organizations: { o: { name: 'Acme', units: [{ name: 'Engineering' }, { name: 'Platform' }] } },
  phones: {
    w: { number: '+49 30 1234', contexts: { work: true } },
    p: { number: '+49 170 9999', contexts: { private: true } },
  },
  addresses: {
    w: { locality: 'Berlin', timeZone: 'Europe/Berlin', contexts: { work: true } },
    h: { locality: 'Potsdam', contexts: { private: true } },
  },
  personalInfo: { s: { kind: 'expertise', value: 'Kubernetes' }, h: { kind: 'hobby', value: 'Chess' } },
  notes: { n: { note: 'Owes me lunch' } },
});

const entries = [
  { email: 'ana@example.org', type: 'individual' as const },
  { email: 'ben@example.org', type: 'individual' as const },
  { email: 'sales@example.org', type: 'group' as const },
];

describe('buildDirectoryProfiles', () => {
  it('does not associate a profile through a private email address', () => {
    const privateAddress = { ...ana, emails: { e: { address: 'ana@example.org', contexts: { private: true } } } };
    expect(buildDirectoryProfiles(entries, [privateAddress]).size).toBe(0);
  });

  it('indexes a large directory without creating entries outside the principal list', () => {
    const people = Array.from({ length: 5000 }, (_, i) => ({ email: `person${i}@example.org` }));
    const cards = people.map(({ email }, i) => card(String(i), { emails: { e: { address: email } } }));
    const profiles = buildDirectoryProfiles(people, [...cards, ana]);
    expect(profiles.size).toBe(5000);
    expect(profiles.get('person4999@example.org')?.card.id).toBe('4999');
    expect(profiles.has('ana@example.org')).toBe(false);
  });

  it('reads the work side of a shared card with the entry\'s address', () => {
    const profiles = buildDirectoryProfiles(entries, [ana]);
    const profile = profiles.get('ana@example.org')!;
    expect(profile.titles).toEqual(['Platform engineer']);
    expect(profile.roles).toEqual(['On-call lead']);
    expect(profile.organization).toBe('Acme');
    expect(profile.units).toEqual(['Engineering', 'Platform']);
    expect(profile.departmentPath).toEqual(['Engineering', 'Platform']);
    expect(profile.timeZone).toBe('Europe/Berlin');
    expect(profile.skills).toEqual(['Kubernetes']);
  });

  it('leaves out what the card marks private', () => {
    const profile = buildDirectoryProfiles(entries, [ana]).get('ana@example.org')!;
    expect(profile.phones.map((p) => p.number)).toEqual(['+49 30 1234']);
    expect(profile.offices.map((a) => a.locality)).toEqual(['Berlin']);
  });

  it('ignores the user\'s own cards: only shared address books describe the organization', () => {
    const own = { ...ana, id: 'own', isShared: false };
    expect(buildDirectoryProfiles(entries, [own]).size).toBe(0);
  });

  it('gives no profile to an address the directory doesn\'t list', () => {
    // A hidden or out-of-scope account isn't in the entries: its card stays out.
    const profiles = buildDirectoryProfiles([{ email: 'ben@example.org', type: 'individual' }], [ana]);
    expect(profiles.size).toBe(0);
  });

  it('keeps groups, rooms and resources to the principal\'s own details', () => {
    const salesCard = card('c-sales', { emails: { e: { address: 'sales@example.org' } }, titles: { t: { name: 'Team' } } });
    expect(buildDirectoryProfiles(entries, [salesCard]).has('sales@example.org')).toBe(false);
  });

  it('skips cards of groups and organizations with the address', () => {
    const orgCard = card('c-org', { kind: 'org', emails: { e: { address: 'ana@example.org' } }, titles: { t: { name: 'Wrong' } } });
    expect(buildDirectoryProfiles(entries, [orgCard]).size).toBe(0);
  });

  it('reads only the directory\'s login while several logins are listed', () => {
    const mine = { ...ana, id: 'a::c-ana', localAccountId: 'a' };
    const other = { ...ana, id: 'b::c-ana', localAccountId: 'b', titles: { t: { name: 'Other server' } } };
    expect(buildDirectoryProfiles(entries, [other], { localAccountId: 'a' }).size).toBe(0);
    expect(buildDirectoryProfiles(entries, [mine, other], { localAccountId: 'a' }).get('ana@example.org')!.card.id).toBe('a::c-ana');
    // Outside the Pro shell a card tagged with a login doesn't count either.
    expect(buildDirectoryProfiles(entries, [mine]).size).toBe(0);
  });

  it('takes the fuller card when two shared books list the address', () => {
    const thin = card('a-thin', { emails: { e: { address: 'ana@example.org' } }, titles: { t: { name: 'Engineer' } } });
    expect(buildDirectoryProfiles(entries, [thin, ana]).get('ana@example.org')!.card.id).toBe('c-ana');
    expect(buildDirectoryProfiles(entries, [ana, thin]).get('ana@example.org')!.card.id).toBe('c-ana');
  });

  it('puts the organization in front of the units when there are several', () => {
    const ben = card('c-ben', {
      emails: { e: { address: 'ben@example.org' } },
      organizations: { o: { name: 'Acme Labs', units: [{ name: 'Research' }] } },
    });
    const profiles = buildDirectoryProfiles(entries, [ana, ben]);
    expect(profiles.get('ana@example.org')!.departmentPath).toEqual(['Acme', 'Engineering', 'Platform']);
    expect(profiles.get('ben@example.org')!.departmentPath).toEqual(['Acme Labs', 'Research']);
  });
});

describe('departments', () => {
  const profiles = () => {
    const make = (id: string, email: string, units: string[]) => card(id, {
      emails: { e: { address: email } },
      organizations: { o: { name: 'Acme', units: units.map((name) => ({ name })) } },
    });
    return buildDirectoryProfiles(
      ['a', 'b', 'c', 'd'].map((n) => ({ email: `${n}@x.org`, type: 'individual' as const })),
      [
        make('1', 'a@x.org', ['Sales']),
        make('2', 'b@x.org', ['Engineering', 'Platform']),
        make('3', 'c@x.org', ['Engineering']),
        make('4', 'd@x.org', ['Engineering', 'Apps']),
      ],
    );
  };

  it('lists every unit with its people, parents before their units', () => {
    const tree = buildDepartmentTree(profiles().values(), 'en');
    expect(tree.map((n) => [n.path.join(' / '), n.count])).toEqual([
      ['Engineering', 3],
      ['Engineering / Apps', 1],
      ['Engineering / Platform', 1],
      ['Sales', 1],
    ]);
  });

  it('counts the units under a department as in it', () => {
    const all = profiles();
    const engineering = ['Engineering'];
    expect(['a', 'b', 'c', 'd'].filter((n) => inDepartment(all.get(`${n}@x.org`), engineering))).toEqual(['b', 'c', 'd']);
    expect(inDepartment(all.get('b@x.org'), ['Engineering', 'Apps'])).toBe(false);
    expect(inDepartment(undefined, engineering)).toBe(false);
    expect(inDepartment(undefined, [])).toBe(true);
  });

  it('round-trips a department through its key and rejects anything else', () => {
    expect(departmentPathOf(departmentKey(['A', 'B / C']))).toEqual(['A', 'B / C']);
    expect(departmentPathOf('')).toEqual([]);
    expect(departmentPathOf('not json')).toEqual([]);
    expect(departmentPathOf('{"a":1}')).toEqual([]);
  });
});

describe('matchesDirectorySearch', () => {
  const profile = buildDirectoryProfiles(entries, [ana]).get('ana@example.org');
  const entry = { name: 'Ana Silva', email: 'ana@example.org' };

  it('finds people by title, department and expertise, every word anywhere', () => {
    expect(matchesDirectorySearch(entry, profile, 'platform')).toBe(true);
    expect(matchesDirectorySearch(entry, profile, 'kubernetes')).toBe(true);
    expect(matchesDirectorySearch(entry, profile, 'silva engineering')).toBe(true);
    expect(matchesDirectorySearch(entry, profile, 'silva sales')).toBe(false);
  });

  it('doesn\'t search what stays off the profile', () => {
    expect(matchesDirectorySearch(entry, profile, 'chess')).toBe(false);
    expect(matchesDirectorySearch(entry, profile, 'lunch')).toBe(false);
    expect(matchesDirectorySearch(entry, profile, 'potsdam')).toBe(false);
  });

  it('ignores case and accents', () => {
    expect(matchesDirectorySearch({ name: 'José Núñez', email: 'jose@example.org' }, undefined, 'jose nunez')).toBe(true);
    expect(matchesDirectorySearch({ name: 'Ana', email: 'ANA@example.org' }, undefined, 'ana@EXAMPLE')).toBe(true);
  });

  it('keys entries by address, lowercase', () => {
    expect(profileKey(' Ana@Example.org ')).toBe('ana@example.org');
  });
});
