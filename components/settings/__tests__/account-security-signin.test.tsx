import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as OTPAuth from 'otpauth';
import { AccountSecuritySettings } from '../account-security-settings';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { useAccountSecurityStore } from '@/stores/account-security-store';
import { useAuthStore } from '@/stores/auth-store';

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { raw: (key: string) => key });
  return { useTranslations: () => t, useLocale: () => 'en', useFormatter: () => ({ dateTime: String }) };
});

vi.mock('@/hooks/use-config', () => ({
  useConfig: () => ({ oauthEnabled: false }),
}));

vi.mock('@/stores/toast-store', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError, info: vi.fn() },
}));

function signIn(authMode: AccountEntry['authMode'], providerSession: boolean | undefined) {
  const entry = {
    id: 'me@example.com@mail.example.com',
    label: 'me@example.com',
    serverUrl: 'https://mail.example.com',
    username: 'me@example.com',
    authMode,
    cookieSlot: 0,
    rememberMe: false,
    providerSession,
    displayName: '',
    email: 'me@example.com',
    avatarColor: '#000000',
    lastLoginAt: 0,
    isConnected: true,
    hasError: false,
    isDefault: true,
  } as AccountEntry;
  useAccountStore.setState({ accounts: [entry], activeAccountId: entry.id });
  // No client keeps the probe effect quiet; the verdict is set directly.
  useAuthStore.setState({ isAuthenticated: false, authMode, client: null, activeAccountId: entry.id });
}

beforeEach(() => {
  vi.clearAllMocks();
  useAccountSecurityStore.setState({ isStalwart: true, isProbing: false, otpEnabled: false, isSaving: false });
});

describe('AccountSecuritySettings sign-in section', () => {
  it('shows password and two-factor to a password sign-in', () => {
    signIn('basic', false);
    render(<AccountSecuritySettings />);
    expect(screen.getByText('password.title')).toBeInTheDocument();
    // settings-p2-18: the heading is "Two-step sign-in", the row's own name, not "Two-factor authentication".
    expect(screen.getByRole('heading', { name: 'totp.label' })).toBeInTheDocument();
    expect(screen.queryByText('totp.section_title')).toBeNull();
  });

  it('shows them to a password plus TOTP sign-in, which runs on OAuth tokens (#1432)', () => {
    signIn('oauth', false);
    render(<AccountSecuritySettings />);
    expect(screen.getByText('password.title')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'totp.label' })).toBeInTheDocument();
  });

  it('drops the two-step setup when the switch goes off before the code was confirmed', () => {
    signIn('basic', false);
    render(<AccountSecuritySettings />);
    const twoStep = screen.getByRole('switch', { name: 'totp.label' });
    fireEvent.click(twoStep);
    expect(screen.getByText('totp.setup_instructions')).toBeInTheDocument();
    fireEvent.click(twoStep);
    expect(twoStep).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByText('totp.setup_instructions')).toBeNull();
    expect(screen.queryByText('totp.disable_confirm_prompt')).toBeNull();
  });

  it.each([
    ['an identity-provider sign-in', 'oauth', true],
    ['a session from before providerSession was recorded', 'oauth', undefined],
    ['an access-token sign-in', 'token', false],
  ] as const)('hides them for %s', (_name, authMode, providerSession) => {
    signIn(authMode, providerSession);
    render(<AccountSecuritySettings />);
    expect(screen.queryByText('password.title')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'totp.label' })).toBeNull();
    expect(screen.getByText('email_client.title')).toBeInTheDocument();
  });
});

describe('AccountSecuritySettings turning two-step sign-in on', () => {
  it('keeps local mail and the outbox when the session got no tokens and has to be signed in again', async () => {
    signIn('basic', false);
    const enable = vi.fn(async () => false);
    const logout = vi.fn(async () => {});
    useAccountSecurityStore.setState({ enableTotp: enable });
    useAuthStore.setState({ logout });
    render(<AccountSecuritySettings />);
    fireEvent.click(screen.getByRole('switch', { name: 'totp.label' }));
    const url = screen.getByText(/^otpauth:/).textContent!;
    const code = (OTPAuth.URI.parse(url) as OTPAuth.TOTP).generate();
    const setup = screen.getByText('totp.setup_instructions').parentElement!;
    fireEvent.change(setup.querySelector('input[type="password"]')!, { target: { value: 'pw' } });
    fireEvent.change(setup.querySelector('input[inputmode="numeric"]')!, { target: { value: code } });
    fireEvent.click(screen.getByRole('button', { name: 'totp.confirm' }));
    await waitFor(() => expect(logout).toHaveBeenCalledWith({ endProviderSession: false, keepLocalData: true }));
    expect(enable).toHaveBeenCalledWith('pw', url, code);
  });
});

describe('AccountSecuritySettings without a right to the account settings', () => {
  it('lets a sign-in with a code turn two-step sign-in off', async () => {
    signIn('oauth', false);
    const disable = vi.fn(async () => {});
    useAccountSecurityStore.setState({ isStalwart: false, disableTotp: disable });
    render(<AccountSecuritySettings />);
    fireEvent.click(screen.getByRole('button', { name: 'totp.disable' }));
    fireEvent.change(screen.getByLabelText('password.current'), { target: { value: 'pw' } });
    fireEvent.change(screen.getByLabelText('totp.verification_code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'totp.disable' }));
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith('totp.disabled'));
    expect(disable).toHaveBeenCalledWith('pw', '123456');
    expect(screen.queryByRole('button', { name: 'totp.disable' })).toBeNull();
  });

  it('offers that to no provider sign-in', () => {
    signIn('oauth', true);
    useAccountSecurityStore.setState({ isStalwart: false });
    render(<AccountSecuritySettings />);
    expect(screen.queryByRole('button', { name: 'totp.disable' })).toBeNull();
  });
});

describe('AccountSecuritySettings password change', () => {
  function changePassword(container: HTMLElement) {
    const [current, ...fresh] = [
      container.querySelector('input[autocomplete="current-password"]'),
      ...container.querySelectorAll('input[autocomplete="new-password"]'),
    ] as HTMLInputElement[];
    fireEvent.change(current, { target: { value: 'old-password' } });
    for (const input of fresh) fireEvent.change(input, { target: { value: 'new-password-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'password.submit' }));
  }

  it('signs a token session out, since Stalwart revokes its tokens with the old password', async () => {
    signIn('oauth', false);
    const change = vi.fn(async () => {});
    const logout = vi.fn(async () => {});
    useAccountSecurityStore.setState({ changePassword: change });
    useAuthStore.setState({ logout });
    const { container } = render(<AccountSecuritySettings />);
    changePassword(container);
    await waitFor(() => expect(logout).toHaveBeenCalledWith({ endProviderSession: false, keepLocalData: true }));
    expect(change).toHaveBeenCalledWith('old-password', 'new-password-1', undefined);
    expect(mocks.toastSuccess).toHaveBeenCalledWith('password.success', 'password.sign_in_again');
  });

  it('signs nobody out when another account was opened before the answer came', async () => {
    signIn('oauth', false);
    const logout = vi.fn(async () => {});
    useAccountSecurityStore.setState({
      changePassword: async () => { useAuthStore.setState({ activeAccountId: 'other@example.com@mail.example.com' }); },
    });
    useAuthStore.setState({ logout });
    const { container } = render(<AccountSecuritySettings />);
    changePassword(container);
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith('password.success'));
    expect(logout).not.toHaveBeenCalled();
  });

  it('keeps a password session signed in', async () => {
    signIn('basic', false);
    const change = vi.fn(async () => {});
    const logout = vi.fn(async () => {});
    useAccountSecurityStore.setState({ changePassword: change });
    useAuthStore.setState({ logout });
    const { container } = render(<AccountSecuritySettings />);
    changePassword(container);
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith('password.success'));
    expect(logout).not.toHaveBeenCalled();
  });
});
