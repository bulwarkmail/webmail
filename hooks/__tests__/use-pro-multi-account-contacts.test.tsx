import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useContactStore } from '@/stores/contact-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useProMultiAccountContacts } from '../use-pro-multi-account-contacts';

it('takes the contacts of the sign-in when the Pro page opens, instead of loading them again', () => {
  const client = { supportsContacts: () => true };
  const fetchAllAccountsContacts = vi.fn().mockResolvedValue(undefined);
  useSettingsStore.setState({ proInterface: true } as never);
  useAccountStore.setState({ accounts: [{ id: 'a', label: 'a', isConnected: true }], activeAccountId: 'a' } as never);
  useAuthStore.setState({ activeAccountId: 'a', client, getClientForAccount: () => client } as never);
  useContactStore.setState({ fetchAllAccountsContacts, fetchAllAccountsAddressBooks: vi.fn().mockResolvedValue(undefined) });
  renderHook(() => useProMultiAccountContacts());
  expect(fetchAllAccountsContacts).toHaveBeenCalledExactlyOnceWith([{ localAccountId: 'a', client }], { unlessJustLoaded: true });
});
