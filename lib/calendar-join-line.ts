import { plainDescriptionFields } from '@/lib/calendar-description';

const JOIN_PREFIX = 'Join: ';
// The form refuses a description past this, so the line is only added while it fits.
const MAX_DESCRIPTION_LENGTH = 10000;

interface DescribedEvent {
  description?: string | null;
  descriptionContentType?: string | null;
}

/** The line this app adds for a meeting link, or null when the line is something else. */
export function joinLineUrl(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith(JOIN_PREFIX)) return null;
  const url = trimmed.slice(JOIN_PREFIX.length).trim();
  return /^https?:\/\/\S+$/i.test(url) ? url : null;
}

/**
 * The plain-text description with one `Join: <url>` line for `url`.
 *
 * The line is added once, at the end. A line this app added before is replaced
 * when the link changes and removed when there is no link. A description that
 * already contains the URL, or an HTML description, is left as it is: guests
 * who read HTML keep its formatting, and a link the user wrote stays theirs.
 */
export function descriptionWithJoinLine(
  event: DescribedEvent | null | undefined,
  description: string,
  url: string,
): { description: string; descriptionContentType?: string } | null {
  const trimmed = description.trim();
  const type = event?.descriptionContentType?.trim() ?? '';
  if (/^\s*text\/html\b/i.test(type)) return null;

  const lines = trimmed.split(/\r?\n/);
  const joinAt = lines.findIndex((line) => joinLineUrl(line) !== null);
  const without = joinAt === -1 ? lines : lines.filter((_, index) => index !== joinAt);
  while (without.length > 0 && without[without.length - 1] === '') without.pop();

  if (!url) {
    if (joinAt === -1) return null;
    return plainDescriptionFields(event, without.join('\n'));
  }
  if (joinAt !== -1 && joinLineUrl(lines[joinAt] ?? '') === url) return null;
  if (joinAt === -1 && trimmed.includes(url)) return null;

  const text = without.length > 0 ? `${without.join('\n')}\n\n${JOIN_PREFIX}${url}` : `${JOIN_PREFIX}${url}`;
  if (text.length > MAX_DESCRIPTION_LENGTH) return null;
  return plainDescriptionFields(event, text);
}
