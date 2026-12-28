import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { useSettingsStore } from '@/stores/settings-store';

vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));
vi.mock('@/stores/auth-store', () => {
  const state = { identities: [], username: null, client: null, activeAccountId: null };
  const hook = (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state);
  hook.getState = () => state;
  hook.subscribe = () => () => {};
  return { useAuthStore: hook };
});

const { ThreadListItem } = await import('../thread-list-item');
const { groupEmailsByThread } = await import('@/lib/thread-utils');

const mail = (id: string, extra: Partial<Email> = {}) => ({
  id, threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true }, size: 1, ...extra,
  receivedAt: '2026-01-15T10:00:00Z', subject: 'Parcel on its way', preview: 'We picked up your parcel',
  from: [{ name: 'Courier', email: 'courier@example.com' }],
}) as unknown as Email;
const withAttachment = (id: string) => mail(id, {
  hasAttachment: true,
  attachments: [{ partId: '2', blobId: 'b2', name: 'Q1-Budget.xlsx', type: 'application/vnd.ms-excel', size: 2048, disposition: 'attachment' }],
} as Partial<Email>);

const ROWS: Array<[string, Email[]]> = [
  ['a message', [mail('a')]],
  ['a conversation', [mail('a'), mail('b')]],
];

interface Box { top: number; height: number }

function drawAs(boxes: { subject?: Box; preview?: Box; chips?: Box; lastChip?: Box }, lineHeight = 20) {
  const boxOf = (el: HTMLElement): Box | undefined => {
    if (el.parentElement?.parentElement?.dataset.rowLine === 'chips' && !el.nextElementSibling) return boxes.lastChip;
    if (el.dataset.rowLine === undefined) return undefined;
    if (el.dataset.rowLine === 'chips') return boxes.chips;
    return el.tagName === 'P' ? boxes.preview : boxes.subject;
  };
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return boxOf(this)?.height ?? 0; });
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) { return boxOf(this)?.top ?? 0; });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-hover-strip') ? 132 : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const box = boxOf(this);
    return new DOMRect(0, box?.top ?? 0, 0, box ? box.height - 0.25 : 0);
  });
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const style = computed(el, pseudo);
    return (el as HTMLElement).dataset?.rowLine === undefined ? style : new Proxy(style, { get: (t, k) => (k === 'lineHeight' ? `${lineHeight}px` : Reflect.get(t, k, t)) });
  });
}

function hover(emails: Email[], withChips = false) {
  const [thread] = groupEmailsByThread(emails);
  const { container } = render(
    <ThreadListItem
      thread={thread} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={() => {}} onDelete={() => {}}
      onOpenAttachment={withChips ? () => {} : undefined}
    />,
  );
  const row = container.querySelector('[data-menu-row]') as HTMLElement;
  fireEvent.pointerOver(row);
  const button = screen.getByTestId('hover-action-delete');
  const strip = button.closest('[data-hover-strip]') as HTMLElement;
  return { row, button, strip, line: row.querySelector<HTMLElement>('[data-row-line][data-hover-actions-shown]') };
}

const initial = useSettingsStore.getState();
beforeEach(() => {
  useSettingsStore.setState({
    interfaceLayout: 'default', mailLayout: 'split', density: 'regular', showPreview: true,
    hoverActions: ['delete'], hoverActionsMode: 'inline', cardLines: 0, listColumns: false,
  } as never);
});
afterEach(() => {
  useSettingsStore.setState(initial, true);
  vi.restoreAllMocks();
});

const SUBJECT = { top: 24, height: 20 };

describe.each(ROWS)('pointing at %s in a stacked list', (_name, emails) => {
  it('puts the buttons beside the last line of the preview', () => {
    useSettingsStore.setState({ density: 'comfortable' } as never);
    drawAs({ subject: SUBJECT, preview: { top: 48, height: 40 } });
    const { row, strip, line } = hover(emails);
    expect(line).toHaveTextContent('We picked up your parcel');
    expect(strip.style.top).toBe('68px');
    expect(strip.style.height).toBe('20px');
    expect(row.hasAttribute('data-hover-actions-shown')).toBe(false);
  });

  it.each([
    ['previews are off', { showPreview: false }],
    ['the list is compact', { density: 'compact' }],
  ])('puts them beside the subject when %s', (_when, settings) => {
    useSettingsStore.setState(settings as never);
    drawAs({ subject: SUBJECT });
    const { strip, line } = hover(emails);
    expect(line).toHaveTextContent('Parcel on its way');
    expect(line).not.toHaveTextContent('Courier');
    expect(strip.style.top).toBe('24px');
  });

  it('puts them beside the last attachment when the attachments take two lines', () => {
    drawAs({ subject: SUBJECT, preview: { top: 48, height: 20 }, chips: { top: 74, height: 50 }, lastChip: { top: 102, height: 22 } });
    const { strip, line } = hover(emails.map((e) => withAttachment(e.id)), true);
    expect(line).toHaveTextContent('Q1-Budget');
    expect(strip.style.top).toBe('102px');
    expect(strip.style.height).toBe('22px');
  });

  it('remembers how tall the line was, so making room cannot make the row taller', () => {
    drawAs({ subject: SUBJECT, preview: { top: 48, height: 20 } });
    const { line } = hover(emails);
    expect(line!.style.getPropertyValue('--row-actions-w')).toBe('132px');
    expect(line!.style.getPropertyValue('--row-line-h')).toBe('19.75px');
  });

  it.each([
    ['floating buttons', { hoverActionsMode: 'floating' }],
    ['one-line rows', { mailLayout: 'focus' }],
    ['cards', { cardLines: 3 }],
    ['a table', { listColumns: true }],
  ])('leaves %s as they were', (_shape, settings) => {
    useSettingsStore.setState(settings as never);
    drawAs({ subject: SUBJECT, preview: { top: 48, height: 20 } });
    const { button, line } = hover(emails);
    expect(button).toBeInTheDocument();
    expect(line).toBeNull();
    expect(button.closest('[data-row-actions-line]')).toBeNull();
  });
});

it('makes room on the left in a right-to-left list, whatever language the line is in', () => {
  const css = readFileSync(path.resolve(__dirname, '../../../app/globals.css'), 'utf8');
  const rule = css.match(/html\[dir="rtl"\] \[data-row-line=""\]\[data-hover-actions-shown\] \{([^}]*)\}/);
  expect(rule?.[1]).toMatch(/padding-left:\s*var\(--row-actions-w/);
  expect(rule?.[1]).toMatch(/max-height:\s*var\(--row-line-h/);
});
