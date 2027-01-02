/**
 * What an event's place fields should do when tapped.
 *
 * Meeting invitations rarely fill `virtualLocations`: a Teams invite arrives
 * with LOCATION set to "Microsoft Teams Meeting" and the join URL buried in
 * the description, among dial-in numbers and help links. `findMeetingLink`
 * digs it out so the popover can offer the meeting link without touching the
 * event on the server (it is someone else's invitation).
 *
 * A physical address opens in the maps instead.
 */

/** The place fields read here, loose enough for any event shape. */
export interface EventPlaces {
  locations?: Record<string, { name?: string | null; description?: string | null } | null> | null;
  virtualLocations?: Record<string, { uri?: string | null } | null> | null;
  description?: string | null;
}

export interface MeetingLink {
  uri: string;
  /** Display name of the conferencing service, when recognised. */
  provider?: string;
}

// Hosts whose URLs are joinable meetings. The path test keeps help pages,
// "learn more" and dial-in links on the same host out of the result.
const PROVIDERS: Array<{ name: string; host: RegExp; path?: RegExp }> = [
  { name: 'Teams', host: /^teams\.(microsoft|live)\.com$/, path: /^\/(l\/meetup-join|meet)\//i },
  { name: 'Zoom', host: /(^|\.)zoom\.us$/, path: /^\/(j|w|wc|my|s)\//i },
  { name: 'Google Meet', host: /^meet\.google\.com$/, path: /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}/i },
  { name: 'Webex', host: /(^|\.)webex\.com$/, path: /^\/(meet|join|[^/]+\/j\.php)/i },
  { name: 'Jitsi', host: /^meet\.jit\.si$/, path: /^\/./ },
  { name: 'Whereby', host: /^whereby\.com$/, path: /^\/./ },
  { name: 'GoTo', host: /^(meet\.goto\.com|global\.gotomeeting\.com|app\.gotomeeting\.com)$/, path: /^\/./ },
  { name: 'Visio', host: /^(visio|webconf)\.numerique\.gouv\.fr$/, path: /^\/./ },
];

// The app schemes a meeting is joined with. Any other scheme can start
// anything on the machine (ms-msdt:, search-ms:, smb:), and the event comes
// from whoever sent the invitation or shares the calendar.
const MEETING_APP_SCHEMES = new Set([
  'msteams', 'zoommtg', 'zoomus', 'webex', 'webexteams', 'wbx', 'gotomeeting', 'jitsi-meet', 'org.jitsi.meet',
  'bluejeans', 'skype', 'lync', 'facetime', 'facetime-audio', 'slack',
  // Dialling in: what a calendar names for a phone or room system (RFC 8984, 4.2.6).
  'sip', 'sips', 'h323', 'tel', 'xmpp',
]);

const URL_RE = /https?:\/\/[^\s<>"']+/g;

const isHttpUrl = (value: string | undefined | null): value is string =>
  !!value && /^https?:\/\/\S+$/i.test(value.trim());

/** The URI a video link holds: the value itself, else the first web link in pasted text. */
export function uriIn(value: string): string | null {
  const trimmed = value.trim();
  if (/^[a-z][a-z0-9+.-]*:[^\s]+$/i.test(trimmed)) return trimmed;
  const link = /https?:\/\/[^\s<>"']+/i.exec(trimmed)?.[0];
  // Trailing punctuation belongs to the sentence, not the link.
  return link ? link.replace(/[).,;:!?\]]+$/, '') : null;
}

/**
 * Outlook's Safe Links and similar gateways wrap the real URL in a query
 * parameter; unwrap one level so the provider can be recognised.
 */
export function unwrapSafeLink(uri: string): string {
  try {
    const u = new URL(uri);
    if (/(^|\.)safelinks\.protection\.outlook\.com$/i.test(u.hostname)) {
      const inner = u.searchParams.get('url');
      if (inner && isHttpUrl(inner)) return inner;
    }
  } catch {
    // not a parseable URL - keep as is
  }
  return uri;
}

/** The conferencing service a URL joins, or null for any other link. */
export function meetingProviderOf(uri: string): string | null {
  let u: URL;
  try {
    u = new URL(unwrapSafeLink(uri));
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const provider = PROVIDERS.find((p) => p.host.test(host) && (!p.path || p.path.test(u.pathname)));
  return provider ? provider.name : null;
}

function firstMeetingUrl(text: string | undefined | null): MeetingLink | null {
  if (!text) return null;
  for (const raw of text.match(URL_RE) ?? []) {
    // Trailing punctuation belongs to the sentence, not the URL.
    const candidate = unwrapSafeLink(raw.replace(/[).,;:!?\]]+$/, ''));
    const provider = meetingProviderOf(candidate);
    if (provider) return { uri: candidate, provider };
  }
  return null;
}

/**
 * The link that joins the meeting: the event's own virtual location first,
 * then a URL used as the location, then a known conferencing URL found in the
 * location or the description.
 */
export function findMeetingLink(event: EventPlaces): MeetingLink | null {
  for (const vl of Object.values(event.virtualLocations ?? {})) {
    const uri = vl?.uri;
    if (isHttpUrl(uri)) {
      return { uri: uri.trim(), provider: meetingProviderOf(uri) ?? undefined };
    }
  }
  const locations = Object.values(event.locations ?? {});
  for (const loc of locations) {
    const found = firstMeetingUrl(loc?.name) ?? firstMeetingUrl(loc?.description);
    if (found) return found;
  }
  const inDescription = firstMeetingUrl(event.description);
  if (inDescription) return inDescription;
  // Last resort: a virtual location in an app scheme (msteams:, zoommtg:,
  // sip:…) still beats no link at all. No other scheme (MEETING_APP_SCHEMES).
  for (const vl of Object.values(event.virtualLocations ?? {})) {
    const uri = vl?.uri?.trim();
    const scheme = uri ? /^([a-z][a-z0-9+.-]*):/i.exec(uri)?.[1].toLowerCase() : undefined;
    if (uri && scheme && MEETING_APP_SCHEMES.has(scheme)) return { uri };
  }
  return null;
}

export interface JoinLink {
  url: string;
  /** Set for a link to no service this app knows: say where it goes before anyone clicks. */
  host: string | null;
}

/**
 * The address to offer as Join: web links only, with no user name in them, since what
 * comes before an @ only looks like the host. An app scheme can start anything on the
 * machine (ms-msdt:, search-ms:, smb:), and this comes from whoever sent the invitation.
 */
export function joinLinkFrom(uri: string): JoinLink | null {
  let parsed: URL;
  try {
    parsed = new URL(uri.trim());
  } catch {
    return null;
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password || !parsed.hostname) return null;
  return { url: parsed.href, host: meetingProviderOf(parsed.href) ? null : parsed.hostname };
}

/** The event's Join, when it has one that's safe to offer. */
export function findJoinLink(event: EventPlaces): JoinLink | null {
  const link = findMeetingLink(event);
  return link ? joinLinkFrom(link.uri) : null;
}

/** The first location's display name, if any. */
export function primaryLocationName(event: Pick<EventPlaces, 'locations'>): string | undefined {
  const name = Object.values(event.locations ?? {})[0]?.name?.trim();
  return name || undefined;
}

// "Microsoft Teams Meeting", "Réunion Microsoft Teams", "Zoom", "Google Meet"…
// A location like this names the service, not a place: tapping it should join
// the meeting, never search the maps for it. The whole label must be a service
// name, so "Salle Teams" or "Studio Zoom" stay places.
const MEETING_LABELS = new Set([
  'microsoft teams', 'teams', 'zoom', 'google meet', 'meet', 'webex', 'jitsi', 'whereby',
  'gotomeeting', 'goto', 'visio', 'visioconference', 'online', 'en ligne',
]);

export function isMeetingLabel(location: string): boolean {
  const label = location
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(reunion|meeting|online meeting|appel|call) /, '')
    .replace(/ (meeting|reunion|call)$/, '');
  return MEETING_LABELS.has(label);
}

export type LocationAction =
  | { kind: 'url'; uri: string }
  | { kind: 'maps'; query: string };

/**
 * What tapping the location does: open it when it is a URL, join the meeting
 * when it only names the service, search the maps otherwise.
 */
export function locationAction(location: string, meeting: MeetingLink | null): LocationAction {
  const value = location.trim();
  if (isHttpUrl(value)) return { kind: 'url', uri: value };
  if (meeting && isMeetingLabel(value)) return { kind: 'url', uri: meeting.uri };
  return { kind: 'maps', query: value };
}

/** The map services an event's address can open in (#1972). */
export const MAPS_PROVIDERS = ['google', 'openstreetmap', 'cartes'] as const;
export type MapsProvider = (typeof MAPS_PROVIDERS)[number];

export const MAPS_PROVIDER_NAMES: Record<MapsProvider, string> = {
  google: 'Google Maps',
  openstreetmap: 'OpenStreetMap',
  cartes: 'cartes.app',
};

export function isMapsProvider(value: unknown): value is MapsProvider {
  return (MAPS_PROVIDERS as readonly unknown[]).includes(value);
}

/**
 * A maps URL for a free-text address. The Google Maps universal link opens
 * the Maps app on a phone when it is installed, the site otherwise; the
 * other services open in the browser. cartes.app runs the search from `q`.
 */
export function mapsUrl(query: string, provider: MapsProvider): string {
  const q = encodeURIComponent(query.replace(/\s+/g, ' ').trim());
  if (provider === 'openstreetmap') return `https://www.openstreetmap.org/search?query=${q}`;
  if (provider === 'cartes') return `https://cartes.app/?q=${q}`;
  return `https://www.google.com/maps/search/?api=1&query=${q}`;
}
