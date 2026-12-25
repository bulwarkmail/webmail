'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Field, Input, Notice, PrimaryButton } from '@/app/(main)/setup/_wizard-ui';
import { CopyLine } from '@/app/(main)/setup/_copy-line';
import { apiFetch } from '@/lib/browser-navigation';
import { mailProxyReachable } from '@/lib/setup/browser-reach';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import type { SignInNow } from '@/lib/mail-proxy/types';
import type { MailProxyRoute } from './api';

/**
 * Makes the proxy the server people sign in to. First the last thing that
 * can stop a sign-in: the browser has to reach the proxy. When that replaces
 * another server, it asks before it saves.
 */
export function UseProxy({ route, label, onSaved, atOnce, start, replaces }: {
  route: MailProxyRoute;
  /** The button's text. */
  label: string;
  onSaved: () => void;
  /** Without a click, right after the mail server was saved. */
  atOnce?: boolean;
  /** The button at the start, under what it is about; at the end as a wizard's next step without it. */
  start?: boolean;
  /** What people sign in to now. */
  replaces?: SignInNow | null;
}) {
  const t = useTranslations('mail_proxy');
  const tSetup = useTranslations('setup');
  const tCommon = useTranslations('common');
  const tAdmin = useTranslations('admin.settings');
  const tAuth = useTranslations('admin.auth');
  const tServers = useTranslations('admin.servers');
  const tLogin = useTranslations('login');
  const [asking, setAsking] = useState(false);
  const [address, setAddress] = useState('');
  const [problem, setProblem] = useState<'route' | 'address' | 'save' | null>(null);
  /** Why the OAuth sign-ins of a listed server would stop; nothing was saved then. */
  const [provider, setProvider] = useState<{ code: string; server?: string; issuer?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function use(confirmed = !replaces) {
    setBusy(true);
    try {
      const own = address.trim();
      const publicUrl = own || window.location.origin;
      if (!(await mailProxyReachable(publicUrl))) {
        setProblem(own ? 'address' : 'route');
        return;
      }
      setProblem(null);
      setProvider(null);
      if (!confirmed) {
        setAsking(true);
        return;
      }
      const res = await apiFetch(route, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publicUrl }),
      });
      if (res.ok) {
        onSaved();
        return;
      }
      const refused = await res.json().catch(() => null);
      // Something answers there, but it is another mail server of the list.
      if (refused?.code === 'address_taken') setProblem(own ? 'address' : 'route');
      else if (refused?.code === 'issuer_mismatch' || refused?.code === 'provider_unavailable') setProvider(refused);
      else setProblem('save');
    } catch {
      setProblem('save');
    } finally {
      setBusy(false);
    }
  }

  const turnedOff = [
    ...(replaces?.stalwartFeatures ? [tAdmin('stalwart_features')] : []),
    ...(replaces?.oauth ? ['OAuth2 / OpenID Connect'] : []),
    ...(replaces?.oauthOnly ? [tAuth('oauth_only')] : []),
    ...(replaces?.autoSso ? [tAuth('auto_sso')] : []),
  ];

  const started = useRef(false);
  useEffect(() => {
    if (!atOnce || started.current) return;
    started.current = true;
    void use();
    // Once, for the server that was just saved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atOnce]);

  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); void use(); }} className="space-y-4" noValidate>
      {problem === 'save' && <Notice tone="error" title={t('error_failed')} />}
      {provider?.code === 'provider_unavailable' && <Notice tone="error" title={tLogin('error.oauth_discovery_failed')} />}
      {provider?.code === 'issuer_mismatch' && (
        <Notice tone="error" title={tLogin('error.oauth_issuer_mismatch')}>
          <p className="break-words">{`${provider.server}, ${tServers('oauth_issuer')}: ${provider.issuer}`}</p>
        </Notice>
      )}
      {(problem === 'route' || problem === 'address') && (
        <>
          <Notice tone="error" title={t('route_title')}>
            <p>{t('route_body')}</p>
          </Notice>
          <CopyLine block text={'/.well-known/jmap\n/jmap\n/jmap/*'} label={t('route_title')} />
          <Field
            label={t('own_address')}
            hint={t('own_address_hint')}
            after={problem === 'address' ? <Notice tone="error" title={t('own_address_failed')} /> : null}
          >
            <Input value={address} onChange={setAddress} type="url" placeholder="https://jmap.example.com" />
          </Field>
        </>
      )}
      <div className={start ? 'flex [&>button]:ms-0' : 'flex pt-4'}>
        <PrimaryButton type="submit" disabled={busy}>{busy ? tSetup('server.testing') : label}</PrimaryButton>
      </div>
      {replaces && (
        <ConfirmDialog
          isOpen={asking}
          onClose={() => setAsking(false)}
          onConfirm={() => void use(true)}
          title={label}
          message={[
            replaces.server ? t('use_body', { server: replaces.server }) : '',
            turnedOff.length > 0 ? t('use_off', { features: turnedOff.join(', ') }) : '',
          ].filter(Boolean).join(' ')}
          confirmText={label}
          cancelText={tCommon('cancel')}
        />
      )}
    </form>
  );
}
