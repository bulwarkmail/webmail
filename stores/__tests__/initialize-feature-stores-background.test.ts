import { afterEach, describe, expect, it, vi } from 'vitest';
import { initializeFeatureStores } from '@/stores/auth/session-activation';
import { useContactStore } from '@/stores/contact-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useVacationStore } from '@/stores/vacation-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// A sign-in's first loads for pages not on screen go as background work;
// the page on screen waits for its own.

const client = {
  supportsContacts: () => true,
  supportsPrincipals: () => false,
  supportsVacationResponse: () => true,
  supportsCalendars: () => true,
  supportsSieve: () => false,
} as unknown as IJMAPClient;

function spies() {
  const fetchAddressBooks = vi.fn(async () => {});
  const fetchContacts = vi.fn(async () => {});
  const fetchCalendars = vi.fn(async () => {});
  const fetchVacationResponse = vi.fn(async () => {});
  useContactStore.setState({ fetchAddressBooks, fetchContacts } as never);
  useCalendarStore.setState({ fetchCalendars } as never);
  useVacationStore.setState({ fetchVacationResponse } as never);
  return { fetchAddressBooks, fetchContacts, fetchCalendars, fetchVacationResponse };
}

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('a sign-in on the mail page', () => {
  it('loads contacts, calendars and the vacation reply as background work', () => {
    window.history.replaceState(null, '', '/mail');
    const s = spies();
    initializeFeatureStores(client);
    expect(s.fetchAddressBooks).toHaveBeenCalledWith(client, { background: true });
    expect(s.fetchContacts).toHaveBeenCalledWith(client, { background: true });
    expect(s.fetchCalendars).toHaveBeenCalledWith(client, expect.objectContaining({ background: true }));
    expect(s.fetchVacationResponse).toHaveBeenCalledWith(client, undefined, { background: true });
  });
});

describe('a sign-in on another page', () => {
  it('waits for what that page shows', () => {
    window.history.replaceState(null, '', '/calendar/week/2026-12-14');
    let s = spies();
    initializeFeatureStores(client);
    expect(s.fetchCalendars).toHaveBeenCalledWith(client, expect.objectContaining({ background: false }));
    expect(s.fetchContacts).toHaveBeenCalledWith(client, { background: true });

    window.history.replaceState(null, '', '/contacts');
    s = spies();
    initializeFeatureStores(client);
    expect(s.fetchContacts).toHaveBeenCalledWith(client, { background: false });
    expect(s.fetchCalendars).toHaveBeenCalledWith(client, expect.objectContaining({ background: true }));
  });
});
