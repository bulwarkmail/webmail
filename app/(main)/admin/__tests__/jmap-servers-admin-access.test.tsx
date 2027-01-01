import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { JmapServersSection } from '../_pages/_jmap-servers-section';
import { withEdit } from '@/lib/admin/edits';
import type { JmapServerEntry } from '@/lib/admin/jmap-servers';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

// Each entry of the admin's server list has a switch for whether its
// superusers may open the admin dashboard without the admin password. It is
// off unless the admin turns it on, and its text is in every language.

describe('a new server row', () => {
  it('keeps what was typed when its URL is cleared to retype it', () => {
    const saved: JmapServerEntry[] = [{ id: 'own', label: 'Own', url: 'https://mail.example.org' }];
    function Page() {
      const [edits, setEdits] = useState<Record<string, unknown>>({});
      return (
        <JmapServersSection
          value={(edits.jmapServers as JmapServerEntry[] | undefined) ?? saved}
          onChange={(next) => setEdits((prev) => withEdit(prev, 'jmapServers', next, saved))}
          onRevert={vi.fn()}
        />
      );
    }
    render(<Page />);
    fireEvent.click(screen.getByRole('button', { name: /add server/i }));
    const url = () => screen.getAllByPlaceholderText('https://mail.example.com')[1];
    fireEvent.change(screen.getAllByPlaceholderText('main')[1], { target: { value: 'new' } });
    fireEvent.change(url(), { target: { value: 'https://new.example' } });
    fireEvent.change(url(), { target: { value: '' } });
    expect(url()).toHaveValue('');
    expect(screen.getAllByPlaceholderText('main')[1]).toHaveValue('new');
  });
});

describe('a stored client secret', () => {
  it('has to be entered again once the client or its provider is another', () => {
    const onChange = vi.fn();
    const saved: JmapServerEntry[] = [{ id: 'own', label: 'Own', url: 'https://mail.example.org', oauth: { clientId: 'webmail', hasClientSecret: true } }];
    render(<JmapServersSection value={saved} onChange={onChange} onRevert={vi.fn()} />);
    const again = () => screen.queryByText(/enter the secret again/i);
    const issuer = screen.getByLabelText('OAuth Issuer URL');
    expect(again()).toBeNull();
    fireEvent.change(issuer, { target: { value: 'https://login.example' } });
    expect(again()).toBeInTheDocument();
    expect(screen.getByLabelText('OAuth Client Secret')).toHaveAccessibleDescription(/enter the secret again/i);
    // Back to the client it was saved with.
    fireEvent.change(issuer, { target: { value: '' } });
    expect(again()).toBeNull();
    fireEvent.change(issuer, { target: { value: 'https://login.example' } });
    fireEvent.change(screen.getByLabelText('OAuth Client Secret'), { target: { value: 'new' } });
    expect(again()).toBeNull();
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ oauth: { clientId: 'webmail', issuerUrl: 'https://login.example', clientSecret: 'new' } })]);
  });
});

describe('the admin access switch in the server list', () => {
  const servers: JmapServerEntry[] = [
    { id: 'own', label: 'Own', url: 'https://mail.example.org', adminAccess: true },
    { id: 'partner', label: 'Partner', url: 'https://partner.example' },
  ];

  it('shows each entry\'s setting and saves a change', () => {
    const onChange = vi.fn();
    render(<JmapServersSection value={servers} onChange={onChange} onRevert={vi.fn()} />);
    const own = screen.getByTestId('jmap-server-admin-access-0');
    const partner = screen.getByTestId('jmap-server-admin-access-1');
    expect(own).toHaveAttribute('aria-checked', 'true');
    expect(partner).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(partner);
    expect(onChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: 'own', adminAccess: true }),
      expect.objectContaining({ id: 'partner', adminAccess: true }),
    ]);

    fireEvent.click(own);
    const [last] = onChange.mock.calls.at(-1) as [JmapServerEntry[]];
    expect(last[0]).not.toHaveProperty('adminAccess');
    expect(last[1].adminAccess).toBe(true);
  });

  it('is off for a new entry', () => {
    const onChange = vi.fn();
    render(<JmapServersSection value={[]} onChange={onChange} onRevert={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /add server/i }));
    fireEvent.change(screen.getByPlaceholderText('main'), { target: { value: 'new' } });
    fireEvent.change(screen.getByPlaceholderText('https://mail.example.com'), { target: { value: 'https://new.example' } });
    expect(screen.getByTestId('jmap-server-admin-access-0')).toHaveAttribute('aria-checked', 'false');
    expect(onChange.mock.calls.at(-1)?.[0][0]).not.toHaveProperty('adminAccess');
  });

  it('has its label and help in every language', () => {
    const dir = path.join(process.cwd(), 'locales');
    const english = JSON.parse(readFileSync(path.join(dir, 'en', 'common.json'), 'utf-8')).admin_access;
    for (const lang of readdirSync(dir)) {
      const text = JSON.parse(readFileSync(path.join(dir, lang, 'common.json'), 'utf-8')).admin_access;
      expect(Object.keys(text ?? {}), lang).toEqual(['label', 'help']);
      expect(text.label.trim().length, lang).toBeGreaterThan(10);
      expect(text.help.trim().length, lang).toBeGreaterThan(30);
      if (lang !== 'en') expect(text.help, lang).not.toBe(english.help);
    }
  });
});
