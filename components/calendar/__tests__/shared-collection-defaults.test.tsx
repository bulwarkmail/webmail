import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/stores/settings-store';
import { useContactStore } from '@/stores/contact-store';
import { useCalendarStore } from '@/stores/calendar-store';
import type { AddressBook, Calendar } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { ContactForm } from '@/components/contacts/contact-form';
import { EventModal } from '../event-modal';

const client = { setDefaultAddressBook: vi.fn(), setDefaultCalendar: vi.fn() } as unknown as IJMAPClient;
const personal = { id: 'personal', name: 'Personal', isDefault: true };
const team = { id: 'owner:team', originalId: 'team', name: 'Team', accountId: 'owner', isShared: true };
const initial = useSettingsStore.getState();
afterEach(() => { useSettingsStore.setState(initial); });

it('preselects the chosen shared book without changing its owner’s default', async () => {
  const book = { ...team, myRights: { mayWrite: true } } as AddressBook;
  const books = [personal, book];
  useContactStore.setState({ addressBooks: books });
  await useContactStore.getState().setDefaultAddressBook(client, book);
  render(<ContactForm addressBooks={books} onSave={vi.fn()} onCancel={vi.fn()} />);
  expect(screen.getByLabelText('save_to')).toHaveValue(team.id);
  expect(client.setDefaultAddressBook).not.toHaveBeenCalled();
});

it('creates an event in the shared calendar and refuses it after write access is lost', async () => {
  const cal = { ...team, myRights: { mayWriteOwn: true } } as Calendar;
  const calendars = [personal as Calendar, cal];
  useCalendarStore.setState({ calendars, lastEventCalendarIds: { '': personal.id } });
  await useCalendarStore.getState().setDefaultCalendar(client, cal.id);
  const onSave = vi.fn();
  render(<EventModal calendars={calendars} onSave={onSave} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('form.title'), { target: { value: 'Planning' } });
  fireEvent.click(screen.getByText('form.save'));
  await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
  expect(onSave.mock.calls[0][0].calendarIds).toEqual({ [team.id]: true });
  expect(client.setDefaultCalendar).not.toHaveBeenCalled();
  useCalendarStore.setState({ calendars: [{ ...cal, myRights: { ...cal.myRights, mayWriteOwn: false, mayWriteAll: false } }] });
  await expect(useCalendarStore.getState().setDefaultCalendar(client, cal.id)).rejects.toThrow();
});
