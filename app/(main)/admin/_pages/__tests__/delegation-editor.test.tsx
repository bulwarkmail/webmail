import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DelegationEditor } from '../delegation-editor';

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
