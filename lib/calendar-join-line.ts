import {
  descriptionAsText, descriptionWithNote, isHtmlDescription, plainDescriptionFields,
} from '@/lib/calendar-description';
import { getParticipantList } from '@/lib/calendar-participants';
import { uriIn } from '@/lib/event-links';
import { escapeHtml } from '@/lib/html-escape';
import type { CalendarEvent } from '@/lib/jmap/types';
import { applyOverridePatch } from '@/lib/recurrence-instances';

/**
 * The meeting link as the last line of an invitation's description, "Join:
 * https://meet.example.com/abc". Stalwart sends `virtualLocations` as the
 * iCalendar property CONFERENCE, which Google Calendar ignores: its guests
 * would never see the link.
 *
 * The line follows the link. It is told from the person's own text by being
 * the last line, by its word and by the link the event had until now; anything
 * else, also a line of ours with text written under it, is theirs and stays.
 */

/**
 * The word before the link in every language (`desktopReminders.join`), as the
 * line may have been written in another one. A word that changes in a locale
 * file stays here too, or the lines written with it are not found any more.
 */
const JOIN_WORDS: ReadonlySet<string> = new Set([
  'انضمام', 'Uneix-te', 'Připojit se', 'Deltag', 'Teilnehmen', 'Συμμετοχή', 'Join', 'Unirse', 'Liitu', 'پیوستن',
  'Rejoindre', 'הצטרפות', 'Csatlakozás', 'Partecipa', '参加', '참가', 'Pievienoties', 'Нэгдэх', 'Bli med', 'Deelnemen',
  'Dołącz', 'Participar', 'Participă', 'Подключиться', 'Pripojiť sa', 'Pridruži se', 'Gå med', 'เข้าร่วม', 'Katıl',
  'Приєднатися', 'Tham gia', '加入',
]);

// The form refuses a longer description, so the line is only added while it fits.
const MAX_DESCRIPTION_LENGTH = 10000;

type Described = Partial<Pick<CalendarEvent, 'description' | 'descriptionContentType' | 'virtualLocations'>>;
type DescriptionFields = { description: string; descriptionContentType?: string };

export interface JoinLineOptions {
  /** The meeting links the event had until now: a line with one of them is ours. */
  known: Iterable<string>;
  /** The word for a new line. Without it only a line that is there follows the link, with its own word. */
  word?: string;
  /** Whether the event has guests: without them no line is added. */
  hasGuests: boolean;
}

/** The event's meeting link as the line gives it: a web address, or nothing. */
export function joinLineLink(event: Pick<Described, 'virtualLocations'> | null | undefined): string {
  const value = Object.values(event?.virtualLocations ?? {})[0]?.uri;
  const uri = value ? uriIn(value) : null;
  return uri && /^https?:/i.test(uri) ? uri : '';
}

const htmlLine = (word: string, link: string) =>
  `<p>${escapeHtml(word)}: <a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`;

/** The description without our line and the word that line had, or null when it doesn't end with one. */
function splitJoinLine(event: Described, known: Iterable<string>): { description: string; word: string } | null {
  const text = (event.description ?? '').trimEnd();
  const html = isHtmlDescription(event);
  const at = html ? text.lastIndexOf('<p>') : text.lastIndexOf('\n') + 1;
  const last = at < 0 ? '' : text.slice(at).trim();
  const word = last.slice(html ? '<p>'.length : 0, Math.max(0, last.indexOf(': ')));
  if (!JOIN_WORDS.has(word)) return null;
  for (const link of known) {
    if (link && last === (html ? htmlLine(word, link) : `${word}: ${link}`)) return { description: text.slice(0, at).trimEnd(), word };
  }
  return null;
}

/** Whether the description has `link` in it anywhere, as an address of its own and not as the start of a longer one. */
function holdsLink(event: Described, link: string): boolean {
  const holds = (text: string, address: string) => {
    for (let at = text.indexOf(address); at >= 0; at = text.indexOf(address, at + 1)) {
      // Punctuation after it belongs to the sentence.
      if (/^[.,;:!?)\]'*]*(?![\w/\-~%?#=&+@$.,;:!*'()[\]])/.test(text.slice(at + address.length))) return true;
    }
    return false;
  };
  if (holds(descriptionAsText(event), link)) return true;
  return isHtmlDescription(event) && holds(event.description ?? '', escapeHtml(link));
}

function withLineAdded(event: Described, word: string, link: string): DescriptionFields {
  const description = (event.description ?? '').trimEnd();
  if (description && isHtmlDescription(event)) return { description: description + htmlLine(word, link) };
  return plainDescriptionFields(event, `${description}${description ? '\n\n' : ''}${word}: ${link}`);
}

/**
 * What changes in the description of `event`, as it is about to be saved, so
 * that it ends with the line for its meeting link; null when nothing does.
 * A line with an earlier link goes. A description that has the address in it
 * gets no line.
 */
export function joinLineFields(event: Described, { known, word, hasGuests }: JoinLineOptions): DescriptionFields | null {
  const link = joinLineLink(event);
  const old = splitJoinLine(event, [...known].filter((earlier) => earlier !== link));
  const rest = old ? { ...event, description: old.description } : event;
  const newWord = word ?? old?.word;
  if (link && newWord && (old || hasGuests) && !holdsLink(rest, link)) {
    const fields = withLineAdded(rest, newWord, link);
    if (fields.description.length <= MAX_DESCRIPTION_LENGTH) return fields;
  }
  return old ? { description: old.description } : null;
}

const invitesGuests = (event: Partial<CalendarEvent>) =>
  getParticipantList(event as CalendarEvent).some((p) => !p.isOrganizer);

/**
 * The same for a series and each of its dates: `after`, the whole series as it
 * is about to be saved, against `before`, as it was. A date with a text or a
 * link of its own ends with the line for the link it has. One that only had
 * the series' text keeps following it.
 */
export function seriesJoinLineFields(
  before: Partial<CalendarEvent>,
  after: Partial<CalendarEvent>,
  { word, openedLink }: { word: string; openedLink: string },
): Partial<CalendarEvent> {
  const dates = Object.entries(after.recurrenceOverrides ?? {}) as [string, Record<string, unknown>][];
  const linkOf = (series: Partial<CalendarEvent>, entry: Record<string, unknown>) => joinLineLink(applyOverridePatch(series, entry));
  const known = new Set([
    joinLineLink(before), joinLineLink(after), openedLink,
    ...Object.values(before.recurrenceOverrides ?? {}).map((entry) => linkOf(before, entry as Record<string, unknown>)),
  ]);
  const textOf = (event: Described) => splitJoinLine(event, known)?.description ?? event.description ?? '';

  const fields: Partial<CalendarEvent> = joinLineFields(after, { known, word, hasGuests: invitesGuests(after) }) ?? {};
  const series = { ...after, ...fields };
  const type = (event: Described) => event.descriptionContentType ?? null;
  let changed = false;
  const overrides = dates.map(([key, { updated: _updated, ...entry }]) => {
    const ownText = 'description' in entry;
    if (entry.excluded || (!ownText && !Object.keys(entry).some((name) => name.split('/')[0] === 'virtualLocations'))) return [key, entry];
    const date = applyOverridePatch(series, entry);
    // Its own text, unless it is a copy of the one the series had.
    if (textOf(applyOverridePatch(before, entry)) === textOf(before)) {
      date.description = series.description;
      date.descriptionContentType = series.descriptionContentType;
    }
    Object.assign(date, joinLineFields(date, { known, word, hasGuests: invitesGuests(date) }));
    const next = { ...entry };
    if ((date.description ?? '') !== (ownText ? entry.description ?? '' : series.description ?? '')) next.description = date.description;
    if (type(date) !== type(applyOverridePatch(series, entry))) next.descriptionContentType = date.descriptionContentType ?? null;
    changed ||= Object.keys(next).some((name) => next[name] !== entry[name]);
    return [key, next];
  });
  if (changed) fields.recurrenceOverrides = Object.fromEntries(overrides);
  return fields;
}

/** The event's description for a place that shows `link` beside it: without our line, which would say it twice. */
export function descriptionBesideLink(event: Described, link: string | null | undefined): string {
  const description = descriptionAsText(event);
  return (link && splitJoinLine({ description }, [link])?.description) ?? description;
}

/** `descriptionWithNote`, with the note above our line, which stays the last one. */
export function descriptionWithNoteAboveJoinLine(event: Described, heading: string, note: string): DescriptionFields {
  const link = joinLineLink(event);
  const line = splitJoinLine(event, [link]);
  if (!line) return descriptionWithNote(event, heading, note);
  const noted = descriptionWithNote({ ...event, description: line.description }, heading, note);
  return { ...noted, ...withLineAdded({ ...event, ...noted }, line.word, link) };
}
