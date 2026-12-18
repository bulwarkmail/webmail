import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { mockStalwartAccount } from '@/lib/filters/__tests__/sieve-mock';
import { useAuthStore } from '@/stores/auth-store';
import { useVacationStore } from '@/stores/vacation-store';
import { VacationSettings } from '../vacation-settings';

// The out-of-office message in the real vacation card: one editor with
// formatting, whose plain-text part a save derives; real starting text for a
// reply never written; and no way to switch on (or keep on) a blank reply.

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast }));
vi.mock('next-intl', () => {
  const t = (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join(' ')}` : key);
  return { useTranslations: () => t, useLocale: () => 'en' };
});
// The editor hands the card its HTML as typed.
vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: ({ content, onChange, placeholder, toolbar }: { content: string; onChange: (html: string) => void; placeholder?: string; toolbar?: string }) => (
    <textarea data-testid="message-editor" data-toolbar={toolbar ?? 'full'} value={content} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
  ),
}));

const initial = { auth: useAuthStore.getState(), vacation: useVacationStore.getState() };
beforeEach(() => {
  // The card's save timer and the waits below run on a clock the test moves;
  // shouldAdvanceTime keeps waitFor and the store's promises going in between.
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  useAuthStore.setState(initial.auth, true);
  useVacationStore.setState(initial.vacation, true);
});

type Server = ReturnType<typeof mockStalwartAccount>;

async function openCard(server: Server) {
  useAuthStore.setState({ client: server.client as never });
  useVacationStore.setState({ isSupported: true });
  render(<VacationSettings />);
  await waitFor(() => expect(useVacationStore.getState().isLoading).toBe(false));
  await screen.findByText('status.label');
}

const editor = () => screen.getByTestId('message-editor') as HTMLTextAreaElement;
const subject = () => screen.getByRole('textbox', { name: 'message.subject_label' }) as HTMLInputElement;
const replySwitch = () => screen.getByRole('switch', { name: 'status.label' });
const sends = (server: Server) => server.client.setVacationResponse.mock.calls.length;
const lastSent = (server: Server) =>
  server.client.setVacationResponse.mock.calls[sends(server) - 1][0] as {
    isEnabled: boolean; subject: string; textBody: string; htmlBody: string | null;
  };
async function saved(server: Server, count: number) {
  // Past the pause after typing (SAVE_AFTER_TYPING, 800 ms).
  await act(() => vi.advanceTimersByTimeAsync(800));
  await waitFor(() => expect(sends(server)).toBe(count), { timeout: 3000 });
  await waitFor(() => expect(useVacationStore.getState().isSaving).toBe(false));
}
/** Long enough for a save that was due to have started, twice over. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(2500));
const blank = () => mockStalwartAccount('b', [], ['vacation'], { vacation: { subject: '', textBody: '', htmlBody: null } });

describe('the out-of-office message', () => {
  it('starts a reply never written with real text, not a placeholder, and saves it only once used', async () => {
    const server = blank();
    await openCard(server);
    expect(subject().value).toBe('default_subject');
    expect(editor().value).toBe('<p>default_message</p>');
    // Opening the page saves nothing.
    await settle();
    expect(sends(server)).toBe(0);

    fireEvent.click(replySwitch());
    await saved(server, 1);
    expect(lastSent(server)).toMatchObject({
      isEnabled: true,
      subject: 'default_subject',
      htmlBody: '<p>default_message</p>',
      textBody: 'default_message',
    });
  }, 15_000);

  it('keeps the switch off while the message is empty, and says to write one', async () => {
    const server = blank();
    await openCard(server);
    fireEvent.change(editor(), { target: { value: '<p></p>' } });
    // An emptied box looks empty: grey sample text there would read as a message that is set.
    expect(editor().getAttribute('placeholder') ?? '').not.toContain('default_message');
    fireEvent.click(replySwitch());
    expect(replySwitch().getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('write_message_first')).toBeInTheDocument();
    await settle();
    expect(server.client.setVacationResponse.mock.calls.some(([sent]) => (sent as { isEnabled: boolean }).isEnabled)).toBe(false);

    fireEvent.change(editor(), { target: { value: '<p>Back Monday.</p>' } });
    expect(screen.queryByText('write_message_first')).toBeNull();
    fireEvent.click(replySwitch());
    expect(replySwitch().getAttribute('aria-checked')).toBe('true');
  }, 15_000);

  it('does not save a reply that is on once its text is deleted', async () => {
    const server = blank();
    await openCard(server);
    fireEvent.click(replySwitch());
    await saved(server, 1);
    fireEvent.change(editor(), { target: { value: '<p></p>' } });
    expect(screen.getByText('write_message_first')).toBeInTheDocument();
    await settle();
    expect(sends(server)).toBe(1);
  }, 15_000);

  it('saves a formatted message once, with the plain-text part derived from it', async () => {
    const server = mockStalwartAccount('b', [], ['vacation'], { vacation: { textBody: 'away' } });
    await openCard(server);
    // A stored text-only reply opens in the editor.
    expect(editor().value).toBe('<p>away</p>');
    fireEvent.change(editor(), { target: { value: '<p>Away until <b>Monday</b></p>' } });
    await saved(server, 1);
    expect(lastSent(server)).toMatchObject({ htmlBody: '<p>Away until <b>Monday</b></p>', textBody: 'Away until Monday' });

    await settle();
    expect(sends(server)).toBe(1);
    expect(screen.getByRole('status').textContent).toMatch(/saved/);
  }, 15_000);

  it('saves HTML the sanitizer rewrites once', async () => {
    const server = mockStalwartAccount('b', [], ['vacation'], { vacation: { textBody: 'away' } });
    await openCard(server);
    fireEvent.change(editor(), { target: { value: '<p>Away<br/>until Monday.</p>' } });
    await saved(server, 1);
    expect(lastSent(server).htmlBody).toBe('<p>Away<br>until Monday.</p>');

    await settle();
    expect(sends(server)).toBe(1);
  }, 15_000);

  it('switches a stored reply on without rewriting a message nobody edited', async () => {
    const server = mockStalwartAccount('b', [], ['vacation'], { vacation: { htmlBody: '<p>Back on 5 May.</p>', textBody: 'Back soon.' } });
    await openCard(server);
    expect(editor().value).toBe('<p>Back on 5 May.</p>');
    fireEvent.click(replySwitch());
    await saved(server, 1);
    expect(lastSent(server)).toMatchObject({ isEnabled: true, htmlBody: '<p>Back on 5 May.</p>', textBody: 'Back soon.' });
  }, 15_000);
});

// settings-p2-19: a short toolbar for a few lines, and date fields that say
// what an empty one means instead of the browser's "dd.mm.yyyy --:--".
describe('the out-of-office form', () => {
  it('gives the message the short formatting toolbar', async () => {
    await openCard(blank());
    expect(editor().dataset.toolbar).toBe('short');
  });

  it('shows empty dates as words, and the date picker once a field is used', async () => {
    await openCard(blank());
    const from = screen.getByLabelText('from_label') as HTMLInputElement;
    const until = screen.getByLabelText('until_label') as HTMLInputElement;
    expect(from.type).toBe('text');
    expect(from.placeholder).toBe('from_placeholder');
    expect(until.type).toBe('text');
    expect(until.placeholder).toBe('until_placeholder');

    fireEvent.focus(from);
    expect(from.type).toBe('datetime-local');
    fireEvent.change(from, { target: { value: '2030-01-02T09:00' } });
    fireEvent.blur(from);
    // A field with a date keeps the picker; the empty one goes back to words.
    expect(from.type).toBe('datetime-local');
    expect(from.value).toBe('2030-01-02T09:00');
    fireEvent.focus(until);
    fireEvent.blur(until);
    expect(until.type).toBe('text');
  });
});

describe('the out-of-office preview', () => {
  it('shows the reply the server has through the sanitizer', async () => {
    const stored = '<p>Away until Monday</p><form action="https://elsewhere.example/f"><input name="q"></form><img src="x" onerror="window.__ooo = 1">';
    const server = mockStalwartAccount('v', [], ['vacation'], { vacation: { subject: 'Away', textBody: 'Away until Monday', htmlBody: stored } });
    await openCard(server);
    fireEvent.click(screen.getByRole('button', { name: 'preview.show' }));
    const preview = await screen.findByText('Away until Monday', { selector: 'p' });
    const box = preview.parentElement as HTMLElement;
    expect(box.innerHTML).not.toMatch(/<form|onerror|<input/);
  });
});

describe('the out-of-office preview of a stored reply', () => {
  it('loads no picture from elsewhere', async () => {
    const stored = '<p style="background:url(https://elsewhere.example/a.png)">Out of the office this week</p><img src="https://elsewhere.example/b.png">';
    const server = mockStalwartAccount('w', [], ['vacation'], { vacation: { subject: 'Away', textBody: 'Out of the office this week', htmlBody: stored } });
    await openCard(server);
    fireEvent.click(screen.getByRole('button', { name: 'preview.show' }));
    const box = (await screen.findByText('Out of the office this week', { selector: 'p' })).parentElement as HTMLElement;
    expect([...box.querySelectorAll('img')].map((img) => img.getAttribute('src'))).not.toContain('https://elsewhere.example/b.png');
    expect(box.querySelector('p')?.getAttribute('style') ?? '').not.toContain('elsewhere.example');
  });
});

describe('links in the out-of-office preview', () => {
  afterEach(async () => {
    const { clearAllHooks } = await import('@/lib/plugin-hooks');
    clearAllHooks();
  });

  it('go through the plugins\' link check, on a click and from the browser\'s menu', async () => {
    const { uiHooks } = await import('@/lib/plugin-hooks');
    const check = vi.fn(() => false);
    uiHooks.onBeforeExternalLink.register('p1', check);
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const stored = '<p>Away. Urgent: <a href="https://help.example/desk">help desk</a></p>';
    const server = mockStalwartAccount('l', [], ['vacation'], { vacation: { subject: 'Away', textBody: 'Away', htmlBody: stored } });
    await openCard(server);
    fireEvent.click(screen.getByRole('button', { name: 'preview.show' }));
    const link = await screen.findByText('help desk', { selector: 'a' });
    await waitFor(() => expect(link.getAttribute('href')).toMatch(/\/open-link#/));
    await act(async () => { fireEvent.click(link); });
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ href: 'https://help.example/desk' }));
    // The check said no: nothing opens.
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });
});
