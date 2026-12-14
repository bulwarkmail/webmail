import type { ContactCard } from "@/lib/jmap/types";

/**
 * The incoming cards (by index) that repeat an existing card or an earlier
 * card of the same file by e-mail address, each with the id of the one it
 * repeats.
 */
export function detectDuplicates(
  existing: ContactCard[],
  incoming: ContactCard[]
): Map<number, string> {
  const dupes = new Map<number, string>();
  const existingEmails = new Map<string, string>();

  for (const c of existing) {
    if (c.emails) {
      for (const e of Object.values(c.emails)) {
        existingEmails.set(e.address.toLowerCase(), c.id);
      }
    }
  }

  // A file can hold the same person twice (a CSV export often does): the first
  // one counts, the later ones are duplicates of it, by its id.
  const seenInFile = new Map<string, string>();
  incoming.forEach((card, idx) => {
    const addresses = Object.values(card.emails ?? {}).map((e) => e.address?.trim().toLowerCase()).filter(Boolean) as string[];
    for (const address of addresses) {
      const match = existingEmails.get(address) ?? seenInFile.get(address);
      if (match) {
        dupes.set(idx, match);
        return;
      }
    }
    for (const address of addresses) seenInFile.set(address, card.id);
  });

  return dupes;
}
