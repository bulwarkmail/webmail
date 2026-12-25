import type { AnniversaryDate, ContactCard, ContactMedia, PartialDate } from "@/lib/jmap/types";

// The contact form's rows and how they are read from a card and saved back.

// Each row of a list field keeps the `key` of the card's entry it was read
// from, so Save can send an entry the user didn't touch back unchanged.
//
// `context` is "work", "private", "" or a context the form has no option
// for, as the card has it: a vCard TYPE such as "car" from an Android
// phone (#1515). The select then offers it as stored.
export interface EmailEntry {
  key?: string;
  address: string;
  context: string;
}

// `feature` is one of PHONE_FEATURES, "", PHONE_LABEL for a phone with its
// own label (X-ABLabel on Android, "Custom…" in the select), or a feature the
// form has no option for. `label` is the custom label's text.
export interface PhoneEntry {
  key?: string;
  number: string;
  context: string;
  feature: string;
  label: string;
}

/** The phone type select's value for a phone's own label. No feature starts with "#". */
export const PHONE_LABEL = "#label";
/** The phone types the select offers. */
export const PHONE_FEATURES = ["voice", "mobile", "fax", "pager", "video", "text", PHONE_LABEL];

/** The context a row shows: work or private, else the card's own as stored. */
export function contextOf(contexts: Record<string, boolean> | undefined): string {
  if (contexts?.work) return "work";
  if (contexts?.private) return "private";
  return Object.keys(contexts ?? {}).find(k => contexts![k]) ?? "";
}

/** The type a phone row shows: its label when it has one, else its feature. */
export function phoneTypeOf(phone: NonNullable<ContactCard["phones"]>[string]): string {
  if (phone.label?.trim()) return PHONE_LABEL;
  const features = phone.features ?? {};
  // RFC 9553 calls it "mobile"; cards saved by older versions of this form say "cell".
  if (features.mobile || features.cell) return "mobile";
  return ["fax", "pager", "video", "text", "voice"].find(k => features[k])
    ?? Object.keys(features).find(k => features[k])
    ?? "";
}

export interface OnlineServiceEntry {
  key?: string;
  uri: string;
  service: string;
  label: string;
}

export interface AnniversaryEntry {
  key?: string;
  date: string;
  kind: "birth" | "death" | "wedding" | "other";
}

export interface PersonalInfoEntry {
  key?: string;
  value: string;
  kind: "expertise" | "hobby" | "interest" | "other";
  level: "high" | "medium" | "low" | "";
}

export interface AddressEntry {
  key?: string;
  street: string;
  locality: string;
  region: string;
  postcode: string;
  country: string;
  context: string;
}

/** What the user did to the photo: nothing, picked a new one (a data: URI), or removed it. */
export type PhotoEdit =
  | { kind: "unchanged" }
  | { kind: "new"; uri: string; mediaType: string }
  | { kind: "removed" };

/** A `media` key for a new photo that no other entry uses. */
function freeMediaKey(media: Record<string, ContactMedia>): string {
  let key = "photo";
  for (let n = 1; key in media; n++) key = `photo${n}`;
  return key;
}

/**
 * The `media` map to send for a photo edit, built on `base`: the card's media
 * as the server has it now when it could be read, else the form's copy
 * (`known`). `shownKey` is the photo the form showed.
 *
 * - A new photo takes the shown one's key and place, with its `pref`,
 *   `label` and `contexts`, so on a card with several photos it is still the
 *   one shown (the lowest pref wins).
 * - Removing the photo removes every photo the form's copy had, not only the
 *   shown one: the next would otherwise take its place after the save, while
 *   the form showed none. Logos and sounds stay; so do photos added
 *   elsewhere since.
 */
export function mediaForPhotoEdit(
  base: Record<string, ContactMedia>,
  known: Record<string, ContactMedia>,
  shownKey: string | undefined,
  edit: Exclude<PhotoEdit, { kind: "unchanged" }>,
): { media: Record<string, ContactMedia> | null; photoKey?: string } {
  if (edit.kind === "removed") {
    const others = Object.fromEntries(Object.entries(base).filter(
      ([key, entry]) => !(entry?.kind === "photo" && known[key]?.kind === "photo"),
    ));
    return { media: Object.keys(others).length > 0 ? others : null };
  }
  const shown = shownKey ? (base[shownKey]?.kind === "photo" ? base[shownKey] : known[shownKey]) : undefined;
  const photoKey = shownKey && (!base[shownKey] || base[shownKey]?.kind === "photo") ? shownKey : freeMediaKey(base);
  const photo: ContactMedia = {
    kind: "photo",
    uri: edit.uri,
    mediaType: edit.mediaType,
    ...(shown?.pref !== undefined ? { pref: shown.pref } : {}),
    ...(shown?.label !== undefined ? { label: shown.label } : {}),
    ...(shown?.contexts !== undefined ? { contexts: shown.contexts } : {}),
  };
  const media: Record<string, ContactMedia> = {};
  for (const [key, entry] of Object.entries(base)) media[key] = key === photoKey ? photo : entry;
  media[photoKey] = photo;
  return { media, photoKey };
}

/**
 * The map to save for a list field (emails, phones, addresses...). A row the
 * user didn't touch goes back exactly as the card had it, under its key. An
 * edited row is built on the card's entry (`previous`), so properties the
 * form doesn't show stay; a new row gets a key no other entry uses.
 */
export function entriesToSave<E extends { key?: string }, V>(
  rows: E[],
  initialRows: E[],
  original: Record<string, V> | undefined,
  prefix: string,
  build: (row: E, previous: V | undefined, before: E | undefined) => V,
): Record<string, V> {
  const out: Record<string, V> = {};
  const taken = new Set(rows.map(r => r.key).filter((k): k is string => !!k && !!original?.[k]));
  let n = 0;
  const freshKey = () => {
    let key = `${prefix}${n++}`;
    while (taken.has(key)) key = `${prefix}${n++}`;
    taken.add(key);
    return key;
  };
  for (const row of rows) {
    const previous = row.key ? original?.[row.key] : undefined;
    const before = previous !== undefined ? initialRows.find(r => r.key === row.key) : undefined;
    if (previous !== undefined && before && JSON.stringify(before) === JSON.stringify(row)) {
      out[row.key!] = previous;
    } else {
      out[previous !== undefined ? row.key! : freshKey()] = build(row, previous, before);
    }
  }
  return out;
}

/** A row the card had and the user left as it was. */
export function isUntouchedRow<E extends { key?: string }>(row: E, initialRows: E[], original: Record<string, unknown> | undefined): boolean {
  if (!row.key || original?.[row.key] === undefined) return false;
  const before = initialRows.find(r => r.key === row.key);
  return !!before && JSON.stringify(before) === JSON.stringify(row);
}

/** `contexts` for a row: the card's own when the select wasn't changed. */
export function contextsToSave(context: string, previous: Record<string, boolean> | undefined, before: { context: string } | undefined): Record<string, boolean> | undefined {
  if (before && before.context === context) return previous;
  return context ? { [context]: true } : undefined;
}

/** A card's first entry of a map with one field changed, the others kept; undefined when none is left. */
export function firstEntryToSave<V extends object>(original: Record<string, V> | undefined, fallbackKey: string, value: V | null): Record<string, V> | undefined {
  return entryToSave(original, Object.keys(original ?? {})[0], fallbackKey, value);
}

/** The same for the entry under `key`; without one, a new entry gets `fallbackKey` or the next free one like it. */
function entryToSave<V extends object>(original: Record<string, V> | undefined, key: string | undefined, fallbackKey: string, value: V | null): Record<string, V> | undefined {
  const out: Record<string, V> = { ...original };
  if (key !== undefined && !value) delete out[key];
  if (value) {
    let target = key ?? fallbackKey;
    for (let n = 1; key === undefined && target in out; n++) target = `${fallbackKey}-${n}`;
    out[target] = { ...out[target], ...value };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

type Titles = NonNullable<ContactCard["titles"]>;

/** The key of the title the form shows as the job title or as the role. */
export function shownTitleKey(titles: Titles | undefined, kind: "title" | "role"): string | undefined {
  return Object.keys(titles ?? {}).find(k => (titles![k].kind === "role") === (kind === "role"));
}

/** The card's titles with the shown job title and role as typed; the others stay. */
export function titlesToSave(original: Titles | undefined, jobTitle: string, role: string): Titles | undefined {
  const withTitle = entryToSave(original, shownTitleKey(original, "title"), "t0", jobTitle ? { name: jobTitle, kind: "title" } : null);
  return entryToSave(withTitle, shownTitleKey(withTitle, "role"), "t1", role ? { name: role, kind: "role" } : null);
}

/** An organization's departments with the first as typed; the others stay. */
export function unitsToSave<U extends { name: string }>(original: U[] | undefined, department: string): U[] | undefined {
  const [first, ...rest] = original ?? [];
  const units = department ? [{ ...first, name: department } as U, ...rest] : rest;
  return units.length > 0 ? units : undefined;
}

/** Drops keys whose value is undefined, so a built entry has no empty properties. */
export function compact<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}

// Convert RFC 9553 AnniversaryDate to ISO date string for HTML date input
export function anniversaryDateToString(date: AnniversaryDate): string {
  if (typeof date === 'string') return date;
  if (date && typeof date === 'object') {
    if ('@type' in date && date['@type'] === 'Timestamp' && 'utc' in date) {
      return (date as { utc: string }).utc.split('T')[0];
    }
    const pd = date as PartialDate;
    if (pd.year && pd.month && pd.day) {
      return `${String(pd.year).padStart(4, '0')}-${String(pd.month).padStart(2, '0')}-${String(pd.day).padStart(2, '0')}`;
    }
    if (pd.month && pd.day) {
      return `--${String(pd.month).padStart(2, '0')}-${String(pd.day).padStart(2, '0')}`;
    }
    if (pd.year && pd.month) {
      return `${String(pd.year).padStart(4, '0')}-${String(pd.month).padStart(2, '0')}`;
    }
    if (pd.year) return String(pd.year);
  }
  return String(date);
}

// Convert ISO date string back to RFC 9553 PartialDate for the server
export function stringToPartialDate(str: string): PartialDate {
  if (str.startsWith('--')) {
    const parts = str.substring(2).split('-');
    const pd: PartialDate = { month: parseInt(parts[0], 10) };
    if (parts[1]) pd.day = parseInt(parts[1], 10);
    return pd;
  }
  const parts = str.split('-');
  const pd: PartialDate = {};
  if (parts[0]) pd.year = parseInt(parts[0], 10);
  if (parts[1]) pd.month = parseInt(parts[1], 10);
  if (parts[2]) pd.day = parseInt(parts[2], 10);
  return pd;
}
