'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { useOwnTags, useOwnTagsReady } from '@/hooks/use-account-tags';
import { useConfig } from '@/hooks/use-config';
import { emailStoreIfCreated } from '@/stores/email/store-handle';
import { useAuthStore } from '@/stores/auth-store';
import { loadOwnTags } from '@/stores/own-tags';
import { moveBrowserList, startOwnTags } from '@/stores/own-tags-sync';
import { onOwnTagsRefused } from '@/stores/shared-tags-store';
import { toast } from '@/stores/toast-store';

/**
 * Reads the active account's own tags when it signs in or becomes active,
 * moves this browser's list into the account it belongs to, and says when an
 * account has no room for more. Renders nothing.
 */
export function OwnTagSync() {
  const t = useTranslations('settings.keywords');
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const client = useAuthStore((s) => s.client);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isReady = useOwnTagsReady(activeAccountId);
  const { settingsSyncEnabled, isLoading } = useConfig();
  const tagIds = useOwnTags().map((tag) => tag.id).join('\n');

  useEffect(() => startOwnTags(), []);
  useEffect(() => onOwnTagsRefused(() => { toast.error(t('too_many')); }), [t]);

  useEffect(() => {
    if (!isAuthenticated || !activeAccountId || !client || !isReady || isLoading) return;
    loadOwnTags(activeAccountId);
    moveBrowserList();
  }, [activeAccountId, client, isAuthenticated, isReady, settingsSyncEnabled, isLoading]);

  // The counts of tags that came from another browser. The mail page asks for the first ones.
  const counted = useRef({ client, tagIds });
  useEffect(() => {
    const before = counted.current;
    counted.current = { client, tagIds };
    if (client && before.client === client && before.tagIds !== tagIds) void emailStoreIfCreated()?.getState().fetchTagCounts(client);
  }, [client, tagIds]);

  return null;
}
