import { NextIntlClientProvider } from 'next-intl';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.unmock('next-intl');

import { noteNotTold } from '@/lib/jmap/not-told';
import { SchedulingDeniedError } from '@/lib/jmap/scheduling-error';
import { useToastStore } from '@/stores/toast-store';
import { useCalendarErrorMessage } from '../use-calendar-error-message';
import { useNotToldNotices } from '../use-not-told-notices';
import de from '@/locales/de/common.json';

const wrapper = ({ children }: { children: ReactNode }) => <NextIntlClientProvider locale="de" messages={de}>{children}</NextIntlClientProvider>;
const cara = { code: 'notInvited', emails: ['cara@example.org'], description: 'no cancellation went to cara' };

afterEach(() => useToastStore.setState({ toasts: [] }));

describe('the reasons why others were not told', () => {
  it('are said in the user\'s language with the people named, and nothing when the server says nothing', () => {
    const { unmount } = renderHook(() => useNotToldNotices(), { wrapper });
    noteNotTold({ updated: { a: null, b: null }, notTold: { a: [cara, { code: 'noAddress', emails: ['Ben', 'Dora'], description: 'x' }], b: [cara] } });
    noteNotTold({ updated: { a: null } });
    const shown = useToastStore.getState().toasts.map((toast) => [toast.type, toast.title, toast.message]);
    expect(shown).toEqual([['warning', 'Nicht alle wurden benachrichtigt',
      'Nicht von hier aus eingeladen und deshalb ohne Absage: cara@example.org. Für Ben und Dora gibt es keine gültige E-Mail-Adresse.']]);
    unmount();
  });

  it('name whom it is about after a change that is made, not in a question about one', () => {
    const { unmount } = renderHook(() => useNotToldNotices(), { wrapper });
    const down = { code: 'unreachable', emails: ['ben@example.org'], description: 'x' };
    noteNotTold({ notTold: { a: [down] } });
    expect(useToastStore.getState().toasts[0].message).toBe('Der Mailserver für den Versand ist nicht erreichbar. Nicht benachrichtigt: ben@example.org.');
    unmount();
    const { result } = renderHook(() => useCalendarErrorMessage(), { wrapper });
    expect(result.current(new SchedulingDeniedError('x', true, down), 'Termin konnte nicht gelöscht werden'))
      .toBe('Termin konnte nicht gelöscht werden. Der Mailserver für den Versand ist nicht erreichbar.');
  });

  it('are the server\'s own words for a code the app doesn\'t know', () => {
    const { unmount } = renderHook(() => useNotToldNotices(), { wrapper });
    noteNotTold({ notTold: { a: [{ code: 'fromTheFuture', description: 'something else went wrong' }] } });
    expect(useToastStore.getState().toasts[0].message).toBe('Something else went wrong.');
    unmount();
  });

  it('are left out rather than a lone full stop when the server gives no words either', () => {
    const { result } = renderHook(() => useCalendarErrorMessage(), { wrapper });
    expect(result.current(new SchedulingDeniedError('x', true, { code: 'fromTheFuture', description: '' }), 'Termin konnte nicht gespeichert werden'))
      .toBe('Termin konnte nicht gespeichert werden');
  });

  it('say to wait before another try only for a change that wasn\'t made', () => {
    const uncertain = { code: 'uncertain', emails: ['ben@example.org'], description: 'x' };
    const { unmount } = renderHook(() => useNotToldNotices(), { wrapper });
    noteNotTold({ notTold: { a: [uncertain] } });
    expect(useToastStore.getState().toasts[0].message).not.toContain('15 Minuten');
    unmount();
    const { result } = renderHook(() => useCalendarErrorMessage(), { wrapper });
    expect(result.current(new SchedulingDeniedError('x', true, uncertain), 'Fehler')).toContain('15 Minuten');
  });

  it('follow what didn\'t work, with who got the message already', () => {
    const { result } = renderHook(() => useCalendarErrorMessage(), { wrapper });
    const refused = new SchedulingDeniedError('x', true, { code: 'tooMany', limit: 100, told: ['ben@example.org'], description: 'x' });
    expect(result.current(refused, 'Termin konnte nicht gespeichert werden'))
      .toBe('Termin konnte nicht gespeichert werden. Einladungen gehen an höchstens 100 Personen pro Stunde. Versuchen Sie es später erneut. Die Nachricht ging bereits an ben@example.org.');
  });
});
