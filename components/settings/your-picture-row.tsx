'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from '@/components/icons';
import { Avatar, avatarColor } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { SettingItem } from './settings-section';
import { MAX_CONTACT_PHOTO_BYTES, processImageFile } from '@/components/contacts/contact-photo-file';
import { useConnectionState } from '@/hooks/use-connection-state';
import { isOfflineNow } from '@/lib/offline/state';
import {
  belongsToLogin, removeOwnContactPhoto, resolveOwnContactPhotoTarget, resolveOwnPersonalIdentity,
  runOwnPictureOperation, saveOwnContactPhoto, useOwnPicturePending, type OwnPictureOp,
} from '@/lib/own-contact-photo';
import { currentStoreEpoch } from '@/lib/store-epoch';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { hasOwnContactsAnswer, useContactStore } from '@/stores/contact-store';
import { useIdentityStore } from '@/stores/identity-store';
import { usePolicyStore } from '@/stores/policy-store';
import { toast } from '@/stores/toast-store';

/** "Your picture" on the Account page: photo on this login's own personal contact card. */
export function YourPictureRow({ fallbackName }: { fallbackName?: string }) {
  const t = useTranslations('uxs2_ident.your_picture');
  const tForm = useTranslations('contacts.form');
  const { client, activeAccountId, primaryIdentity, username } = useAuthStore();
  const identities = useIdentityStore((s) => s.identities);
  const account = useAccountStore((s) => (activeAccountId ? s.getAccountById(activeAccountId) : undefined));
  const contactsEnabled = usePolicyStore((s) => s.isFeatureEnabled('contactsEnabled'));
  const { contacts, addressBooks, fetchAddressBooks, fetchContacts } = useContactStore();
  const { offline } = useConnectionState();
  const available = Boolean(client && client.supportsContacts?.() && contactsEnabled);
  const loginKey = activeAccountId || client?.getSessionUsername?.() || client?.getUsername?.() || username || 'default';
  const pending = useOwnPicturePending(loginKey);
  const [isLoadingData, setIsLoadingData] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const changeButtonRef = useRef<HTMLButtonElement>(null);
  const focusChangeRef = useRef(false);
  const statusId = useId();
  const errorId = useId();

  useEffect(() => { setError(null); setLoadFailed(false); focusChangeRef.current = false; }, [client, activeAccountId]);
  useEffect(() => {
    if (!available || !client || offline) return;
    const hasOwnBooks = (books: typeof addressBooks) => books.some((b) => belongsToLogin(b, activeAccountId) && !b.isShared);
    if (hasOwnContactsAnswer(client) && hasOwnBooks(useContactStore.getState().addressBooks)) return;
    let cancelled = false;
    setIsLoadingData(true); setLoadFailed(false);
    Promise.all([fetchAddressBooks(client), fetchContacts(client, { unlessJustLoaded: true })])
      .then(() => {
        if (cancelled) return;
        const latest = useContactStore.getState();
        if (!hasOwnContactsAnswer(client) || (latest.error === 'Failed to fetch address books' && !hasOwnBooks(latest.addressBooks))) setLoadFailed(true);
      })
      .catch(() => { if (!cancelled) setLoadFailed(true); })
      .finally(() => { if (!cancelled) setIsLoadingData(false); });
    return () => { cancelled = true; setIsLoadingData(false); };
  }, [available, client, offline, activeAccountId, fetchAddressBooks, fetchContacts]);

  const personal = useMemo(() => resolveOwnPersonalIdentity({ client, addressBooks, activeAccountId, primaryIdentity, identities, account, username, fallbackName }), [client, addressBooks, activeAccountId, primaryIdentity, identities, account, username, fallbackName]);
  const resolution = useMemo(() => resolveOwnContactPhotoTarget({ contacts, addressBooks, activeAccountId, personalEmail: personal?.email, primaryAccountId: client?.getContactsAccountId?.() }), [contacts, addressBooks, activeAccountId, personal?.email, client]);
  const waiting = !offline && !loadFailed && (isLoadingData || !(available && hasOwnContactsAnswer(client)));
  const busy = pending !== null;
  const canChange = !busy && !offline && !waiting && !loadFailed && resolution.kind !== 'unwritable';
  const canRemove = !waiting && !loadFailed && resolution.kind === 'existing' && resolution.photo !== null;
  useEffect(() => { if (focusChangeRef.current && canChange) { focusChangeRef.current = false; changeButtonRef.current?.focus(); } }, [canChange]);
  if (!available) return null;

  const descriptionText = offline ? t('offline') : waiting ? t('loading') : loadFailed ? t('load_failed') : resolution.kind === 'unwritable' ? t('not_writable') : t('description');
  const describedBy = error ? `${statusId} ${errorId}` : statusId;
  const runAction = (op: OwnPictureOp, errorKey: 'save_error' | 'remove_error', fn: (epoch: number) => Promise<void>) => {
    const epoch = currentStoreEpoch();
    setError(null);
    return runOwnPictureOperation(loginKey, op, async () => {
      try { await fn(epoch); }
      catch (err) {
        if (currentStoreEpoch() !== epoch) return;
        setError(t(errorKey)); toast.error(t(errorKey), err instanceof Error ? err.message : undefined);
      }
    });
  };
  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !client || busy || !personal) return;
    if (!file.type.startsWith('image/')) return setError(tForm('photo_invalid'));
    if (file.size > MAX_CONTACT_PHOTO_BYTES) return setError(tForm('photo_too_large'));
    if (offline || isOfflineNow(client.getServerUrl?.())) return setError(t('offline'));
    if (resolution.kind === 'unwritable') return setError(t('not_writable'));
    await runAction('saving', 'save_error', async (epoch) => {
      let photo: { uri: string; mediaType: string };
      try { photo = await processImageFile(file); } catch { if (currentStoreEpoch() === epoch) setError(tForm('photo_invalid')); return; }
      if (await saveOwnContactPhoto({ client, target: resolution, email: personal.email, displayName: personal.name, photo }) && currentStoreEpoch() === epoch) toast.success(t('saved'));
    });
  };
  const handleRemove = async () => {
    if (!client || busy || !personal || resolution.kind !== 'existing' || !resolution.photo) return;
    if (offline || isOfflineNow(client.getServerUrl?.())) return setError(t('offline'));
    await runAction('removing', 'remove_error', async (epoch) => {
      if (await removeOwnContactPhoto({ client, target: resolution, email: personal.email }) && currentStoreEpoch() === epoch) { focusChangeRef.current = true; toast.success(t('removed')); }
    });
  };
  const shownPhoto = waiting || loadFailed ? null : resolution.photo;
  const fallbackBg = account?.avatarColor || (personal?.email ? avatarColor(undefined, personal.email) : undefined);

  return (
    <SettingItem label={t('label')} description={<span id={statusId}>{descriptionText}</span>}>
      <div className="flex flex-col items-start sm:items-end gap-1.5">
        <div className="flex items-center gap-3">
          <Avatar name={personal?.name || fallbackName || personal?.email} contactPhoto={shownPhoto} disableImages={!shownPhoto} disableFavicon size="md" fallbackColor={fallbackBg} className="shrink-0" />
          <input ref={fileInputRef} type="file" accept="image/*" className="hidden" data-testid="own-picture-input" onChange={(e) => { void handleFileSelect(e); }} />
          <div className="flex flex-wrap items-center gap-1.5">
            <Button ref={changeButtonRef} type="button" variant="ghost" size="sm" aria-label={t('change_aria')} aria-describedby={describedBy} onClick={() => fileInputRef.current?.click()} disabled={!canChange} className="text-primary hover:text-primary" data-testid="own-picture-change">
              {pending === 'saving' && <Loader2 className="w-3.5 h-3.5 animate-spin me-1.5" aria-hidden="true" />}
              {t('change')}
            </Button>
            {canRemove && (
              <Button type="button" variant="ghost" size="sm" aria-label={t('remove_aria')} aria-describedby={describedBy} onClick={() => { void handleRemove(); }} disabled={busy || offline} className="font-normal text-muted-foreground hover:text-destructive" data-testid="own-picture-remove">
                {pending === 'removing' && <Loader2 className="w-3.5 h-3.5 animate-spin me-1.5" aria-hidden="true" />}
                {t('remove')}
              </Button>
            )}
          </div>
        </div>
        {error && <p id={errorId} role="alert" className="text-xs text-destructive">{error}</p>}
      </div>
    </SettingItem>
  );
}
