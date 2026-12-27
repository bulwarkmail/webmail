'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, CheckCircle, License, Loader2 } from '@/components/icons';
import { LicenseQuestionView } from '@/components/admin/license-question';
import { adminPath } from '@/lib/admin/admin-nav';
import { onAdminLinkClick } from '@/lib/admin/open-console';
import { signInAsStalwartAdmin } from '@/lib/admin/stalwart-sign-in';
import { getAccountSlotsActiveFirst } from '@/lib/auth/active-account-slot';
import { apiFetch, getPathPrefix } from '@/lib/browser-navigation';
import { isEmbedded } from '@/lib/iframe-bridge';
import { cn } from '@/lib/cn';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import {
  compareWithInstalledLicense,
  parseLicensePreview,
  readLicenseAttachmentText,
  type LicenseAttachmentCandidate,
  type LicensePreview,
} from '@/lib/license-mail';
import type { InstalledLicenseView, LicenseAdminStatus, LicenseQuestion } from '@/lib/license/types';
import { rememberLicenseOutcome, rememberedLicenseOutcome, type LicenseBannerOutcome } from '@/lib/license-banner-memory';
import { NOTICE_ACTION_CLASS, ReaderNotice, ReaderNoticeAction } from './reader-banners';

interface LicenseActivationBannerProps {
  attachment: LicenseAttachmentCandidate;
  blobClient: IJMAPClient | null;
  blobAccountId: string | undefined;
  wrapperClassName?: string;
  className?: string;
  /**
   * The login and message the banner belongs to: what it showed there last
   * is drawn while the checks run again (lib/license-banner-memory.ts).
   */
  rememberAs?: { scope: string; emailKey: string };
}

type BannerPhase = 'checking' | 'hidden' | 'needs-login' | 'ready' | 'installed';

interface AdminAuthResponse {
  authenticated?: boolean;
  stalwartAdmin?: boolean;
  stalwartAutoLogin?: boolean;
  permissions?: unknown;
}

function slotHeaders(slot: number | null): Record<string, string> {
  return slot === null ? {} : { 'X-JMAP-Cookie-Slot': String(slot) };
}

/**
 * In-mail banner offering one-click activation of an attached Bulwark licence
 * file for full administrators. Mounted only when a matching email is open.
 */
export function LicenseActivationBanner({
  attachment,
  blobClient,
  blobAccountId,
  wrapperClassName,
  className,
  rememberAs,
}: LicenseActivationBannerProps) {
  const t = useTranslations('email_viewer.license_activation');
  const tErrors = useTranslations('errors');
  const tCommon = useTranslations('common');

  const [phase, setPhase] = useState<BannerPhase>('checking');
  const [autoLoginSlot, setAutoLoginSlot] = useState<number | null | undefined>(undefined);
  const [installed, setInstalled] = useState<InstalledLicenseView | null>(null);
  const [licenseText, setLicenseText] = useState<string | null>(null);
  const [preview, setPreview] = useState<LicensePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The server's question, waiting for the admin's yes.
  const [question, setQuestion] = useState<LicenseQuestion | null>(null);
  // What this message's banner showed last time, until the checks answer.
  const [kept] = useState<LicenseBannerOutcome | undefined>(() =>
    rememberAs ? rememberedLicenseOutcome(rememberAs.scope, rememberAs.emailKey) : undefined);

  const mountedRef = useRef(true);
  const statusRef = useRef<HTMLDivElement>(null);
  const focusWhenInstalled = useRef(false);
  const attachmentRef = useRef(attachment);
  attachmentRef.current = attachment;
  const attachmentKey = attachment.blobId ?? `${attachment.name ?? ''}:${attachment.size}`;

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();

    async function probeAndLoad() {
      const accountSlots = getAccountSlotsActiveFirst();
      const slots: Array<number | null> = accountSlots.length > 0 ? accountSlots : [null];
      let sawPasswordAdmin = false;
      let resolvedAutoLoginSlot: number | null | undefined = undefined;
      let hasFullSession = false;

      for (const slot of slots) {
        if (controller.signal.aborted) return;
        let data: AdminAuthResponse;
        try {
          const res = await apiFetch('/api/admin/auth', {
            headers: slotHeaders(slot),
            signal: controller.signal,
          });
          if (!res.ok) continue;
          data = (await res.json()) as AdminAuthResponse;
        } catch {
          if (controller.signal.aborted) return;
          continue;
        }

        if (data.authenticated === true) {
          if (Array.isArray(data.permissions)) {
            if (!controller.signal.aborted) setPhase('hidden');
            return;
          }
          resolvedAutoLoginSlot = data.stalwartAutoLogin === true ? slot : undefined;
          hasFullSession = true;
          break;
        }

        if (data.stalwartAutoLogin === true) {
          const login = await signInAsStalwartAdmin(slot);
          if (controller.signal.aborted) return;
          if (login.ok) {
            if (Array.isArray(login.permissions)) {
              setPhase('hidden');
              return;
            }
            resolvedAutoLoginSlot = slot;
            hasFullSession = true;
            break;
          }
          continue;
        }

        if (data.stalwartAdmin === true) {
          sawPasswordAdmin = true;
        }
      }

      if (controller.signal.aborted) return;

      if (!hasFullSession) {
        setPhase(sawPasswordAdmin ? 'needs-login' : 'hidden');
        return;
      }

      const [statusResult, textResult] = await Promise.all([
        apiFetch('/api/admin/license', { signal: controller.signal })
          .then(async (res) => {
            if (res.status === 403) return { kind: 'forbidden' as const };
            if (res.status === 401) return { kind: 'unauthorized' as const };
            if (!res.ok) return { kind: 'unknown' as const };
            const body = (await res.json()) as LicenseAdminStatus;
            return { kind: 'ok' as const, license: body.license ?? null };
          })
          .catch(() => ({ kind: 'unknown' as const })),
        readLicenseAttachmentText(attachmentRef.current, blobClient, blobAccountId, controller.signal)
          .catch(() => null),
      ]);

      if (controller.signal.aborted) return;

      if (statusResult.kind === 'forbidden') {
        setPhase('hidden');
        return;
      }
      if (statusResult.kind === 'unauthorized') {
        setPhase('needs-login');
        return;
      }

      setAutoLoginSlot(resolvedAutoLoginSlot);
      setInstalled(statusResult.kind === 'ok' ? statusResult.license : null);
      if (textResult !== null) {
        setLicenseText(textResult);
        setPreview(parseLicensePreview(textResult));
      }
      setPhase('ready');
    }

    void probeAndLoad();

    return () => {
      mountedRef.current = false;
      controller.abort();
    };
  }, [attachmentKey, blobClient, blobAccountId]);

  const liveRelation = phase === 'ready' ? compareWithInstalledLicense(installed, preview) : null;
  const rememberScope = rememberAs?.scope;
  const rememberKey = rememberAs?.emailKey;
  useEffect(() => {
    if (rememberScope === undefined || rememberKey === undefined || phase === 'checking') return;
    const outcome: LicenseBannerOutcome = phase === 'hidden' || phase === 'needs-login'
      ? { phase }
      // Once installed, the next check finds this licence active.
      : { phase: 'ready', relation: phase === 'installed' ? 'same' : liveRelation ?? 'none', customer: preview?.customer ?? null, plan: preview?.plan ?? null };
    rememberLicenseOutcome(rememberScope, rememberKey, outcome);
  }, [phase, liveRelation, preview, rememberScope, rememberKey]);

  useEffect(() => {
    if (phase !== 'installed' || !focusWhenInstalled.current) return;
    focusWhenInstalled.current = false;
    statusRef.current?.focus();
  }, [phase]);

  async function postInstall(text: string): Promise<Response> {
    return apiFetch('/api/admin/license', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'install', license: text, via: 'mail', confirm: question?.license.id }),
    });
  }

  async function handleActivate(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      let text = licenseText;
      if (text === null) {
        try {
          text = await readLicenseAttachmentText(attachmentRef.current, blobClient, blobAccountId);
        } catch {
          if (mountedRef.current) setError(t('read_failed'));
          return;
        }
        if (!mountedRef.current) return;
        setLicenseText(text);
        setPreview(parseLicensePreview(text));
      }

      let res = await postInstall(text);
      if (!mountedRef.current) return;

      if (res.status === 401 && autoLoginSlot !== undefined) {
        const login = await signInAsStalwartAdmin(autoLoginSlot);
        if (!mountedRef.current) return;
        if (!login.ok) {
          setPhase('needs-login');
          return;
        }
        if (Array.isArray(login.permissions)) {
          setPhase('hidden');
          return;
        }
        res = await postInstall(text);
        if (!mountedRef.current) return;
      }

      if (res.status === 401) {
        setPhase('needs-login');
        return;
      }
      if (res.status === 403) {
        setPhase('hidden');
        return;
      }
      if (res.ok) {
        const { confirm } = (await res.json().catch(() => ({}))) as { confirm?: LicenseQuestion };
        if (!mountedRef.current) return;
        if (confirm) {
          setQuestion(confirm);
          return;
        }
        setQuestion(null);
        focusWhenInstalled.current = true;
        setPhase('installed');
        return;
      }

      const answer = (await res.json().catch(() => ({}))) as { error?: unknown };
      if (!mountedRef.current) return;
      setError(typeof answer.error === 'string' && answer.error.trim() ? answer.error : t('activate_failed'));
    } catch {
      if (mountedRef.current) setError(t('activate_failed'));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  // While checking, the banner as it was last time; its buttons wait for the checks.
  const checking = phase === 'checking';
  const shownPhase = checking ? kept?.phase ?? 'checking' : phase;
  if (shownPhase === 'checking' || shownPhase === 'hidden') return null;
  const keptReady = checking && kept?.phase === 'ready' ? kept : null;
  const shownPreview = keptReady ? { customer: keptReady.customer, plan: keptReady.plan } : preview;

  const adminHref = `${getPathPrefix()}${adminPath('license')}`;
  const adminLink = (label: string) => (
    <a href={adminHref} onClick={onAdminLinkClick(adminPath('license'))} data-button="outline" data-button-size="sm" className={NOTICE_ACTION_CLASS}>
      {label}
    </a>
  );
  const detailsLine = shownPreview?.customer && shownPreview?.plan ? (
    <span className="block text-xs text-muted-foreground">
      {t('details', {
        customer: shownPreview.customer,
        plan: shownPreview.plan.charAt(0).toUpperCase() + shownPreview.plan.slice(1),
      })}
    </span>
  ) : null;

  const wrap = (content: React.ReactNode) => (
    <div
      data-reader-notices=""
      data-plugin-list-avoid=""
      data-notice-bar=""
      className={cn('border-b border-border bg-muted/30 isolate', wrapperClassName)}
    >
      <div className={cn('px-4 sm:px-6 py-1.5', className)}>
        {content}
      </div>
    </div>
  );

  if (shownPhase === 'needs-login') {
    return wrap(
      <ReaderNotice
        icon={License}
        tone="foreground"
        label={t('label')}
        testId="license-activation-banner"
        actions={adminLink(t('sign_in_admin'))}
      >
        {t('sign_in_prompt')}
      </ReaderNotice>,
    );
  }

  if (phase === 'installed') {
    return wrap(
      <div role="status" tabIndex={-1} ref={statusRef} className="outline-none">
        <ReaderNotice
          icon={CheckCircle}
          tone="success"
          label={t('label')}
          testId="license-activation-banner"
          actions={adminLink(t('open_admin'))}
        >
          {t('activated')}
          {detailsLine}
        </ReaderNotice>
      </div>,
    );
  }

  if (error) {
    return wrap(
      <ReaderNotice
        icon={AlertTriangle}
        tone="destructive"
        label={t('label')}
        testId="license-activation-banner"
        actions={(
          <>
            <ReaderNoticeAction
              data-testid="license-activate-button"
              onClick={() => void handleActivate()}
              disabled={busy || checking}
            >
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {tErrors('retry')}
            </ReaderNoticeAction>
            {adminLink(t('open_admin'))}
          </>
        )}
      >
        {error}
      </ReaderNotice>,
    );
  }

  // A page that another site shows in a frame offers no button that installs.
  const mayInstall = !isEmbedded();

  if (question) {
    return wrap(
      <LicenseQuestionView
        question={question}
        className="space-y-2 py-2"
        actions={(
          <>
            <ReaderNoticeAction data-testid="license-confirm-button" onClick={() => void handleActivate()} disabled={busy}>
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {question.replaces ? t('replace') : t('activate')}
            </ReaderNoticeAction>
            <ReaderNoticeAction onClick={() => setQuestion(null)} disabled={busy}>
              {tCommon('cancel')}
            </ReaderNoticeAction>
          </>
        )}
      />,
    );
  }

  const relation = keptReady ? keptReady.relation : compareWithInstalledLicense(installed, preview);

  if (relation === 'same') {
    return wrap(
      <ReaderNotice
        icon={CheckCircle}
        tone="success"
        label={t('label')}
        testId="license-activation-banner"
        actions={adminLink(t('open_admin'))}
      >
        {t('already_active')}
        {detailsLine}
      </ReaderNotice>,
    );
  }

  if (relation === 'older') {
    return wrap(
      <ReaderNotice
        icon={License}
        tone="muted"
        label={t('label')}
        testId="license-activation-banner"
        actions={adminLink(t('open_admin'))}
      >
        {t('newer_active')}
        {detailsLine}
      </ReaderNotice>,
    );
  }

  return wrap(
    <ReaderNotice
      icon={License}
      tone="foreground"
      label={t('label')}
      testId="license-activation-banner"
      actions={(
        <>
          {mayInstall && (
            <ReaderNoticeAction
              data-testid="license-activate-button"
              onClick={() => void handleActivate()}
              disabled={busy || checking}
            >
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {relation === 'different' ? t('replace') : t('activate')}
            </ReaderNoticeAction>
          )}
          {adminLink(t('open_admin'))}
        </>
      )}
    >
      {t('prompt')}
      {detailsLine}
      {relation === 'different' && (
        <span className="block text-xs text-muted-foreground">{t('replaces_current')}</span>
      )}
    </ReaderNotice>,
  );
}
