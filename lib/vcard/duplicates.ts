import { bareUid } from "@/lib/contacts/merge";
import type { ContactCard } from "@/lib/jmap/types";

const plain = (value: string | undefined) => (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();

const addressesOf = (card: ContactCard) =>
  Object.values(card.emails ?? {}).map((e) => plain(e.address)).filter(Boolean);

/** The words of a name in alphabetical order: a server may keep only its parts, or only the whole. */
function nameOf(card: ContactCard): string {
  const parts = (card.name?.components ?? []).filter((c) => c.kind !== "separator").map((c) => c.value).join(" ");
  return plain((plain(parts) || card.name?.full || "").replace(/,/g, " ")).split(" ").sort().join(" ");
}

/**
 * What a card without an e-mail address is recognised by: its name with each
 * of its phone numbers, or with its organisation and postal addresses when it
 * has no number either.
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
  return [JSON.stringify([name, organizations, places])];
}

/**
 * The incoming cards (by index) that repeat an existing card or an earlier
 * card of the same file, each with the id of the one it repeats: by UID, by
 * e-mail address, and without an address by name and number (detailKeys). So
 * importing a file again adds only what isn't there yet.
 */
export function detectDuplicates(
  existing: ContactCard[],
  incoming: ContactCard[]
): Map<number, string> {
  const dupes = new Map<number, string>();
  const known = new Map<string, string>();
  const keysOf = (card: ContactCard) => ({
    uid: card.uid ? [`uid ${bareUid(card.uid)}`] : [],
    emails: addressesOf(card).map((address) => `email ${address}`),
    details: detailKeys(card).map((key) => `card ${key}`),
  });

  for (const card of existing) {
    const { uid, emails, details } = keysOf(card);
    for (const key of [...uid, ...emails, ...details]) known.set(key, card.id);
  }

  // A file can hold the same person twice (a CSV export often does): the first
  // one counts, the later ones are duplicates of it, by its id.
  const seenInFile = new Map<string, string>();
  incoming.forEach((card, idx) => {
    const { uid, emails, details } = keysOf(card);
    const lookup = [...uid, ...emails, ...(emails.length === 0 ? details : [])];
    for (const key of lookup) {
      const match = known.get(key) ?? seenInFile.get(key);
      if (match) {
        dupes.set(idx, match);
        return;
      }
    }
    for (const key of [...uid, ...emails, ...details]) seenInFile.set(key, card.id);
  });

  return dupes;
}
