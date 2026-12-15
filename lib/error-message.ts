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

/**
 * The text of what a plugin threw. Plugin errors are made in the plugin's
 * frame, where `instanceof Error` of this side fails, so the `message` of any
 * object counts; anything else is read as errorMessage reads it.
 */
export function thrownText(value: unknown): string {
  if (typeof value === 'object' && value !== null) {
    const message = (value as { message?: unknown }).message;
    if (message !== undefined && message !== null) return errorMessage(message);
  }
  return errorMessage(value);
}
