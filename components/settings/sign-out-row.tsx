"use client";

import { useTranslations } from 'next-intl';
import { LogOut } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { SettingItem } from './settings-section';

/**
 * "Sign out" on the Account page, so searching Settings for "logout" or
 * "sign out" leads somewhere. It does what the account menu's Sign out does.
 */
export function SignOutRow() {
  const tSidebar = useTranslations('sidebar');
  const t = useTranslations('uxs_structure.sign_out');
  const logout = useAuthStore((s) => s.logout);
  const logoutAll = useAuthStore((s) => s.logoutAll);
  const severalAccounts = useAccountStore((s) => s.accounts.length > 1);
  return (
    <SettingItem label={tSidebar('sign_out')} description={t('description')}>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" size="sm" onClick={() => logout()} data-testid="settings-sign-out">
          <LogOut className="w-4 h-4 me-1" />
          {tSidebar('sign_out')}
        </Button>
        {severalAccounts && (
          <Button variant="outline" size="sm" onClick={() => void logoutAll()} data-testid="settings-sign-out-all">
            {tSidebar('sign_out_all')}
          </Button>
        )}
      </div>
    </SettingItem>
  );
}
