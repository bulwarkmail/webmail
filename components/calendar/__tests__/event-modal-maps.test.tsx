import { render, screen } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { EventModal } from '../event-modal';
import { setNoThirdPartyTraffic } from '@/lib/third-party-mode';
import { useSettingsStore } from '@/stores/settings-store';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';

// #903 for the full event view: an address opens a map service only while
// third-party traffic is allowed, as on the event card; #1972: the one the
// user chose.

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
  useFormatter: () => ({
    dateTime: (d: Date | string) => String(d),
    relativeTime: (d: Date | string) => String(d),
    number: (n: number) => String(n),
  }),
}));

const calendars = [
  { id: 'cal-1', name: 'Work', isDefault: true, myRights: { mayWriteAll: true, mayWriteOwn: true } },
] as unknown as Calendar[];

function renderView() {
  const event = {
    id: 'evt-1', '@type': 'Event', uid: 'uid-1', calendarIds: { 'cal-1': true }, title: 'Visit', description: '',
    start: '2026-11-20T10:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin', showWithoutTime: false,
    participants: null, recurrenceRules: null, virtualLocations: null, alerts: null,
    locations: { l1: { '@type': 'Location', name: 'Hauptstrasse 1, Berlin' } },
  } as unknown as CalendarEvent;
  render(<EventModal event={event} calendars={calendars} onSave={vi.fn()} onClose={vi.fn()} />);
  return screen.getByTitle('Hauptstrasse 1, Berlin');
}

afterEach(() => {
  setNoThirdPartyTraffic(false);
  useSettingsStore.setState({ mapsProvider: 'google' });
});

describe('EventModal address link', () => {
  it('opens Google Maps with third-party traffic allowed', () => {
    expect(renderView().getAttribute('href')).toMatch(/^https:\/\/www\.google\.com\/maps\//);
  });

  it('opens the map service the user chose (#1972)', () => {
    useSettingsStore.setState({ mapsProvider: 'openstreetmap' });
    expect(renderView().getAttribute('href')).toBe('https://www.openstreetmap.org/search?query=Hauptstrasse%201%2C%20Berlin');
  });

  it('opens cartes.app when chosen (#1972)', () => {
    useSettingsStore.setState({ mapsProvider: 'cartes' });
    expect(renderView().getAttribute('href')).toBe('https://cartes.app/?q=Hauptstrasse%201%2C%20Berlin');
  });

  it('has no maps link with no third-party traffic', () => {
    setNoThirdPartyTraffic(true);
    expect(renderView().getAttribute('href')).toBeNull();
  });

  it('has no maps link while the config is still unknown', () => {
    setNoThirdPartyTraffic('unknown');
    expect(renderView().getAttribute('href')).toBeNull();
  });
});
