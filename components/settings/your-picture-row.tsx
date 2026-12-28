'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from '@/components/icons';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { SettingItem } from './settings-section';
import { MAX_CONTACT_PHOTO_BYTES, processImageFile } from '@/components/contacts/contact-photo-file';
import { useConnectionState } from '@/hooks/use-connection-state';
import { isOfflineNow } from '@/lib/offline/state';
import {
  collectOwnAddresses,
  removeOwnContactPhoto,
  resolveOwnContactPhotoTarget,
  saveOwnContactPhoto,
} from '@/lib/own-contact-photo';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useContactStore } from '@/stores/contact-store';
import { useIdentityStore } from '@/stores/identity-store';
import { usePolicyStore } from '@/stores/policy-store';
import { toast } from '@/stores/toast-store';

/**
 * "Your picture" on the Account page: stored as the photo on the signed-in
 * user's own contact card. Hidden when the server has no contacts capability
 * or the organisation policy disables contacts.
 */
export function YourPictureRow({ fallbackName }: { fallbackName?: string }) {
  const t = useTranslations('uxs2_ident.your_picture');
  const tForm = useTranslations('contacts.form');
  const client = useAuthStore((s) => s.client);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const primaryIdentity = useAuthStore((s) => s.primaryIdentity);
  const username = useAuthStore((s) => s.username);
  const identities = useIdentityStore((s) => s.identities);
  const account = useAccountStore((s) => (activeAccountId ? s.getAccountById(activeAccountId) : undefined));
  const contactsEnabled = usePolicyStore((s) => s.isFeatureEnabled('contactsEnabled'));
  const contacts = useContactStore((s) => s.contacts);
  const addressBooks = useContactStore((s) => s.addressBooks);
  const contactsLoaded = useContactStore((s) => s.contactsLoaded);
  const fetchAddressBooks = useContactStore((s) => s.fetchAddressBooks);
  const fetchContacts = useContactStore((s) => s.fetchContacts);
  const { offline } = useConnectionState();

  const supportsContacts = Boolean(client?.supportsContacts?.());
  const available = Boolean(client && supportsContacts && contactsEnabled);

  const [isLoadingData, setIsLoadingData] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setError(null);
    setLoadFailed(false);
  }, [client, activeAccountId]);

  useEffect(() => {
    if (!available || !client || offline) return;
    const state = useContactStore.getState();
    const hasBooks = state.addressBooks.some((b) => !b.localAccountId || b.localAccountId === activeAccountId);
    if (state.contactsLoaded && hasBooks) return;
    let cancelled = false;
    setIsLoadingData(true);
    setLoadFailed(false);
    Promise.all([
      fetchAddressBooks(client),
      fetchContacts(client, { unlessJustLoaded: true }),
    ])
      .then(() => {
        if (cancelled) return;
        const latest = useContactStore.getState();
        const latestHasBooks = latest.addressBooks.some((b) => !b.localAccountId || b.localAccountId === activeAccountId);
        if (latest.error && (!latestHasBooks || latest.contacts.length === 0)) {
          setLoadFailed(true);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingData(false);
      });
    return () => {
      cancelled = true;
    };
  }, [available, client, offline, activeAccountId, fetchAddressBooks, fetchContacts]);

  const sharedAccountAddresses = useMemo(
    () => (client?.getSharedAccounts?.() ?? []).filter((a) => !a.isPrimary).map((a) => a.name),
    [client],
  );

  const ownAddresses = useMemo(
    () => collectOwnAddresses({
      primaryIdentity,
      identities,
      account,
      username,
      excludedAddresses: sharedAccountAddresses,
    }),
    [primaryIdentity, identities, account, username, sharedAccountAddresses],
  );

  const avatarEmail = account?.email || account?.username || primaryIdentity?.email || username || '';
  const createEmail = primaryIdentity?.email || account?.email || account?.username || username || '';
  const createName = primaryIdentity?.name || fallbackName || account?.displayName || '';

  const resolution = useMemo(
    () =>
      resolveOwnContactPhotoTarget({
        contacts,
        addressBooks,
        activeAccountId,
        ownAddresses,
        avatarEmail,
        createEmail,
      }),
    [contacts, addressBooks, activeAccountId, ownAddresses, avatarEmail, createEmail],
  );

  if (!available) return null;

  const waitingForData = isLoadingData || (!contactsLoaded && !offline && !loadFailed);
  const busy = saving || removing;
  const isUnwritable = !waitingForData && !offline && !loadFailed && resolution.kind === 'unwritable';
  const canChange = !busy && !offline && !waitingForData && !loadFailed && resolution.kind !== 'unwritable';
  const canRemove = !waitingForData && !loadFailed && resolution.kind === 'existing' && resolution.hasPhoto;

  const description = offline
    ? t('offline')
    : loadFailed
      ? t('load_failed')
      : isUnwritable
        ? t('not_writable')
        : t('description');

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !client || busy) return;
    if (!file.type.startsWith('image/')) {
      setError(tForm('photo_invalid'));
      return;
    }
    if (file.size > MAX_CONTACT_PHOTO_BYTES) {
      setError(tForm('photo_too_large'));
      return;
    }
    if (offline || isOfflineNow(client.getServerUrl?.())) {
      setError(t('offline'));
      return;
    }
    if (resolution.kind === 'unwritable') {
      setError(t('not_writable'));
      return;
    }

    setError(null);
    setSaving(true);
    try {
      let processed: { uri: string; mediaType: string };
      try {
        processed = await processImageFile(file);
      } catch {
        setError(tForm('photo_invalid'));
        return;
      }
      const saved = await saveOwnContactPhoto({
        client,
        target: resolution,
        email: createEmail,
        displayName: createName,
        photo: processed,
      });
      if (saved) {
        toast.success(t('saved'));
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : undefined;
      setError(t('save_error'));
      toast.error(t('save_error'), detail);
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    if (!client || busy || resolution.kind !== 'existing' || !resolution.hasPhoto) return;
    if (offline || isOfflineNow(client.getServerUrl?.())) {
      setError(t('offline'));
      return;
    }

    setError(null);
    setRemoving(true);
    try {
      const removed = await removeOwnContactPhoto({
        client,
        contact: resolution.contact,
      });
      if (removed) {
        toast.success(t('removed'));
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : undefined;
      setError(t('remove_error'));
      toast.error(t('remove_error'), detail);
    } finally {
      setRemoving(false);
    }
  };

  return (
    <SettingItem label={t('label')} description={description}>
      <div className="flex flex-col items-start sm:items-end gap-1.5">
        <div className="flex items-center gap-3">
          <Avatar
            name={createName || fallbackName}
            email={avatarEmail || undefined}
            accountId={activeAccountId ?? undefined}
            size="md"
            disableFavicon
            fallbackColor={account?.avatarColor}
            className="shrink-0"
          />
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            data-testid="own-picture-input"
            onChange={(e) => { void handleFileSelect(e); }}
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              disabled={!canChange}
              data-testid="own-picture-change"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin me-1.5" aria-hidden="true" />}
              {t('change')}
            </Button>
            {canRemove && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => { void handleRemove(); }}
                disabled={busy || offline}
                className="text-muted-foreground hover:text-destructive"
                data-testid="own-picture-remove"
              >
                {removing && <Loader2 className="w-3.5 h-3.5 animate-spin me-1.5" aria-hidden="true" />}
                {t('remove')}
              </Button>
            )}
          </div>
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    </SettingItem>
  );
}
