import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// The login page in another language: the subtitle and the theme menu come
// from the translations. Under the card it shows what the operator set and
// nothing about the version or a pending update.

vi.mock('next/navigation', () => ({
  useParams: () => ({ locale: 'de' }),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
}));

const configOverrides = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock('@/hooks/use-config', () => ({
  useConfig: () => ({
    appName: 'Webmail',
    isLoading: false,
    error: null,
    jmapServerUrl: 'https://mail.example.org',
    jmapServers: [],
    loginShowHeading: true,
    loginShowSubtitle: true,
    loginShowTotp: true,
    loginShowRememberMe: true,
    ...configOverrides.value,
  }),
}));

const { default: LoginPage } = await import('../page');
const { useAuthStore } = await import('@/stores/auth-store');

describe('login page translations', () => {
  it('shows the translated subtitle whatever the app is called', async () => {
    // Under an app name the admin gave: with the default name the heading is
    // "Sign in" itself, and the subtitle would repeat it.
    configOverrides.value = { appName: 'Acme Mail' };
    try {
      render(<LoginPage />);
      expect(await screen.findByText('subtitle', {}, { timeout: 10000 })).toBeInTheDocument();
      expect(screen.queryByText('Sign in to your account')).toBeNull();
    } finally {
      configOverrides.value = {};
    }
  }, 30_000);

  it('labels the theme menu from the translations', async () => {
    render(<LoginPage />);
    const button = await screen.findByRole('button', { name: 'theme_button: system' }, { timeout: 10000 });
    fireEvent.click(button);
    expect(screen.getByRole('menu', { name: 'label' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'dark' })).toBeInTheDocument();
  }, 30_000);

  it('shows no version, update notice or empty footer under the card', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 404 }));
    const { useUpdateStore } = await import('@/stores/update-store');
    useUpdateStore.setState({
      status: {
        schema: 1, current: process.env.NEXT_PUBLIC_APP_VERSION || '0.0.0', latest: '99.0.0', updateAvailable: true,
        severity: 'security', url: 'https://example.org/release', advisory: null, checkedAt: '2026-12-01T00:00:00Z',
      },
    });
    try {
      const { container, unmount } = render(<LoginPage />);
      await screen.findByLabelText('username_label', {}, { timeout: 10000 });
      expect(screen.queryByRole('button', { name: /^v\d|security_update|new_version|unsupported/ })).toBeNull();
      expect(container.textContent).not.toMatch(/99\.0\.0|version_line|release_notes/);
      // Nothing of the operator's to show: the footer is the accessibility
      // link alone, marked so a wide window leaves it out (app/login.css).
      const bare = container.querySelector('.login-footer');
      expect(bare).toHaveAttribute('data-narrow-only');
      expect(Array.from(bare?.children ?? []).map((el) => el.getAttribute('data-testid'))).toEqual(['login-accessibility-link']);
      expect(fetched.mock.calls.filter(([url]) => String(url).includes('update-status'))).toEqual([]);
      unmount();

      // What the operator set still goes under the card.
      configOverrides.value = { loginCompanyName: 'Acme GmbH' };
      const branded = render(<LoginPage />);
      await screen.findByLabelText('username_label', {}, { timeout: 10000 });
      expect(branded.container.querySelector('.login-footer')).toHaveTextContent('Acme GmbH');
      expect(branded.container.querySelector('.login-footer')).not.toHaveAttribute('data-narrow-only');
    } finally {
      configOverrides.value = {};
      useUpdateStore.setState({ status: null });
      fetched.mockRestore();
    }
  }, 30_000);

  it('uses the translated email placeholder unless one is configured (#1423)', async () => {
    const { unmount } = render(<LoginPage />);
    expect(await screen.findByLabelText('username_label', {}, { timeout: 10000 }))
      .toHaveAttribute('placeholder', 'username_placeholder');
    unmount();

    configOverrides.value = { loginUsernamePlaceholder: 'max.mustermann@acme.example' };
    try {
      render(<LoginPage />);
      expect(await screen.findByLabelText('username_label', {}, { timeout: 10000 }))
        .toHaveAttribute('placeholder', 'max.mustermann@acme.example');
    } finally {
      configOverrides.value = {};
    }
  }, 30_000);

  it('shows the welcome title and text only when set, in the card and beside it (#2068)', async () => {
    const { unmount } = render(<LoginPage />);
    await screen.findByLabelText('username_label', {}, { timeout: 10000 });
    expect(screen.queryByTestId('login-welcome-card')).toBeNull();
    expect(screen.queryByTestId('login-welcome-side')).toBeNull();
    unmount();

    configOverrides.value = { loginWelcomeTitle: 'Your data', loginWelcomeText: 'Stored in **Denmark**.' };
    try {
      const { container } = render(<LoginPage />);
      await screen.findByLabelText('username_label', {}, { timeout: 10000 });
      const card = screen.getByTestId('login-welcome-card');
      const side = screen.getByTestId('login-welcome-side');
      expect(container.querySelector('.login-card')).toContainElement(card);
      expect(container.querySelector('.login-panel')).not.toContainElement(side);
      for (const place of [card, side]) expect(place).toHaveTextContent('Your data' + 'Stored in Denmark.');
    } finally {
      configOverrides.value = {};
    }
  }, 30_000);

  it('links to the password reset page only when one is configured', async () => {
    const { unmount } = render(<LoginPage />);
    await screen.findByLabelText('username_label', {}, { timeout: 10000 });
    expect(screen.queryByRole('link', { name: 'forgot_password' })).toBeNull();
    unmount();

    configOverrides.value = { loginForgotPasswordUrl: 'https://account.acme.example/forgot' };
    try {
      const view = render(<LoginPage />);
      expect(await screen.findByRole('link', { name: 'forgot_password' }, { timeout: 10000 }))
        .toHaveAttribute('href', 'https://account.acme.example/forgot');
      view.unmount();

      // A script URL from a config that skipped the server's check is not linked.
      configOverrides.value = { loginForgotPasswordUrl: 'javascript:alert(1)' };
      render(<LoginPage />);
      await screen.findByLabelText('username_label', {}, { timeout: 10000 });
      expect(screen.queryByRole('link', { name: 'forgot_password' })).toBeNull();
    } finally {
      configOverrides.value = {};
    }
  }, 30_000);

  it('swaps the OAuth-only card for the password form through the fallback link', async () => {
    configOverrides.value = { oauthOnly: true, oauthPasswordFallbackEnabled: true };
    try {
      render(<LoginPage />);
      // SSO-only card: no password fields, but the demoted toggle link.
      expect(await screen.findByRole('button', { name: /password_toggle/ }, { timeout: 10000 }))
        .toBeInTheDocument();
      expect(screen.queryByLabelText('username_label')).toBeNull();

      act(() => { fireEvent.click(screen.getByRole('button', { name: /password_toggle/ })); });
      expect(await screen.findByLabelText('username_label', {}, { timeout: 10000 })).toBeInTheDocument();
    } finally {
      configOverrides.value = {};
    }
  }, 30_000);

  it('keeps the OAuth-only card without the link when the fallback is off', async () => {
    configOverrides.value = { oauthOnly: true };
    try {
      render(<LoginPage />);
      await screen.findByRole('heading', { level: 1 }, { timeout: 10000 });
      // The SSO-only card replaces the password form once the config is in.
      await waitFor(() => expect(screen.queryByLabelText('username_label')).toBeNull(), { timeout: 10000 });
      expect(screen.queryByRole('button', { name: /password_toggle/ })).toBeNull();
    } finally {
      configOverrides.value = {};
    }
  }, 30_000);
});

describe('login page notices', () => {
  it('asks for the second factor as the next step, not as a failure (#1422)', async () => {
    render(<LoginPage />);
    await screen.findByRole('heading', { level: 1 }, { timeout: 10000 });
    // The page clears the error as it mounts; a sign-in attempt sets it after.
    act(() => { useAuthStore.setState({ error: 'totp_required' }); });
    const notice = await screen.findByTestId('login-error', {}, { timeout: 10000 });
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice.className).toContain('bg-info/5');
    expect(notice.className).not.toContain('destructive');
    expect(notice.className).not.toContain('animate-shake');
  }, 30_000);
});
