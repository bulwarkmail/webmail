import { describe, expect, it } from 'vitest';
import { parseVCard } from '../vcard/parse';

function card(...lines: string[]) {
  const [parsed] = parseVCard(['BEGIN:VCARD', 'VERSION:3.0', 'FN:Anna Berg', ...lines, 'END:VCARD'].join('\r\n'));
  return parsed;
}

describe('vCard import of less common properties', () => {
  it('reads vendor IM properties as online services, a bare handle as the user', () => {
    expect(Object.values(card('X-SKYPE:anna.berg', 'X-MATRIX:matrix:u/anna:example.org').onlineServices ?? {})).toEqual([
      { uri: 'anna.berg', service: 'Skype', pref: undefined, contexts: undefined, user: 'anna.berg' },
      { uri: 'matrix:u/anna:example.org', service: 'Matrix', pref: undefined, contexts: undefined },
    ]);
  });

  it('reads a social profile, naming the service by its TYPE', () => {
    expect(Object.values(card('X-SOCIALPROFILE;TYPE=mastodon:https://social.example/@anna').onlineServices ?? {})).toEqual([
      { uri: 'https://social.example/@anna', contexts: undefined, pref: undefined, service: 'mastodon' },
    ]);
    expect(Object.values(card('SOCIALPROFILE;TYPE=work:https://example.org/anna').onlineServices ?? {})[0].service).toBeUndefined();
  });

  it('reads keys with their media type and categories as keywords', () => {
    const parsed = card('KEY;MEDIATYPE=application/pgp-keys:https://example.org/anna.asc', 'CATEGORIES:Friends, Climbing,,');
    expect(parsed.cryptoKeys).toEqual({ k0: { uri: 'https://example.org/anna.asc', mediaType: 'application/pgp-keys', contexts: undefined } });
    expect(parsed.keywords).toEqual({ Friends: true, Climbing: true });
  });

  it('ignores structural properties and unknown ones', () => {
    const parsed = card('CLIENTPIDMAP:1;urn:uuid:x', 'X-UNKNOWN:value');
    expect(Object.keys(parsed).sort()).toEqual(['addressBookIds', 'id', 'name']);
  });
});
