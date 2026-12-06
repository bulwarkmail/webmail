import { render, screen, fireEvent, within } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { TaskModal } from '../task-modal';
import { taskLinkEntries } from '@/lib/task-links';
import { onPageNavigation, resetPageNavigation } from '@/lib/plugin-sandbox/page-navigation';
import type { CalendarLink, CalendarTask, Calendar } from '@/lib/jmap/types';

// A task made from a message (by a plugin: `links.mail`) shows where it
// came from in the task editor, and the link opens the message.

const calendars = [{ id: 'cal-1', name: 'Tasks', isShared: false }] as unknown as Calendar[];
const ORIGIN = window.location.origin;
const link = (href: string | undefined, over: Partial<CalendarLink> = {}): CalendarLink => ({
  '@type': 'Link', href, cid: null, contentType: null, size: null, rel: null, display: null, title: null, ...over,
});

function makeTask(links: Record<string, CalendarLink> | null): CalendarTask {
  return {
    id: 'task-1', '@type': 'Task', uid: 'uid-1', title: 'Send the offer', description: '', due: null,
    showWithoutTime: true, priority: 0, progress: 'needs-action', calendarIds: { 'cal-1': true }, alerts: null, links,
  } as unknown as CalendarTask;
}

afterEach(() => { resetPageNavigation(); });

describe('taskLinkEntries', () => {
  it('names a message of this Bulwark by its router path, whatever is in front of it', () => {
    const entries = taskLinkEntries(makeTask({
      mail: link(`${ORIGIN}/mail/message/M%201?owner=acc2`, { rel: 'describedby', title: 'Offer for Q3' }),
      prefixed: link(`${ORIGIN}/webmail/de/mail/message/M2`),
    }), ORIGIN);
    expect(entries).toEqual([
      { id: 'mail', href: `${ORIGIN}/mail/message/M%201?owner=acc2`, label: 'Offer for Q3', mailPath: '/mail/message/M%201?owner=acc2', external: false },
      { id: 'prefixed', href: `${ORIGIN}/webmail/de/mail/message/M2`, label: `${ORIGIN}/webmail/de/mail/message/M2`, mailPath: '/mail/message/M2', external: false },
    ]);
  });

  it('opens other sites and mail addresses outside, and leaves out what a click can\'t open', () => {
    const entries = taskLinkEntries(makeTask({
      web: link('https://example.org/doc', { title: 'Spec' }),
      // The same path on another server is not a message here.
      other: link('https://elsewhere.example/mail/message/M1'),
      mailto: link('mailto:ann%40example.org'),
      blob: link(undefined, { blobId: 'B1', title: 'scan.pdf' }),
      script: link('javascript:alert(1)'),
      broken: link('not a url'),
    }), ORIGIN);
    expect(entries.map((e) => [e.id, e.label, e.mailPath, e.external])).toEqual([
      ['web', 'Spec', null, true],
      ['other', 'https://elsewhere.example/mail/message/M1', null, true],
      ['mailto', 'ann@example.org', null, true],
    ]);
    expect(taskLinkEntries(null, ORIGIN)).toEqual([]);
    expect(taskLinkEntries(makeTask(null), ORIGIN)).toEqual([]);
  });
});

describe('the task editor', () => {
  it('shows the message a task came from and opens it through the router', () => {
    const moved: string[] = [];
    onPageNavigation((href) => { moved.push(href); });
    render(<TaskModal task={makeTask({ mail: link(`${ORIGIN}/mail/message/M1`, { rel: 'describedby', title: 'Offer for Q3' }) })} calendars={calendars} onSave={vi.fn()} onClose={vi.fn()} />);
    const list = screen.getByTestId('task-links');
    const anchor = within(list).getByRole('link', { name: 'Offer for Q3' });
    expect(anchor.getAttribute('href')).toBe(`${ORIGIN}/mail/message/M1`);
    expect(anchor.getAttribute('target')).toBeNull();
    fireEvent.click(anchor);
    expect(moved).toEqual(['/mail/message/M1']);
  });

  it('opens another site in a new tab', () => {
    render(<TaskModal task={makeTask({ web: link('https://example.org/doc', { title: 'Spec' }) })} calendars={calendars} onSave={vi.fn()} onClose={vi.fn()} />);
    const anchor = screen.getByRole('link', { name: 'Spec' });
    expect(anchor.getAttribute('target')).toBe('_blank');
    expect(anchor.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('shows no list for a task without links, and none for a new task', () => {
    const { unmount } = render(<TaskModal task={makeTask(null)} calendars={calendars} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByTestId('task-links')).toBeNull();
    unmount();
    render(<TaskModal calendars={calendars} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByTestId('task-links')).toBeNull();
  });
});
