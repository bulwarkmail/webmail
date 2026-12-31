import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  descriptionBesideLink, descriptionWithNoteAboveJoinLine, joinLineFields, seriesJoinLineFields,
} from '@/lib/calendar-join-line';
import type { CalendarEvent } from '@/lib/jmap/types';

const LINK = 'https://meet.example.com/abc';
const OTHER = 'https://meet.example.com/def';
const DATE = 'https://meet.example.com/one-day';

const links = (uri: string) => (uri ? { vl1: { '@type': 'VirtualLocation', uri } } : null) as unknown as CalendarEvent['virtualLocations'];
const save = (description: string, link: string, { known = [LINK], word = 'Join', hasGuests = true, type }: { known?: string[]; word?: string; hasGuests?: boolean; type?: string } = {}) =>
  joinLineFields({ description, virtualLocations: links(link), ...(type ? { descriptionContentType: type } : {}) }, { known, word, hasGuests });
const HTML = { type: 'text/html' };
const htmlLine = (link: string, word = 'Join') => `<p>${word}: <a href="${link}">${link}</a></p>`;

describe('joinLineFields', () => {
  it('adds the link once, and again is a no-op', () => {
    const added = save('', LINK, { known: [] });
    expect(added).toEqual({ description: `Join: ${LINK}` });
    expect(save(added!.description, LINK)).toBeNull();
    expect(save('Agenda', LINK)).toEqual({ description: `Agenda\n\nJoin: ${LINK}` });
  });

  it('leaves a description that holds the address anywhere', () => {
    for (const text of [`See you at ${LINK} tomorrow`, `(${LINK}).`, `${LINK}, then lunch`]) expect(save(text, LINK), text).toBeNull();
  });

  it('adds the link beside a longer address that starts like it', () => {
    for (const text of [`Notes: ${LINK}def`, `${LINK}.html`, `${LINK}?x=1`]) {
      expect(save(text, LINK), text).toEqual({ description: `${text}\n\nJoin: ${LINK}` });
    }
  });

  it('replaces the line when the link changes, written in whatever language, and removes it with the link', () => {
    expect(save(`Agenda\n\nJoin: ${LINK}`, OTHER)).toEqual({ description: `Agenda\n\nJoin: ${OTHER}` });
    expect(save(`Agenda\n\nTeilnehmen: ${LINK}\n`, OTHER)).toEqual({ description: `Agenda\n\nJoin: ${OTHER}` });
    expect(save(`Agenda\n\nJoin: ${LINK}`, '')).toEqual({ description: 'Agenda' });
    expect(save('Agenda', '')).toBeNull();
  });

  it('takes the old line away when the text holds the new address already', () => {
    expect(save(`Now at ${OTHER}\n\nJoin: ${LINK}`, OTHER)).toEqual({ description: `Now at ${OTHER}` });
  });

  it.each([
    ['text under the line', `Agenda\n\nJoin: ${LINK}\n\nBring a pen`],
    ['a line in the middle', `Join: ${LINK}\nThen: lunch`],
    ['another word', `Agenda\n\nZoom: ${LINK}`],
    ['another link', `Agenda\n\nJoin: ${DATE}`],
    ['words after the link', `Agenda\n\nJoin: ${LINK} (code 12)`],
  ])('keeps %s as the person wrote it', (_, text) => {
    expect(save(text, OTHER)).toEqual({ description: `${text}\n\nJoin: ${OTHER}` });
    expect(save(text, '')).toBeNull();
  });

  it('adds nothing without guests, and still follows the link', () => {
    expect(save('Agenda', LINK, { hasGuests: false })).toBeNull();
    expect(save(`Join: ${LINK}`, OTHER, { hasGuests: false })).toEqual({ description: `Join: ${OTHER}` });
  });

  it('takes web links only, also out of a pasted invitation', () => {
    expect(save('Agenda', 'tel:+4930123456')).toBeNull();
    expect(save('', `Join us here: ${LINK}, code 12`, { known: [] })).toEqual({ description: `Join: ${LINK}` });
  });

  it('adds no line that makes the description longer than the form takes', () => {
    expect(save('x'.repeat(9990), LINK)).toBeNull();
  });

  it('writes HTML into an HTML description, follows the link there, and leaves its markup alone', () => {
    const link = 'https://meet.example.com/abc?a=1&b=2';
    expect(save('<p>Agenda <b>x</b></p>', LINK, HTML)).toEqual({ description: `<p>Agenda <b>x</b></p>${htmlLine(LINK)}` });
    const added = save('<p>Agenda</p>', link, HTML)!;
    expect(added.description).toBe(`<p>Agenda</p>${htmlLine('https://meet.example.com/abc?a=1&amp;b=2')}`);
    expect(save(added.description, link, HTML)).toBeNull();
    expect(save(added.description, OTHER, { ...HTML, known: [link] })).toEqual({ description: `<p>Agenda</p>${htmlLine(OTHER)}` });
    expect(save(`<p>In <a href="${LINK}">our room</a></p>`, LINK, HTML)).toBeNull();
  });

  it('relabels a description that was not plain text', () => {
    expect(save('Agenda', LINK, { type: 'text/markdown' }))
      .toEqual({ description: `Agenda\n\nJoin: ${LINK}`, descriptionContentType: 'text/plain' });
  });

  it('finds a line written in any language of the app', () => {
    const dir = path.join(process.cwd(), 'locales');
    for (const locale of fs.readdirSync(dir)) {
      const { join } = JSON.parse(fs.readFileSync(path.join(dir, locale, 'common.json'), 'utf8')).desktopReminders;
      expect(save(`Agenda\n\n${join}: ${LINK}`, ''), locale).toEqual({ description: 'Agenda' });
    }
  });
});

describe('seriesJoinLineFields', () => {
  const people = {
    o: { '@type': 'Participant', email: 'me@example.com', roles: { owner: true } },
    g: { '@type': 'Participant', email: 'ben@example.org', roles: { attendee: true } },
  } as unknown as CalendarEvent['participants'];
  const master = (description: string, link: string, overrides: Record<string, unknown> | null = null) => ({
    description, virtualLocations: links(link), participants: people, recurrenceOverrides: overrides,
  }) as unknown as Partial<CalendarEvent>;
  const run = (before: Partial<CalendarEvent>, change: Partial<CalendarEvent>, openedLink = LINK) =>
    seriesJoinLineFields(before, { ...before, ...change }, { word: 'Join', openedLink });
  const line = (text: string, link: string) => `${text}\n\nJoin: ${link}`;

  it('gives the series and a date with a text of its own the line, each under its own text', () => {
    expect(run(master('Agenda', LINK, { d1: { description: 'Bring a pen' }, d2: { title: 'Else' }, d3: { excluded: true } }), {})).toEqual({
      description: line('Agenda', LINK),
      recurrenceOverrides: { d1: { description: line('Bring a pen', LINK) }, d2: { title: 'Else' }, d3: { excluded: true } },
    });
  });

  it('gives a date with a link of its own that link, whole or as a pointer', () => {
    const before = master('Agenda', LINK, { d1: { virtualLocations: links(DATE) }, d2: { 'virtualLocations/vl1/uri': DATE } });
    const fields = run(before, {});
    expect(fields.description).toBe(line('Agenda', LINK));
    for (const d of ['d1', 'd2']) expect(fields.recurrenceOverrides![d]).toMatchObject({ description: line('Agenda', DATE) });
  });

  it('follows another link of the series, and leaves the dates with their own link on it', () => {
    const before = master(line('Agenda', LINK), LINK, {
      d1: { description: line('Bring a pen', LINK) },
      d2: { virtualLocations: links(DATE), description: line('Agenda', DATE) },
    });
    expect(run(before, { virtualLocations: links(OTHER) })).toEqual({
      description: line('Agenda', OTHER),
      recurrenceOverrides: {
        d1: { description: line('Bring a pen', OTHER) },
        d2: { virtualLocations: links(DATE), description: line('Agenda', DATE) },
      },
    });
  });

  it('gives a date that only had the series\' text the new one', () => {
    const before = master(line('Agenda', LINK), LINK, { d1: { virtualLocations: links(DATE), description: line('Agenda', DATE) } });
    expect(run(before, { description: line('New agenda', LINK) }).recurrenceOverrides).toEqual({
      d1: { virtualLocations: links(DATE), description: line('New agenda', DATE) },
    });
  });

  it('takes the line of the date the form was opened on for ours', () => {
    const fields = run(master(line('Agenda', LINK), LINK), { description: line('Edited', DATE) }, DATE);
    expect(fields).toEqual({ description: line('Edited', LINK) });
  });

  it('changes nothing in a series that has its lines', () => {
    expect(run(master(line('Agenda', LINK), LINK, { d1: { title: 'Else', updated: 'x' } }), { title: 'New' })).toEqual({});
  });
});

it('shows the description without the line only beside the same link', () => {
  const event = { description: `Agenda\n\nJoin: ${LINK}` };
  expect(descriptionBesideLink(event, LINK)).toBe('Agenda');
  expect(descriptionBesideLink(event, null)).toBe(event.description);
  expect(descriptionBesideLink({ description: `<p>Agenda</p>${htmlLine(LINK)}`, descriptionContentType: 'text/html' }, LINK)).toBe('Agenda');
});

it('puts a note above the line, so that the line still follows the link', () => {
  const fields = descriptionWithNoteAboveJoinLine({ description: `Agenda\n\nJoin: ${LINK}`, virtualLocations: links(LINK) }, '--- now ---', 'Call Bob');
  expect(fields).toEqual({ description: `Agenda\n\n--- now ---\nCall Bob\n\nJoin: ${LINK}` });
});
