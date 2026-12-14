import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AdminSessions } from '../admin-sessions';

afterEach(() => vi.unstubAllGlobals());

it('hides the panel when tracking is disabled', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ enabled: false })));
  const { container } = render(<AdminSessions />);
  await waitFor(() => expect(container).toBeEmptyDOMElement());
});

it('protects the current session, confirms the selection and reports the result', async () => {
  const posts: string[][] = [];
  vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)).ids);
      return Response.json({ revoked: ['other'] });
    }
    const row = { started: 100, active: 110, expires: 200, via: 'group', client: 'Firefox' };
    const sessions = [{ ...row, name: 'Current', current: true, id: 'here' }];
    if (!posts.length) sessions.push({ ...row, name: 'Jo', current: false, id: 'other' });
    return Response.json({ enabled: true, sessions, total: sessions.length });
  }));
  render(<AdminSessions />);
  expect(await screen.findByRole('checkbox', { name: /Current/ })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: /Jo/ }));
  fireEvent.click(screen.getByRole('button', { name: /admin.shell.sign_out/ }));
  expect(posts).toHaveLength(0);
  fireEvent.click(await screen.findByRole('button', { name: 'sidebar.sign_out' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Jo'));
  expect(posts).toEqual([['other']]);
  expect(screen.queryByRole('checkbox', { name: /Jo/ })).toBeNull();
});
