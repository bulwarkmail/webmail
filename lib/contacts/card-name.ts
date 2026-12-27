import type { ContactCard } from '@/lib/jmap/types';

/**
 * A card's name from one line of text: the first word as given name, the rest
 * as surname. Both `full` and `components` are set, as the server derives the
 * vCard FN from the first and N from the second, and strict CardDAV servers
 * (iCloud) refuse a card that lacks either (#430, #2578).
 */
export function cardNameFromText(text: string): NonNullable<ContactCard['name']> {
  const full = text.trim();
  const space = full.indexOf(' ');
  return {
    components: space > 0
      ? [{ kind: 'given', value: full.slice(0, space) }, { kind: 'surname', value: full.slice(space + 1).trim() }]
      : [{ kind: 'given', value: full }],
    isOrdered: true,
    full,
  };
}

/**
 * The name of a card that has none of its own: its address or organization in
 * one piece. The whole address, as "info" would make every info@ card look
 * like a duplicate of the others.
 */
export function standInCardName(text: string): NonNullable<ContactCard['name']> {
  const full = text.trim();
  return { components: [{ kind: 'given', value: full }], isOrdered: true, full };
}

/** Whether the card's name only repeats its address or organization (standInCardName). */
export function hasStandInName(card: Pick<ContactCard, 'name' | 'emails' | 'organizations'>): boolean {
  const components = card.name?.components ?? [];
  if (components.length !== 1 || components[0].kind !== 'given') return false;
  const value = components[0].value?.trim().toLowerCase();
  return !!value && [
    ...Object.values(card.emails ?? {}).map((email) => email?.address),
    ...Object.values(card.organizations ?? {}).map((organization) => organization?.name),
  ].some((text) => text?.trim().toLowerCase() === value);
}
