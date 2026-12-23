/**
 * Unicode directional formatting characters: the explicit embeddings,
 * overrides and isolates (U+202A-202E, U+2066-2069) and the LRM/RLM marks.
 * In a sender-controlled name they reorder what the reader sees, so
 * `report‮fdp.exe` shows as `reportexe.pdf`.
 */
const BIDI_CONTROLS = /[‎‏‪-‮⁦-⁩]/g;

/** `text` without directional formatting characters, for display. */
export function stripBidiControls(text: string): string {
  return text.replace(BIDI_CONTROLS, '');
}

/** White space of every kind, and the characters that are drawn as a blank. */
export const BLANK_RUN = /[\s\u115f\u1160\u2800\u3164\uffa0]+/g;

// Embeddings and overrides, and characters that take no room at all. The
// isolates and the LRM and RLM marks stay, right-to-left text needs them; so
// do the joiners U+200C and U+200D (Persian and Arabic words, emoji).
const REORDERING_OR_HIDDEN = /[\u202a-\u202e\u200b\u180e\u2060-\u2064\u206a-\u206f\ufeff]/g;

/**
 * One line of text a sender wrote (a subject, a name) as it is shown: without
 * the characters that turn the text around them the other way or that nobody
 * can see. For display only; what is sent, searched or saved keeps them.
 */
export function displayText(text: string | null | undefined): string {
  return text ? text.replace(REORDERING_OR_HIDDEN, '') : '';
}

// Letters of the right-to-left scripts: Hebrew to NKo and the scripts after
// it, the presentation forms, and the RTL blocks of the supplementary planes.
const RTL_LETTER = /[֐-ࣿיִ-﷿ﹰ-ﻼ\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
const LETTER = /\p{L}/u;

/** The direction of `text`'s first letter, or null when it has none. */
export function firstStrongDirection(text: string): 'ltr' | 'rtl' | null {
  for (const ch of text) {
    if (RTL_LETTER.test(ch)) return 'rtl';
    if (LETTER.test(ch)) return 'ltr';
  }
  return null;
}
