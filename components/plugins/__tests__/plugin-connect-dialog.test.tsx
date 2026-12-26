import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const apiFetch = vi.fn();
vi.mock('next-intl', () => {
  const t = (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key);
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('@/lib/browser-navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/browser-navigation')>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));
const appName = vi.hoisted(() => ({ value: 'Webmail' }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: appName.value }) }));

import { PluginConnectDialog } from '../plugin-connect-dialog';
import { originFromInput, requestConnect, type ConnectResult } from '@/lib/plugin-sandbox/connect-dialog';
import { useAuthStore } from '@/stores/auth-store';

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  appName.value = 'Webmail';
});
afterEach(() => { vi.useRealTimers(); });

const TEAM_PERMISSIONS = [
  'authenticate', 'jmapCalendarEventGet', 'jmapCalendarEventUpdate', 'jmapPrincipalGetAvailability', 'jmapQuotaGet', 'jmapSieveSet',
];

function open(mode: 'password' | 'signin' = 'password') {
  let result: Promise<ConnectResult>;
  act(() => {
    result = requestConnect({
      pluginId: 'nextcloud', pluginName: 'Nextcloud', credentialId: 'cloud', mode,
      spec: { label: 'Nextcloud', scope: 'user', inject: { type: 'basic' } },
    });
  });
  return result!;
}

/** A sign-in flow is agreed to with one press, which counts once the dialog has been in view. */
const seen = () => act(() => new Promise<void>((done) => setTimeout(done, 800)));

describe('connect dialog', () => {
  it('sends the password to the server and tells the plugin only that it worked', async () => {
    render(<PluginConnectDialog />);
    const result = open();

    fireEvent.change(screen.getByText('server').parentElement!.querySelector('input')!, { target: { value: 'cloud.example.org/index.php' } });
    fireEvent.change(screen.getByText('username').parentElement!.querySelector('input')!, { target: { value: 'alice' } });
    fireEvent.change(screen.getByText('secret').parentElement!.querySelector('input')!, { target: { value: 'app-pw' } });
    expect(screen.getByText(/intro_password /)).toHaveTextContent('cloud.example.org');
    fireEvent.click(screen.getByRole('button', { name: 'connect' }));

    await expect(result).resolves.toEqual({ connected: true, origin: 'https://cloud.example.org' });
    const [url, init] = apiFetch.mock.calls[0];
    expect(url).toBe('/api/plugin-secrets');
    expect(JSON.parse(init.body)).toMatchObject({
      pluginId: 'nextcloud', credentialId: 'cloud', origin: 'https://cloud.example.org', username: 'alice', secret: 'app-pw',
    });
    expect(JSON.stringify(await result)).not.toContain('app-pw');
  });

  it('only approves the server for a sign-in flow', async () => {
    render(<PluginConnectDialog />);
    const result = open('signin');

    expect(screen.queryByText('secret')).toBeNull();
    fireEvent.change(screen.getByText('server').parentElement!.querySelector('input')!, { target: { value: 'https://cloud.example.org' } });
    await seen();
    fireEvent.click(screen.getByRole('button', { name: 'continue' }));

    await expect(result).resolves.toEqual({ connected: false, origin: 'https://cloud.example.org' });
    expect(JSON.parse(apiFetch.mock.calls[0][1].body)).not.toHaveProperty('secret');
  });

  it('asks nothing for an app password the server makes, and names it', async () => {
    vi.useFakeTimers();
    useAuthStore.setState({ username: 'alice@example.org', serverUrl: 'https://mail.example.org/' });
    render(<PluginConnectDialog />);
    let result: Promise<ConnectResult>;
    act(() => {
      result = requestConnect({
        pluginId: 'team-calendar', pluginName: 'Teamkalender', credentialId: 'stalwart', mode: 'appPassword',
        spec: {
          label: 'Stalwart', scope: 'user', inject: { type: 'basic' },
          appPassword: { permissions: TEAM_PERMISSIONS },
        },
      });
    });

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.querySelector('input')).toBeNull();
    expect(screen.getByText(/intro_app_password /)).toHaveTextContent('"account":"alice@example.org","description":"Plugin: Teamkalender"');
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'right_filters', 'right_calendars_change', 'right_directory', 'right_other {"names":"jmapQuotaGet"}',
    ]);
    // Agreed to with one click: Cancel has the focus, and Connect waits half a second.
    const connect = screen.getByRole('button', { name: 'connect' });
    expect(screen.getByRole('button', { name: 'cancel' })).toHaveFocus();
    expect(connect).toHaveAttribute('aria-disabled', 'true');
    expect(connect).toBeEnabled();
    act(() => { vi.advanceTimersByTime(499); });
    fireEvent.click(connect);
    expect(apiFetch).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(201); });
    expect(connect).not.toHaveAttribute('aria-disabled');
    fireEvent.click(screen.getByRole('button', { name: 'connect' }));

    await expect(result!).resolves.toEqual({ connected: true, origin: 'https://mail.example.org' });
    expect(JSON.parse(apiFetch.mock.calls[0][1].body)).toEqual({
      pluginId: 'team-calendar', credentialId: 'stalwart', label: 'Stalwart', appPassword: true, permissions: TEAM_PERMISSIONS,
    });
  });

  // The wait is per dialog: the one after an agreed one starts off again.
  it('makes Connect wait anew for the next app password', async () => {
    vi.useFakeTimers();
    render(<PluginConnectDialog />);
    const ask = () => requestConnect({
      pluginId: 'team-calendar', pluginName: 'Teamkalender', credentialId: 'stalwart', mode: 'appPassword',
      spec: { label: 'Stalwart', scope: 'user', inject: { type: 'basic' }, appPassword: { permissions: TEAM_PERMISSIONS } },
    });
    let first: Promise<ConnectResult>;
    act(() => { first = ask(); });
    act(() => { vi.advanceTimersByTime(700); });
    expect(screen.getByRole('button', { name: 'connect' })).not.toHaveAttribute('aria-disabled');
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    await expect(first!).resolves.toEqual({ connected: false });

    let second: Promise<ConnectResult>;
    act(() => { second = ask(); });
    expect(screen.getByRole('button', { name: 'connect' })).toHaveAttribute('aria-disabled', 'true');
    act(() => { vi.advanceTimersByTime(700); });
    expect(screen.getByRole('button', { name: 'connect' })).not.toHaveAttribute('aria-disabled');
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    await expect(second!).resolves.toEqual({ connected: false });
  });

  it('names the app as configured, and Bulwark on a stock install', async () => {
    const first = render(<PluginConnectDialog />);
    const result = open('signin');
    expect(screen.getByText(/intro_signin /)).toHaveTextContent('"appName":"Bulwark"');
    first.unmount();

    appName.value = 'Acme Mail';
    render(<PluginConnectDialog />);
    expect(screen.getByText(/intro_signin /)).toHaveTextContent('"appName":"Acme Mail"');
    await seen();
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }); });
    await expect(result).resolves.toEqual({ connected: false });
  });

  // A modal: the first field takes the focus, Tab stays inside, and the
  // focus goes back to what opened it.
  it('holds the focus while open and gives it back after', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    render(<PluginConnectDialog />);
    const result = open();
    const server = screen.getByText('server').parentElement!.querySelector('input')!;
    expect(server).toHaveFocus();
    const dialog = screen.getByRole('dialog');
    fireEvent.keyDown(server, { key: 'Tab', shiftKey: true });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    await expect(result).resolves.toEqual({ connected: false });
    await waitFor(() => expect(opener).toHaveFocus());
    opener.remove();
  });

  // A plugin that suggests the server (the AI assistant's "Change key") sends
  // the user here to type the key: that field takes the focus, not the
  // address that is filled in already.
  it('puts the focus in the first field still to type when the server is suggested', async () => {
    render(<PluginConnectDialog />);
    let result: Promise<ConnectResult>;
    act(() => {
      result = requestConnect({
        pluginId: 'ai-assistant', pluginName: 'AI Assistant', credentialId: 'own-openai', mode: 'password',
        spec: { label: 'Your OpenAI-compatible API key', scope: 'user', inject: { type: 'bearer' } },
        suggestedOrigin: 'https://api.openai.com/v1',
      });
    });
    const server = screen.getByText('server').parentElement!.querySelector('input')!;
    const secret = screen.getByText('secret').parentElement!.querySelector('input')!;
    await waitFor(() => expect(server).toHaveValue('https://api.openai.com/v1'));
    expect(secret).toHaveFocus();
    expect(secret).toHaveAttribute('type', 'password');
    expect(secret).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    await expect(result!).resolves.toEqual({ connected: false });

    // Only the server to approve (a sign-in flow): Cancel takes the focus, and
    // Enter in the filled field doesn't agree until the address is the user's.
    act(() => {
      result = requestConnect({
        pluginId: 'nextcloud', pluginName: 'Nextcloud', credentialId: 'cloud', mode: 'signin',
        spec: { label: 'Nextcloud', scope: 'user', inject: { type: 'basic' } },
        suggestedOrigin: 'https://cloud.example.org',
      });
    });
    const suggested = screen.getByText('server').parentElement!.querySelector('input')!;
    expect(screen.getByRole('button', { name: 'cancel' })).toHaveFocus();
    await seen();
    expect(fireEvent.keyDown(suggested, { key: 'Enter' })).toBe(false);
    fireEvent.change(suggested, { target: { value: 'https://cloud.example.org/mine' } });
    expect(fireEvent.keyDown(suggested, { key: 'Enter' })).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    await result!;
  });

  it('shows the server error and stays open', async () => {
    apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'The server address must start with https://' }), { status: 400 }));
    render(<PluginConnectDialog />);
    const result = open();
    fireEvent.change(screen.getByText('server').parentElement!.querySelector('input')!, { target: { value: 'cloud.example.org' } });
    fireEvent.change(screen.getByText('username').parentElement!.querySelector('input')!, { target: { value: 'alice' } });
    fireEvent.change(screen.getByText('secret').parentElement!.querySelector('input')!, { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'connect' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('must start with https'));
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    await expect(result).resolves.toEqual({ connected: false });
  });
});

describe('originFromInput', () => {
  it('adds https and keeps only the origin', () => {
    expect(originFromInput('cloud.example.org/nextcloud')).toBe('https://cloud.example.org');
    expect(originFromInput('https://u:p@cloud.example.org')).toBeNull();
    expect(originFromInput('javascript:alert(1)')).toBeNull();
  });
});
