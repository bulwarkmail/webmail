import { isRecord } from './is-record';

/** A message's headers by name, as they come with an Email. */
export type HeaderRecord = Record<string, string | string[]> | null | undefined;

/** Every value of a header in message order, whatever the case of its name. */
export function headerValues(headers: HeaderRecord, name: string): string[] {
  if (!isRecord(headers)) return [];
  const lower = name.toLowerCase();
  return Object.entries(headers)
    .filter(([key]) => key.toLowerCase() === lower)
    .flatMap(([, value]) => value)
    .filter((value): value is string => typeof value === 'string');
}

/** The first value of a header, whatever the case of its name; undefined when the message has none. */
export function firstHeaderValue(headers: HeaderRecord, name: string): string | undefined {
  if (!isRecord(headers)) return undefined;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== lower) continue;
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === 'string') return first;
  }
  return undefined;
}
