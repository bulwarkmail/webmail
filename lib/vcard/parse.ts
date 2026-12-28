import type { ContactCard, NameComponent, ContactOnlineService } from "@/lib/jmap/types";
import { partsToComponents } from "@/lib/address-format";
import { nextValueKey } from "@/lib/contacts/value-list";
import { generateUUID } from "@/lib/uuid";
import {
  decodeAppleLabel, decodeQuotedPrintable, decodeValue, encodeParamValue, findValueColon, hasUriScheme,
  parseParams, parsePrefParam, splitGroupPrefix, splitRespectingQuotes, splitValue, stripUriScheme, vcardLines,
} from "./syntax";
import {
  X_ONLINE_SERVICES, androidEventKind, androidRelation, anniversaryKindFromLabel, ownTypes, relationFromLabel,
  typeToContext, typeToPhoneFeatures, vcardSexToGrammaticalGender,
} from "./mappings";
import { parseVcardDate } from "./dates";

interface RawProperty {
  group: string;
  key: string;
  value: string;
}

// Fold the flat property list into the "key with params" → values map that
// buildContact consumes, resolving Apple's grouped labels on the way:
// "item1.TEL:+1..." + "item1.X-ABLABEL:Ski cabin" becomes a TEL carrying an
// X-ABLABEL param, which every property handler already understands.
function collapseProperties(entries: RawProperty[]): Map<string, string[]> {
  const groupLabels = new Map<string, string>();
  for (const entry of entries) {
    if (!entry.group) continue;
    const propName = (splitRespectingQuotes(entry.key, ";")[0] || "").toUpperCase();
    if (propName === "X-ABLABEL") {
      groupLabels.set(entry.group, decodeAppleLabel(decodeValue(entry.value)));
    }
  }

  const raw = new Map<string, string[]>();
  for (const entry of entries) {
    let key = entry.key;
    const label = entry.group ? groupLabels.get(entry.group) : undefined;
    if (label && !/(^|;)X-ABLABEL=/i.test(key)) {
      key += `;X-ABLABEL="${encodeParamValue(label)}"`;
    }
    const values = raw.get(key);
    if (values) values.push(entry.value);
    else raw.set(key, [entry.value]);
  }
  return raw;
}

export function parseVCard(vcfString: string): ContactCard[] {
  const lines = vcardLines(vcfString);
  const contacts: ContactCard[] = [];
  let current: RawProperty[] | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (trimmed.toUpperCase() === "BEGIN:VCARD") {
      current = [];
      continue;
    }

    if (trimmed.toUpperCase() === "END:VCARD") {
      if (current) {
        const card = buildContact(collapseProperties(current));
        if (card) contacts.push(card);
      }
      current = null;
      continue;
    }

    if (current) {
      const colonIdx = findValueColon(trimmed);
      if (colonIdx < 1) continue;
      const { group, key } = splitGroupPrefix(trimmed.substring(0, colonIdx));
      current.push({ group, key, value: trimmed.substring(colonIdx + 1) });
    }
  }

  return contacts;
}

/** One card while its properties are read. */
interface CardDraft {
  card: ContactCard;
  // Deferred BIRTHPLACE/DEATHPLACE values - attach to anniversary at end,
  // because the BDAY/DEATHDATE entry may appear in any order.
  birthPlace?: string;
  deathPlace?: string;
  // Deferred too: X-MAIDENNAME may precede the N property it belongs to.
  maidenName?: string;
}

/**
 * One value of a property: `val` decoded, `escaped` with its backslash escapes
 * (to split with splitValue), `rawValue` as written (inline base64 media).
 */
interface PropertyValue {
  propName: string;
  val: string;
  escaped: string;
  rawValue: string;
  params: Record<string, string>;
  pref: number | undefined;
}

type PropertyHandler = (draft: CardDraft, value: PropertyValue) => void;

function addAnniversary(
  card: ContactCard,
  kind: "birth" | "death" | "wedding" | "other",
  rawDate: string,
  params: Record<string, string>
): void {
  const date = parseVcardDate(rawDate, params);
  // A date we can't structure would be rejected by the server, so skip it
  // rather than poison the whole card.
  if (!date) return;
  if (!card.anniversaries) card.anniversaries = {};
  const key = nextValueKey(card.anniversaries, "a");
  if (key) card.anniversaries[key] = { kind, date };
}

function addRelation(card: ContactCard, name: string, relation: string | undefined): void {
  if (!name) return;
  if (!card.relatedTo) card.relatedTo = {};
  card.relatedTo[name] = { relation: relation ? { [relation]: true } : undefined };
}

function addOnlineService(
  card: ContactCard,
  uri: string,
  service: string,
  params: Record<string, string>,
  pref: number | undefined
): void {
  if (!card.onlineServices) card.onlineServices = {};
  const key = nextValueKey(card.onlineServices, "u");
  if (!key) return;
  const svc: ContactOnlineService = { uri, service, pref, contexts: typeToContext(params.TYPE) };
  // A bare handle is not a URI; RFC 9553 keeps those in `user`.
  if (!hasUriScheme(uri)) svc.user = uri;
  if (params["X-ABLABEL"]) svc.label = params["X-ABLABEL"];
  card.onlineServices[key] = svc;
}

function addNickname(card: ContactCard, name: string): void {
  if (!card.nicknames) card.nicknames = {};
  const key = nextValueKey(card.nicknames, "n");
  if (key) card.nicknames[key] = { name };
}

function addNote(card: ContactCard, note: string): void {
  if (!card.notes) card.notes = {};
  const key = nextValueKey(card.notes, "n");
  if (key) card.notes[key] = { note };
}

/** The first address of the card, made when it has none. */
function firstAddress(card: ContactCard): NonNullable<ContactCard["addresses"]>[string] {
  if (!card.addresses) card.addresses = {};
  if (Object.keys(card.addresses).length === 0) card.addresses.a0 = {};
  return card.addresses[Object.keys(card.addresses)[0]];
}

/**
 * A PHOTO, LOGO or SOUND: inline base64 (vCard 2.1/3.0, a data: URI is made
 * with `fallbackMime` when no type is given) or a data:/http(s) URI (4.0).
 * vCard 4.0 names the type in MEDIATYPE; 3.0 reuses TYPE, as a MIME type
 * or a format token matched by `formats` (prefixed with `family`/).
 */
function addMedia(
  card: ContactCard,
  kind: "photo" | "logo" | "sound",
  { val, rawValue, params }: PropertyValue,
  formats: RegExp,
  family: "image" | "audio",
  fallbackMime: string,
): void {
  if (!card.media) card.media = {};
  const key = nextValueKey(card.media, "m");
  if (!key) return;
  const encoding = params.ENCODING?.toUpperCase();
  const type = ownTypes(params.TYPE);
  const mediaType = params.MEDIATYPE || (type && (type.includes("/") || formats.test(type)) ? type : "");
  if (encoding === "B" || encoding === "BASE64") {
    const mime = mediaType.includes("/") ? mediaType : mediaType ? `${family}/${mediaType.toLowerCase()}` : fallbackMime;
    card.media[key] = {
      kind,
      uri: `data:${mime};base64,${rawValue}`,
      mediaType: mime,
    };
  } else if (val.startsWith("data:") || val.startsWith("http://") || val.startsWith("https://")) {
    card.media[key] = {
      kind,
      uri: val,
      mediaType: mediaType.includes("/") ? mediaType : undefined,
    };
  }
}

/** The key formats vCard 2.1/3.0 name in TYPE, as MIME types. */
const KEY_FORMATS: Record<string, string | undefined> = {
  PGP: "application/pgp-keys",
  X509: "application/pkix-cert",
};

const NAME_PROPERTIES: Record<string, PropertyHandler> = {
  FN: ({ card }, { val }) => {
    if (!val.trim()) return;
    // Keep the verbatim FN in `full` (RFC 9553): it feeds the mandatory
    // vCard FN on re-export, which strict clients require (#430).
    if (!card.name) {
      const parts = val.split(" ");
      const components: NameComponent[] = [];
      if (parts.length >= 2) {
        components.push({ kind: "given", value: parts[0] });
        components.push({ kind: "surname", value: parts.slice(1).join(" ") });
      } else if (parts.length === 1) {
        components.push({ kind: "given", value: parts[0] });
      }
      card.name = { components, isOrdered: true, full: val };
    } else if (!card.name.full) {
      card.name.full = val;
    }
  },
  N: ({ card }, { escaped }) => {
    // vCard N: family;given;additional;prefix;suffix  (RFC 6350 §6.2.2)
    // Mapped to JSContact-standard kinds (RFC 9553 §2.2.1):
    //   prefix→title, additional→given2, suffix→generation.
    // Pushed in natural display order so `isOrdered: true` renders correctly.
    const nParts = splitValue(escaped, ";");
    const components: NameComponent[] = [];
    if (nParts[3]) components.push({ kind: "title", value: nParts[3] });
    if (nParts[1]) components.push({ kind: "given", value: nParts[1] });
    if (nParts[2]) components.push({ kind: "given2", value: nParts[2] });
    if (nParts[0]) components.push({ kind: "surname", value: nParts[0] });
    if (nParts[4]) components.push({ kind: "generation", value: nParts[4] });
    if (components.length > 0) {
      // Preserve `full` captured from FN when FN preceded N.
      card.name = { ...card.name, components, isOrdered: true };
    }
  },
  NICKNAME: ({ card }, { val }) => addNickname(card, val),
  "X-MAIDENNAME": (draft, { val }) => { draft.maidenName = val; },
  "X-BIRTHNAME": (draft, { val }) => { draft.maidenName = val; },
};

function addImpp({ card }: CardDraft, { propName, val, params, pref }: PropertyValue): void {
  // RFC 9554 §3.7 introduces SOCIALPROFILE; treat the same as IMPP/X-SOCIALPROFILE.
  if (!card.onlineServices) card.onlineServices = {};
  const key = nextValueKey(card.onlineServices, "u");
  if (!key) return;
  const svc: ContactOnlineService = {
    uri: val,
    contexts: typeToContext(params.TYPE),
    pref,
  };
  if (params["X-SERVICE-TYPE"]) {
    svc.service = params["X-SERVICE-TYPE"];
  } else if (params.SERVICE) {
    svc.service = params.SERVICE;
  } else if (propName === "X-SOCIALPROFILE" || propName === "SOCIALPROFILE") {
    const service = ownTypes(params.TYPE);
    if (service) svc.service = service;
  }
  if (params["X-USER"]) svc.user = params["X-USER"];
  if (params["X-ABLABEL"]) svc.label = params["X-ABLABEL"];
  card.onlineServices[key] = svc;
}

const CONTACT_PROPERTIES: Record<string, PropertyHandler> = {
  EMAIL: ({ card }, { val, params, pref }) => {
    if (!card.emails) card.emails = {};
    const key = nextValueKey(card.emails, "e");
    if (!key) return;
    card.emails[key] = {
      address: stripUriScheme(val, "mailto"),
      contexts: typeToContext(params.TYPE),
      label: params["X-ABLABEL"] || undefined,
      pref,
    };
  },
  TEL: ({ card }, { val, params, pref }) => {
    if (!card.phones) card.phones = {};
    const key = nextValueKey(card.phones, "p");
    if (!key) return;
    card.phones[key] = {
      // vCard 4.0 TEL is a URI value (RFC 6350 §6.4.1); strip the
      // "tel:" scheme for storage as a bare number.
      number: stripUriScheme(val, "tel"),
      contexts: typeToContext(params.TYPE),
      features: typeToPhoneFeatures(params.TYPE),
      label: params["X-ABLABEL"] || undefined,
      pref,
    };
  },
  URL: ({ card }, { val, params, pref }) => {
    if (!card.onlineServices) card.onlineServices = {};
    const key = nextValueKey(card.onlineServices, "u");
    if (!key) return;
    card.onlineServices[key] = {
      uri: val,
      contexts: typeToContext(params.TYPE),
      label: params["X-ABLABEL"] || ownTypes(params.TYPE),
      pref,
    };
  },
  IMPP: addImpp,
  "X-SOCIALPROFILE": addImpp,
  SOCIALPROFILE: addImpp,
  LANG: ({ card }, { val, params, pref }) => {
    if (!card.preferredLanguages) card.preferredLanguages = {};
    const key = nextValueKey(card.preferredLanguages, "l");
    if (!key) return;
    card.preferredLanguages[key] = {
      language: val,
      contexts: typeToContext(params.TYPE),
      pref,
    };
  },
  // ---- RFC 8605 (CONTACT-URI) ----
  "CONTACT-URI": ({ card }, { val, pref }) => {
    if (!card.links) card.links = {};
    const key = nextValueKey(card.links, "l");
    if (!key) return;
    card.links[key] = {
      uri: val,
      kind: "contact",
      pref,
    };
  },
  KEY: ({ card }, { val, rawValue, params }) => {
    const type = ownTypes(params.TYPE);
    const mediaType = params.MEDIATYPE || (type?.includes("/") ? type : KEY_FORMATS[type?.toUpperCase() ?? ""]);
    const encoding = params.ENCODING?.toUpperCase();
    if (!card.cryptoKeys) card.cryptoKeys = {};
    const key = nextValueKey(card.cryptoKeys, "k");
    if (!key) return;
    card.cryptoKeys[key] = {
      // Inline base64 (vCard 2.1/3.0) becomes a data: URI, as for pictures.
      uri: encoding === "B" || encoding === "BASE64"
        ? `data:${mediaType ?? "application/octet-stream"};base64,${rawValue.replace(/\s/g, "")}`
        : val,
      mediaType,
      contexts: typeToContext(params.TYPE),
    };
  },
};

const ADDRESS_PROPERTIES: Record<string, PropertyHandler> = {
  ADR: ({ card }, { escaped, params, pref }) => {
    if (!card.addresses) card.addresses = {};
    const adrParts = splitValue(escaped, ";");
    const key = nextValueKey(card.addresses, "a");
    if (!key) return;
    const [postOfficeBox, extended, street, locality, region, postcode, country] = adrParts;
    // The flat fields have no place for a PO box or a second address line.
    const more = [
      ...(extended ? [{ kind: "apartment", value: extended }] : []),
      ...(postOfficeBox ? [{ kind: "postOfficeBox", value: postOfficeBox }] : []),
    ];
    const parts = { street: street || "", locality: locality || "", region: region || "", postcode: postcode || "", country: country || "" };
    card.addresses[key] = {
      ...(more.length > 0
        ? { components: partsToComponents(parts, more, undefined, params.CC), isOrdered: true, defaultSeparator: ", " }
        : {
          street: street || undefined,
          locality: locality || undefined,
          region: region || undefined,
          postcode: postcode || undefined,
          country: country || undefined,
        }),
      // vCard 4.0 (RFC 9554 §3.2): CC param carries ISO country code,
      // and LABEL/GEO/TZ params attach directly to the ADR.
      countryCode: params.CC || undefined,
      fullAddress: params.LABEL || undefined,
      coordinates: params.GEO ? stripUriScheme(params.GEO, "geo") : undefined,
      timeZone: params.TZ || undefined,
      contexts: typeToContext(params.TYPE),
      label: params["X-ABLABEL"] || undefined,
      pref,
    };
  },
  LABEL: ({ card }, { val, params }) => {
    // Mailing label (v2.1/3.0) - store as fullAddress on last/new address
    if (!card.addresses) card.addresses = {};
    const addrKeys = Object.keys(card.addresses);
    if (addrKeys.length > 0) {
      const lastKey = addrKeys[addrKeys.length - 1];
      card.addresses[lastKey].fullAddress = val;
    } else {
      card.addresses.a0 = { fullAddress: val, contexts: typeToContext(params.TYPE) };
    }
  },
  // Store top-level GEO and TZ on the first address when ADR did not carry them.
  GEO: ({ card }, { val }) => {
    const addr = firstAddress(card);
    if (!addr.coordinates) addr.coordinates = val;
  },
  TZ: ({ card }, { val }) => {
    const addr = firstAddress(card);
    if (!addr.timeZone) addr.timeZone = val;
  },
};

function addPersonalInfo({ card }: CardDraft, { propName, val, params }: PropertyValue): void {
  if (!card.personalInfo) card.personalInfo = {};
  const key = nextValueKey(card.personalInfo, "i");
  if (!key) return;
  const kind = propName.toLowerCase() as "expertise" | "hobby" | "interest";
  const rawLevel = params.LEVEL?.toLowerCase();
  // RFC 6715 levels: expertise uses beginner/average/expert; hobby/
  // interest use high/medium/low. Normalize all into JSContact's
  // high/medium/low triplet.
  const levelMap: Record<string, "high" | "medium" | "low"> = {
    beginner: "low", average: "medium", expert: "high",
    low: "low", medium: "medium", high: "high",
  };
  const level = rawLevel && Object.hasOwn(levelMap, rawLevel) ? levelMap[rawLevel] : undefined;
  card.personalInfo[key] = { kind, value: val, level };
}

function addTitle(card: ContactCard, name: string, kind: "title" | "role"): void {
  if (!card.titles) card.titles = {};
  const key = nextValueKey(card.titles, "t");
  if (!key) return;
  card.titles[key] = { name, kind };
}

const WORK_PROPERTIES: Record<string, PropertyHandler> = {
  ORG: ({ card }, { escaped }) => {
    if (!card.organizations) card.organizations = {};
    // ";Sales" is a department without an organization name.
    const [name, ...units] = splitValue(escaped, ";");
    const key = nextValueKey(card.organizations, "o");
    if (!key) return;
    card.organizations[key] = {
      name: name || undefined,
      units: units.filter(Boolean).map(u => ({ name: u })),
    };
  },
  TITLE: ({ card }, { val }) => addTitle(card, val, "title"),
  ROLE: ({ card }, { val }) => addTitle(card, val, "role"),
  // ---- RFC 6715 (EXPERTISE / HOBBY / INTEREST / ORG-DIRECTORY) ----
  EXPERTISE: addPersonalInfo,
  HOBBY: addPersonalInfo,
  INTEREST: addPersonalInfo,
  "ORG-DIRECTORY": ({ card }, { val, params }) => {
    // RFC 6715 §2.4 - directory URI for the contact's organization.
    if (!card.directories) card.directories = {};
    const key = nextValueKey(card.directories, "d");
    if (!key) return;
    card.directories[key] = {
      uri: val,
      kind: "directory",
      mediaType: params.MEDIATYPE || undefined,
    };
  },
};

const DATE_PROPERTIES: Record<string, PropertyHandler> = {
  BDAY: ({ card }, { val, params }) => addAnniversary(card, "birth", val, params),
  // RFC 6474 §2.1. Stash the location and attach to the birth
  // anniversary at the end of buildContact, since BDAY may appear
  // either before or after BIRTHPLACE in the vCard.
  BIRTHPLACE: (draft, { val }) => { draft.birthPlace = val; },
  ANNIVERSARY: ({ card }, { val, params }) => addAnniversary(card, "wedding", val, params),
  "X-ANNIVERSARY": ({ card }, { val, params }) => addAnniversary(card, "wedding", val, params),
  DEATHDATE: ({ card }, { val, params }) => addAnniversary(card, "death", val, params),
  "X-DEATHDATE": ({ card }, { val, params }) => addAnniversary(card, "death", val, params),
  // RFC 6474 §2.2.
  DEATHPLACE: (draft, { val }) => { draft.deathPlace = val; },
  // Apple custom date. The label ("Anniversary", "Birthday", or a
  // user-defined string) arrives via the group's X-ABLABEL sibling.
  "X-ABDATE": ({ card }, { val, params }) =>
    addAnniversary(card, anniversaryKindFromLabel(params["X-ABLABEL"]), val, params),
};

const IMAGE_FORMATS = /^(JPEG|JPG|PNG|GIF|WEBP|HEIC|BMP|SVG)$/i;

const MEDIA_PROPERTIES: Record<string, PropertyHandler> = {
  PHOTO: ({ card }, value) => addMedia(card, "photo", value, IMAGE_FORMATS, "image", "image/jpeg"),
  LOGO: ({ card }, value) => addMedia(card, "logo", value, IMAGE_FORMATS, "image", "image/png"),
  SOUND: ({ card }, value) => addMedia(card, "sound", value, /^(OGG|MP3|WAV|AAC|FLAC)$/i, "audio", "audio/ogg"),
};

const SPEAK_TO_AS_PROPERTIES: Record<string, PropertyHandler> = {
  GENDER: ({ card }, { escaped }) => {
    // vCard 4.0 §6.2.7: sex-component[;identity-component]. We map the
    // sex letter to JSContact's grammaticalGender and stuff the free-
    // form identity into pronouns (a coarse approximation; RFC 9554's
    // PRONOUNS / GRAMGENDER, handled below, are preferred when present).
    const gParts = splitValue(escaped, ";");
    const sexCode = gParts[0]?.toUpperCase();
    const identityText = gParts[1];
    if (sexCode || identityText) {
      if (!card.speakToAs) card.speakToAs = {};
      if (sexCode) {
        card.speakToAs.grammaticalGender = vcardSexToGrammaticalGender(sexCode);
      }
      if (identityText) {
        if (!card.speakToAs.pronouns) card.speakToAs.pronouns = {};
        const key = nextValueKey(card.speakToAs.pronouns, "p");
        if (key) card.speakToAs.pronouns[key] = { pronouns: identityText };
      }
    }
  },
  // RFC 9554 §3.4 - grammatical gender (animate/common/feminine/masculine/neuter).
  GRAMGENDER: ({ card }, { val }) => {
    if (!card.speakToAs) card.speakToAs = {};
    card.speakToAs.grammaticalGender = val.toLowerCase();
  },
  PRONOUNS: ({ card }, { val, params, pref }) => {
    // RFC 9554 §3.5 - free-form pronouns. May appear multiple times.
    if (!card.speakToAs) card.speakToAs = {};
    if (!card.speakToAs.pronouns) card.speakToAs.pronouns = {};
    const key = nextValueKey(card.speakToAs.pronouns, "p");
    if (!key) return;
    card.speakToAs.pronouns[key] = {
      pronouns: val,
      pref,
      contexts: typeToContext(params.TYPE),
    };
  },
  "X-GENDER": ({ card }, { val }) => {
    // Outlook / Android write a word ("Male", "weiblich") where vCard
    // 4.0's GENDER uses a single letter.
    const g = val.trim().toLowerCase();
    const mapped = g.startsWith("m") ? "masculine"
      : g.startsWith("f") || g.startsWith("w") ? "feminine"
      : g.startsWith("o") ? "other"
      : undefined;
    if (mapped) {
      if (!card.speakToAs) card.speakToAs = {};
      card.speakToAs.grammaticalGender = mapped;
    }
  },
};

const RELATION_PROPERTIES: Record<string, PropertyHandler> = {
  RELATED: ({ card }, { val, params }) => {
    if (!card.relatedTo) card.relatedTo = {};
    // RFC 6350 §6.6.6: TYPE may be a comma-separated list (or
    // multi-valued via repeated params); convert to relation map.
    const relation: Record<string, boolean> = {};
    if (params.TYPE) {
      for (const t of params.TYPE.split(",")) {
        const norm = t.trim().toLowerCase();
        if (norm && norm !== "pref") relation[norm] = true;
      }
    }
    card.relatedTo[val] = { relation: Object.keys(relation).length > 0 ? relation : undefined };
  },
  "X-ABRELATEDNAMES": ({ card }, { val, params }) => addRelation(card, val, relationFromLabel(params["X-ABLABEL"] || "")),
  "X-SPOUSE": ({ card }, { propName, val }) => addRelation(card, val, relationFromLabel(propName.substring(2))),
  "X-MANAGER": ({ card }, { propName, val }) => addRelation(card, val, relationFromLabel(propName.substring(2))),
  "X-ASSISTANT": ({ card }, { propName, val }) => addRelation(card, val, relationFromLabel(propName.substring(2))),
};

const CARD_PROPERTIES: Record<string, PropertyHandler> = {
  UID: ({ card }, { val }) => { card.uid = val; },
  KIND: ({ card }, { val }) => {
    // RFC 6350 §6.1.4 plus RFC 6473 (application).
    const k = val.toLowerCase();
    if (k === "group" || k === "individual" || k === "org" ||
        k === "location" || k === "device" || k === "application") {
      card.kind = k;
    }
  },
  MEMBER: ({ card }, { val }) => {
    if (!card.members) card.members = {};
    const memberUri = val.startsWith("urn:uuid:") ? val.substring(9) : val;
    card.members[memberUri] = true;
  },
  NOTE: ({ card }, { val }) => {
    addNote(card, val);
  },
  CATEGORIES: ({ card }, { escaped }) => {
    if (!card.keywords) card.keywords = {};
    const cats = splitValue(escaped, ",").map(c => c.trim()).filter(Boolean);
    for (const cat of cats) {
      card.keywords[cat] = true;
    }
  },
  PRODID: ({ card }, { val }) => { card.prodId = val; },
  REV: ({ card }, { val }) => { card.updated = val; },
  CALURI: ({ card }, { val }) => { card.calendarUri = val; },
  CALADRURI: ({ card }, { val }) => { card.schedulingUri = val; },
  FBURL: ({ card }, { val }) => { card.freeBusyUri = val; },
  SOURCE: ({ card }, { val }) => { card.source = val; },
  // ---- RFC 9554 vCard 4.0 extensions ----
  CREATED: ({ card }, { val }) => { card.created = val; },
  "X-ANDROID-CUSTOM": ({ card }, { escaped, params }) => {
    // Android's catch-all for fields vCard has no property for:
    //   vnd.android.cursor.item/<kind>;<value>;<type>;;;…
    const parts = splitValue(escaped, ";");
    const mime = (parts[0] || "").toLowerCase();
    const kind = mime.substring(mime.lastIndexOf("/") + 1);
    const value = parts[1] || "";
    if (!value) return;
    if (kind === "nickname") {
      addNickname(card, value);
    } else if (kind === "contact_event") {
      addAnniversary(card, androidEventKind(parts[2]), value, params);
    } else if (kind === "relation") {
      addRelation(card, value, androidRelation(parts[2]));
    }
  },
};

// Property names are upper case, so none can be taken for a key that every
// object inherits ("constructor", "__proto__").
const PROPERTY_HANDLERS = new Map<string, PropertyHandler>(Object.entries({
  ...NAME_PROPERTIES,
  ...CONTACT_PROPERTIES,
  ...ADDRESS_PROPERTIES,
  ...WORK_PROPERTIES,
  ...DATE_PROPERTIES,
  ...MEDIA_PROPERTIES,
  ...SPEAK_TO_AS_PROPERTIES,
  ...RELATION_PROPERTIES,
  ...CARD_PROPERTIES,
}));

/**
 * Attach BIRTHPLACE/DEATHPLACE to the matching anniversary, creating an
 * anniversary entry if no BDAY/DEATHDATE was present.
 */
/** A place without its date goes into the notes: an anniversary needs a date, and the server refuses one without. */
function attachPlaces(card: ContactCard, birthPlace: string | undefined, deathPlace: string | undefined): void {
  const attach = (kind: "birth" | "death", label: string, place: string) => {
    const entry = Object.values(card.anniversaries ?? {}).find(a => a.kind === kind);
    if (entry) entry.place = { fullAddress: place };
    else addNote(card, `${label}: ${place}`);
  };
  if (birthPlace) attach("birth", "Birthplace", birthPlace);
  if (deathPlace) attach("death", "Place of death", deathPlace);
}

function buildContact(raw: Map<string, string[]>): ContactCard | null {
  const id = `import-${generateUUID()}`;
  const draft: CardDraft = { card: { id, addressBookIds: {} } };
  const { card } = draft;

  for (const [fullKey, values] of raw) {
    // splitRespectingQuotes so a quoted param value containing ";" survives.
    const segments = splitRespectingQuotes(fullKey, ";");
    const propName = (segments.shift() || "").toUpperCase();
    const paramStr = segments.join(";");
    const params = parseParams(paramStr);
    const pref = parsePrefParam(params);

    const isQuotedPrintable = params.ENCODING?.toUpperCase() === "QUOTED-PRINTABLE";
    const handler = PROPERTY_HANDLERS.get(propName);
    const service = Object.hasOwn(X_ONLINE_SERVICES, propName) ? X_ONLINE_SERVICES[propName] : undefined;

    for (const rawValue of values) {
      const escaped = isQuotedPrintable
        ? decodeQuotedPrintable(rawValue, params.CHARSET)
        : rawValue;
      const val = decodeValue(escaped);
      if (handler) handler(draft, { propName, val, escaped, rawValue, params, pref });
      else if (service) addOnlineService(card, val, service, params, pref);
    }
  }

  attachPlaces(card, draft.birthPlace, draft.deathPlace);

  // RFC 9553 has no dedicated "maiden name" kind; surname2 is the closest
  // fit and is what the birth name occupies in a two-surname model.
  if (draft.maidenName) {
    if (!card.name) card.name = { components: [], isOrdered: true };
    if (!card.name.components) card.name.components = [];
    if (!card.name.components.some(c => c.kind === "surname2")) {
      card.name.components.push({ kind: "surname2", value: draft.maidenName });
    }
  }

  const hasName = card.name && (card.name.components?.length ?? 0) > 0 || !!card.name?.full;
  const hasEmail = card.emails && Object.keys(card.emails).length > 0;
  // An organization name identifies the card just as well as a personal name.
  const hasOrg = !!Object.values(card.organizations || {})[0]?.name;
  if (!hasName && !hasEmail && !hasOrg && card.kind !== "group") return null;

  return card;
}
