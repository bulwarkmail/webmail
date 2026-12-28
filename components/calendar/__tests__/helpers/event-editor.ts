import { expect, type vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { CalendarEvent } from '@/lib/jmap/types';

/** Show as, status, visibility, colour, invitations and files sit under More options. */
export function openMoreOptions() {
  const more = screen.queryByRole('button', { name: 'quick_create.more_options' });
  if (more) fireEvent.click(more);
}

/** Presses Save and returns what the editor hands to `onSave`. */
export async function savedData(onSave: ReturnType<typeof vi.fn>): Promise<Partial<CalendarEvent>> {
  fireEvent.click(screen.getByText('form.save'));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  return onSave.mock.calls[0][0];
}
