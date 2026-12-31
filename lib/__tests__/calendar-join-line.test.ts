import { describe, expect, it } from 'vitest';
import { descriptionWithJoinLine } from '@/lib/calendar-join-line';

const LINK = 'https://meet.example.com/abc';
const OTHER = 'https://meet.example.com/def';

describe('descriptionWithJoinLine', () => {
  it('adds the link once, and again is a no-op', () => {
    const added = descriptionWithJoinLine(null, '', LINK);
    expect(added).toEqual({ description: `Join: ${LINK}` });
    expect(descriptionWithJoinLine(null, added!.description, LINK)).toBeNull();
  });

  it('leaves a description that already contains the link', () => {
    expect(descriptionWithJoinLine(null, `See you at ${LINK} tomorrow`, LINK)).toBeNull();
  });

  it('replaces the line this app added when the link changes', () => {
    const added = descriptionWithJoinLine(null, 'Agenda', LINK);
    expect(descriptionWithJoinLine(null, added!.description, OTHER))
      .toEqual({ description: `Agenda\n\nJoin: ${OTHER}` });
  });

  it('removes the line when the link is cleared and leaves the rest', () => {
    const added = descriptionWithJoinLine(null, 'Agenda', LINK);
    expect(descriptionWithJoinLine(null, added!.description, '')).toEqual({ description: 'Agenda' });
    expect(descriptionWithJoinLine(null, 'Agenda', '')).toBeNull();
  });

  it('leaves an HTML description alone', () => {
    const html = { description: '<p>Agenda</p>', descriptionContentType: 'text/html' };
    expect(descriptionWithJoinLine(html, html.description, LINK)).toBeNull();
  });

  it('relabels a description that was not plain text', () => {
    expect(descriptionWithJoinLine({ descriptionContentType: 'text/markdown' }, 'Agenda', LINK))
      .toEqual({ description: `Agenda\n\nJoin: ${LINK}`, descriptionContentType: 'text/plain' });
  });
});
