import type { KeyboardEvent } from "react";

/**
 * Whether a key press belongs to an input method (Japanese, Chinese, Korean),
 * which uses Enter to confirm a word and Escape to drop it: a field must not
 * act on it. Safari ends the composition before that Enter, and marks it with
 * key code 229 only.
 */
export function isComposingKey(event: KeyboardEvent): boolean {
  return event.nativeEvent.isComposing || (event.key === "Enter" && event.keyCode === 229);
}
