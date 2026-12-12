import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DelegatedConsole } from '../delegated-console';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('../admin-sessions', () => ({ AdminSessions: () => <div>Session controls</div> }));
vi.mock('../logs', () => ({ LogsPage: ({ canExport }: { canExport: boolean }) =>
  <div>{canExport ? 'Export enabled' : 'Read only'}</div> }));

it('lists only effective rights and hides unrelated controls', () => {
  render(<DelegatedConsole permissions={['audit.view']} onLogout={vi.fn()} />);
  fireEvent.click(screen.getByText('Your permissions across this installation'));
  expect(screen.getByText('View audit log')).toBeVisible();
  expect(screen.getByText('Read only')).toBeVisible();
  expect(screen.queryByText('Export audit log')).toBeNull();
  expect(screen.queryByText('Session controls')).toBeNull();
});
