import type { AnniversaryDate, ContactAddress, ContactCard } from "@/lib/jmap/types";
import { getContactDisplayName, getContactSortName, hasContactPhoto } from "@/stores/contact-store";

export type TriState = boolean | null;

export interface ListFilters {
  organization: string;
  jobTitle: string;
  location: string;
  emailDomain: string;
  birthdayMonth: number | null;
  hasEmail: TriState;
  hasPhone: TriState;
  hasPhoto: TriState;
}

export const EMPTY_FILTERS: ListFilters = {
  organization: "",
  jobTitle: "",
  location: "",
  emailDomain: "",
  birthdayMonth: null,
  hasEmail: null,
  hasPhone: null,
  hasPhoto: null,
};

function matchTri(actual: boolean, filter: TriState): boolean {
  if (filter === null) return true;
  return actual === filter;
}

function addressMatches(a: ContactAddress, lower: string): boolean {
  const parts = [a.full, a.fullAddress, a.locality, a.region, a.country, a.postcode, a.street, ...(a.components ?? []).map((c) => c.value)];
  return parts.some((p) => p?.toLowerCase().includes(lower));
}

function getAnniversaryMonth(date: AnniversaryDate): number | null {
  if (typeof date === "string") {
    const iso = date.match(/^(\d{4})-(\d{2})/);
    if (iso) return parseInt(iso[2], 10);
    const partial = date.match(/^--(\d{2})/);
    if (partial) return parseInt(partial[1], 10);
    return null;
  }
  if ("month" in date && date.month) return date.month;
  if ("utc" in date && date.utc) {
    const d = new Date(date.utc);
    return isNaN(d.getTime()) ? null : d.getUTCMonth() + 1;
  }
  return null;
}

/** The contacts that match the search and the filters of the contact list. */
export function filterContacts(contacts: ContactCard[], searchQuery: string, filters: ListFilters = EMPTY_FILTERS): ContactCard[] {
  const lower = searchQuery.trim().toLowerCase();
  const orgLower = filters.organization.trim().toLowerCase();
  const jobLower = filters.jobTitle.trim().toLowerCase();
  const locLower = filters.location.trim().toLowerCase();
  const domainLower = filters.emailDomain.trim().toLowerCase().replace(/^@/, "");

  return contacts.filter((c) => {
    const emails = c.emails ? Object.values(c.emails) : [];
    const phones = c.phones ? Object.values(c.phones) : [];
    const orgs = c.organizations ? Object.values(c.organizations) : [];
    const titles = c.titles ? Object.values(c.titles) : [];
    const addresses = c.addresses ? Object.values(c.addresses) : [];
    const anniversaries = c.anniversaries ? Object.values(c.anniversaries) : [];

    if (!matchTri(emails.length > 0, filters.hasEmail)) return false;
    if (!matchTri(phones.length > 0, filters.hasPhone)) return false;
    if (!matchTri(hasContactPhoto(c), filters.hasPhoto)) return false;

    if (orgLower) {
      const match = orgs.some((o) => {
        if (o.name?.toLowerCase().includes(orgLower)) return true;
        if (o.units?.some((u) => u.name?.toLowerCase().includes(orgLower))) return true;
        return false;
      });
      if (!match) return false;
    }

    if (jobLower) {
      if (!titles.some((ti) => ti.name?.toLowerCase().includes(jobLower))) return false;
    }

    if (locLower) {
      if (!addresses.some((a) => addressMatches(a, locLower))) return false;
    }

    if (domainLower) {
      const match = emails.some((e) => {
        const at = e.address?.toLowerCase().split("@");
        return at && at.length > 1 && at[1].includes(domainLower);
      });
      if (!match) return false;
    }

    if (filters.birthdayMonth !== null) {
      const target = filters.birthdayMonth;
      const match = anniversaries.some((a) => a.kind === "birth" && getAnniversaryMonth(a.date) === target);
      if (!match) return false;
    }

    if (!lower) return true;
    const name = getContactDisplayName(c).toLowerCase();
    if (name.includes(lower)) return true;
    if (emails.some((e) => e.address?.toLowerCase().includes(lower))) return true;
    if (phones.some((p) => p.number?.toLowerCase().includes(lower))) return true;
    if (orgs.some((o) => o.name?.toLowerCase().includes(lower))) return true;
    if (orgs.some((o) => o.units?.some((u) => u.name?.toLowerCase().includes(lower)))) return true;
    if (titles.some((ti) => ti.name?.toLowerCase().includes(lower))) return true;
    if (addresses.some((a) => addressMatches(a, lower))) return true;
    return false;
  });
}

/** In the order of the contact list. */
export function sortContacts(contacts: ContactCard[], sortByLastName: boolean): ContactCard[] {
  return [...contacts].sort((a, b) => {
    const nameA = getContactSortName(a, sortByLastName).toLowerCase();
    const nameB = getContactSortName(b, sortByLastName).toLowerCase();
    return nameA.localeCompare(nameB);
  });
}

/**
 * Sorted contacts by the first letter of the sort name (display name, or
 * surname when sorting by last name). Non-letter starters (digits, symbols,
 * empty) collect under "#", which sorts last.
 */
export function groupContactsByLetter(sorted: ContactCard[], sortByLastName: boolean, locale: string): { letter: string; items: ContactCard[] }[] {
  const collator = new Intl.Collator(locale, { sensitivity: "base" });
  const groups = new Map<string, ContactCard[]>();
  for (const contact of sorted) {
    const name = getContactSortName(contact, sortByLastName).trim();
    const first = name.charAt(0);
    const letter = first && first.toLocaleUpperCase(locale).match(/\p{L}/u)
      ? first.toLocaleUpperCase(locale)
      : "#";
    const bucket = groups.get(letter);
    if (bucket) bucket.push(contact);
    else groups.set(letter, [contact]);
  }
  return Array.from(groups.entries())
    .sort(([a], [b]) => {
      if (a === "#") return 1;
      if (b === "#") return -1;
      return collator.compare(a, b);
    })
    .map(([letter, items]) => ({ letter, items }));
}
