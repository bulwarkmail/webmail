import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { mockStalwartAccount } from '@/lib/filters/__tests__/sieve-mock';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { DEFAULT_ORGANISATION_POLICY, type VacationTemplate } from '@/lib/admin/organisation-policy';
import { useAuthStore } from '@/stores/auth-store';
import { useIdentityStore } from '@/stores/identity-store';
import { usePolicyStore } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useVacationStore } from '@/stores/vacation-store';
import { VacationSettings } from '../vacation-settings';

// Out-of-office templates from the admin library, in the real vacation card
// with its auto-save: picking a template with a deputy saves nothing until
// the deputy is typed and the user applies it; the dates are shown and
// filled in the user's time zone.

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast }));
vi.mock('next-intl', () => {
  const t = (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join(' ')}` : key);
  return { useTranslations: () => t, useLocale: () => 'en-GB' };
});
// The message editor hands the card its HTML as typed.
vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: ({ content, onChange }: { content: string; onChange: (html: string) => void }) => (
    <textarea data-testid="message-editor" value={content} onChange={(e) => onChange(e.target.value)} />
  ),
}));
const editor = () => screen.getByTestId('message-editor') as HTMLTextAreaElement;

const TEMPLATE: VacationTemplate = {
  id: 'holiday',
  name: 'Holiday',
  category: 'Standard',
  subject: 'Away until {end}',
  text: 'I am away until {end}.\nPlease write to {deputy}.\n{name}',
  html: '',
};

const initial = {
  auth: useAuthStore.getState(),
  vacation: useVacationStore.getState(),
  identity: useIdentityStore.getState(),
  policy: usePolicyStore.getState(),
  timeZone: useSettingsStore.getState().timeZone,
};
beforeEach(() => {
  // The card's save timer and the waits below run on a clock the test moves;
  // shouldAdvanceTime keeps waitFor and the store's promises going in between.
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  useAuthStore.setState(initial.auth, true);
  useVacationStore.setState(initial.vacation, true);
  useIdentityStore.setState(initial.identity, true);
  usePolicyStore.setState(initial.policy, true);
  useSettingsStore.setState({ timeZone: initial.timeZone });
});

const part = (field: string, which: 'date_of' | 'time_of') =>
  within(screen.getByRole('group', { name: field })).getByLabelText(new RegExp('^' + which)) as HTMLInputElement;
const shown = (field: string) => part(field, 'date_of').value + ' ' + part(field, 'time_of').value;

async function openCard(library: VacationTemplate[], timeZone = 'Europe/Berlin') {
  const server = mockStalwartAccount('b', [], ['vacation'], {
    vacation: { fromDate: '2026-12-21T08:00:00Z', toDate: '2027-01-03T23:00:00Z', subject: 'Old', textBody: 'Old text' },
  });
  useSettingsStore.setState({ timeZone });
  usePolicyStore.setState({
    policy: { ...DEFAULT_POLICY, organisation: { ...DEFAULT_ORGANISATION_POLICY, vacationTemplates: { library } } },
  });
  useIdentityStore.setState({ identities: [{ id: 'i', name: 'Alice Example', email: 'alice@example.org' } as never] });
  useAuthStore.setState({ client: server.client as never, username: 'alice@example.org' });
  useVacationStore.setState({ isSupported: true });
  render(<VacationSettings />);
  await waitFor(() => expect(useVacationStore.getState().isLoading).toBe(false));
  await screen.findByText('status.label');
  return server;
}

/** Long enough for a save that was due to have started. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(1100));

describe('out-of-office templates', () => {
  it('shows no picker when the organisation has no templates', async () => {
    await openCard([]);
    expect(screen.queryByTestId('vacation-template-picker')).toBeNull();
  });

  it('saves nothing until the deputy is filled in, then fills every placeholder', async () => {
    const server = await openCard([TEMPLATE]);
    fireEvent.change(screen.getByTestId('vacation-template-select'), { target: { value: 'holiday' } });
    await settle();
    expect(server.client.setVacationResponse).not.toHaveBeenCalled();
    expect(editor().value).toBe('<p>Old text</p>');

    // Applying without a deputy refuses and says why.
    fireEvent.click(screen.getByTestId('vacation-template-apply'));
    expect(screen.getByText('deputy_missing')).toBeTruthy();
    await settle();
    expect(server.client.setVacationResponse).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('vacation-template-deputy'), { target: { value: 'bob@example.org' } });
    await settle();
    expect(server.client.setVacationResponse).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('vacation-template-apply'));
    // ICU versions differ in commas, not in the day.
    // The text template goes into the one message editor, line by line.
    expect(editor().value).toMatch(/^<p>I am away until Monday,? 4 January 2027\.<br>Please write to bob@example\.org\.<br>Alice Example<\/p>$/);
    await settle();
    await waitFor(() => expect(server.client.setVacationResponse).toHaveBeenCalledTimes(1));
    const sent = server.client.setVacationResponse.mock.calls[0][0] as { subject: string; textBody: string };
    expect(sent.textBody).toMatch(/^I am away until Monday,? 4 January 2027\.\nPlease write to bob@example\.org\.\nAlice Example$/);
    expect(sent.subject).toMatch(/^Away until Monday,? 4 January 2027$/);
  });

  it('follows a time zone that arrives after the page opened, without saving or shifting the dates', async () => {
    const server = await openCard([], 'UTC');
    expect(shown('until_label')).toBe('03/01/2027 23:00');
    // Settings sync brings the user's zone a moment later.
    act(() => useSettingsStore.setState({ timeZone: 'Asia/Tokyo' }));
    expect(shown('until_label')).toBe('04/01/2027 08:00');
    await settle();
    expect(server.client.setVacationResponse).not.toHaveBeenCalled();
    // An edit afterwards is read on the new clock.
    fireEvent.change(part('from_label', 'time_of'), { target: { value: '09:00' } });
    fireEvent.change(part('from_label', 'date_of'), { target: { value: '2026-12-22' } });
    await settle();
    await waitFor(() => expect(server.client.setVacationResponse).toHaveBeenCalled());
    expect(server.client.setVacationResponse.mock.calls[0][0]).toMatchObject({ fromDate: '2026-12-22T00:00:00.000Z', toDate: '2027-01-03T23:00:00Z' });
  });

  it('shows and fills the dates in the time zone set in Bulwark, not the browser’s', async () => {
    await openCard([{ ...TEMPLATE, text: 'Back {end}', subject: '' }], 'Asia/Tokyo');
    expect(shown('from_label')).toBe('21/12/2026 17:00');
    expect(shown('until_label')).toBe('04/01/2027 08:00');
    fireEvent.change(screen.getByTestId('vacation-template-select'), { target: { value: 'holiday' } });
    fireEvent.click(screen.getByTestId('vacation-template-apply'));
    expect(editor().value).toMatch(/^<p>Back Monday,? 4 January 2027 at 0?8:00<\/p>$/);
  });
});
