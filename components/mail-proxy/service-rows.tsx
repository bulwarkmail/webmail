'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Field, Input, Notice, Select } from '@/app/(main)/setup/_wizard-ui';
import { MAIL_SERVICES, type InvitationSender, type MailSecurity, type MailServer, type MailService, type ServiceSettings } from '@/lib/mail-proxy/types';
import { serviceName, type MailProxyT } from './api';

const OPTIONAL = new Set<MailService>(['sieve', 'carddav', 'caldav']);
const WEB = new Set<MailService>(['carddav', 'caldav']);

/** The port a service usually has with each encryption. */
export const USUAL_PORT: Record<MailService, Partial<Record<MailSecurity, number>>> = {
  imap: { tls: 993, starttls: 143, none: 143 },
  smtp: { tls: 465, starttls: 587, none: 587 },
  sieve: { tls: 4190, starttls: 4190, none: 4190 },
  carddav: { tls: 443, none: 80 },
  caldav: { tls: 443, none: 80 },
};

export const defaultSecurity = (service: MailService): MailSecurity => (service === 'sieve' ? 'starttls' : 'tls');

export function serviceSummary(t: MailProxyT, s: ServiceSettings): string {
  return t('summary', { host: s.host, port: String(s.port ?? ''), security: s.security === 'none' ? t('security_none') : s.security.toUpperCase() });
}

/** One line per service, for reading. */
export function ServiceList({ children }: { children: ReactNode }) {
  return <ul className="divide-y divide-border border-y border-border">{children}</ul>;
}

/** The services of a mail server: a summary each, and the fields of those being changed. */
export function ServiceRows({
  server,
  open,
  problems,
  invitationSenders,
  onOpen,
  onChange,
}: {
  server: MailServer;
  open: ReadonlySet<MailService>;
  /** By field name, as "smtp.port". */
  problems: Readonly<Record<string, string>>;
  invitationSenders: readonly InvitationSender[];
  onOpen: (service: MailService) => void;
  onChange: (server: MailServer) => void;
}) {
  const t = useTranslations('mail_proxy');
  const update = (service: MailService, settings: ServiceSettings | null) => onChange({ ...server, [service]: settings });

  function toggle(service: MailService, on: boolean) {
    if (!on) return update(service, null);
    const security = defaultSecurity(service);
    update(service, {
      host: server.imap.host, port: USUAL_PORT[service][security]!, security, login: server.imap.login,
      ...(service === 'caldav' && invitationSenders.length > 0 ? { invitations: 'auto' } : {}),
    });
    onOpen(service);
  }

  return (
    <ServiceList>
      {MAIL_SERVICES.map((service) => {
        const settings = server[service];
        const shown = settings && open.has(service);
        const name = serviceName(t, service);
        return (
          <li key={service} className="py-3">
            <div className="flex items-start gap-3">
              {OPTIONAL.has(service) && (
                <input
                  type="checkbox"
                  checked={!!settings}
                  onChange={(e) => toggle(service, e.target.checked)}
                  aria-label={name}
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{name}</p>
                {!shown && <p className="mt-0.5 break-words text-xs text-muted-foreground">{settings ? serviceSummary(t, settings) : t('off')}</p>}
              </div>
              {settings && !shown && (
                <button
                  type="button"
                  onClick={() => onOpen(service)}
                  aria-label={t('change_service', { service: name })}
                  className="shrink-0 text-xs leading-5 text-muted-foreground underline hover:text-foreground"
                >
                  {t('change')}
                </button>
              )}
            </div>
            {shown && <ServiceFields service={service} settings={settings} problems={problems} invitationSenders={invitationSenders} onChange={(next) => update(service, next)} />}
          </li>
        );
      })}
    </ServiceList>
  );
}

function ServiceFields({ service, settings, problems, invitationSenders, onChange }: {
  service: MailService;
  settings: ServiceSettings;
  problems: Readonly<Record<string, string>>;
  invitationSenders: readonly InvitationSender[];
  onChange: (settings: ServiceSettings) => void;
}) {
  const t = useTranslations('mail_proxy');
  const problem = (field: string) => {
    const text = problems[`${service}.${field}`];
    return text ? <Notice tone="error" title={text} /> : null;
  };
  function setSecurity(security: MailSecurity) {
    // The usual port follows the encryption until someone typed another one.
    const usual = settings.port === null || settings.port === USUAL_PORT[service][settings.security];
    onChange({ ...settings, security, port: usual ? USUAL_PORT[service][security] ?? settings.port : settings.port });
  }
  // A choice that isn't known here, from a later proxy, stays as it is: without a field nobody changes it by accident.
  const invitations = invitationSenders.find((sender) => sender === (settings.invitations ?? 'auto'));
  const securities: MailSecurity[] = WEB.has(service) ? ['tls', 'none'] : ['tls', 'starttls', 'none'];
  return (
    <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_6rem_9rem]">
      <Field label={t('host')} after={problem('host')}>
        <Input value={settings.host} onChange={(host) => onChange({ ...settings, host })} />
      </Field>
      <Field label={t('port')} after={problem('port')}>
        <Input
          value={settings.port ? String(settings.port) : ''}
          onChange={(v) => onChange({ ...settings, port: /^\d{1,5}$/.test(v.trim()) ? Number(v) : null })}
        />
      </Field>
      <Field label={t('security')}>
        <Select
          value={settings.security}
          onChange={(v) => setSecurity(v as MailSecurity)}
          options={securities.map((s) => ({ value: s, label: s === 'none' ? t('security_none') : s.toUpperCase() }))}
        />
      </Field>
      {WEB.has(service) && (
        <div className="sm:col-span-3">
          <Field label={t('path')} after={problem('path')}>
            <Input value={settings.path ?? `/.well-known/${service}`} onChange={(path) => onChange({ ...settings, path })} />
          </Field>
        </div>
      )}
      {service === 'caldav' && invitations && (
        <div className="sm:col-span-3">
          <Field label={t('invitations')} after={problem('invitations')}>
            <Select
              value={invitations}
              onChange={(value) => onChange({ ...settings, invitations: value })}
              options={invitationSenders.map((sender) => ({ value: sender, label: t(`invitations_${sender}`) }))}
            />
          </Field>
        </div>
      )}
      {settings.security === 'none' && (
        <div className="sm:col-span-3"><Notice tone="warning" title={t('no_encryption')} /></div>
      )}
    </div>
  );
}
