import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { SelectionSummary, selectionSummaryLines, SUMMARY_LINES } from '../selection-summary';

const mail = (id: string, threadId: string, day: number) => ({
  id, threadId, mailboxIds: {}, keywords: { $seen: true }, receivedAt: `2026-01-${String(day).padStart(2, '0')}T08:00:00Z`,
  from: [{ name: `From ${id}`, email: `${id}@example.com` }], subject: `Subject ${id}`, preview: '', hasAttachment: false, size: 10,
}) as unknown as Email;
const ids = (emails: Email[], disableThreading = false) => selectionSummaryLines(emails, disableThreading).map(({ email, count }) => `${email.id}:${count}`);

describe('the summary of a selection', () => {
  it('has a line per conversation, newest first', () => {
    const emails = [mail('a1', 'a', 1), mail('b1', 'b', 3), mail('a2', 'a', 5)];
    expect(ids(emails)).toEqual(['a2:2', 'b1:1']);
    expect(ids(emails, true)).toEqual(['a2:1', 'b1:1', 'a1:1']);
  });

  it('lists the messages of a single conversation', () => {
    expect(ids([mail('a1', 'a', 1), mail('a2', 'a', 5)])).toEqual(['a2:1', 'a1:1']);
  });

  it('opens the message of a line, and counts what is past the last line', () => {
    const onOpen = vi.fn();
    const emails = Array.from({ length: SUMMARY_LINES + 4 }, (_, i) => mail(`m${i}`, `t${i}`, 1));
    const { container } = render(<SelectionSummary emails={emails} disableThreading={false} recipients={false} onOpen={onOpen}>actions</SelectionSummary>);
    expect(container.querySelectorAll('[data-selection-summary-line]')).toHaveLength(SUMMARY_LINES);
    expect(container.querySelector('[data-selection-summary-more]')).not.toBeNull();
    fireEvent.click(screen.getByText('Subject m1'));
    expect(onOpen).toHaveBeenCalledWith(emails[1]);
  });
});
