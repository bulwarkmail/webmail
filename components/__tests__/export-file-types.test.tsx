import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { CalendarEvent, ContactCard } from '@/lib/jmap/types';

// The app's own exports keep their type: on an iPhone the type is what makes
// Safari offer to add an event or a contact rather than a plain save.

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/browser-navigation')>()),
  apiFetch,
}));
vi.mock('@/stores/toast-store', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('@/components/settings/settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/settings/settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/settings/debug-settings', () => ({ DebugSettings: () => null }));
vi.mock('@/hooks/use-template-sources', () => ({
  useTemplateSources: () => ({ sources: [{ kind: 'personal', templates: [{ id: 't1' }] }], personalHidden: false }),
}));
vi.mock('@/lib/templates/personal-templates', () => ({
  personalTemplatesFor: () => ({ exportAll: () => '[{"id":"t1"}]' }),
}));
vi.mock('@/components/templates/template-manager-modal', () => ({ TemplateManagerModal: () => null }));

import { exportContact } from '@/components/contacts/contact-export';
import { downloadEventICS } from '@/lib/calendar-ics-export';
import { AboutDataSettings } from '@/components/settings/about-data-settings';
import { TemplateSettings } from '@/components/settings/template-settings';
import { PolicyFileSection } from '@/components/admin/org/policy-file-section';

let saved: Blob[];

beforeEach(() => {
  saved = [];
  URL.createObjectURL = vi.fn((blob: Blob) => {
    saved.push(blob);
    return 'blob:export';
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  apiFetch.mockReset();
});

describe('the app saves its exports with their own type', () => {
  it('a contact as text/vcard', async () => {
    const card = { id: 'c1', addressBookIds: {}, name: { full: 'Anna' } } as unknown as ContactCard;
    expect(await exportContact(card)).toBe(true);
    expect(saved[0].type).toBe('text/vcard;charset=utf-8');
  });

  it('an event as text/calendar', () => {
    downloadEventICS({ id: 'e1', uid: 'u1', title: 'Meeting', start: '2026-12-10T10:00:00', duration: 'PT1H' } as unknown as CalendarEvent);
    expect(saved[0].type).toBe('text/calendar;charset=utf-8');
  });

  it('the settings backup as JSON', () => {
    render(<AboutDataSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'export_settings.button' }));
    expect(saved[0].type).toBe('application/json');
  });

  it('the templates as JSON', () => {
    render(<TemplateSettings />);
    fireEvent.click(screen.getByRole('button', { name: /export$/ }));
    expect(saved[0].type).toBe('application/json');
  });

  it('the admin policy with the type the server sent', async () => {
    apiFetch.mockResolvedValue(new Response('{"version":1}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    render(<PolicyFileSection draft={{ setMessage: vi.fn() } as never} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Export policy\.json/ })); });
    expect(saved[0].type).toBe('application/json');
  });
});
