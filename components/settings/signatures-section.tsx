'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Identity } from '@/lib/jmap/types';
import { SettingsSection } from './settings-section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SignatureEditor, signatureBytes, type SignatureChange } from '@/components/identity/signature-editor';
import { SignatureRefusedError } from '@/lib/jmap/signature-error';
import { LockedSignature, SharedSignatureNote } from '@/components/identity/identity-form';
import { useOrgSignatureSetup } from '@/hooks/use-org-signature';
import { sanitizeSignatureHtml } from '@/lib/email-sanitization';
import { htmlToPlainText } from '@/lib/html-to-text';
import { toUnicodeEmail } from '@/lib/idn';
import { copySignatureToUsers, setSignatureSource, signatureFieldsOf, signatureSourceOf } from '@/lib/shared-signatures';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useIdentityStore, saveIdentityChanges } from '@/stores/identity-store';
import { useSettingsStore } from '@/stores/settings-store';

/** How long typing has to pause before the signature is saved. */
export const SIGNATURE_SAVE_DELAY_MS = 1000;

/** The select's value for an address's own signature. */
const OWN_SIGNATURE = '';

function addressLabel(identity: Pick<Identity, 'name' | 'email'>): string {
  return identity.name ? `${identity.name} <${toUnicodeEmail(identity.email)}>` : toUnicodeEmail(identity.email);
}

/** From this many addresses on, each address is a row that opens its editor on demand. */
export const SIGNATURE_ROWS_FROM = 4;

/** From this many addresses on, a filter field sits above the rows. */
export const SIGNATURE_FILTER_FROM = 10;

/** One line of a signature for its row, as text: entities decoded, style blocks left out. */
function signaturePreview(signature: { htmlSignature?: string | null; textSignature?: string | null }): string {
  const html = signature.htmlSignature?.trim();
  const text = signature.textSignature?.trim() || (html ? htmlToPlainText(html) : '');
  return text.replace(/\s+/g, ' ').trim().slice(0, 160);
}

/**
 * Settings > Composing > Signatures: every address you send from with its
 * signature editor right there, saved as you type (settings-p2-3). Gmail
 * and Outlook keep the signature on the compose settings; it used to sit
 * four clicks deep in the address editor. An address can also use another
 * address's signature (#1190, lib/shared-signatures.ts).
 *
 * An editor per address made the page slow with many aliases: from
 * SIGNATURE_ROWS_FROM addresses on, each address is a row with a preview,
 * and "Edit" mounts the editor of that row alone, one row at a time.
 */
export function SignaturesSection() {
  const t = useTranslations('uxs2_ident.signatures');
  const identities = useIdentityStore((s) => s.identities);
  const loginId = useAccountStore((s) => s.activeAccountId);
  const signatureSources = useSettingsStore((s) => s.signatureSources);
  const [openId, setOpenId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  // Each address's source once per render, in place of a lookup per pair of addresses.
  const sourceById = useMemo(() => {
    const map = new Map<string, Identity | null>();
    for (const identity of identities) {
      map.set(identity.id, signatureSourceOf(signatureSources, loginId, identity.id, identities));
    }
    return map;
  }, [identities, signatureSources, loginId]);
  // Addresses with a signature of their own: the ones another address can use.
  const owners = useMemo(() => identities.filter((identity) => !sourceById.get(identity.id)), [identities, sourceById]);

  const rows = identities.length >= SIGNATURE_ROWS_FROM;
  const query = filter.trim().toLowerCase();
  const shown = rows && query
    ? identities.filter((identity) => identity.email.toLowerCase().includes(query)
      || toUnicodeEmail(identity.email).toLowerCase().includes(query)
      || (identity.name ?? '').toLowerCase().includes(query))
    : identities;

  return (
    <SettingsSection id="signatures" title={t('title')} description={t('description')}>
      {identities.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('no_addresses')}</p>
      ) : (
        <div className={rows ? 'space-y-2' : 'space-y-6'}>
          {identities.length >= SIGNATURE_FILTER_FROM && (
            <Input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t('filter')}
              aria-label={t('filter')}
              data-testid="signature-filter"
            />
          )}
          {shown.map((identity) => (
            <AddressSignature
              key={identity.id}
              identity={identity}
              identities={identities}
              source={sourceById.get(identity.id) ?? null}
              owners={owners}
              collapsed={rows && openId !== identity.id}
              onToggle={rows ? () => setOpenId((id) => (id === identity.id ? null : identity.id)) : undefined}
            />
          ))}
        </div>
      )}
    </SettingsSection>
  );
}

type SaveStatus = 'idle' | 'saved' | 'error';

function AddressSignature({ identity, identities, source, owners, collapsed, onToggle }: {
  identity: Identity;
  identities: Identity[];
  /** The address whose signature this one uses, or null for its own. */
  source: Identity | null;
  /** The addresses with a signature of their own. */
  owners: Identity[];
  /** A row with a preview; the editor mounts once the row opens. */
  collapsed: boolean;
  /** Opens or closes the row; absent when every address shows its editor. */
  onToggle?: () => void;
}) {
  const t = useTranslations('uxs2_ident.signatures');
  const client = useAuthStore((s) => s.client);
  const loginId = useAccountStore((s) => s.activeAccountId);
  // The admin's `signature` restriction, as in the address editor.
  const org = useOrgSignatureSetup({ name: identity.name, email: identity.email });
  const hidden = org.restriction.hidden;
  const locked = org.restriction.locked && !hidden;
  const [status, setStatus] = useState<SaveStatus>('idle');
  const pickId = useId();

  // Another address's signature, to use instead of its own: one that has its own.
  const sources = collapsed ? [] : owners.filter((other) => other.id !== identity.id);
  const canShare = !!loginId && !locked && sources.length > 0;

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
      setStatus('saved');
    } catch {
      setStatus('error');
    }
  };

  if (hidden) return null;

  if (collapsed) {
    const preview = locked
      ? signaturePreview(org.signature ? { htmlSignature: org.signature.html, textSignature: org.signature.text } : identity)
      : source ? t('same_as', { address: addressLabel(source) }) : signaturePreview(identity);
    return (
      <div
        data-testid="address-signature"
        data-address={identity.email}
        className="flex items-center gap-3 rounded-md border border-border px-3 py-2"
      >
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground truncate" dir="auto">{addressLabel(identity)}</p>
          <p className="text-xs text-muted-foreground truncate" dir="auto" data-testid="signature-preview">
            {preview || t('empty')}
          </p>
          {status === 'saved' && <p className="text-xs text-muted-foreground" role="status">{t('saved')}</p>}
          {status === 'error' && <p className="text-xs text-destructive" role="status">{t('error')}</p>}
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onToggle} aria-expanded={false} data-testid="signature-edit">
          {t('edit')}
        </Button>
      </div>
    );
  }

  return (
    <div
      data-testid="address-signature"
      data-address={identity.email}
      className={onToggle ? 'rounded-md border border-border px-3 py-2' : undefined}
    >
      {(identities.length > 1 || onToggle) && (
        <div className="mb-2 flex items-center gap-3">
          <p className="min-w-0 flex-1 text-sm font-medium text-foreground wrap-anywhere" dir="auto">
            {addressLabel(identity)}
          </p>
          {onToggle && (
            <Button type="button" variant="outline" size="sm" onClick={onToggle} aria-expanded data-testid="signature-edit">
              {t('done')}
            </Button>
          )}
        </div>
      )}
      {canShare && (
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <label htmlFor={pickId} className="text-sm text-muted-foreground">{t('use_label')}</label>
          <select
            id={pickId}
            data-testid="signature-source"
            value={source?.id ?? OWN_SIGNATURE}
            onChange={(e) => void pickSource(e.target.value)}
            className="min-w-0 max-w-full flex-1 rounded-md border border-input bg-background px-2 py-1 text-sm text-foreground"
          >
            <option value={OWN_SIGNATURE}>{t('own')}</option>
            {sources.map((other) => (
              <option key={other.id} value={other.id} dir="auto">{t('same_as', { address: addressLabel(other) })}</option>
            ))}
          </select>
        </div>
      )}
      {locked ? (
        <LockedSignature
          html={org.signature ? org.signature.html : identity.htmlSignature ?? ''}
          text={org.signature ? org.signature.text : identity.textSignature ?? ''}
        />
      ) : source ? (
        <LockedSignature
          html={source.htmlSignature ?? ''}
          text={source.textSignature ?? ''}
          note={<SharedSignatureNote source={source} />}
        />
      ) : (
        <OwnSignatureEditor identity={identity} onStatus={setStatus} />
      )}
      <p className="text-xs mt-1 min-h-4" role="status" aria-live="polite">
        {status === 'saved' && <span className="text-muted-foreground">{t('saved')}</span>}
        {status === 'error' && <span className="text-destructive">{t('error')}</span>}
      </p>
    </div>
  );
}

/** The address's own signature, saved as you type and copied to the addresses that use it. */
function OwnSignatureEditor({ identity, onStatus }: { identity: Identity; onStatus: (status: SaveStatus) => void }) {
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
    // JMAP clears a field with null, as the address editor sends it.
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
        // Open, the editor names the size; a row closed meanwhile says it wasn't saved.
        onStatus(mountedRef.current ? 'idle' : 'error');
        return;
      }
      onStatus('error');
    }
  }, [client, identity, plainTextMode, onStatus, refusedBytes]);

  // Leaving the page saves what is still waiting for its pause.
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

  return (
    <div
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
      />
    </div>
  );
}
