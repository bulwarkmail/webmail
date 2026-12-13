import type { ContactCard, NameComponent, ContactOnlineService } from "@/lib/jmap/types";
import { generateUUID } from "@/lib/utils";
import {
  decodeAppleLabel, decodeQuotedPrintable, decodeValue, encodeParamValue, findValueColon, joinQpSoftBreaks,
  parseParams, parsePrefParam, splitGroupPrefix, splitRespectingQuotes, stripUriScheme, unfoldLines,
} from "./syntax";
import {
  ANDROID_EVENT_KINDS, ANDROID_RELATION_TYPES, X_ONLINE_SERVICES, anniversaryKindFromLabel, relationFromLabel,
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
function collapseProperties(entries: RawProperty[]): Record<string, string[]> {
  const groupLabels = new Map<string, string>();
  for (const entry of entries) {
    if (!entry.group) continue;
    const propName = (splitRespectingQuotes(entry.key, ";")[0] || "").toUpperCase();
    if (propName === "X-ABLABEL") {
      groupLabels.set(entry.group, decodeAppleLabel(decodeValue(entry.value)));
    }
  }

  const raw: Record<string, string[]> = {};
  for (const entry of entries) {
    let key = entry.key;
    const label = entry.group ? groupLabels.get(entry.group) : undefined;
    if (label && !/(^|;)X-ABLABEL=/i.test(key)) {
      key += `;X-ABLABEL="${encodeParamValue(label)}"`;
    }
    if (!raw[key]) raw[key] = [];
    raw[key].push(entry.value);
  }
  return raw;
}

export function parseVCard(vcfString: string): ContactCard[] {
  const text = unfoldLines(vcfString);
  const lines = joinQpSoftBreaks(text.split("\n"));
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

function buildContact(raw: Record<string, string[]>): ContactCard | null {
  const id = `import-${generateUUID()}`;
  const card: ContactCard = { id, addressBookIds: {} };
  // Deferred BIRTHPLACE/DEATHPLACE values - attach to anniversary at end,
  // because the BDAY/DEATHDATE entry may appear in any order.
  let birthPlace: string | undefined;
  let deathPlace: string | undefined;
  // Deferred too: X-MAIDENNAME may precede the N property it belongs to.
  let maidenName: string | undefined;

  const addAnniversary = (
    kind: "birth" | "death" | "wedding" | "other",
    rawDate: string,
    params: Record<string, string>
  ) => {
    const date = parseVcardDate(rawDate, params);
    // A date we can't structure would be rejected by the server, so skip it
    // rather than poison the whole card.
    if (!date) return;
    if (!card.anniversaries) card.anniversaries = {};
    card.anniversaries[`a${Object.keys(card.anniversaries).length}`] = { kind, date };
  };

  const addRelation = (name: string, relation: string | undefined) => {
    if (!name) return;
    if (!card.relatedTo) card.relatedTo = {};
    card.relatedTo[name] = { relation: relation ? { [relation]: true } : undefined };
  };

  const addOnlineService = (
    uri: string,
    service: string,
    params: Record<string, string>,
    pref: number | undefined
  ) => {
    if (!card.onlineServices) card.onlineServices = {};
    const idx = Object.keys(card.onlineServices).length;
    const svc: ContactOnlineService = { uri, service, pref, contexts: typeToContext(params.TYPE) };
    // A bare handle is not a URI; RFC 9553 keeps those in `user`.
    if (!/^[a-z][a-z0-9+.-]*:/i.test(uri)) svc.user = uri;
    if (params["X-ABLABEL"]) svc.label = params["X-ABLABEL"];
    card.onlineServices[`u${idx}`] = svc;
  };

  for (const [fullKey, values] of Object.entries(raw)) {
    // splitRespectingQuotes so a quoted param value containing ";" survives.
    const segments = splitRespectingQuotes(fullKey, ";");
    const propName = (segments.shift() || "").toUpperCase();
    const paramStr = segments.join(";");
    const params = parseParams(paramStr);
    const pref = parsePrefParam(params);

    const isQuotedPrintable = params.ENCODING?.toUpperCase() === "QUOTED-PRINTABLE";

    for (const rawValue of values) {
      const decoded = isQuotedPrintable
        ? decodeQuotedPrintable(rawValue, params.CHARSET)
        : rawValue;
      const val = decodeValue(decoded);

      switch (propName) {
        case "FN":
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
          break;

        case "N": {
          // vCard N: family;given;additional;prefix;suffix  (RFC 6350 §6.2.2)
          // Mapped to JSContact-standard kinds (RFC 9553 §2.2.1):
          //   prefix→title, additional→given2, suffix→generation.
          // Pushed in natural display order so `isOrdered: true` renders correctly.
          const nParts = val.split(";");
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
          break;
        }

        case "EMAIL": {
          if (!card.emails) card.emails = {};
          const idx = Object.keys(card.emails).length;
          card.emails[`e${idx}`] = {
            address: stripUriScheme(val, "mailto"),
            contexts: typeToContext(params.TYPE),
            label: params["X-ABLABEL"] || undefined,
            pref,
          };
          break;
        }

        case "TEL": {
          if (!card.phones) card.phones = {};
          const idx = Object.keys(card.phones).length;
          card.phones[`p${idx}`] = {
            // vCard 4.0 TEL is a URI value (RFC 6350 §6.4.1); strip the
            // "tel:" scheme for storage as a bare number.
            number: stripUriScheme(val, "tel"),
            contexts: typeToContext(params.TYPE),
            features: typeToPhoneFeatures(params.TYPE),
            label: params["X-ABLABEL"] || undefined,
            pref,
          };
          break;
        }

        case "ORG": {
          if (!card.organizations) card.organizations = {};
          const orgParts = val.split(";").filter(Boolean);
          const idx = Object.keys(card.organizations).length;
          card.organizations[`o${idx}`] = {
            name: orgParts[0],
            units: orgParts.slice(1).map(u => ({ name: u })),
          };
          break;
        }

        case "ADR": {
          if (!card.addresses) card.addresses = {};
          const adrParts = val.split(";");
          const idx = Object.keys(card.addresses).length;
          card.addresses[`a${idx}`] = {
            street: adrParts[2] || undefined,
            locality: adrParts[3] || undefined,
            region: adrParts[4] || undefined,
            postcode: adrParts[5] || undefined,
            country: adrParts[6] || undefined,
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
          break;
        }

        case "NOTE": {
          if (!card.notes) card.notes = {};
          const idx = Object.keys(card.notes).length;
          card.notes[`n${idx}`] = { note: val };
          break;
        }

        case "NICKNAME": {
          if (!card.nicknames) card.nicknames = {};
          card.nicknames[`n${Object.keys(card.nicknames).length}`] = { name: val };
          break;
        }

        case "UID":
          card.uid = val;
          break;

        case "KIND": {
          // RFC 6350 §6.1.4 plus RFC 6473 (application).
          const k = val.toLowerCase();
          if (k === "group" || k === "individual" || k === "org" ||
              k === "location" || k === "device" || k === "application") {
            card.kind = k;
          }
          break;
        }

        case "MEMBER": {
          if (!card.members) card.members = {};
          const memberUri = val.startsWith("urn:uuid:") ? val.substring(9) : val;
          card.members[memberUri] = true;
          break;
        }

        case "PHOTO": {
          if (!card.media) card.media = {};
          const idx = Object.keys(card.media).length;
          const encoding = params.ENCODING?.toUpperCase();
          // vCard 4.0 uses MEDIATYPE; 3.0 reuses TYPE for the image kind.
          const mediaType = params.MEDIATYPE || (params.TYPE && params.TYPE.includes("/") ? params.TYPE : (params.TYPE && /^(JPEG|JPG|PNG|GIF|WEBP|HEIC|BMP|SVG)$/i.test(params.TYPE) ? params.TYPE : "")) || "";
          if (encoding === "B" || encoding === "BASE64") {
            // Inline base64 photo - construct a data URI
            const mime = mediaType.includes("/") ? mediaType : mediaType ? `image/${mediaType.toLowerCase()}` : "image/jpeg";
            card.media[`m${idx}`] = {
              kind: "photo",
              uri: `data:${mime};base64,${rawValue}`,
              mediaType: mime,
            };
          } else if (val.startsWith("data:") || val.startsWith("http://") || val.startsWith("https://")) {
            // vCard 4.0 URI value (data URI or URL) - no ENCODING param.
            card.media[`m${idx}`] = {
              kind: "photo",
              uri: val,
              mediaType: mediaType.includes("/") ? mediaType : undefined,
            };
          }
          break;
        }

        case "TITLE": {
          if (!card.titles) card.titles = {};
          const idx = Object.keys(card.titles).length;
          card.titles[`t${idx}`] = { name: val, kind: "title" };
          break;
        }

        case "ROLE": {
          if (!card.titles) card.titles = {};
          const idx = Object.keys(card.titles).length;
          card.titles[`t${idx}`] = { name: val, kind: "role" };
          break;
        }

        case "URL": {
          if (!card.onlineServices) card.onlineServices = {};
          const idx = Object.keys(card.onlineServices).length;
          card.onlineServices[`u${idx}`] = {
            uri: val,
            contexts: typeToContext(params.TYPE),
            label: params["X-ABLABEL"] ||
              (params.TYPE?.toLowerCase() === "home" || params.TYPE?.toLowerCase() === "work" ? undefined : params.TYPE),
            pref,
          };
          break;
        }

        case "IMPP":
        case "X-SOCIALPROFILE":
        case "SOCIALPROFILE": {
          // RFC 9554 §3.7 introduces SOCIALPROFILE; treat the same as IMPP/X-SOCIALPROFILE.
          if (!card.onlineServices) card.onlineServices = {};
          const idx = Object.keys(card.onlineServices).length;
          const svc: ContactOnlineService = {
            uri: val,
            contexts: typeToContext(params.TYPE),
            pref,
          };
          if (params["X-SERVICE-TYPE"]) {
            svc.service = params["X-SERVICE-TYPE"];
          } else if (params.SERVICE) {
            svc.service = params.SERVICE;
          } else if ((propName === "X-SOCIALPROFILE" || propName === "SOCIALPROFILE") && params.TYPE) {
            const typeVal = params.TYPE.toLowerCase();
            if (typeVal !== "work" && typeVal !== "home") {
              svc.service = params.TYPE;
            }
          }
          if (params["X-USER"]) svc.user = params["X-USER"];
          if (params["X-ABLABEL"]) svc.label = params["X-ABLABEL"];
          card.onlineServices[`u${idx}`] = svc;
          break;
        }

        case "BDAY": {
          addAnniversary("birth", val, params);
          break;
        }

        case "BIRTHPLACE": {
          // RFC 6474 §2.1. Stash the location and attach to the birth
          // anniversary at the end of buildContact, since BDAY may appear
          // either before or after BIRTHPLACE in the vCard.
          birthPlace = val;
          break;
        }

        case "ANNIVERSARY":
        case "X-ANNIVERSARY": {
          addAnniversary("wedding", val, params);
          break;
        }

        case "DEATHDATE":
        case "X-DEATHDATE": {
          addAnniversary("death", val, params);
          break;
        }

        case "DEATHPLACE": {
          // RFC 6474 §2.2.
          deathPlace = val;
          break;
        }

        case "CATEGORIES": {
          if (!card.keywords) card.keywords = {};
          const cats = val.split(",").map(c => c.trim()).filter(Boolean);
          for (const cat of cats) {
            card.keywords[cat] = true;
          }
          break;
        }

        case "KEY": {
          if (!card.cryptoKeys) card.cryptoKeys = {};
          const idx = Object.keys(card.cryptoKeys).length;
          card.cryptoKeys[`k${idx}`] = {
            uri: val,
            mediaType: params.MEDIATYPE || (params.TYPE && params.TYPE.includes("/") ? params.TYPE : undefined),
            contexts: typeToContext(params.TYPE),
          };
          break;
        }

        case "RELATED": {
          if (!card.relatedTo) card.relatedTo = {};
          // RFC 6350 §6.6.6: TYPE may be a comma-separated list (or
          // multi-valued via repeated params); convert to relation map.
          const relation: Record<string, boolean> = {};
          if (params.TYPE) {
            for (const t of params.TYPE.split(",")) {
              const norm = t.trim().toLowerCase();
              if (norm) relation[norm] = true;
            }
          }
          card.relatedTo[val] = { relation: Object.keys(relation).length > 0 ? relation : undefined };
          break;
        }

        case "LANG": {
          if (!card.preferredLanguages) card.preferredLanguages = {};
          const idx = Object.keys(card.preferredLanguages).length;
          card.preferredLanguages[`l${idx}`] = {
            language: val,
            contexts: typeToContext(params.TYPE),
            pref,
          };
          break;
        }

        case "PRODID":
          card.prodId = val;
          break;

        case "REV":
          card.updated = val;
          break;

        case "GEO": {
          // Store GEO as coordinates on the first address, or create one
          if (!card.addresses) card.addresses = {};
          if (Object.keys(card.addresses).length === 0) {
            card.addresses.a0 = { coordinates: val };
          } else {
            const firstKey = Object.keys(card.addresses)[0];
            card.addresses[firstKey].coordinates = val;
          }
          break;
        }

        case "TZ": {
          if (!card.addresses) card.addresses = {};
          if (Object.keys(card.addresses).length === 0) {
            card.addresses.a0 = { timeZone: val };
          } else {
            const firstKey = Object.keys(card.addresses)[0];
            card.addresses[firstKey].timeZone = val;
          }
          break;
        }

        case "GENDER": {
          // vCard 4.0 §6.2.7: sex-component[;identity-component]. We map the
          // sex letter to JSContact's grammaticalGender and stuff the free-
          // form identity into pronouns (a coarse approximation; RFC 9554's
          // PRONOUNS / GRAMGENDER, handled below, are preferred when present).
          const gParts = val.split(";");
          const sexCode = gParts[0]?.toUpperCase();
          const identityText = gParts[1];
          if (sexCode || identityText) {
            if (!card.speakToAs) card.speakToAs = {};
            if (sexCode) {
              card.speakToAs.grammaticalGender = vcardSexToGrammaticalGender(sexCode);
            }
            if (identityText) {
              if (!card.speakToAs.pronouns) card.speakToAs.pronouns = {};
              const pkey = `p${Object.keys(card.speakToAs.pronouns).length}`;
              card.speakToAs.pronouns[pkey] = { pronouns: identityText };
            }
          }
          break;
        }

        case "LOGO": {
          if (!card.media) card.media = {};
          const idx = Object.keys(card.media).length;
          const encoding = params.ENCODING?.toUpperCase();
          // Prefer MEDIATYPE (vCard 4.0); fall back to TYPE only when it's a
          // MIME type or a known image format token (vCard 3.0 idiom).
          const mediaType = params.MEDIATYPE || (params.TYPE && (params.TYPE.includes("/") || /^(JPEG|JPG|PNG|GIF|WEBP|SVG)$/i.test(params.TYPE)) ? params.TYPE : "");
          if (encoding === "B" || encoding === "BASE64") {
            const mime = mediaType.includes("/") ? mediaType : mediaType ? `image/${mediaType.toLowerCase()}` : "image/png";
            card.media[`m${idx}`] = {
              kind: "logo",
              uri: `data:${mime};base64,${rawValue}`,
              mediaType: mime,
            };
          } else if (val.startsWith("data:") || val.startsWith("http://") || val.startsWith("https://")) {
            card.media[`m${idx}`] = {
              kind: "logo",
              uri: val,
              mediaType: mediaType.includes("/") ? mediaType : undefined,
            };
          }
          break;
        }

        case "SOUND": {
          if (!card.media) card.media = {};
          const idx = Object.keys(card.media).length;
          const encoding = params.ENCODING?.toUpperCase();
          const mediaType = params.MEDIATYPE || (params.TYPE && (params.TYPE.includes("/") || /^(OGG|MP3|WAV|AAC|FLAC)$/i.test(params.TYPE)) ? params.TYPE : "");
          if (encoding === "B" || encoding === "BASE64") {
            const mime = mediaType.includes("/") ? mediaType : mediaType ? `audio/${mediaType.toLowerCase()}` : "audio/ogg";
            card.media[`m${idx}`] = {
              kind: "sound",
              uri: `data:${mime};base64,${rawValue}`,
              mediaType: mime,
            };
          } else if (val.startsWith("data:") || val.startsWith("http://") || val.startsWith("https://")) {
            card.media[`m${idx}`] = {
              kind: "sound",
              uri: val,
              mediaType: mediaType.includes("/") ? mediaType : undefined,
            };
          }
          break;
        }

        case "LABEL": {
          // Mailing label (v2.1/3.0) - store as fullAddress on last/new address
          if (!card.addresses) card.addresses = {};
          const addrKeys = Object.keys(card.addresses);
          if (addrKeys.length > 0) {
            const lastKey = addrKeys[addrKeys.length - 1];
            card.addresses[lastKey].fullAddress = val;
          } else {
            card.addresses.a0 = { fullAddress: val, contexts: typeToContext(params.TYPE) };
          }
          break;
        }

        case "CALURI":
          card.calendarUri = val;
          break;

        case "CALADRURI":
          card.schedulingUri = val;
          break;

        case "FBURL":
          card.freeBusyUri = val;
          break;

        case "SOURCE":
          card.source = val;
          break;

        // ---- RFC 6715 (EXPERTISE / HOBBY / INTEREST / ORG-DIRECTORY) ----
        case "EXPERTISE":
        case "HOBBY":
        case "INTEREST": {
          if (!card.personalInfo) card.personalInfo = {};
          const idx = Object.keys(card.personalInfo).length;
          const kind = propName.toLowerCase() as "expertise" | "hobby" | "interest";
          const rawLevel = params.LEVEL?.toLowerCase();
          // RFC 6715 levels: expertise uses beginner/average/expert; hobby/
          // interest use high/medium/low. Normalize all into JSContact's
          // high/medium/low triplet.
          const levelMap: Record<string, "high" | "medium" | "low"> = {
            beginner: "low", average: "medium", expert: "high",
            low: "low", medium: "medium", high: "high",
          };
          const level = rawLevel ? levelMap[rawLevel] : undefined;
          card.personalInfo[`i${idx}`] = { kind, value: val, level };
          break;
        }

        case "ORG-DIRECTORY": {
          // RFC 6715 §2.4 - directory URI for the contact's organization.
          if (!card.directories) card.directories = {};
          const idx = Object.keys(card.directories).length;
          card.directories[`d${idx}`] = {
            uri: val,
            kind: "directory",
            mediaType: params.MEDIATYPE || undefined,
          };
          break;
        }

        // ---- RFC 8605 (CONTACT-URI) ----
        case "CONTACT-URI": {
          if (!card.links) card.links = {};
          const idx = Object.keys(card.links).length;
          card.links[`l${idx}`] = {
            uri: val,
            kind: "contact",
            pref,
          };
          break;
        }

        // ---- RFC 9554 vCard 4.0 extensions ----
        case "CREATED":
          card.created = val;
          break;

        case "GRAMGENDER": {
          // RFC 9554 §3.4 - grammatical gender (animate/common/feminine/masculine/neuter).
          if (!card.speakToAs) card.speakToAs = {};
          card.speakToAs.grammaticalGender = val.toLowerCase();
          break;
        }

        case "PRONOUNS": {
          // RFC 9554 §3.5 - free-form pronouns. May appear multiple times.
          if (!card.speakToAs) card.speakToAs = {};
          if (!card.speakToAs.pronouns) card.speakToAs.pronouns = {};
          const pkey = `p${Object.keys(card.speakToAs.pronouns).length}`;
          card.speakToAs.pronouns[pkey] = {
            pronouns: val,
            pref,
            contexts: typeToContext(params.TYPE),
          };
          break;
        }

        // ---- Common vendor extensions ----
        case "X-ABDATE": {
          // Apple custom date. The label ("Anniversary", "Birthday", or a
          // user-defined string) arrives via the group's X-ABLABEL sibling.
          addAnniversary(anniversaryKindFromLabel(params["X-ABLABEL"]), val, params);
          break;
        }

        case "X-ABRELATEDNAMES": {
          addRelation(val, relationFromLabel(params["X-ABLABEL"] || ""));
          break;
        }

        case "X-SPOUSE":
        case "X-MANAGER":
        case "X-ASSISTANT": {
          addRelation(val, relationFromLabel(propName.substring(2)));
          break;
        }

        case "X-MAIDENNAME":
        case "X-BIRTHNAME": {
          maidenName = val;
          break;
        }

        case "X-GENDER": {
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
          break;
        }

        case "X-ANDROID-CUSTOM": {
          // Android's catch-all for fields vCard has no property for:
          //   vnd.android.cursor.item/<kind>;<value>;<type>;;;…
          const parts = val.split(";");
          const mime = (parts[0] || "").toLowerCase();
          const kind = mime.substring(mime.lastIndexOf("/") + 1);
          const value = parts[1] || "";
          if (!value) break;
          if (kind === "nickname") {
            if (!card.nicknames) card.nicknames = {};
            card.nicknames[`n${Object.keys(card.nicknames).length}`] = { name: value };
          } else if (kind === "contact_event") {
            addAnniversary(ANDROID_EVENT_KINDS[parts[2]] || "other", value, params);
          } else if (kind === "relation") {
            addRelation(value, relationFromLabel(ANDROID_RELATION_TYPES[parts[2]] || ""));
          }
          break;
        }

        // Silently swallow purely structural / sync metadata properties so
        // they don't appear in any catch-all default.
        case "VERSION":
        case "XML":
        case "CLIENTPIDMAP":
        case "X-ABLABEL":
          break;

        default: {
          const service = X_ONLINE_SERVICES[propName];
          if (service) addOnlineService(val, service, params, pref);
          break;
        }
      }
    }
  }

  // Attach BIRTHPLACE/DEATHPLACE to the matching anniversary, creating an
  // anniversary entry if no BDAY/DEATHDATE was present.
  if (birthPlace || deathPlace) {
    if (!card.anniversaries) card.anniversaries = {};
    if (birthPlace) {
      let birth = Object.values(card.anniversaries).find(a => a.kind === "birth");
      if (!birth) {
        card.anniversaries.a0 = { kind: "birth", date: "" };
        birth = card.anniversaries.a0;
      }
      birth.place = { fullAddress: birthPlace };
    }
    if (deathPlace) {
      let death = Object.values(card.anniversaries).find(a => a.kind === "death");
      if (!death) {
        const key = `a${Object.keys(card.anniversaries).length}`;
        card.anniversaries[key] = { kind: "death", date: "" };
        death = card.anniversaries[key];
      }
      death.place = { fullAddress: deathPlace };
    }
  }

  // RFC 9553 has no dedicated "maiden name" kind; surname2 is the closest
  // fit and is what the birth name occupies in a two-surname model.
  if (maidenName) {
    if (!card.name) card.name = { components: [], isOrdered: true };
    if (!card.name.components) card.name.components = [];
    if (!card.name.components.some(c => c.kind === "surname2")) {
      card.name.components.push({ kind: "surname2", value: maidenName });
    }
  }

  const hasName = card.name && (card.name.components?.length ?? 0) > 0 || !!card.name?.full;
  const hasEmail = card.emails && Object.keys(card.emails).length > 0;
  // An organization name identifies the card just as well as a personal name.
  const hasOrg = !!Object.values(card.organizations || {})[0]?.name;
  if (!hasName && !hasEmail && !hasOrg && card.kind !== "group") return null;

  return card;
}
