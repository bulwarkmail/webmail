import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AccountSecuritySettings } from '@/components/settings/account-security-settings';
import { useAccountSecurityStore, type EncryptionType } from '@/stores/account-security-store';
import { useAuthStore } from '@/stores/auth-store';

// Settings > Security, encryption at rest: Stalwart reports `Enabled` and
// takes the cipher from the key.

function renderWith(type: EncryptionType) {
  useAuthStore.setState({ isAuthenticated: false, authMode: 'basic', client: null } as never);
  useAccountSecurityStore.setState({
    isStalwart: true, isProbing: false, otpEnabled: false, isSaving: false,
    isLoadingAuth: false, isLoadingPrincipal: false, displayName: 'Ann',
    appPasswords: [], apiKeys: [],
    publicKeys: [
      { id: 'k1', description: 'Used key', key: 'ARMORED-1', emailAddresses: [] },
      { id: 'k2', description: 'Other key', key: 'ARMORED-2', emailAddresses: [] },
    ],
    encryptionConfig: { type, publicKeyId: 'k1', encryptOnAppend: false, allowSpamTraining: false },
  } as never);
  render(<AccountSecuritySettings />);
}

function openConfigureForOtherKey() {
  const buttons = screen.getAllByRole('button', { name: /encryption\.enable_tooltip/ });
  act(() => { fireEvent.click(buttons[0]); });
  expect(screen.getByText(/encryption\.configure_title/)).toBeTruthy();
}

describe('encryption at rest settings', () => {
  it('labels the key in use without the raw Enabled type, and offers no cipher', () => {
    renderWith('Enabled');
    expect(screen.queryByText('Enabled')).toBeNull();
    expect(screen.getByText(/encryption\.in_use/)).toBeTruthy();

    openConfigureForOtherKey();
    expect(screen.queryByLabelText(/encryption\.algorithm_label/)).toBeNull();
  });

  it('keeps the section title while the keys load', () => {
    useAuthStore.setState({ isAuthenticated: false, authMode: 'basic', client: null } as never);
    useAccountSecurityStore.setState({
      isStalwart: true, isProbing: false, otpEnabled: false, isSaving: false,
      isLoadingAuth: true, isLoadingPrincipal: false, displayName: 'Ann',
      appPasswords: [], apiKeys: [], publicKeys: [], encryptionConfig: null,
    } as never);
    render(<AccountSecuritySettings />);
    expect(screen.getByRole('heading', { name: /encryption\.section_title/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /public_keys\.title/ })).toBeNull();
  });
});
