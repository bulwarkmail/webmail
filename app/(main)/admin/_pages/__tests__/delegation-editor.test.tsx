import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const enter = (field: string, value: string) => {
  const group = within(screen.getByRole('group', { name: field }));
  const [date, time] = value ? value.split('T') : ['', ''];
  fireEvent.change(group.getByLabelText(/: date$/), { target: { value: date } });
  if (time) fireEvent.change(group.getByLabelText(/: time$/), { target: { value: time } });
};
import { DelegationEditor } from '../delegation-editor';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

afterEach(() => vi.unstubAllGlobals());

it('shows the installation boundary and only changes a named assignment after confirmation', async () => {
  const calls: RequestInit[] = [];
  const access = {
    enabled: true, servers: ['https://mail.example.org'], version: 'v1', inventory: true,
    policy: { roles: [], assignments: [] },
  };
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'PUT') return Response.json(access);
    calls.push(init);
    return Response.json({ version: 'v2', policy: JSON.parse(String(init.body)).policy });
  }));
  render(<DelegationEditor automatic />);
  expect(await screen.findByText(/entire Bulwark installation/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Account or group'), { target: { value: 'audit@example.org' } });
  fireEvent.click(screen.getByRole('button', { name: 'Assign role' }));
  expect(calls).toHaveLength(0);
  fireEvent.click(await screen.findByRole('button', { name: 'Save access' }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(JSON.parse(String(calls[0].body))).toMatchObject({
    version: 'v1', policy: { assignments: [{ principal: 'audit@example.org', role: 'auditor', scope: {} }] },
  });
  expect(await screen.findByRole('button', { name: 'Remove' })).toBeEnabled();
});

it('simulates a delegated schedule before confirming the assignment', async () => {
  const server = 'https://mail.example.org';
  const fetcher = vi.fn(async () => Response.json({
    enabled: true, servers: [server], version: 'v1', inventory: true, policy: { roles: [], assignments: [] },
  }));
  vi.stubGlobal('fetch', fetcher);
  render(<DelegationEditor automatic />);
  fireEvent.change(await screen.findByLabelText('Access hours'),{target:{value:'enforce'}});
  const end = screen.getByLabelText('End UTC');
  fireEvent.change(end, {target:{value:'21:30'}});
  const midnight = screen.getByLabelText(/End at midnight/);
  fireEvent.click(midnight);
  expect(end).toBeDisabled();
  fireEvent.click(midnight);
  expect(end).toHaveValue('21:30');
  fireEvent.change(end, {target:{value:'17:00'}});
  enter('Simulate sign-in time (UTC)', '2026-11-01T10:00');
  expect(screen.getByText(/assignment would be denied/)).toBeVisible();
  enter('Simulate sign-in time (UTC)', '2026-11-02T10:00');
  expect(screen.getByText(/Inside the scheduled hours/)).toBeVisible();
  enter('Expires (local time, optional)', '2026-10-15T10:00');
  expect(screen.getByText(/already have expired/)).toBeVisible();
  enter('Expires (local time, optional)', '');
  fireEvent.change(screen.getByLabelText('Account or group'), { target: { value: 'audit@example.org' } });
  fireEvent.click(screen.getByRole('button', { name: 'Assign role' }));
  expect(await screen.findByText(/Mon, Tue, Wed, Thu, Fri 09:00 to 17:00 UTC/)).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('shows assignment impact, prevents deleting an assigned role and confirms permission changes', async () => {
  const calls: RequestInit[] = [];
  const issuer = 'https://mail.example.org';
  const access = {
    enabled: true, servers: [issuer], version: 'v1', inventory: true,
    policy: {
      roles: [{ id: 'ops', name: 'Operations', permissions: ['audit.view'] }],
      assignments: [{ id: 'a', issuer, kind: 'account', principal: 'Jo', role: 'ops', scope: {} }],
    },
  };
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'PUT') return Response.json(access);
    calls.push(init);
    return Response.json({ version: 'v2', policy: JSON.parse(String(init.body)).policy });
  }));
  render(<DelegationEditor automatic />);
  fireEvent.click(await screen.findByText('Manage custom roles'));
  fireEvent.change(screen.getByLabelText('Custom role'), { target: { value: 'ops' } });
  expect(screen.getByRole('button', { name: 'Delete role' })).toBeDisabled();
  fireEvent.click(screen.getByLabelText('Export audit log'));
  fireEvent.click(screen.getByRole('button', { name: 'Update role' }));
  expect(calls).toHaveLength(0);
  fireEvent.click(await screen.findByRole('button', { name: 'Save access' }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(JSON.parse(String(calls[0].body)).policy).toEqual({
    ...access.policy, roles: [{ id: 'ops', name: 'Operations', permissions: ['audit.view', 'audit.export'] }],
  });
});

it('requires a reason, a server preview and explicit confirmation before applying removals', async () => {
  const grant = { id: 'ops', role: 'auditor', principal: 'Operations', issuer: 'https://work.test', kind: 'idp', scope: {} };
  const decisions = [{ id: 'ops', decision: 'revoke' }];
  const calls: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({
      enabled: true, servers: [], version: 'v1', inventory: true,
      policy: { roles: [], assignments: [grant] },
    });
    const body = JSON.parse(String(init.body));
    calls.push(body);
    return Response.json(body.confirm ? { saved: true } : {
      saved: false, id: 'preview', decisions: [{
        assignment: grant, decision: 'revoke', roleName: 'auditor', permissions: ['audit.view'],
      }],
    });
  }));
  render(<DelegationEditor automatic />);
  fireEvent.click(await screen.findByText('Review delegated access'));
  fireEvent.change(screen.getByRole('combobox', { name: /Operations/ }), { target: { value: 'revoke' } });
  const button = screen.getByRole('button', { name: /Preview decisions/ });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Reason for these decisions'), { target: { value: 'Team changed' } });
  fireEvent.click(button);
  const apply = await screen.findByRole('button', { name: 'Apply decisions' });
  expect(calls).toEqual([{ version: 'v1', reason: 'Team changed', decisions }]);
  fireEvent.click(apply);
  await waitFor(() => expect(calls[1]).toEqual({ version: 'v1', reason: 'Team changed', decisions, confirm: 'preview' }));
});

it('removes an assignment from the policy as it is when the question in its row is answered', async () => {
  const calls: { version: string; policy: { assignments: unknown[]; roles: { name: string }[] } }[] = [];
  const issuer = 'https://mail.example.org';
  const access = {
    enabled: true, servers: [issuer], version: 'v1', inventory: true,
    policy: {
      roles: [{ id: 'ops', name: 'Operations', permissions: ['audit.view'] }],
      assignments: [{ id: 'a', issuer, kind: 'account', principal: 'Jo', role: 'ops', scope: {} }],
    },
  };
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'PUT') return Response.json(access);
    const body = JSON.parse(String(init.body));
    calls.push(body);
    return Response.json({ version: 'v' + (calls.length + 1), policy: body.policy });
  }));
  render(<DelegationEditor automatic />);
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
  const question = await screen.findByRole('group', { name: /Remove this assignment for Jo/ });
  fireEvent.click(screen.getByText('Manage custom roles'));
  fireEvent.change(screen.getByLabelText('Custom role'), { target: { value: 'ops' } });
  fireEvent.change(screen.getByLabelText('Role name'), { target: { value: 'Night shift' } });
  fireEvent.click(screen.getByRole('button', { name: 'Update role' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Save access' }));
  await waitFor(() => expect(calls).toHaveLength(1));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Assign role' })).toBeEnabled());
  fireEvent.click(within(question).getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1]).toMatchObject({ version: 'v2', policy: { assignments: [], roles: [{ name: 'Night shift' }] } });
});
