import { describe, it, expect } from 'vitest';
import {
  findMeetingLink,
  isMapsProvider,
  isMeetingLabel,
  locationAction,
  MAPS_PROVIDERS,
  mapsUrl,
  meetingLinkText,
  meetingProviderOf,
  primaryLocationName,
  unwrapSafeLink,
  type MapsProvider,
} from '../event-links';

/**
 * A Teams invitation fills LOCATION with "Microsoft Teams Meeting" and leaves
 * the join URL in the description, next to help and dial-in links. The popover
 * must still offer the join link, and a real address must open the maps.
 */

const TEAMS_JOIN = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_NjQ5%40thread.v2/0?context=%7b%22Tid%22%3a%22abc%22%7d';

const TEAMS_DESCRIPTION = [
  '________________________________________________________________________________',
  'Réunion Microsoft Teams',
  'Rejoindre sur votre ordinateur, application mobile ou appareil de salle',
  `Cliquez ici pour participer à la réunion<${TEAMS_JOIN}>`,
  'ID de la réunion : 319 560 123 45',
  'Code secret : CTYa9',
  'Télécharger Teams<https://www.microsoft.com/fr-fr/microsoft-teams/download-app> | Rejoindre sur le web<https://www.microsoft.com/microsoft-teams/join-a-meeting>',
  'En savoir plus<https://aka.ms/JoinTeamsMeeting> | Options de réunion<https://teams.microsoft.com/meetingOptions/?organizerId=1>',
].join('\n');

describe('findMeetingLink', () => {
  it('prefers the structured virtual location', () => {
    expect(findMeetingLink({
      virtualLocations: { v: { uri: 'https://zoom.us/j/123' } },
      description: TEAMS_DESCRIPTION,
    })).toEqual({ uri: 'https://zoom.us/j/123', provider: 'Zoom', derived: false });
  });

  it('digs the Teams join URL out of the description, skipping help links', () => {
    expect(findMeetingLink({
      locations: { l: { name: 'Réunion Microsoft Teams' } },
      description: TEAMS_DESCRIPTION,
    })).toEqual({ uri: TEAMS_JOIN, provider: 'Teams', derived: true });
  });

  it('recognises the short Teams, Meet and Zoom forms', () => {
    expect(findMeetingLink({ description: 'Join: https://teams.microsoft.com/meet/31956012345?p=CTYa9' })?.provider).toBe('Teams');
    expect(findMeetingLink({ description: 'Meet: https://meet.google.com/abc-defg-hij.' })?.uri).toBe('https://meet.google.com/abc-defg-hij');
    expect(findMeetingLink({ description: 'https://us02web.zoom.us/j/8812345?pwd=xyz' })?.provider).toBe('Zoom');
  });

  it('takes a meeting URL used as the location', () => {
    expect(findMeetingLink({ locations: { l: { name: 'https://meet.jit.si/standup' } } })?.uri).toBe('https://meet.jit.si/standup');
  });

  it('unwraps Outlook Safe Links', () => {
    const wrapped = `https://eur01.safelinks.protection.outlook.com/?url=${encodeURIComponent(TEAMS_JOIN)}&data=05`;
    expect(findMeetingLink({ description: `Join<${wrapped}>` })?.uri).toBe(TEAMS_JOIN);
  });

  it('ignores ordinary links', () => {
    expect(findMeetingLink({ description: 'Agenda: https://docs.example.com/agenda https://aka.ms/JoinTeamsMeeting' })).toBeNull();
    expect(findMeetingLink({})).toBeNull();
  });

  it('falls back to an app-scheme virtual location, never a script one', () => {
    expect(findMeetingLink({ virtualLocations: { v: { uri: 'msteams:/l/meetup-join/19%3a1' } } }))
      .toEqual({ uri: 'msteams:/l/meetup-join/19%3a1', derived: false });
    for (const uri of ['zoommtg://zoom.us/join?confno=1', 'sip:room@meet.example', 'SIPS:room@meet.example', 'tel:+4930123456', 'xmpp:room@muc.example?join']) {
      expect(findMeetingLink({ virtualLocations: { v: { uri } } }), uri).toEqual({ uri, derived: false });
    }
    expect(findMeetingLink({ virtualLocations: { v: { uri: 'javascript:alert(1)' } } })).toBeNull();
    expect(findMeetingLink({ virtualLocations: { v: { uri: 'data:text/html,x' } } })).toBeNull();
  });

  it('opens no other app, also when the place names a meeting service', () => {
    for (const uri of ['search-ms:query=x', 'ms-msdt:/id x', 'smb://files.example/share', 'file:///c:/x', 'ms-word:ofe|u|https://x.example/a.docx', 'vscode://x', 'mailto:a@b.example']) {
      const meeting = findMeetingLink({ virtualLocations: { v: { uri } }, locations: { l: { name: 'Teams' } } });
      expect(meeting, uri).toBeNull();
      expect(locationAction('Teams', meeting), uri).toEqual({ kind: 'maps', query: 'Teams' });
    }
  });

  it('says where a link goes, also without a host', () => {
    expect(meetingLinkText('https://meet.example/room')).toBe('meet.example');
    expect(meetingLinkText('sip:room@meet.example')).toBe('sip:room@meet.example');
  });

  it('recognises the Zoom web-client join path', () => {
    expect(findMeetingLink({ description: 'https://acme.zoom.us/wc/join/8812345?pwd=x' })?.provider).toBe('Zoom');
  });

  it('skips a virtual location that is not a web URL', () => {
    expect(findMeetingLink({
      virtualLocations: { v: { uri: 'tel:+33123456789' } },
      description: 'https://meet.google.com/abc-defg-hij',
    })?.provider).toBe('Google Meet');
  });
});

describe('meetingProviderOf / unwrapSafeLink', () => {
  it('rejects look-alike hosts', () => {
    expect(meetingProviderOf('https://teams.microsoft.com.evil.example/l/meetup-join/x')).toBeNull();
    expect(meetingProviderOf('https://notzoom.us/j/1')).toBeNull();
  });

  it('leaves non-wrapped URLs alone', () => {
    expect(unwrapSafeLink('https://example.com/?url=https://x.y')).toBe('https://example.com/?url=https://x.y');
  });
});

describe('locationAction', () => {
  const meeting = { uri: TEAMS_JOIN, provider: 'Teams', derived: true };

  it('searches the maps for a postal address', () => {
    expect(locationAction('12 rue de la Paix, 75002 Paris', meeting)).toEqual({ kind: 'maps', query: '12 rue de la Paix, 75002 Paris' });
  });

  it('joins the meeting when the location only names the service', () => {
    expect(locationAction('Réunion Microsoft Teams', meeting)).toEqual({ kind: 'url', uri: TEAMS_JOIN });
    expect(locationAction('Microsoft Teams Meeting', null)).toEqual({ kind: 'maps', query: 'Microsoft Teams Meeting' });
  });

  it('opens a URL location', () => {
    expect(locationAction(' https://example.com/room ', null)).toEqual({ kind: 'url', uri: 'https://example.com/room' });
  });

  it('only treats a bare service name as a meeting', () => {
    for (const label of ['Zoom', 'Réunion Microsoft Teams', 'Microsoft Teams Meeting', 'Google Meet', 'En ligne', 'Visioconférence']) {
      expect(isMeetingLabel(label)).toBe(true);
    }
    for (const label of ['Salle Teams 3', 'Salle Teams', 'Studio Zoom', 'Salle Visio', 'Café en ligne droite, Paris']) {
      expect(isMeetingLabel(label)).toBe(false);
    }
  });
});

describe('mapsUrl', () => {
  const address = '12 rue de la Paix,\n75002 Paris';
  const query = '12%20rue%20de%20la%20Paix%2C%2075002%20Paris';

  it('builds a Google Maps search, collapsing line breaks', () => {
    expect(mapsUrl(address, 'google')).toBe(`https://www.google.com/maps/search/?api=1&query=${query}`);
  });

  it('keeps characters that would end the query inside it', () => {
    expect(mapsUrl('Café & Co #2?', 'cartes')).toBe('https://cartes.app/?q=Caf%C3%A9%20%26%20Co%20%232%3F');
  });

  it('falls back to Google Maps for a provider it does not know', () => {
    expect(mapsUrl(address, 'bing' as MapsProvider)).toBe(`https://www.google.com/maps/search/?api=1&query=${query}`);
  });
});

describe('isMapsProvider', () => {
  it('accepts the listed services only', () => {
    for (const provider of MAPS_PROVIDERS) expect(isMapsProvider(provider)).toBe(true);
    for (const value of ['bing', '', null, undefined, 1]) expect(isMapsProvider(value)).toBe(false);
  });
});

describe('primaryLocationName', () => {
  it('trims and drops blank names', () => {
    expect(primaryLocationName({ locations: { a: { name: '  ' } } })).toBeUndefined();
    expect(primaryLocationName({ locations: { a: { name: ' Lyon ' } } })).toBe('Lyon');
  });
});
