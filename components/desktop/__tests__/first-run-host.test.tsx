import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The desktop app's first run: who is asked what, once, and what the answers do.

vi.mock('next-intl', () => ({
  useLocale: () => 'en',
  useTranslations: (ns?: string) => (key: string, values?: Record<string, unknown>) => `${ns ? `${ns}.` : ''}${key}${values ? ` ${Object.values(values).join('/')}` : ''}`,
}));
const view = vi.hoisted(() => ({ wide: true, sync: true }));
vi.mock('@/hooks/use-media-query', async (importOriginal) => ({ ...(await importOriginal<object>()), useIsDesktop: () => view.wide, useMediaQuery: () => false }));
vi.mock('@/hooks/use-config', async (importOriginal) => ({ ...(await importOriginal<object>()), fetchConfig: async () => ({ settingsSyncEnabled: view.sync }) }));

const ACCOUNT = 'acct-1';
const bridge = { due: vi.fn(async () => true), done: vi.fn() };

async function load({ outcome = 'none', firstRun = true, policy = {} }: { outcome?: 'copy' | 'none' | 'failed'; firstRun?: boolean; policy?: object } = {}) {
  vi.resetModules();
  window.bulwarkDesktop = { version: 1, platform: 'win32', ...(firstRun ? { firstRun: bridge } : {}) };
  const { FirstRunHost } = await import('../first-run-host');
  const { useFirstRunStore } = await import('@/lib/desktop/first-run');
  const { useSettingsStore } = await import('@/stores/settings-store');
  const { useThemeStore } = await import('@/stores/theme-store');
  const { usePolicyStore } = await import('@/stores/policy-store');
  const { useAuthStore } = await import('@/stores/auth-store');
  const { useAccountStore } = await import('@/stores/account-store');
  const { useSettingsMetadataSyncStore } = await import('@/stores/settings-metadata-sync');
  const { settleSettingsLoad } = await import('@/stores/settings-owner');
  const { DEFAULT_POLICY } = await import('@/lib/admin/types');
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, ...policy }, loaded: true, partial: false });
  useSettingsMetadataSyncStore.setState({ status: 'unsupported' });
  settleSettingsLoad(ACCOUNT, outcome);
  await act(async () => { render(<FirstRunHost />); });
  const signIn = () => act(async () => {
    useAccountStore.setState({ activeAccountId: ACCOUNT });
    useAuthStore.setState({ isAuthenticated: true, isDemoMode: false });
  });
  return { signIn, FirstRunHost, usePolicyStore, useFirstRunStore, useSettingsStore, useThemeStore, useSettingsMetadataSyncStore };
}

const THEME = 'settings.appearance.theme.label';
const LAYOUT = 'first_run.layout_title';
const heading = (name: string) => screen.findByRole('heading', { name });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name: `first_run.${name}` }));
const radio = (value: string) => document.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;

// The first load transforms the stores and all they import, which counts for no test.
beforeAll(async () => { await load(); cleanup(); }, 60_000);

beforeEach(() => {
  view.wide = true;
  view.sync = true;
  bridge.due.mockClear().mockResolvedValue(true);
  bridge.done.mockClear();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  delete window.bulwarkDesktop;
});

describe('who is asked', () => {
  it('somebody new to Bulwark: light or dark, then the layout, after the sign-in', async () => {
    const { signIn, useFirstRunStore } = await load();
    expect(screen.queryByRole('dialog')).toBeNull();
    await signIn();
    await heading(THEME);
    expect(screen.getByText('tour.step_counter 1/2')).toBeInTheDocument();
    expect(document.activeElement).toHaveTextContent(THEME);
    click('continue');
    await heading(LAYOUT);
    expect(document.activeElement).toHaveTextContent(LAYOUT);
    click('continue');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useFirstRunStore.getState().phase).toBe('over');
    expect(bridge.done).toHaveBeenCalled();
  });

  it('an account with its settings only the layout, since Tabs are per device', async () => {
    const { signIn } = await load({ outcome: 'copy' });
    await signIn();
    await heading(LAYOUT);
    expect(screen.queryByText(/step_counter/)).toBeNull();
  });

  it('an account the mobile app keeps settings in counts as one that has them', async () => {
    const { signIn, useSettingsMetadataSyncStore } = await load();
    useSettingsMetadataSyncStore.setState({ status: 'synced', hadSettings: true });
    await signIn();
    await heading(LAYOUT);
  });

  it('a server without settings sync has nothing of anybody: a new device is asked both', async () => {
    view.sync = false;
    const { signIn } = await load({ outcome: 'failed' });
    await signIn();
    await heading(THEME);
  });

  it('a server that only ever gives the public part of its policy (the app on its own)', async () => {
    const { signIn, usePolicyStore } = await load();
    const refresh = vi.fn(async () => {});
    usePolicyStore.setState({ partial: true, refreshIfPartial: refresh });
    await signIn();
    await heading(THEME);
    expect(refresh).toHaveBeenCalled();
  });

  it.each([
    ['the app was used before', { due: false }],
    ['the app is older and has no say in it', { firstRun: false }],
    ["the account's settings couldn't be read", { outcome: 'failed' as const }],
  ])('nobody when %s', async (_name, { due = true, ...options }: { due?: boolean; firstRun?: boolean; outcome?: 'failed' }) => {
    bridge.due.mockResolvedValue(due);
    const { signIn, useFirstRunStore } = await load(options);
    await signIn();
    await waitFor(() => expect(useFirstRunStore.getState().phase).toBe('over'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("not about what the organisation decides", async () => {
    const locked = { locked: true, hidden: false };
    const { signIn, useFirstRunStore } = await load({
      policy: { themePolicy: { defaultColorMode: 'dark', lockColorMode: true }, restrictions: { interfaceLayout: locked, proInterface: locked } },
    });
    await signIn();
    await waitFor(() => expect(useFirstRunStore.getState().phase).toBe('over'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('the answers', () => {
  it('light or dark shows at once, and Skip puts back what was set', async () => {
    const { signIn, useThemeStore } = await load();
    await signIn();
    await heading(THEME);
    expect(radio('system').checked).toBe(true);
    fireEvent.click(radio('dark'));
    expect(document.documentElement).toHaveClass('dark');
    click('skip');
    await heading(LAYOUT);
    expect(useThemeStore.getState()).toMatchObject({ theme: 'system', themeChosen: false });
  });

  it('a layout shows at once; Tabs turn on with Continue and leave the other choice alone', async () => {
    const { signIn, useSettingsStore } = await load({ outcome: 'copy' });
    await signIn();
    await heading(LAYOUT);
    expect(radio('default').checked).toBe(true);
    fireEvent.click(radio('mountain-view'));
    expect(useSettingsStore.getState().interfaceLayout).toBe('mountain-view');
    fireEvent.click(radio('tabs'));
    expect(radio('tabs').checked).toBe(true);
    expect(useSettingsStore.getState()).toMatchObject({ interfaceLayout: 'default', proInterface: false });
    click('continue');
    expect(useSettingsStore.getState().proInterface).toBe(true);
    // The welcome box comes next: the tour's step about tabs doesn't pile up on it.
    expect(localStorage.getItem('bulwark.tabsIntro.v1')).toBeNull();
  });

  it('a reload goes on at the page it was on, also when the server has settings by then', async () => {
    const first = await load();
    await first.signIn();
    await heading(THEME);
    click('continue');
    await heading(LAYOUT);
    cleanup();
    bridge.due.mockResolvedValue(false);
    const { signIn } = await load({ outcome: 'copy' });
    await signIn();
    await heading(LAYOUT);
    click('skip');
    expect(localStorage.getItem('bulwark.firstRun.v1')).toBeNull();
  });

  it('Back returns to light or dark', async () => {
    const { signIn } = await load();
    await signIn();
    await heading(THEME);
    fireEvent.click(radio('light'));
    click('continue');
    await heading(LAYOUT);
    fireEvent.click(screen.getByRole('button', { name: 'tour.back' }));
    await heading(THEME);
    expect(radio('light').checked).toBe(true);
  });
});
