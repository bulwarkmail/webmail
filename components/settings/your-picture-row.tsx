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
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { hasOwnContactsAnswer, useContactStore } from '@/stores/contact-store';
import { useIdentityStore } from '@/stores/identity-store';
import { usePolicyStore } from '@/stores/policy-store';
import { toast } from '@/stores/toast-store';

function usePictureContacts(client: IJMAPClient, login: string | null, offline: boolean) {
  const { contacts, addressBooks, fetchAddressBooks, fetchContacts } = useContactStore();
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setLoadFailed(false);
    setLoading(false);
    if (offline) return;

    const hasBooks = () => useContactStore.getState().addressBooks.some((book) =>
      belongsToLogin(book, login) && !book.isShared);
    const answered = hasOwnContactsAnswer(client);
    if (answered && hasBooks()) return;

    let cancelled = false;
    setLoading(true);
    const retry = !answered && useContactStore.getState().contactsLoaded;
    Promise.all([fetchAddressBooks(client), fetchContacts(client, { unlessJustLoaded: answered, changed: retry })])
      .then(() => {
        if (cancelled) return;
        const booksFailed = useContactStore.getState().error === 'Failed to fetch address books' && !hasBooks();
        setLoadFailed(booksFailed || !hasOwnContactsAnswer(client));
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, offline, login, fetchAddressBooks, fetchContacts]);

  const waiting = !offline && !loadFailed && (loading || !hasOwnContactsAnswer(client));
  return { contacts, addressBooks, waiting, loadFailed };
}

function usePictureTarget(client: IJMAPClient, activeAccountId: string | null, fallbackName?: string) {
  const { primaryIdentity, username } = useAuthStore();
  const identities = useIdentityStore((s) => s.identities);
  const account = useAccountStore((s) => activeAccountId ? s.getAccountById(activeAccountId) : undefined);
  const { offline } = useConnectionState();
  const { contacts, addressBooks, waiting, loadFailed } = usePictureContacts(client, activeAccountId, offline);
  const personal = useMemo(() => resolveOwnPersonalIdentity({
    client, addressBooks, activeAccountId, primaryIdentity, identities, account, username, fallbackName,
  }), [client, addressBooks, activeAccountId, primaryIdentity, identities, account, username, fallbackName]);
  const primaryAccountId = client.getContactsAccountId?.();
  const owner = primaryAccountId ? client.getAccountInfo?.(primaryAccountId) : null;
  const writable = owner?.isPersonal !== false && !owner?.isReadOnly;
  const resolution = useMemo(() => resolveOwnContactPhotoTarget({
    contacts,
    addressBooks: writable ? addressBooks : [],
    activeAccountId,
    personalEmail: personal?.email,
    primaryAccountId,
  }), [contacts, addressBooks, activeAccountId, personal?.email, primaryAccountId, writable]);

  const fallbackBg = account?.avatarColor || (personal?.email ? avatarColor(undefined, personal.email) : undefined);
  const shownPhoto = waiting || loadFailed ? null : resolution.photo;
  let description = 'description';
  if (offline) description = 'offline';
  else if (waiting) description = 'loading';
  else if (loadFailed) description = 'load_failed';
  else if (!personal) description = 'unknownAddress';
  else if (resolution.kind === 'unwritable') description = 'not_writable';
  const ready = !offline && !waiting && !loadFailed && resolution.kind !== 'unwritable';
  return { personal, resolution, shownPhoto, fallbackBg, description, offline, ready };
}

function usePictureActions(client: IJMAPClient, loginKey: string, target: ReturnType<typeof usePictureTarget>) {
  const t = useTranslations('uxs2_ident.your_picture');
  const tForm = useTranslations('contacts.form');
  const { personal, resolution, ready, offline } = target;
  const pending = useOwnPicturePending(loginKey);
  const [error, setError] = useState<string | null>(null);
  const changeButtonRef = useRef<HTMLButtonElement>(null);
  const focusChangeRef = useRef(false);
  const canChange = !pending && ready;

  useEffect(() => {
    setError(null);
    focusChangeRef.current = false;
  }, [client, loginKey]);

  useEffect(() => {
    if (focusChangeRef.current && canChange) {
      focusChangeRef.current = false;
      changeButtonRef.current?.focus();
    }
  }, [canChange]);

  const runAction = (op: OwnPictureOp, fn: (epoch: number) => Promise<boolean>) => {
    if (offline || isOfflineNow(client.getServerUrl?.())) return setError(t('offline'));
    const epoch = currentStoreEpoch();
    setError(null);
    return runOwnPictureOperation(loginKey, op, async () => {
      try {
        const saved = await fn(epoch);
        if (!saved || currentStoreEpoch() !== epoch) return;
        if (op === 'removing') focusChangeRef.current = true;
        toast.success(t(op === 'saving' ? 'saved' : 'removed'));
      } catch (err) {
        if (currentStoreEpoch() !== epoch) return;
        const message = t(op === 'saving' ? 'save_error' : 'remove_error');
        setError(message);
        toast.error(message, err instanceof Error ? err.message : undefined);
      }
    });
  };

  const handleFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !canChange || !personal || resolution.kind === 'unwritable') return;
    if (!file.type.startsWith('image/')) return setError(tForm('photo_invalid'));
    if (file.size > MAX_CONTACT_PHOTO_BYTES) return setError(tForm('photo_too_large'));
    void runAction('saving', async (epoch) => {
      let photo;
      try {
        photo = await processImageFile(file);
      } catch {
        if (currentStoreEpoch() === epoch) setError(tForm('photo_invalid'));
        return false;
      }
      if (currentStoreEpoch() !== epoch) return false;
      return saveOwnContactPhoto({ client, target: resolution, email: personal.email, displayName: personal.name, photo });
    });
  };

  const handleRemove = () => {
    if (pending || !personal || resolution.kind !== 'existing' || !resolution.photo) return;
    void runAction('removing', () => removeOwnContactPhoto({ client, target: resolution, email: personal.email }));
  };

  return { error, pending, changeButtonRef, canChange, handleFileSelect, handleRemove };
}

/** The row previews the card it edits, even if another contact has the same address. */
export function YourPictureRow({ fallbackName }: { fallbackName?: string }) {
  const { client, activeAccountId, username } = useAuthStore();
  const contactsEnabled = usePolicyStore((s) => s.isFeatureEnabled('contactsEnabled'));
  if (!contactsEnabled || !client?.supportsContacts?.()) return null;

  const loginKey = activeAccountId || client.getSessionUsername?.() || client.getUsername?.() || username || 'default';
  return (
    <PictureControls
      key={loginKey}
      loginKey={loginKey}
      client={client}
      activeAccountId={activeAccountId}
      fallbackName={fallbackName}
    />
  );
}

function PictureControls({ client, loginKey, activeAccountId, fallbackName }: {
  client: IJMAPClient;
  loginKey: string;
  activeAccountId: string | null;
  fallbackName?: string;
}) {
  const t = useTranslations('uxs2_ident.your_picture');
  const tAccount = useTranslations('settings.account');
  const tCommon = useTranslations('common');
  const target = usePictureTarget(client, activeAccountId, fallbackName);
  const { personal, shownPhoto, fallbackBg, description, offline } = target;
  const { error, pending, canChange, changeButtonRef, handleFileSelect, handleRemove } = usePictureActions(client, loginKey, target);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const statusId = useId();
  const errorId = useId();
  const describedBy = error ? statusId + ' ' + errorId : statusId;
  const status = description === 'unknownAddress'
    ? `${tAccount('email.label')} (${tCommon('unknown')})`
    : t(description);

  return (
    <SettingItem label={t('label')} description={<span id={statusId}>{status}</span>}>
      <div className="flex flex-col items-start sm:items-end gap-1.5">
        <div className="flex items-center gap-3">
          <Avatar
            name={personal?.name || personal?.email || fallbackName}
            contactPhoto={shownPhoto}
            disableImages={!shownPhoto}
            disableFavicon
            size="md"
            fallbackColor={fallbackBg}
            className="shrink-0"
          />
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            data-testid="own-picture-input"
            onChange={handleFileSelect}
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              ref={changeButtonRef}
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t('change_aria')}
              aria-describedby={describedBy}
              onClick={() => fileInputRef.current?.click()}
              disabled={!canChange}
              className="text-primary hover:text-primary"
              data-testid="own-picture-change"
            >
              {pending === 'saving' && <Loader2 className="w-3.5 h-3.5 animate-spin me-1.5" aria-hidden="true" />}
              {t('change')}
            </Button>
            {shownPhoto && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t('remove_aria')}
                aria-describedby={describedBy}
                onClick={handleRemove}
                disabled={!!pending || offline}
                className="font-normal text-muted-foreground hover:text-destructive"
                data-testid="own-picture-remove"
              >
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
