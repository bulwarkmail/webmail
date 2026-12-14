"use client";

import { useCallback, useState, type SetStateAction } from "react";

/** How a value is kept in localStorage. */
export interface StoredFormat<T> {
  /** The value read back, or undefined when the stored text is no use (the initial value is taken then). */
  parse: (raw: string) => T | undefined;
  /** The text to store; null removes the key. */
  serialize: (value: T) => string | null;
}

/** JSON, the format most settings of a pane are kept in. */
export function jsonFormat<T>(): StoredFormat<T> {
  return {
    parse: (raw) => JSON.parse(raw) as T,
    serialize: (value) => JSON.stringify(value),
  };
}

/** A set of strings, kept as a JSON array. */
export const stringSetFormat: StoredFormat<Set<string>> = {
  parse: (raw) => new Set(JSON.parse(raw) as string[]),
  serialize: (value) => JSON.stringify(Array.from(value)),
};

/** A choice the user made or didn't: "1", "0", or nothing stored (null). */
export const choiceFormat: StoredFormat<boolean | null> = {
  parse: (raw) => (raw === "1" ? true : raw === "0" ? false : null),
  serialize: (value) => (value === null ? null : value ? "1" : "0"),
};

/** An on/off flag kept as "1" or "0"; anything else reads as off. */
export const flagFormat: StoredFormat<boolean> = {
  parse: (raw) => raw === "1",
  serialize: (value) => (value ? "1" : "0"),
};

/** A width in pixels, kept inside `min`..`max`; a stored value that is not a number is no use. */
export function widthFormat(min: number, max: number): StoredFormat<number> {
  return {
    parse: (raw) => {
      const n = parseInt(raw, 10);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : undefined;
    },
    serialize: (value) => String(value),
  };
}

/** The stored value under `key`, or `initial` when there is none, it can't be read, or it is no use. */
export function readStored<T>(key: string, initial: T, format: StoredFormat<T>): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return initial;
    const value = format.parse(raw);
    return value === undefined ? initial : value;
  } catch {
    return initial;
  }
}

/** Stores `value` under `key`; blocked or full storage leaves the value for this visit only. */
export function writeStored<T>(key: string, value: T, format: StoredFormat<T>): void {
  try {
    const raw = format.serialize(value);
    if (raw === null) localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
  } catch {
    // Storage blocked or full.
  }
}

/**
 * State kept in localStorage under `key`: read once when the component
 * mounts, written whenever it is set. Nothing is written until it is, so a
 * key that was never set stays absent. Storage that throws or is missing
 * leaves the state working for this visit.
 *
 * Converting an older key or format is not this hook's job: the caller does
 * that before, as a step of its own.
 */
export function usePersistedState<T>(
  key: string,
  initial: T | (() => T),
  format: StoredFormat<T> = jsonFormat<T>(),
): [T, (next: SetStateAction<T>) => void] {
  const [value, setValue] = useState<T>(() =>
    readStored(key, typeof initial === "function" ? (initial as () => T)() : initial, format),
  );
  const set = useCallback(
    (next: SetStateAction<T>) => {
      setValue((previous) => {
        const resolved = typeof next === "function" ? (next as (previous: T) => T)(previous) : next;
        writeStored(key, resolved, format);
        return resolved;
      });
    },
    // The format is fixed for a key; a new object on every render must not make a new setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  return [value, set];
}
