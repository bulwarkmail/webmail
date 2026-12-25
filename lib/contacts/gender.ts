/** The values with a text of their own (contacts.detail.gender_*): JSContact's, and the ones the form offers. */
const NAMED = new Set(['masculine', 'feminine', 'neuter', 'common', 'animate', 'inanimate', 'other', 'none', 'unknown']);

/** A card's grammatical gender in words; anything else as it is stored. `t` is the "contacts" translator. */
export function genderText(gender: string, t: (key: string) => string): string {
  return NAMED.has(gender) ? t(`detail.gender_${gender}`) : gender;
}
