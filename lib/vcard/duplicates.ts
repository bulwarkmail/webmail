import { hasStandInName } from "@/lib/contacts/card-name";
import { bareUid } from "@/lib/contacts/merge";
import { anniversaryDateToString } from "@/lib/vcard/dates";
import type { ContactCard } from "@/lib/jmap/types";

const plain = (value: string | undefined) => (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();

const addressesOf = (card: ContactCard) =>
  Object.values(card.emails ?? {}).map((e) => plain(e.address)).filter(Boolean);

/** The words of a name in alphabetical order: a server may keep only its parts, or only the whole. */
function nameOf(card: ContactCard): string {
  // An organization standing in for the name isn't one: the same card may be stored without it.
  if (hasStandInName(card)) return "";
  const parts = (card.name?.components ?? []).filter((c) => c.kind !== "separator").map((c) => c.value).join(" ");
  return plain((plain(parts) || card.name?.full || "").replace(/,/g, " ")).split(" ").sort().join(" ");
}

const texts = (values: Array<string | undefined>) => values.map(plain).filter(Boolean).sort();

function birthdayOf(card: ContactCard): string {
  const birth = Object.values(card.anniversaries ?? {}).find((a) => a.kind === "birth");
  return birth ? anniversaryDateToString(birth.date) : "";
}

/** "1980-05-03" and "--05-03" (a birthday without its year): the day. */
const dayOf = (birthday: string) => birthday.replace(/^(?:\d{4}|-)-(?=\d{2}-\d{2})/, "");

/** People who share a name, a number or an address but not the birthday: father and son, say. A missing year is no difference. */
function differentBirthdays(a: ContactCard, b: ContactCard): boolean {
  const [one, other] = [birthdayOf(a), birthdayOf(b)];
  if (one === "" || other === "" || one === other) return false;
  return dayOf(one) !== dayOf(other) || (one.startsWith("-") === other.startsWith("-"));
}

/**
 * What a card without an e-mail address is recognised by: its name with each
 * of its phone numbers. Without a number either, only by everything that could
 * tell two people of that name apart: a contact that is there twice is better
 * than one that is missing.
 */
function detailKeys(card: ContactCard): string[] {
  const name = nameOf(card);
  const organizations = Object.values(card.organizations ?? {}).map((o) => plain(o.name)).filter(Boolean).sort();
  if (!name && organizations.length === 0) return [];
  const who = JSON.stringify([name, name ? "" : organizations]);
  const numbers = Object.values(card.phones ?? {})
    .map((p) => (p.number ?? "").replace(/^tel:/i, "").replace(/[^\d+]/g, "")).filter(Boolean);
  if (numbers.length > 0) return numbers.map((number) => `${who} ${number}`);
  if (addressesOf(card).length > 0) return [];
  if (card.kind === "group") return [JSON.stringify(["group", name])];
  const places = Object.values(card.addresses ?? {}).map((a) =>
    (a.components ?? []).map((c) => plain(c.value)).filter(Boolean).sort().join(" ") || plain(a.full)).filter(Boolean).sort();
  return [JSON.stringify([
    name, organizations, places, dayOf(birthdayOf(card)),
    texts(Object.values(card.titles ?? {}).map((t) => t.name)),
    texts(Object.values(card.notes ?? {}).map((n) => n.note)),
    // A website is an online service in one source and a link in another.
    texts([...Object.values(card.links ?? {}).map((l) => l.uri), ...Object.values(card.onlineServices ?? {}).map((s) => s.uri || s.user)]),
  ])];
}

/**
 * The incoming cards (by index) that repeat an existing card or an earlier
 * card of the same file, each with the id of the one it repeats: by UID, by
 * e-mail address, and without an address by name and number (detailKeys). So
 * importing a file again adds only what isn't there yet. Cards with different
 * birthdays are never the same person, unless the UID says so. A card without
 * a year in its birthday is only one of two people born that day.
 */
export function detectDuplicates(
  existing: ContactCard[],
  incoming: ContactCard[]
): Map<number, string> {
  const dupes = new Map<number, string>();
  const known = new Map<string, ContactCard[]>();
  const note = (cards: Map<string, ContactCard[]>, key: string, card: ContactCard) => {
    const noted = cards.get(key);
    if (noted) noted.push(card);
    else cards.set(key, [card]);
  };
  const keysOf = (card: ContactCard) => ({
    uid: card.uid ? [`uid ${bareUid(card.uid)}`] : [],
    emails: addressesOf(card).map((address) => `email ${address}`),
    details: detailKeys(card).map((key) => `card ${key}`),
  });

  for (const card of existing) {
    const { uid, emails, details } = keysOf(card);
    for (const key of [...uid, ...emails, ...details]) note(known, key, card);
  }

  // A file can hold the same person twice (a CSV export often does): the first
  // one counts, the later ones are duplicates of it, by its id.
  const seenInFile = new Map<string, ContactCard[]>();
  /** The incoming cards that turned out to be a card. */
  const repeats = new Map<ContactCard, ContactCard[]>();
  incoming.forEach((card, idx) => {
    const { uid, emails, details } = keysOf(card);
    const lookup = [...uid, ...emails, ...(emails.length === 0 ? details : [])];
    for (const key of lookup) {
      const same = (other: ContactCard) => {
        if (uid.includes(key)) return true;
        return ![other, ...(repeats.get(other) ?? [])].some((c) => {
          // A book can contain several groups of the same name.
          if (card.kind === "group" && c.kind === "group" && card.uid && c.uid) return bareUid(card.uid) !== bareUid(c.uid);
          return differentBirthdays(card, c);
        });
      };
      const likeliest = (cards: ContactCard[] | undefined) =>
        cards?.findLast((other) => same(other) && birthdayOf(other) === birthdayOf(card)) ?? cards?.findLast(same);
      const match = likeliest(known.get(key)) ?? likeliest(seenInFile.get(key));
      if (match) {
        dupes.set(idx, match.id);
        repeats.set(match, [...(repeats.get(match) ?? []), card]);
        return;
      }
    }
    for (const key of [...uid, ...emails, ...details]) note(seenInFile, key, card);
  });

  return dupes;
}
