/**
 * The text of a caught error: an Error's message, anything else as a string.
 *
 * A thrown value can be anything (`throw null`, a plugin's string, an object
 * whose toString throws), and this is called inside catch blocks, so it never
 * throws itself.
 */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  try {
    return String(error);
  } catch {
    return 'Unknown error';
  }
}

