/**
 * Creating calendar collections over CalDAV (through the /api/webdav proxy).
 *
 * Stalwart's JMAP Calendar/set has no way to express the CalDAV
 * supported-calendar-component-set, and the server only accepts that property
 * while a collection is being created - a later PROPPATCH is rejected with
 * "Property cannot be modified". A calendar without it advertises every
 * component type, so sync clients such as DAVx5 offer it to todo apps as well
 * as calendar apps (#760). Creating the collection with MKCALENDAR pins the
 * set; the calendar's other properties are then applied over JMAP as usual.
 */

import { apiFetch } from '@/lib/browser-navigation';
import { getActiveAccountSlotHeaders } from '@/lib/auth/active-account-slot';
import { escapeHtml } from '@/lib/html-escape';
import { generateUUID } from '@/lib/uuid';
import { IS_LITE } from '@/lib/lite';
import { parseXmlData } from '@/lib/xml-scan';
import type { CalendarComponentType } from '@/lib/jmap/types';

/** What a plain "calendar" holds unless the user asks for tasks. */
export const DEFAULT_CALENDAR_COMPONENTS: readonly CalendarComponentType[] = ['VEVENT'];

/**
 * Random path segment for a new collection. Stalwart's own JMAP create uses a
 * random alphanumeric name too; the display name lives in a separate property,
 * so the segment never needs to be human readable.
 */
export function newCalendarCollectionName(): string {
  return generateUUID().replace(/-/g, '').slice(0, 16);
}

export function buildMkCalendarBody(displayName: string, components: readonly CalendarComponentType[]): string {
  const comps = components.map((c) => '<C:comp name="' + c + '"/>').join('');
  return '<?xml version="1.0" encoding="utf-8"?>' +
    '<C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">' +
    '<D:set><D:prop>' +
    '<D:displayname>' + escapeHtml(displayName) + '</D:displayname>' +
    '<C:supported-calendar-component-set>' + comps + '</C:supported-calendar-component-set>' +
    '</D:prop></D:set>' +
    '</C:mkcalendar>';
}

/**
 * MKCALENDAR a collection in the signed-in user's own account. Resolves true
 * when Stalwart reports 201 Created and false for any other status (older
 * server, proxy unavailable, name clash...). Rejects on network failure.
 */
export async function mkCalendarCollection(opts: {
  collectionName: string;
  displayName: string;
  components: readonly CalendarComponentType[];
}): Promise<boolean> {
  const response = await apiFetch('/api/webdav', {
    method: 'POST',
    headers: {
      'X-WebDAV-Method': 'MKCALENDAR',
      'X-WebDAV-Collection': 'cal',
      'X-WebDAV-Path': opts.collectionName,
      'Content-Type': 'application/xml; charset=utf-8',
      ...getActiveAccountSlotHeaders(),
    },
    body: buildMkCalendarBody(opts.displayName, opts.components),
  });
  return response.status === 201;
}

/** Key prefix of the entries parseCalendarCollectionComponents adds by display name. */
const NAME_KEY = '\u0000name:';
/** Disjoint key builders for shared-owner entries so collection ids can never collide with display names. */
const ownerIdKey = (owner: string, id: string) => `\u0000owner-id:${owner.toLowerCase()}\u0000${id}`;
const ownerNameKey = (owner: string, name: string) => `\u0000owner-name:${owner.toLowerCase()}\u0000${name}`;

/** Whether `path` matches `expected` in full, or as a suffix left after a reverse proxy strips its mount prefix. */
function matchesFromRoot(path: string[], expected: string[], minLength: number): boolean {
  if (path.length < minLength || path.length > expected.length) return false;
  const offset = expected.length - path.length;
  return path.every((segment, i) => segment === expected[offset + i]);
}

/** The PROPFIND waits in front of the calendar list, so it gets a short leash. */
const COMPONENTS_TIMEOUT_MS = 10_000;

/** Decoded path segments of an href or URL, or null when it can't be read. */
function davPathSegments(hrefOrUrl: string): string[] | null {
  try {
    return new URL(hrefOrUrl.trim(), 'http://dav.invalid/').pathname
      .split('/')
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment));
  } catch {
    return null;
  }
}

/**
 * Parses CalDAV multistatus PROPFIND XML response and extracts the
 * supported-calendar-component-set for each collection.
 *
 * Collections in `homePath` (or all collections when `homePath` is omitted)
 * are keyed by their path segment and unique display name. Collections under
 * any account owner segment (`/dav/cal/<owner>/<collection>/`) are also keyed
 * under that owner so shared calendars can be matched without clashing with
 * the login's own collections.
 */
export function parseCalendarCollectionComponents(xml: string, homePath?: string): Record<string, CalendarComponentType[]> {
  const result: Record<string, CalendarComponentType[]> = {};
  if (!xml || typeof xml !== 'string') return result;
  const byName = new Map<string, CalendarComponentType[] | null>();
  const byOwnerName = new Map<string, Map<string, CalendarComponentType[] | null>>();
  const homeSegments = homePath === undefined ? null : davPathSegments(homePath);
  const homeLower = homeSegments && homeSegments.length >= 2
    ? homeSegments.map((segment) => segment.toLowerCase())
    : null;
  const homeRoot = homeLower ? homeLower.slice(0, -1) : null;

  try {
    const doc = parseXmlData(xml);
    if (!doc) return result;
    const responses = doc.getElementsByTagNameNS('DAV:', 'response');

    for (let i = 0; i < responses.length; i++) {
      const resp = responses[i];
      const hrefEl = resp.getElementsByTagNameNS('DAV:', 'href')[0];
      if (!hrefEl?.textContent) continue;

      const compNodes = resp.getElementsByTagNameNS('urn:ietf:params:xml:ns:caldav', 'comp');
      if (!compNodes || compNodes.length === 0) continue;

      const segments = davPathSegments(hrefEl.textContent);
      if (!segments || segments.length === 0) continue;

      const resTypeNode = resp.getElementsByTagNameNS('DAV:', 'resourcetype')[0];
      const hasCalendarType = Boolean(resTypeNode?.getElementsByTagNameNS('urn:ietf:params:xml:ns:caldav', 'calendar').length);

      // Skip root directories if they have fewer than 3 segments and lack calendar resourcetype
      if (segments.length < 3 && !hasCalendarType) continue;

      const collectionId = segments[segments.length - 1];
      if (!collectionId) continue;

      const comps: CalendarComponentType[] = [];
      for (let j = 0; j < compNodes.length; j++) {
        const name = compNodes[j].getAttribute('name')?.toUpperCase();
        if (name === 'VEVENT' || name === 'VTODO' || name === 'VJOURNAL') {
          comps.push(name as CalendarComponentType);
        }
      }
      if (comps.length === 0) continue;

      const displayName = resp.getElementsByTagNameNS('DAV:', 'displayname')[0]?.textContent?.trim();
      const parentLower = segments.slice(0, -1).map((segment) => segment.toLowerCase());
      const inHome = !homeLower || matchesFromRoot(parentLower, homeLower, 2);

      if (inHome) {
        result[collectionId] = comps;
        // A name two collections share identifies neither.
        if (displayName) byName.set(displayName, byName.has(displayName) ? null : comps);
      }

      if (segments.length >= 3) {
        const parentRoot = parentLower.slice(0, -1);
        const inCalendarRoot = homeRoot
          ? matchesFromRoot(parentRoot, homeRoot, 1)
          : (parentRoot[parentRoot.length - 1] === 'cal' && (parentRoot.length === 1 || (parentRoot.length === 2 && parentRoot[0] === 'dav')));
        if (inCalendarRoot) {
          const owner = segments[segments.length - 2].toLowerCase();
          result[ownerIdKey(owner, collectionId)] = comps;
          if (displayName) {
            let ownerNames = byOwnerName.get(owner);
            if (!ownerNames) {
              ownerNames = new Map();
              byOwnerName.set(owner, ownerNames);
            }
            ownerNames.set(displayName, ownerNames.has(displayName) ? null : comps);
          }
        }
      }
    }
    for (const [displayName, comps] of byName) {
      if (comps) result[NAME_KEY + displayName] = comps;
    }
    for (const [owner, ownerNames] of byOwnerName) {
      for (const [displayName, comps] of ownerNames) {
        if (comps) result[ownerNameKey(owner, displayName)] = comps;
      }
    }
  } catch (error) {
    console.error('Failed to parse CalDAV calendar components XML:', error);
  }

  return result;
}

/**
 * Fetches the supported-calendar-component-set for all calendar collections
 * from Stalwart's CalDAV endpoint via the /api/webdav proxy.
 *
 * `accountHeaders` pins the request to a specific account's cookie slot
 * (via {@link getAccountSlotHeadersFor}) - required when scanning an account
 * other than the currently active one, since the proxy otherwise resolves
 * credentials from whichever account is focused in the UI in multi-account setups.
 * Defaults to the active account for single-account callers.
 */
export async function fetchCalendarCollectionComponents(
  accountHeaders: Record<string, string> = getActiveAccountSlotHeaders(),
): Promise<Record<string, CalendarComponentType[]>> {
  // Lite has no /api/webdav proxy.
  if (IS_LITE) return {};
  try {
    const response = await apiFetch('/api/webdav', {
      method: 'POST',
      signal: AbortSignal.timeout(COMPONENTS_TIMEOUT_MS),
      headers: {
        'X-WebDAV-Method': 'PROPFIND',
        'X-WebDAV-Collection': 'cal',
        'X-WebDAV-Path': '/',
        'Depth': '1',
        'Content-Type': 'application/xml; charset=utf-8',
        ...accountHeaders,
      },
      body: `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop>
    <D:displayname/>
    <D:resourcetype/>
    <C:supported-calendar-component-set/>
  </D:prop>
</D:propfind>`,
    });

    if (response.status !== 207) {
      return {};
    }

    const text = await response.text();
    return parseCalendarCollectionComponents(text, response.headers.get('X-WebDAV-Request-URI') ?? undefined);
  } catch {
    return {};
  }
}


/**
 * The supported components of a calendar's CalDAV collection. Stalwart names a
 * collection by its path (a client's UUID, or the random name
 * mkCalendarCollection picks), not by the JMAP calendar id, and gives no
 * property linking the two; the display name is the link where it names one
 * collection and one calendar.
 *
 * When `ownerName` is given (for a shared account), only entries recorded
 * under that owner's path segment are checked so a shared calendar can never
 * match a collection in the login's own home.
 */
export function davComponentsFor(
  calendar: { id: string; name?: string },
  davComponents: Record<string, CalendarComponentType[]>,
  calendars: Array<{ name?: string }>,
  ownerName?: string,
): CalendarComponentType[] | undefined {
  if (ownerName) {
    const byId = davComponents[ownerIdKey(ownerName, calendar.id)];
    if (byId) return byId;
    if (!calendar.name || calendars.filter((c) => c.name === calendar.name).length !== 1) return undefined;
    return davComponents[ownerNameKey(ownerName, calendar.name)];
  }
  const byId = davComponents[calendar.id];
  if (byId) return byId;
  if (!calendar.name || calendars.filter((c) => c.name === calendar.name).length !== 1) return undefined;
  return davComponents[NAME_KEY + calendar.name];
}
