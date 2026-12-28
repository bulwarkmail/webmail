// How an on/off value from the environment is read, for the server (lib/env-flag.ts),
// the page (lib/third-party-mode.ts) and the Lite build (scripts/lite/lib.mjs).
// `docker run --env-file` hands quotes and trailing comments on as part of the value.

/** The value without surrounding quotes, a trailing comment and blanks, in lower case. */
export function envWord(value) {
  let text = String(value ?? "").trim();
  const quoted = /^(["'])(.*?)\1(?:\s+#.*)?$/.exec(text);
  text = quoted ? quoted[2] : text.replace(/(^|\s)#.*$/, "");
  return text.trim().toLowerCase();
}

/**
 * true or false for a value that says so, null when nothing is set, and
 * undefined for anything else.
 * @param {unknown} value
 * @returns {boolean | null | undefined}
 */
export function parseFlag(value) {
  const word = envWord(value);
  if (!word) return null;
  if (["true", "1", "yes", "on"].includes(word)) return true;
  if (["false", "0", "no", "off"].includes(word)) return false;
  return undefined;
}
