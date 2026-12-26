import { vi } from 'vitest';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { invalidateUnifiedMailboxes } from '@/stores/email/account-clients';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { clearAllHooks } from '@/lib/plugin-hooks';

/** Every block starts from fresh stores, hooks and caches, as a test file of its own would. */
export function freshStores() {
  vi.useRealTimers();
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState(), true);
  clearAllHooks();
  forgetFolderLists();
  invalidateUnifiedMailboxes();
  localStorage.clear();
}
