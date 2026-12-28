/**
 * The text of a caught error: an Error's message, anything else as a string.
 *
 * A thrown value can be anything (`throw null`, a plugin's string, an object
 * whose toString throws), and this is called inside catch blocks, so it never
 * throws itself.
 */
export function errorMessage(error: unknown): string {
  try {
    // instanceof itself throws for a revoked Proxy.
    if (error instanceof Error) return error.message;
    return String(error);
  } catch {
    return 'Unknown error';
  }
}

/**
 * An error's own text for the user, or `fallback`. A request that never got a
 * connection to the server (RequestNotSentError) carries only developer
 * English, so it gets the fallback, which is translated.
 */
export function shownErrorText(error: unknown, fallback: string): string {
  if (!(error instanceof Error) || error.name === 'RequestNotSentError') return fallback;
  return error.message || fallback;
}

/**
 * The text of what a plugin threw. Plugin errors are made in the plugin's
 * frame, where `instanceof Error` of this side fails, so the `message` of any
 * object counts; anything else is read as errorMessage reads it.
 */
export function thrownText(value: unknown): string {
  if (typeof value === 'object' && value !== null) {
    let message: unknown;
    try {
      // A plugin's object can have a getter that throws, or be a revoked Proxy.
      message = (value as { message?: unknown }).message;
    } catch {
      message = undefined;
    }
    if (message !== undefined && message !== null) return errorMessage(message);
  }
  return errorMessage(value);
}

/** An abort by its name: an AbortError can be a DOMException or an import's own error, so no `instanceof`. */
export function isAbort(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'AbortError';
}
