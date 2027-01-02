'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import type { Identity, EmailAddress } from '@/lib/jmap/types';
import { ArrowLeft, ChevronRight, Plus, Star } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { SignatureEditor, signatureBytes, type SignatureChange } from '@/components/identity/signature-editor';
import { SettingsSection, SettingItem, ToggleSwitch } from './settings-section';
import { OrgLockedNote } from './org-locked-note';
import { useAskForAccount } from '@/components/ui/use-ask-for-account';
import { useDiscardChanges, type ButtonRow } from './use-discard-changes';
import { SignatureRefusedError } from '@/lib/jmap/signature-error';
import { setSignatureImageEmbedding, signatureImageEmbedding } from '@/lib/signature-inline-images';
import { useConfig } from '@/hooks/use-config';
import { IS_LITE } from '@/lib/lite';
import { useNoThirdPartyTraffic } from '@/hooks/use-third-party-mode';
import { useOrgSignatureSetup } from '@/hooks/use-org-signature';
import { useFocusTrap } from '@/hooks/use-focus-trap';
import { useIsMobile } from '@/hooks/use-media-query';
import { sanitizeSignatureHtml, sanitizeSignatureHtmlForPreview } from '@/lib/email-sanitization';
import { getPlainTextSignature } from '@/lib/signature-utils';
import { isValidRecipient, validateEmailList } from '@/lib/validation';
import { toAsciiEmail, toUnicodeEmail } from '@/lib/idn';
import { isReplyOnlyIdentity, setIdentityReplyOnly } from '@/lib/reply-only-identities';
import { copySignatureToUsers, setSignatureSource, signatureFieldsOf, signatureSourceOf } from '@/lib/shared-signatures';
import { cn } from '@/lib/cn';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { loadIdentities } from '@/stores/auth/identities';
import { rememberPreferredIdentity } from '@/stores/identity-preference';
import {
  useIdentityStore, saveIdentityChanges, createIdentityWithHooks, deleteIdentityWithHooks,
} from '@/stores/identity-store';
import { useSettingsStore } from '@/stores/settings-store';
import { toast } from '@/stores/toast-store';

/** How long typing has to pause before the signature is saved. */
export const SIGNATURE_SAVE_DELAY_MS = 1000;

/** From this many addresses on, a filter field sits above the list. */
export const ADDRESS_FILTER_FROM = 10;

/** The select's value for an address's own signature. */
const OWN_SIGNATURE = '';

/** The list's value while the add form is open. */
const NEW_ADDRESS = '__new__';

function addressLabel(identity: Pick<Identity, 'name' | 'email'>): string {
  return identity.name ? `${identity.name} <${toUnicodeEmail(identity.email)}>` : toUnicodeEmail(identity.email);
}

function addressList(addresses: EmailAddress[] | null | undefined): string {
  return addresses?.map((a) => toUnicodeEmail(a.email)).join(', ') ?? '';
}

function parseAddressList(input: string): EmailAddress[] | null {
  const emails = input.split(',').map((e) => e.trim()).filter(Boolean);
  return emails.length ? emails.map((email) => ({ email: toAsciiEmail(email) })) : null;
}

/** Reloads the addresses from the server, the default one first, and tells the rest of the app. */
async function reloadIdentities(): Promise<void> {
  const { client, username, syncIdentities } = useAuthStore.getState();
  if (!client) return;
  const read = await client.getIdentities();
  // Another login switched to meanwhile: these are not its addresses.
  if (useAuthStore.getState().client !== client) return;
  loadIdentities(read, username || '', useAccountStore.getState().activeAccountId ?? undefined);
  syncIdentities();
}

/**
 * Settings > Account > Addresses and signatures: the addresses you send from
 * as a list, and the chosen one with everything that belongs to it (name,
 * signature, new mail, reply-to, default, delete) beside it. On a phone the
 * list comes first and an address opens as a screen of its own.
 */
export function AddressesSection({ children }: { children?: ReactNode }) {
  const t = useTranslations('uxs2_ident.addresses');
  const tShell = useTranslations('shell');
  const identities = useIdentityStore((s) => s.identities);
  const refreshIdentities = useAuthStore((s) => s.refreshIdentities);
  const isPhone = useIsMobile();
  const [chosenId, setChosenId] = useState<string | null>(null);
  // On a phone nothing is open until an address is tapped.
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [newDirty, setNewDirty] = useState(false);
  const { confirmDiscard, buttonRow } = useDiscardChanges();

  // The list shows what the server has now, not what was loaded at sign-in.
  useEffect(() => { refreshIdentities?.(); }, [refreshIdentities]);

  const creating = chosenId === NEW_ADDRESS;
  const chosen = creating ? null : identities.find((identity) => identity.id === chosenId) ?? identities[0] ?? null;
  const open = isPhone ? phoneOpen && (creating || !!chosen) : true;

  const query = filter.trim().toLowerCase();
  const shown = query
    ? identities.filter((identity) => identity.email.toLowerCase().includes(query)
      || toUnicodeEmail(identity.email).toLowerCase().includes(query)
      || (identity.name ?? '').toLowerCase().includes(query))
    : identities;

  const choose = useCallback(async (id: string) => {
    if (creating && id !== NEW_ADDRESS && !(await confirmDiscard(newDirty))) return;
    setChosenId(id);
    setPhoneOpen(true);
  }, [creating, confirmDiscard, newDirty]);

  const closeNew = useCallback(async (createdEmail?: string) => {
    if (!createdEmail && !(await confirmDiscard(newDirty))) return;
    const created = createdEmail
      ? useIdentityStore.getState().identities.find((identity) => identity.email === createdEmail)
      : null;
    setChosenId(created?.id ?? null);
    if (!created) setPhoneOpen(false);
  }, [confirmDiscard, newDirty]);

  const closePhone = useCallback(async () => {
    if (creating) { await closeNew(); return; }
    setPhoneOpen(false);
  }, [creating, closeNew]);

  const detail = creating ? (
    <NewAddressForm onDone={(email) => void closeNew(email)} onDirtyChange={setNewDirty} buttonRow={buttonRow} />
  ) : chosen ? (
    <AddressDetail
      key={chosen.id}
      identity={chosen}
      onDeleted={() => { setChosenId(null); setPhoneOpen(false); }}
    />
  ) : null;

  return (
    <SettingsSection
      id="addresses"
      title={t('title')}
      description={t('description')}
      action={(
        <Button variant="outline" onClick={() => void choose(NEW_ADDRESS)} disabled={creating} data-testid="address-add">
          <Plus className="w-4 h-4 me-2" />
          {t('add')}
        </Button>
      )}
    >
      <div className="@container" data-testid="address-book">
        <div className="@2xl:grid @2xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @2xl:gap-8">
          <div className="min-w-0">
            {identities.length >= ADDRESS_FILTER_FROM && (
              <Input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t('filter')}
                aria-label={t('filter')}
                className="mb-2"
                data-testid="address-filter"
              />
            )}
            {identities.length === 0 && !creating ? (
              <p className="text-sm text-muted-foreground py-2">{t('none')}</p>
            ) : (
              <ul className="space-y-1" aria-label={t('title')}>
                {shown.map((identity) => {
                  const isChosen = !creating && chosen?.id === identity.id && (!isPhone || phoneOpen);
                  const isDefault = identities[0]?.id === identity.id;
                  return (
                    <li key={identity.id}>
                      <button
                        type="button"
                        data-testid="address-row"
                        data-address={identity.email}
                        aria-current={isChosen ? 'true' : undefined}
                        onClick={() => void choose(identity.id)}
                        className={cn(
                          'w-full flex items-center gap-3 rounded-md px-3 py-2.5 text-start transition-colors',
                          isChosen ? 'bg-accent text-accent-foreground' : 'hover:bg-muted',
                        )}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium truncate" dir="auto">
                            {identity.name || toUnicodeEmail(identity.email)}
                          </span>
                          {identity.name && (
                            <span className={cn('block text-xs truncate', isChosen ? 'text-accent-foreground/80' : 'text-muted-foreground')} dir="ltr">
                              {toUnicodeEmail(identity.email)}
                            </span>
                          )}
                        </span>
                        {isDefault && identities.length > 1 && (
                          <Star className="w-4 h-4 flex-shrink-0 fill-current text-muted-foreground" aria-label={t('default_label')} data-testid="address-default-star" />
                        )}
                        {/* On a phone the address opens as a screen of its own. */}
                        {isPhone && <ChevronRight className="w-4 h-4 flex-shrink-0 text-muted-foreground" aria-hidden="true" />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {!isPhone && detail && (
            <div className="min-w-0 max-@2xl:mt-6 max-@2xl:pt-6 max-@2xl:border-t @2xl:border-s @2xl:ps-8 border-border">
              {detail}
            </div>
          )}
        </div>
        {isPhone && open && detail && (
          <PhoneScreen
            title={creating ? t('add') : chosen ? (chosen.name || toUnicodeEmail(chosen.email)) : ''}
            subtitle={!creating && chosen?.name ? toUnicodeEmail(chosen.email) : undefined}
            backLabel={tShell('back')}
            onBack={() => void closePhone()}
          >
            {detail}
          </PhoneScreen>
        )}
      </div>
      {children}
    </SettingsSection>
  );
}

/** An address on a phone: a screen of its own over the settings, with Back. */
function PhoneScreen({ title, subtitle, backLabel, onBack, children }: {
  title: string;
  subtitle?: string;
  backLabel: string;
  onBack: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const backRef = useRef<HTMLButtonElement>(null);
  const trapRef = useFocusTrap({ isActive: true, onEscape: onBack, initialFocus: () => backRef.current });
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      ref={trapRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="address-screen"
      className="fixed inset-0 z-[60] flex flex-col bg-background pt-[var(--app-top-inset)]"
    >
      <div className="flex items-center gap-2 px-2 h-14 border-b border-border flex-shrink-0">
        <IconButton ref={backRef} label={backLabel} size="icon-lg" onClick={onBack}>
          <ArrowLeft />
        </IconButton>
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-base font-semibold text-foreground truncate" dir="auto">{title}</h2>
          {subtitle && <p className="text-xs text-muted-foreground truncate" dir="ltr">{subtitle}</p>}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
        {children}
      </div>
    </div>,
    document.body,
  );
}

type SaveStatus = 'idle' | 'saved' | 'error';
/** What the status line under an address says. */
type DetailStatus = SaveStatus | 'signature_saved' | 'signature_error';

/**
 * A text field of the chosen address, saved when it loses the focus or on Enter.
 * `save` answers whether the value was saved, or with why it can't be. One
 * that wasn't is sent again the next time.
 */
function useSavedField(initial: string, save: (value: string) => Promise<boolean | string>) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const saved = useRef(initial);
  useEffect(() => { setValue(initial); saved.current = initial; }, [initial]);
  const commit = useCallback(async () => {
    if (value === saved.current) { setError(null); return; }
    const result = await save(value);
    setError(typeof result === 'string' ? result : null);
    if (result === true) saved.current = value;
  }, [value, save]);
  return { value, setValue, error, commit };
}

/** Everything of one address: name, signature, new mail, reply-to, Bcc, default, delete. */
function AddressDetail({ identity, onDeleted }: { identity: Identity; onDeleted: () => void }) {
  const t = useTranslations('uxs2_ident.addresses');
  const tSig = useTranslations('uxs2_ident.signatures');
  const tName = useTranslations('uxs2_ident.your_name');
  const tOrg = useTranslations('org_signature');
  const tVacation = useTranslations('uxs_vacation');
  const tValidation = useTranslations('identities.validation_errors');
  const tCommon = useTranslations('common');
  const client = useAuthStore((s) => s.client);
  const loginId = useAccountStore((s) => s.activeAccountId);
  const identities = useIdentityStore((s) => s.identities);
  const setPreferredPrimary = useIdentityStore((s) => s.setPreferredPrimary);
  const replyOnlyIdentities = useSettingsStore((s) => s.replyOnlyIdentities);
  const signatureSources = useSettingsStore((s) => s.signatureSources);
  const showAdvanced = useSettingsStore((s) => s.showAdvancedSettings);
  const [status, setStatus] = useState<DetailStatus>('idle');
  const ask = useAskForAccount();
  const nameId = useId();
  const pickId = useId();

  const isDefault = identities[0]?.id === identity.id;
  const source = signatureSourceOf(signatureSources, loginId, identity.id, identities);
  // Another address's signature, to use instead of its own: one that has its own.
  const owners = useMemo(
    () => identities.filter((other) => other.id !== identity.id && !signatureSourceOf(signatureSources, loginId, other.id, identities)),
    [identities, identity.id, signatureSources, loginId],
  );

  // The admin's `signature` restriction.
  const org = useOrgSignatureSetup({ name: identity.name, email: identity.email });
  const signatureHidden = org.restriction.hidden;
  const signatureLocked = org.restriction.locked && !signatureHidden;
  const canShare = !!loginId && !signatureLocked && owners.length > 0;

  const saveFields = useCallback(async (updates: Partial<Pick<Identity, 'name' | 'replyTo' | 'bcc'>>): Promise<boolean> => {
    if (!client) return false;
    try {
      if (!(await saveIdentityChanges(client, identity, updates))) return false;
      useAuthStore.getState().syncIdentities();
      setStatus('saved');
      return true;
    } catch {
      setStatus('error');
      return false;
    }
  }, [client, identity]);

  const name = useSavedField(identity.name ?? '', (value) => saveFields({ name: value.trim() }));
  const listField = (key: 'replyTo' | 'bcc') => async (value: string) => {
    const check = validateEmailList(value);
    if (!check.valid) return tValidation('invalid_emails', { emails: check.invalidEmails.join(', ') });
    return saveFields({ [key]: parseAddressList(value) });
  };
  const replyTo = useSavedField(addressList(identity.replyTo), listField('replyTo'));
  const bcc = useSavedField(addressList(identity.bcc), listField('bcc'));

  const pickSource = async (sourceId: string) => {
    if (!loginId) return;
    const next = setSignatureSource(useSettingsStore.getState().signatureSources, loginId, identity.id, sourceId || null);
    useSettingsStore.getState().updateSetting('signatureSources', next);
    setStatus('idle');
    if (!sourceId || !client) return;
    // Every address using the chosen signature gets it on the server now,
    // this one and those that used this one's.
    const chosen = signatureSourceOf(next, loginId, identity.id, identities);
    if (!chosen) return;
    try {
      await copySignatureToUsers(client, chosen, signatureFieldsOf(chosen));
      useAuthStore.getState().syncIdentities();
      setStatus('signature_saved');
    } catch {
      setStatus('signature_error');
    }
  };

  const makeDefault = () => {
    // Per login in the synced settings, so it follows the user to other devices (#507, #1644).
    setPreferredPrimary(identity.id, loginId);
    if (loginId) {
      const current = useSettingsStore.getState().preferredIdentityIds;
      useSettingsStore.getState().updateSetting('preferredIdentityIds', { ...current, [loginId]: identity.id });
      // New mail goes out from the default address: it can't be for replies only.
      const replyOnly = useSettingsStore.getState().replyOnlyIdentities;
      if (isReplyOnlyIdentity(replyOnly, loginId, identity.id)) {
        useSettingsStore.getState().updateSetting('replyOnlyIdentities', setIdentityReplyOnly(replyOnly, loginId, identity.id, false));
      }
      // Kept in the account's private metadata, so it follows the account to other browsers (#2691).
      void rememberPreferredIdentity(client, loginId, identity.id);
    }
    useIdentityStore.getState().setIdentities([identity, ...identities.filter((other) => other.id !== identity.id)]);
    useAuthStore.getState().syncIdentities();
  };

  const remove = async () => {
    if (!client) return;
    const confirmed = await ask.confirm({
      at: 'delete',
      title: t('delete_title'),
      message: t('delete_message', { address: toUnicodeEmail(identity.email) }),
      confirmText: tCommon('delete'),
      variant: 'destructive',
    });
    if (!confirmed) return;
    try {
      if (!(await deleteIdentityWithHooks(client, identity))) return;
      await reloadIdentities();
      toast.success(t('deleted'));
      onDeleted();
    } catch (error) {
      toast.error(t('delete_failed'), error instanceof Error ? error.message : undefined);
    }
  };

  const sourcePicker = canShare ? (
    <select
      id={pickId}
      aria-label={tSig('use_label')}
      data-testid="signature-source"
      value={source?.id ?? OWN_SIGNATURE}
      onChange={(e) => void pickSource(e.target.value)}
      className="min-w-0 max-w-[60%] truncate rounded-md border border-input bg-background px-2 py-1 text-sm text-foreground"
    >
      <option value={OWN_SIGNATURE}>{tSig('own')}</option>
      {owners.map((other) => (
        <option key={other.id} value={other.id} dir="auto">{tSig('same_as', { address: addressLabel(other) })}</option>
      ))}
    </select>
  ) : null;

  const offered = !!loginId && !isReplyOnlyIdentity(replyOnlyIdentities, loginId, identity.id);

  return (
    <div className="space-y-6" data-testid="address-detail" data-address={identity.email}>
      <div>
        <label htmlFor={nameId} className="block text-sm font-medium text-foreground mb-1">{tName('label')}</label>
        <form onSubmit={(e) => { e.preventDefault(); void name.commit(); }}>
          <Input
            id={nameId}
            value={name.value}
            onChange={(e) => name.setValue(e.target.value)}
            onBlur={() => void name.commit()}
            maxLength={256}
            autoComplete="name"
            placeholder={toUnicodeEmail(identity.email)}
            dir="auto"
          />
        </form>
      </div>

      {!signatureHidden && (
        <div data-search-label={tVacation('signature_label')}>
        {signatureLocked ? (
          <LockedSignature
            html={org.signature ? org.signature.html : identity.htmlSignature ?? ''}
            text={org.signature ? org.signature.text : identity.textSignature ?? ''}
          />
        ) : source ? (
          <LockedSignature
            html={source.htmlSignature ?? ''}
            text={source.textSignature ?? ''}
            labelAction={sourcePicker}
            note={<SharedSignatureNote source={source} />}
          />
        ) : (
          <OwnSignatureEditor
            identity={identity}
            onStatus={(next) => setStatus(next === 'saved' ? 'signature_saved' : next === 'error' ? 'signature_error' : next)}
            labelAction={sourcePicker}
            note={org.signature ? (
              <p className="text-xs text-muted-foreground mt-1" data-testid="identity-org-signature-default">
                {tOrg('identity_default')}
              </p>
            ) : null}
          />
        )}
        </div>
      )}

      <div>
        {/* Not for the default address, which new mail starts from. */}
        {loginId && identities.length > 1 && !isDefault && (
          <SettingItem label={t('offer_label')} description={t('offer_hint')}>
            <ToggleSwitch
              checked={offered}
              onChange={(on) => {
                const current = useSettingsStore.getState().replyOnlyIdentities;
                useSettingsStore.getState().updateSetting('replyOnlyIdentities', setIdentityReplyOnly(current, loginId, identity.id, !on));
              }}
              testId="identity-offer-new-mail"
            />
          </SettingItem>
        )}
        <AddressListRow label={t('reply_to')} placeholder={t('reply_to_placeholder')} field={replyTo} testId="address-reply-to" />
        {(showAdvanced || bcc.value) && (
          <AddressListRow label={t('bcc')} placeholder={t('bcc_placeholder')} field={bcc} testId="address-bcc" />
        )}
        {identities.length > 1 && (
          <SettingItem label={t('default_label')}>
            {isDefault ? (
              <span className="flex items-center gap-1.5 text-sm text-muted-foreground" data-testid="address-is-default">
                <Star className="w-4 h-4 fill-current" aria-hidden="true" />
                {t('default_is')}
              </span>
            ) : (
              <Button variant="outline" size="sm" onClick={makeDefault} data-testid="address-make-default">
                <Star className="w-4 h-4 me-2" />
                {t('default_set')}
              </Button>
            )}
          </SettingItem>
        )}
      </div>

      {/* Not the default address: mail goes out from it (settings-p3-20). An address
          the server keeps for the account can't go at all; the line says so. */}
      {!isDefault && (identity.mayDelete ? (
        <div>
          {ask.place('delete', (
            <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => void remove()} data-testid="address-delete">
              {t('delete')}
            </Button>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="address-cannot-delete">{t('cannot_delete')}</p>
      ))}

      <p className="text-xs min-h-4 -mt-4" role="status" aria-live="polite">
        {status === 'saved' && <span className="text-muted-foreground">{t('saved')}</span>}
        {status === 'error' && <span className="text-destructive">{t('save_failed')}</span>}
        {status === 'signature_saved' && <span className="text-muted-foreground">{tSig('saved')}</span>}
        {status === 'signature_error' && <span className="text-destructive">{tSig('error')}</span>}
      </p>
      {ask.fallback}
    </div>
  );
}

function AddressListRow({ label, placeholder, field, testId }: {
  label: string;
  placeholder: string;
  field: ReturnType<typeof useSavedField>;
  testId: string;
}) {
  const errorId = useId();
  return (
    <SettingItem label={label}>
      <form onSubmit={(e) => { e.preventDefault(); void field.commit(); }} className="w-full sm:w-56">
        <Input
          type="text"
          inputMode="email"
          maxLength={512}
          value={field.value}
          onChange={(e) => field.setValue(e.target.value)}
          onBlur={() => void field.commit()}
          placeholder={placeholder}
          aria-invalid={!!field.error}
          aria-describedby={field.error ? errorId : undefined}
          className={field.error ? 'border-destructive' : undefined}
          dir="ltr"
          data-testid={testId}
        />
        {field.error && <p id={errorId} className="text-xs text-destructive mt-1" role="alert">{field.error}</p>}
      </form>
    </SettingItem>
  );
}

/** Adds an address: its email and the name people see. The rest is set on the address once it is there. */
function NewAddressForm({ onDone, onDirtyChange, buttonRow }: {
  onDone: (createdEmail?: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  buttonRow: ButtonRow;
}) {
  const t = useTranslations('uxs2_ident.addresses');
  const tForm = useTranslations('identities.form');
  const tContact = useTranslations('contacts.form');
  const tName = useTranslations('uxs2_ident.your_name');
  const client = useAuthStore((s) => s.client);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const emailId = useId();
  const nameId = useId();
  const errorId = useId();

  useEffect(() => { onDirtyChange(!!(email.trim() || name.trim())); }, [email, name, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const address = toAsciiEmail(email.trim());
    if (!isValidRecipient(address)) { setError(tContact('email_invalid')); return; }
    if (!client) return;
    setBusy(true);
    try {
      if (!(await createIdentityWithHooks(client, { name: name.trim(), email: address }))) return;
      await reloadIdentities();
      toast.success(t('added'));
      onDirtyChange(false);
      onDone(address);
    } catch (err) {
      setError(t('add_failed', { reason: err instanceof Error ? err.message : '' }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4" data-testid="address-new">
      <div>
        <label htmlFor={emailId} className="block text-sm font-medium text-foreground mb-1">{tForm('email_label')}</label>
        <Input
          id={emailId}
          type="text"
          inputMode="email"
          autoCapitalize="none"
          autoFocus
          maxLength={254}
          value={email}
          onChange={(e) => { setEmail(e.target.value); setError(null); }}
          placeholder={tForm('email_placeholder')}
          aria-invalid={!!error}
          aria-describedby={error ? errorId : undefined}
          className={error ? 'border-destructive' : undefined}
          dir="ltr"
          disabled={busy}
        />
        {error && <p id={errorId} className="text-sm text-destructive mt-1" role="alert">{error}</p>}
      </div>
      <div>
        <label htmlFor={nameId} className="block text-sm font-medium text-foreground mb-1">{tName('label')}</label>
        <Input
          id={nameId}
          maxLength={256}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="name"
          dir="auto"
          disabled={busy}
        />
        <p className="text-xs text-muted-foreground mt-1">{tName('description')}</p>
      </div>
      {buttonRow(
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>{t('add')}</Button>
          <Button type="button" variant="outline" onClick={() => onDone()} disabled={busy}>{tForm('cancel')}</Button>
        </div>,
      )}
    </form>
  );
}

/** Says whose signature an address uses (#1190), where to edit it. */
export function SharedSignatureNote({ source }: { source: Pick<Identity, 'name' | 'email'> }) {
  const t = useTranslations('uxs2_ident.signatures');
  return (
    <p className="text-xs text-muted-foreground mt-1 wrap-anywhere" data-testid="shared-signature-note">
      {t('shared_note', { address: addressLabel(source) })}
    </p>
  );
}

/**
 * A signature shown read-only: the one the admin locked, or the one of the
 * address this one uses. `note` says why it can't be edited here (the
 * admin's lock by default).
 */
export function LockedSignature({ html, text, note, labelAction }: {
  html: string;
  text: string;
  note?: ReactNode;
  labelAction?: ReactNode;
}) {
  const t = useTranslations('org_signature');
  const preview = html.trim() ? sanitizeSignatureHtmlForPreview(html) : '';
  const plain = preview ? '' : getPlainTextSignature({ textSignature: text, htmlSignature: html });
  return (
    <div data-testid="identity-locked-signature">
      <div className="flex items-center justify-between gap-2 mb-1">
        <span className="block text-sm font-medium">{t('identity_signature_label')}</span>
        {labelAction}
      </div>
      <div className="p-3 border border-border rounded-md bg-muted/40 text-sm break-words min-w-0">
        {preview ? (
          <div dangerouslySetInnerHTML={{ __html: preview }} />
        ) : plain ? (
          <div className="whitespace-pre-wrap">{plain}</div>
        ) : (
          <div className="text-muted-foreground">{t('identity_no_signature')}</div>
        )}
      </div>
      {note ?? <OrgLockedNote className="mt-1" />}
    </div>
  );
}

/** The address's own signature, saved as you type and copied to the addresses that use it. */
function OwnSignatureEditor({ identity, onStatus, labelAction, note }: {
  identity: Identity;
  onStatus: (status: SaveStatus) => void;
  labelAction?: ReactNode;
  note?: ReactNode;
}) {
  const t = useTranslations('uxs2_ident.signatures');
  const embedHintId = useId();
  const noThirdParty = useNoThirdPartyTraffic();
  const { rememberMeEnabled } = useConfig();
  const client = useAuthStore((s) => s.client);
  const plainTextMode = useSettingsStore((s) => s.plainTextMode);

  const [draft, setDraft] = useState({ html: identity.htmlSignature ?? '', text: identity.textSignature ?? '' });
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const savedRef = useRef(draft);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The size the server refused this signature at (#2032).
  const [refusedBytes, setRefusedBytes] = useState<number | null>(null);
  const mountedRef = useRef(true);

  const flush = useCallback(async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const next = draftRef.current;
    const last = savedRef.current;
    if (next.html === last.html && next.text === last.text) return;
    // As long as one the server refused: the editor says so under the field,
    // and nothing is cut off.
    const bytes = signatureBytes(next.html, next.text, plainTextMode);
    if (refusedBytes != null && bytes >= refusedBytes) return;
    if (!client) return;
    // JMAP clears a field with null.
    const updates = {
      htmlSignature: next.html.trim() ? sanitizeSignatureHtml(next.html) : null,
      textSignature: next.text.trim() ? next.text : null,
    };
    savedRef.current = next;
    try {
      if (!(await saveIdentityChanges(client, identity, updates))) {
        savedRef.current = last;
        return;
      }
      await copySignatureToUsers(client, identity, updates);
      useAuthStore.getState().syncIdentities();
      onStatus('saved');
    } catch (error) {
      savedRef.current = last;
      if (error instanceof SignatureRefusedError) {
        setRefusedBytes(bytes);
        // Open, the editor names the size; one closed meanwhile says it wasn't saved.
        onStatus(mountedRef.current ? 'idle' : 'error');
        return;
      }
      onStatus('error');
    }
  }, [client, identity, plainTextMode, onStatus, refusedBytes]);

  // Leaving the address or the page saves what is still waiting for its pause.
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void flushRef.current();
    };
  }, []);

  const onChange = (change: SignatureChange) => {
    setDraft((prev) => {
      const next = { html: change.htmlSignature ?? prev.html, text: change.textSignature ?? prev.text };
      draftRef.current = next;
      return next;
    });
    onStatus('idle');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flushRef.current(); }, SIGNATURE_SAVE_DELAY_MS);
  };

  // The marker lives in the signature itself, so toggling rewrites the HTML.
  const imageEmbedding = useMemo(() => signatureImageEmbedding(draft.html), [draft.html]);

  return (
    <div
      data-testid="address-signature"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) void flush();
      }}
    >
      <SignatureEditor
        html={draft.html}
        text={draft.text}
        plainOnly={plainTextMode}
        refusedBytes={refusedBytes}
        onChange={onChange}
        labelAction={labelAction}
        note={note}
      />
      {!IS_LITE && rememberMeEnabled && !noThirdParty && !plainTextMode && imageEmbedding.images > 0 && (
        <div className="mt-2">
          <label className="flex items-center gap-2 cursor-pointer text-sm text-foreground">
            <input
              type="checkbox"
              checked={imageEmbedding.embedded}
              ref={(box) => { if (box) box.indeterminate = imageEmbedding.mixed; }}
              onChange={(e) => onChange({ htmlSignature: setSignatureImageEmbedding(draft.html, e.target.checked) })}
              aria-describedby={embedHintId}
              className="rounded border-border text-primary focus:ring-ring"
              data-testid="signature-embed-images"
            />
            {t('embed_images_label')}
          </label>
          <p id={embedHintId} className="text-xs text-muted-foreground mt-1">{t('embed_images_hint')}</p>
        </div>
      )}
    </div>
  );
}
