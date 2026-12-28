import { completeCardName } from "@/lib/contacts/card-name";
import type { ContactCard } from "@/lib/jmap/types";
import { addressToParts } from "@/lib/address-format";
import { parseBase64DataUri } from "@/lib/data-uri";
import { contactKeywordNames } from "@/lib/contacts/keywords";
import { encodeValue, foldLine, hasUriScheme, paramValue } from "./syntax";
import { contextToType, grammaticalGenderToVcardSex, phoneFeaturesToTypes } from "./mappings";
import { anniversaryDateToVcardString } from "./dates";

// PRODID names the product that wrote the file, not the one that first made
// the card, so the card's own prodId is not written back.
const VCARD_PRODID = "-//Bulwark Mail//Bulwark Webmail//EN";

// JSContact timestamps are RFC 3339 (2025-07-28T12:17:00Z); vCard 4.0 wants
// the ISO 8601 basic format (RFC 6350 §4.3.5): 20250728T121700Z.
function toVcardTimestamp(value: string): string {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/i);
  if (!m) return value;
  const zone = (m[7] || "").replace(":", "").toUpperCase();
  return `${m[1]}${m[2]}${m[3]}T${m[4]}${m[5]}${m[6]}${zone}`;
}

// vCard 4.0 GEO is a geo: URI; a vCard 3.0 import may have left "lat;lon".
function toGeoUri(coordinates: string): string {
  if (/^geo:/i.test(coordinates)) return coordinates;
  const m = coordinates.match(/^\s*(-?[\d.]+)\s*[;,]\s*(-?[\d.]+)\s*$/);
  return m ? `geo:${m[1]},${m[2]}` : coordinates;
}

/** Contacts as vCard 4.0 (RFC 6350), each line folded and ended by CRLF. */
export function generateVCard(contacts: ContactCard[]): string {
  return contacts.map(generateSingleVCard).join("");
}

/** A property line: `name`, its parameters (if any) and the value. */
function property(name: string, params: string[], value: string): string {
  const paramStr = params.length > 0 ? `;${params.join(";")}` : "";
  return `${name}${paramStr}:${value}`;
}

/** TYPE (work or home) and PREF parameters. */
function typeAndPref(contexts: Record<string, boolean> | undefined, pref: number | undefined): string[] {
  const params: string[] = [];
  const type = contextToType(contexts);
  if (type) params.push(`TYPE=${type}`);
  if (pref) params.push(`PREF=${pref}`);
  return params;
}

/**
 * Lines that carry a label of the user's own ("Boot"), which no TYPE can name:
 * the property and an X-ABLABEL share a group, as in Apple's exports.
 */
class LabelGroups {
  private count = 0;

  labelled(line: string, label: string | undefined): string[] {
    if (!label?.trim()) return [line];
    this.count += 1;
    const group = `item${this.count}`;
    return [`${group}.${line}`, `${group}.X-ABLABEL:${encodeValue(label.trim())}`];
  }
}

function identityLines(contact: ContactCard): string[] {
  const lines: string[] = [];
  if (contact.uid) {
    // UID is a URI by default (RFC 6350 §6.7.6); other values must say so.
    lines.push(hasUriScheme(contact.uid) ? `UID:${contact.uid}` : `UID;VALUE=text:${contact.uid}`);
  }
  if (contact.kind) {
    lines.push(`KIND:${contact.kind}`);
  }
  if (contact.updated) {
    lines.push(`REV:${toVcardTimestamp(contact.updated)}`);
  }
  return lines;
}

function nameLines(contact: ContactCard): string[] {
  const lines: string[] = [];
  const components = contact.name?.components || [];
  const findKind = (...kinds: string[]) =>
    components.find(c => kinds.includes(c.kind))?.value || "";
  const given = findKind("given");
  const surname = findKind("surname");
  // Accept JSContact-standard kinds (RFC 9553) and legacy vCard-style aliases.
  const prefix = findKind("title", "prefix");
  const suffix = findKind("generation", "suffix");
  const additional = findKind("given2", "additional", "middle");

  // FN is mandatory in vCard, so fall back to the organization, address or number.
  const fn = [prefix, given, additional, surname, suffix].filter(Boolean).join(" ")
    || contact.name?.full
    || completeCardName(contact)?.full
    || "";
  if (fn) {
    // vCard does not order properties, but some importers drop the first
    // and last name unless N comes before FN (#1407).
    lines.push(`N:${encodeValue(surname)};${encodeValue(given)};${encodeValue(additional)};${encodeValue(prefix)};${encodeValue(suffix)}`);
    lines.push(`FN:${encodeValue(fn)}`);
  }

  // vCard has no second-surname slot; X-MAIDENNAME is the de-facto extension
  // and is what we read back on import.
  const surname2 = findKind("surname2");
  if (surname2) {
    lines.push(`X-MAIDENNAME:${encodeValue(surname2)}`);
  }

  for (const nick of Object.values(contact.nicknames ?? {})) {
    lines.push(`NICKNAME:${encodeValue(nick.name)}`);
  }
  return lines;
}

function emailAndPhoneLines(contact: ContactCard, groups: LabelGroups): string[] {
  const lines: string[] = [];
  for (const email of Object.values(contact.emails ?? {})) {
    lines.push(...groups.labelled(property("EMAIL", typeAndPref(email.contexts, email.pref), email.address), email.label));
  }
  for (const phone of Object.values(contact.phones ?? {})) {
    const typeParts: string[] = [];
    const ctxType = contextToType(phone.contexts);
    if (ctxType) typeParts.push(ctxType);
    typeParts.push(...phoneFeaturesToTypes(phone.features));
    const params: string[] = [];
    if (typeParts.length > 0) params.push(`TYPE=${typeParts.join(",")}`);
    if (phone.pref) params.push(`PREF=${phone.pref}`);
    lines.push(...groups.labelled(property("TEL", params, phone.number), phone.label));
  }
  return lines;
}

function workLines(contact: ContactCard): string[] {
  const lines: string[] = [];
  for (const org of Object.values(contact.organizations ?? {})) {
    const parts = [org.name || ""];
    if (org.units) parts.push(...org.units.map(u => u.name));
    lines.push(`ORG:${parts.map(encodeValue).join(";")}`);
  }
  for (const title of Object.values(contact.titles ?? {})) {
    if (title.kind === "role") {
      lines.push(`ROLE:${encodeValue(title.name)}`);
    } else {
      lines.push(`TITLE:${encodeValue(title.name)}`);
    }
  }
  return lines;
}

/** The parts of an address the second address line of a vCard takes. */
const EXTENDED_ADDRESS_KINDS = new Set(["apartment", "room", "floor", "building", "block", "direction", "landmark", "subDistrict", "district"]);

function addressLines(contact: ContactCard, groups: LabelGroups): string[] {
  const lines: string[] = [];
  const addresses = Object.values(contact.addresses ?? {});
  const multi = addresses.length > 1;
  for (const addr of addresses) {
    const type = contextToType(addr.contexts);
    const adrParams: string[] = [];
    if (type) adrParams.push(`TYPE=${type}`);
    if (addr.countryCode) adrParams.push(`CC=${paramValue(addr.countryCode)}`);
    if (multi && addr.coordinates) adrParams.push(`GEO=${paramValue(toGeoUri(addr.coordinates))}`);
    if (multi && addr.timeZone) adrParams.push(`TZ=${paramValue(addr.timeZone)}`);
    const full = addr.full || addr.fullAddress;
    if (full) adrParams.push(`LABEL=${paramValue(full.replace(/\r\n?/g, "\n"))}`);
    if (addr.pref) adrParams.push(`PREF=${addr.pref}`);
    const valuesOf = (fits: (kind: string) => boolean) =>
      (addr.components ?? []).filter(c => fits(c.kind) && c.value?.trim()).map(c => c.value.trim()).join(", ");
    // Street name and number in the order of the address's country.
    const { street, locality, region, postcode, country } = addressToParts(addr);
    const parts = [
      valuesOf(kind => kind === "postOfficeBox"),
      valuesOf(kind => EXTENDED_ADDRESS_KINDS.has(kind)),
      street,
      locality,
      region,
      postcode,
      country,
    ];
    lines.push(...groups.labelled(property("ADR", adrParams, parts.map(encodeValue).join(";")), addr.label));
  }
  return lines;
}

function anniversaryLines(contact: ContactCard): string[] {
  const lines: string[] = [];
  for (const ann of Object.values(contact.anniversaries ?? {})) {
    const dateStr = anniversaryDateToVcardString(ann.date);
    if (ann.kind === "birth") {
      if (dateStr) lines.push(`BDAY:${dateStr}`);
      if (ann.place?.fullAddress) {
        lines.push(`BIRTHPLACE:${encodeValue(ann.place.fullAddress)}`);
      }
    } else if (ann.kind === "wedding") {
      if (dateStr) lines.push(`ANNIVERSARY:${dateStr}`);
    } else if (ann.kind === "death") {
      if (dateStr) lines.push(`DEATHDATE:${dateStr}`);
      if (ann.place?.fullAddress) {
        lines.push(`DEATHPLACE:${encodeValue(ann.place.fullAddress)}`);
      }
    } else if (dateStr) {
      // No standard property for an unclassified date; X-ABDATE is the one
      // the common exporters (and our own importer) understand.
      lines.push(`X-ABDATE:${dateStr}`);
    }
  }
  return lines;
}

function onlineLines(contact: ContactCard, groups: LabelGroups): string[] {
  const lines: string[] = [];
  for (const svc of Object.values(contact.onlineServices ?? {})) {
    if (svc.service || svc.user) {
      // Output as IMPP for instant messaging / social profiles
      const params: string[] = [];
      if (svc.service) params.push(`X-SERVICE-TYPE=${paramValue(svc.service)}`);
      if (svc.user) params.push(`X-USER=${paramValue(svc.user)}`);
      lines.push(...groups.labelled(property("IMPP", [...params, ...typeAndPref(svc.contexts, svc.pref)], svc.uri || svc.user || ""), svc.label));
    } else {
      // Output as URL for plain web links
      lines.push(...groups.labelled(property("URL", typeAndPref(svc.contexts, svc.pref), svc.uri), svc.label));
    }
  }

  if (contact.keywords) {
    const cats = contactKeywordNames(contact.keywords);
    if (cats.length > 0) {
      lines.push(`CATEGORIES:${cats.map(encodeValue).join(",")}`);
    }
  }

  for (const lang of Object.values(contact.preferredLanguages ?? {})) {
    lines.push(property("LANG", typeAndPref(lang.contexts, lang.pref), lang.language));
  }
  return lines;
}

function relationAndKeyLines(contact: ContactCard): string[] {
  const lines: string[] = [];
  for (const [uri, rel] of Object.entries(contact.relatedTo ?? {})) {
    const relType = rel.relation ? Object.keys(rel.relation).find(k => rel.relation![k]) : undefined;
    const params: string[] = [];
    // RELATED is a URI by default (RFC 6350 §6.6.6); a bare name, as
    // imported from Apple or Android, is text.
    if (!hasUriScheme(uri)) params.push("VALUE=text");
    if (relType) params.push(`TYPE=${paramValue(relType)}`);
    lines.push(property("RELATED", params, hasUriScheme(uri) ? uri : encodeValue(uri)));
  }

  for (const key of Object.values(contact.cryptoKeys ?? {})) {
    const params = typeAndPref(key.contexts, undefined);
    if (key.mediaType) params.push(`MEDIATYPE=${paramValue(key.mediaType)}`);
    lines.push(property("KEY", params, key.uri));
  }
  return lines;
}

// RFC 6715 - EXPERTISE / HOBBY / INTEREST with LEVEL.
const PERSONAL_INFO_PROPERTIES: Record<string, string> = {
  expertise: "EXPERTISE", hobby: "HOBBY", interest: "INTEREST",
};
const PERSONAL_INFO_LEVELS: Record<string, Record<string, string>> = {
  expertise: { high: "expert", medium: "average", low: "beginner" },
  hobby: { high: "high", medium: "medium", low: "low" },
  interest: { high: "high", medium: "medium", low: "low" },
};

function personalLines(contact: ContactCard): string[] {
  const lines: string[] = [];
  for (const info of Object.values(contact.personalInfo ?? {})) {
    const prop = PERSONAL_INFO_PROPERTIES[info.kind];
    if (!prop) continue;
    const levelParam = info.level && PERSONAL_INFO_LEVELS[info.kind]?.[info.level]
      ? `;LEVEL=${PERSONAL_INFO_LEVELS[info.kind][info.level]}` : "";
    lines.push(`${prop}${levelParam}:${encodeValue(info.value)}`);
  }

  for (const dir of Object.values(contact.directories ?? {})) {
    const mt = dir.mediaType ? `;MEDIATYPE=${paramValue(dir.mediaType)}` : "";
    lines.push(`ORG-DIRECTORY${mt}:${dir.uri}`);
  }

  // RFC 8605 CONTACT-URI for kind=contact; everything else falls back to URL.
  for (const link of Object.values(contact.links ?? {})) {
    const prop = link.kind === "contact" ? "CONTACT-URI" : "URL";
    lines.push(property(prop, typeAndPref(link.contexts, link.pref), link.uri));
  }

  for (const n of Object.values(contact.notes ?? {})) {
    lines.push(`NOTE:${encodeValue(n.note)}`);
  }
  return lines;
}

function memberLines(contact: ContactCard): string[] {
  const lines: string[] = [];
  for (const memberId of Object.keys(contact.members ?? {})) {
    if (contact.members![memberId]) {
      // Keys are URIs already for groups made here (members are keyed by
      // uid, a urn:uuid:) and for groups from CardDAV clients (Stalwart
      // keeps MEMBER values verbatim); only a bare key gets the prefix.
      const uri = hasUriScheme(memberId) ? memberId : `urn:uuid:${memberId}`;
      lines.push(`MEMBER:${uri}`);
    }
  }
  return lines;
}

function mediaLines(contact: ContactCard): string[] {
  const lines: string[] = [];
  // Blob-only entries (Stalwart 1.0) are turned into data: URIs by the
  // caller before export; there is nothing to write for them here.
  for (const media of Object.values(contact.media ?? {})) {
    if (!media?.uri) continue;
    const prop = media.kind === "logo" ? "LOGO" : media.kind === "sound" ? "SOUND" : "PHOTO";
    if (media.uri.startsWith("data:")) {
      // vCard 4.0 carries inline media as a data: URI (no ENCODING=b).
      // Stalwart writes photos without a media type as `data:;base64,`
      // (0.16.x) and `data:base64,` (0.16.0); the card's mediaType fills in.
      const parsed = parseBase64DataUri(media.uri);
      if (parsed?.data) {
        const type = parsed.type || media.mediaType || "";
        lines.push(`${prop}:data:${type};base64,${parsed.data}`);
      }
    } else {
      const mt = media.mediaType ? `;MEDIATYPE=${paramValue(media.mediaType)}` : "";
      lines.push(`${prop};VALUE=URI${mt}:${media.uri}`);
    }
  }
  return lines;
}

function geoAndTimeZoneLines(contact: ContactCard): string[] {
  const lines: string[] = [];
  const first = Object.values(contact.addresses ?? {})[0];
  if (!first) return lines;
  if (first.coordinates) {
    lines.push(`GEO:${toGeoUri(first.coordinates)}`);
  }
  if (first.timeZone) {
    lines.push(`TZ:${first.timeZone}`);
  }
  return lines;
}

function genderLines(contact: ContactCard): string[] {
  if (!contact.speakToAs) return [];
  const sex = contact.speakToAs.grammaticalGender
    ? grammaticalGenderToVcardSex(contact.speakToAs.grammaticalGender)
    : "";
  const pronouns = contact.speakToAs.pronouns;
  const identity = pronouns ? Object.values(pronouns)[0]?.pronouns || "" : "";
  return sex || identity ? [`GENDER:${sex}${identity ? `;${encodeValue(identity)}` : ""}`] : [];
}

function uriAndDateLines(contact: ContactCard): string[] {
  const lines: string[] = [];
  if (contact.calendarUri) {
    lines.push(`CALURI:${contact.calendarUri}`);
  }
  if (contact.schedulingUri) {
    lines.push(`CALADRURI:${contact.schedulingUri}`);
  }
  if (contact.freeBusyUri) {
    lines.push(`FBURL:${contact.freeBusyUri}`);
  }
  if (contact.source) {
    lines.push(`SOURCE:${contact.source}`);
  }
  if (contact.created) {
    // RFC 9554 §3.1 - CREATED is a timestamp.
    lines.push(`CREATED:${toVcardTimestamp(contact.created)}`);
  }
  return lines;
}

// The order the properties are written in.
const SECTIONS: Array<(contact: ContactCard, groups: LabelGroups) => string[]> = [
  identityLines,
  nameLines,
  emailAndPhoneLines,
  workLines,
  addressLines,
  anniversaryLines,
  onlineLines,
  relationAndKeyLines,
  personalLines,
  memberLines,
  mediaLines,
  geoAndTimeZoneLines,
  genderLines,
  uriAndDateLines,
];

function generateSingleVCard(contact: ContactCard): string {
  const groups = new LabelGroups();
  const lines: string[] = [
    "BEGIN:VCARD",
    "VERSION:4.0",
    `PRODID:${VCARD_PRODID}`,
    ...SECTIONS.flatMap(section => section(contact, groups)),
    "END:VCARD",
  ];
  return lines.map(line => `${foldLine(line)}\r\n`).join("");
}
