/**
 * Profiles for the company directory. The directory itself is the server's
 * principal listing (RFC 9670), already narrowed by the admin policy's
 * directory rules (lib/directory-scope.ts). A principal carries a name, a
 * description and an address, nothing about jobs or departments; Stalwart
 * answers every other principal property with null. Organizations that want
 * those details publish them as cards in an address book shared with their
 * people. A profile is the matching card of such a shared book: matched by
 * address, only for principals already in the directory, so a hidden or
 * out-of-scope account never gains a profile, and a card without a principal
 * never becomes a directory entry. Nothing is stored or sent: profiles are
 * read from cards the user can already open.
 *
 * Only the work side of a card goes into a profile: titles, organization and
 * units, phones and addresses not marked private, expertise and the photo.
 * Notes, private numbers and personal dates stay with the card.
 */

import type { ContactAddress, ContactCard, ContactPhone, Principal } from '@/lib/jmap/types';

/** The directory entry a profile is built for (stores/contact-store DirectoryEntry). */
export interface ProfileTarget {
  email: string;
  type?: Principal['type'];
}

export interface DirectoryProfile {
  /** The shared card the details are read from. */
  card: ContactCard;
  /** Job titles, in the card's order. */
  titles: string[];
  roles: string[];
  organization?: string;
  /** The organization's units, largest first (RFC 9553 2.2.3). */
  units: string[];
  /**
   * Where the entry sits in the department tree: the units, with the
   * organization's name in front when the directory spans several
   * organizations. Empty without units or organization to browse by.
   */
  departmentPath: string[];
  phones: ContactPhone[];
  /** Addresses not marked private: offices and the like. */
  offices: ContactAddress[];
  /** The first time zone one of those addresses names. */
  timeZone?: string;
  /** Personal info of kind `expertise`. */
  skills: string[];
}

export interface ProfileScope {
  /**
   * The login the directory belongs to while the Pro shell lists the cards
   * of several logins; null otherwise. Cards of another login are left out:
   * the directory is one server's, and a card from another account says
   * nothing about it.
   */
  localAccountId?: string | null;
}

/** Key of a directory entry: its address, lowercase. */
export function profileKey(email: string): string {
  return email.trim().toLowerCase();
}

function isPrivate(entry: { contexts?: Record<string, boolean> }): boolean {
  return entry.contexts?.private === true;
}

function texts(values: Array<string | undefined>): string[] {
  const out: string[] = [];
  for (const value of values) {
    const text = value?.trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

/** The card's first organization with a name or units. */
function primaryOrganization(card: ContactCard): { name?: string; units: string[] } | null {
  for (const org of Object.values(card.organizations ?? {})) {
    const name = org?.name?.trim() || undefined;
    const units = texts((org?.units ?? []).map((unit) => unit?.name));
    if (name || units.length > 0) return { name, units };
  }
  return null;
}

function profileOf(card: ContactCard): Omit<DirectoryProfile, 'departmentPath'> {
  const titles = Object.values(card.titles ?? {});
  const org = primaryOrganization(card);
  const offices = Object.values(card.addresses ?? {}).filter((address) => address && !isPrivate(address));
  return {
    card,
    titles: texts(titles.filter((t) => t?.kind !== 'role').map((t) => t?.name)),
    roles: texts(titles.filter((t) => t?.kind === 'role').map((t) => t?.name)),
    organization: org?.name,
    units: org?.units ?? [],
    phones: Object.values(card.phones ?? {}).filter((phone) => phone?.number?.trim() && !isPrivate(phone)),
    offices,
    timeZone: offices.map((address) => address.timeZone?.trim()).find(Boolean),
    skills: texts(Object.values(card.personalInfo ?? {}).filter((info) => info?.kind === 'expertise').map((info) => info?.value)),
  };
}

/** How much of a directory profile a card holds, to pick between cards of one address. */
function richness(profile: Omit<DirectoryProfile, 'departmentPath'>): number {
  return profile.titles.length + profile.roles.length + (profile.organization ? 1 : 0) + profile.units.length
    + profile.phones.length + profile.offices.length + profile.skills.length;
}

/**
 * The profile of each directory entry that has one, by profileKey. Cards
 * count when they are a person's, sit in a shared address book of the
 * directory's login and carry the entry's address. People only: a group,
 * room or resource keeps the principal's own details.
 */
export function buildDirectoryProfiles(
  entries: readonly ProfileTarget[],
  contacts: readonly ContactCard[],
  scope: ProfileScope = {},
): Map<string, DirectoryProfile> {
  const wanted = new Set<string>();
  for (const entry of entries) {
    if (!entry.type || entry.type === 'individual') wanted.add(profileKey(entry.email));
  }
  const found = new Map<string, Omit<DirectoryProfile, 'departmentPath'>>();
  if (wanted.size === 0) return new Map();

  const login = scope.localAccountId ?? null;
  // A stable order, so the same cards always give the same profile.
  const cards = contacts
    .filter((card) => card.isShared === true
      && (!card.kind || card.kind === 'individual')
      && (card.localAccountId ?? null) === login)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  for (const card of cards) {
    const keys = new Set(Object.values(card.emails ?? {})
      .filter(e => typeof e?.address === 'string' && !isPrivate(e))
      .map(e => profileKey(e.address)));
    for (const key of keys) {
      if (!key || !wanted.has(key)) continue;
      const candidate = profileOf(card);
      const current = found.get(key);
      if (!current || richness(candidate) > richness(current)) found.set(key, candidate);
    }
  }

  // The organization leads the path only when there is more than one to tell apart.
  const organizations = new Set([...found.values()].map((p) => p.organization).filter(Boolean));
  const withOrganization = organizations.size > 1;
  const profiles = new Map<string, DirectoryProfile>();
  for (const [key, profile] of found) {
    const departmentPath = withOrganization && profile.organization
      ? [profile.organization, ...profile.units]
      : profile.units;
    profiles.set(key, { ...profile, departmentPath });
  }
  return profiles;
}

export interface DepartmentNode {
  /** departmentKey(path). */
  key: string;
  path: string[];
  /** The unit's own name: the last part of the path. */
  name: string;
  /** People in the unit and the units under it. */
  count: number;
}

/** A department as a string: for select values and state. */
export function departmentKey(path: readonly string[]): string {
  return JSON.stringify(path);
}

/** The path of a departmentKey; empty for anything else. */
export function departmentPathOf(key: string): string[] {
  if (!key) return [];
  try {
    const path: unknown = JSON.parse(key);
    return Array.isArray(path) && path.every((part) => typeof part === 'string') ? path : [];
  } catch {
    return [];
  }
}

function startsWith(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((part, i) => path[i] === part);
}

/**
 * Every department the profiles name, each unit on the way down included,
 * parents before their units and siblings in alphabetical order.
 */
export function buildDepartmentTree(profiles: Iterable<DirectoryProfile>, locale?: string): DepartmentNode[] {
  const nodes = new Map<string, DepartmentNode>();
  for (const profile of profiles) {
    for (let depth = 1; depth <= profile.departmentPath.length; depth++) {
      const path = profile.departmentPath.slice(0, depth);
      const key = departmentKey(path);
      const node = nodes.get(key);
      if (node) node.count++;
      else nodes.set(key, { key, path, name: path[depth - 1], count: 1 });
    }
  }
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
  return [...nodes.values()].sort((a, b) => {
    const shared = Math.min(a.path.length, b.path.length);
    for (let i = 0; i < shared; i++) {
      const order = collator.compare(a.path[i], b.path[i]) || (a.path[i] < b.path[i] ? -1 : a.path[i] > b.path[i] ? 1 : 0);
      if (order !== 0) return order;
    }
    return a.path.length - b.path.length;
  });
}

/** Whether a profile is in the department or one of its units. */
export function inDepartment(profile: DirectoryProfile | undefined, department: readonly string[]): boolean {
  if (department.length === 0) return true;
  return !!profile && startsWith(profile.departmentPath, department);
}

/** Lowercase without accents, so "jose" finds "José". */
export function foldText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * Whether a directory entry matches a search: every word typed is found in
 * its name, address or description, or in its profile's titles, roles,
 * organization, units and expertise.
 */
export function matchesDirectorySearch(
  entry: { name: string; email: string; description?: string },
  profile: DirectoryProfile | undefined,
  query: string,
): boolean {
  const words = foldText(query.trim()).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = foldText([
    entry.name,
    entry.email,
    entry.description,
    ...(profile ? [...profile.titles, ...profile.roles, profile.organization, ...profile.units, ...profile.skills] : []),
  ].filter(Boolean).join('\n'));
  return words.every((word) => haystack.includes(word));
}
