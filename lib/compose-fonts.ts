/**
 * The fonts a message can be written in: the compose toolbar's font menu and
 * "Font for new messages" offer these and nothing else, so no free CSS value
 * reaches a message. Each is a stack of fonts mail clients commonly have,
 * ending in a generic family. Single quotes: the stacks go into
 * double-quoted style attributes.
 */
export const COMPOSE_FONTS = [
  { name: 'Arial', stack: 'Arial, Helvetica, sans-serif' },
  { name: 'Calibri', stack: 'Calibri, Carlito, Arial, sans-serif' },
  { name: 'Courier New', stack: "'Courier New', Courier, monospace" },
  { name: 'Georgia', stack: 'Georgia, serif' },
  { name: 'Tahoma', stack: 'Tahoma, Geneva, sans-serif' },
  { name: 'Times New Roman', stack: "'Times New Roman', Times, serif" },
  { name: 'Trebuchet MS', stack: "'Trebuchet MS', Helvetica, sans-serif" },
  { name: 'Verdana', stack: 'Verdana, Geneva, sans-serif' },
] as const;

const normalized = (family: string) => family.replace(/["']/g, '').replace(/\s*,\s*/g, ',').trim().toLowerCase();

/** The offered font a CSS font-family stands for, however it is quoted and spaced; null for any other. */
export function composeFontFor(family: string | null | undefined): (typeof COMPOSE_FONTS)[number] | null {
  if (!family) return null;
  const wanted = normalized(family);
  return COMPOSE_FONTS.find((font) => normalized(font.stack) === wanted) ?? null;
}
