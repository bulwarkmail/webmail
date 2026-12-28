import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useSettingsStore } from '@/stores/settings-store';
import type { NoteEntry } from '@/lib/team-mailboxes/note-format';
import { TimelineLine } from '../note-cards';

// The grey lines in a conversation, now that several people can have a
// message: taking yourself off reads differently from taking someone else off.

const line = (kind: NoteEntry['kind'], mentions: string[], authorId = 'ca'): NoteEntry => ({
  id: `n-${kind}-${mentions.join('')}`, messageId: null, key: 'k', threadId: null, kind,
  author: { name: 'Alice Archer', email: 'alice@example.org', id: authorId }, at: 1, mentions,
});
const names: Record<string, string> = { ca: 'Alice Archer', cj: 'Josh Jones' };
const nameOf = (id: string) => names[id] ?? null;
const text = (note: NoteEntry) => {
  const { unmount } = render(<ul><TimelineLine note={note} nameOf={nameOf} /></ul>);
  const out = screen.getByRole('listitem').firstChild?.textContent;
  unmount();
  return out;
};

describe('timeline lines', () => {
  it('shows the time in the time format and time zone from Settings', () => {
    const { timeFormat, timeZone } = useSettingsStore.getState();
    const time = () => {
      const { container, unmount } = render(<ul><TimelineLine note={{ ...line('done', []), at: Date.parse('2020-03-05T05:02:00Z') }} nameOf={nameOf} /></ul>);
      const out = container.querySelector('time')!;
      const both = [out.textContent, out.title];
      unmount();
      return both;
    };
    useSettingsStore.setState({ timeFormat: '24h', timeZone: 'Asia/Tokyo' });
    expect(time()).toEqual([expect.stringMatching(/14:02$/), expect.stringMatching(/14:02$/)]);
    useSettingsStore.setState({ timeFormat: '12h' });
    expect(time()).toEqual([expect.stringMatching(/0?2:02\sPM$/), expect.stringMatching(/2:02\sPM$/)]);
    useSettingsStore.setState({ timeFormat, timeZone });
  });

  it('tells taking yourself off, taking someone else off and taking everyone off apart', () => {
    expect(text(line('unassigned', ['ca']))).toBe('timeline_left');
    expect(text(line('unassigned', ['cj']))).toBe('timeline_unassigned_person');
    expect(text(line('unassigned', []))).toBe('timeline_unassigned');
  });

  it('tells taking a message from assigning it to someone else', () => {
    expect(text(line('assigned', ['ca']))).toBe('timeline_took');
    expect(text(line('assigned', ['cj']))).toBe('timeline_assigned');
  });

  it('goes by the name for notes written before they carried the writer\'s id', () => {
    const old = (mentions: string[]) => ({ ...line('unassigned', mentions), author: { name: 'Alice Archer', email: 'alice@example.org' } });
    expect(text(old(['ca']))).toBe('timeline_left');
    expect(text(old(['cj']))).toBe('timeline_unassigned_person');
  });
});
