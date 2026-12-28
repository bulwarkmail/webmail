'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { MailServerEditor } from '@/components/mail-proxy/mail-server-editor';
import { loadMailProxy, MailProxyCallError, missingText } from '@/components/mail-proxy/api';
import { ServiceList, serviceSummary } from '@/components/mail-proxy/service-rows';
import { UseProxy } from '@/components/mail-proxy/use-proxy';
import { MAIL_SERVICES, type MailProxyOverview, type SavedMailServer } from '@/lib/mail-proxy/types';
import { code, Footer, Notice, PrimaryButton } from '../_wizard-ui';
import { CopyLine } from '../_copy-line';

const ROUTE = '/api/setup/mail-proxy';
const DOCS_URL = 'https://docs.bulwarkmail.org/imap-proxy';

/**
 * A mail server without JMAP: the proxy next to Bulwark is told about it,
 * and becomes the server people sign in to.
 */
export function ImapServer({ onSaved, onSessionExpired }: { onSaved: () => void; onSessionExpired: () => void }) {
  const t = useTranslations('mail_proxy');
  const tSetup = useTranslations('setup');
  const [overview, setOverview] = useState<MailProxyOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  // Right after saving, the wizard goes on by itself.
  const [justSaved, setJustSaved] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      setOverview(await loadMailProxy(ROUTE));
    } catch (error) {
      // Adding the proxy started Bulwark again, with a new setup token.
      if (error instanceof MailProxyCallError && error.error.code === 'signed_out') onSessionExpired();
      setFailed(true);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { void load(); }, [load]);

  const again = (
    <Footer>
      <PrimaryButton type="button" disabled={loading} onClick={() => void load()}>
        {loading ? tSetup('server.testing') : t('check_again')}
      </PrimaryButton>
    </Footer>
  );
  if (failed) return <div className="space-y-4"><Notice tone="error" title={t('error_unavailable')} />{again}</div>;
  if (!overview) return <p role="status" className="text-sm text-muted-foreground">{tSetup('loading')}</p>;
  if (!overview.connected) {
    return <div className="space-y-4"><ProxyMissing overview={overview} />{again}</div>;
  }

  const [saved] = overview.servers;
  if (!overview.editable) {
    return (
      <div className="space-y-4">
        <Notice tone={overview.configured ? 'success' : 'warning'} title={t('from_file', { path: overview.path ?? '' })} />
        {overview.configured ? <UseProxy route={ROUTE} label={tSetup('next')} onSaved={onSaved} /> : again}
      </div>
    );
  }
  // One mail server is what a setup needs; more are added in the dashboard.
  if (!saved || editing) {
    return (
      <MailServerEditor
        route={ROUTE}
        initial={saved}
        invitationSenders={overview.invitationSenders}
        others={overview.servers.filter((s) => s.id !== saved?.id)}
        onCancel={saved ? () => setEditing(false) : undefined}
        onSaved={async () => { setJustSaved(true); await load(); setEditing(false); }}
      />
    );
  }
  return (
    <div className="space-y-4">
      <SavedServer server={saved} onChange={() => { setJustSaved(false); setEditing(true); }} />
      <UseProxy route={ROUTE} label={tSetup('next')} onSaved={onSaved} atOnce={justSaved} />
    </div>
  );
}

function SavedServer({ server, onChange }: { server: SavedMailServer; onChange: () => void }) {
  const t = useTranslations('mail_proxy');
  return (
    <div>
      <ServiceList>
        {MAIL_SERVICES.filter((service) => server[service]).map((service) => (
          <li key={service} className="py-3">
            <p className="text-sm font-medium">{t(`service_${service}`)}</p>
            <p className="mt-0.5 break-words text-xs text-muted-foreground">{serviceSummary(t, server[service]!)}</p>
          </li>
        ))}
      </ServiceList>
      <button type="button" onClick={onChange} className="mt-3 text-sm text-muted-foreground underline hover:text-foreground">
        {t('change')}
      </button>
    </div>
  );
}

const COMPOSE_FILE = `services:
  webmail:
    environment:
      LEGACY_PROXY_URL: http://legacy-proxy:8080
      LEGACY_PROXY_TOKEN_FILE: /run/legacy-proxy/token
    volumes:
      - proxy-token:/run/legacy-proxy:ro
    depends_on:
      # First, because it makes the token.
      legacy-proxy:
        condition: service_healthy

  legacy-proxy:
    image: ghcr.io/bulwarkmail/legacy-proxy:1
    restart: unless-stopped
    ports:
      - "127.0.0.1:8080:8080"
    environment:
      ADMIN_API_TOKEN_FILE: /run/legacy-proxy/token
      TRUST_PROXY: 10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7
    volumes:
      - proxy-data:/data
      - proxy-token:/run/legacy-proxy

volumes:
  proxy-data:
  proxy-token:
`;

/** How to add the proxy, for the way this Bulwark was installed. */
function ProxyMissing({ overview }: { overview: Extract<MailProxyOverview, { connected: false }> }) {
  const t = useTranslations('mail_proxy');
  if (overview.reason !== 'not_set_up') {
    return (
      <>
        <Notice tone="error" title={t(missingText(overview.reason))} />
        {overview.reason !== 'too_new' && <CopyLine text={overview.installer ? 'sudo docker logs bulwark-legacy-proxy' : 'docker compose logs legacy-proxy'} />}
      </>
    );
  }
  if (overview.installer) {
    return (
      <>
        <p className="text-sm text-muted-foreground">{t('missing_installer')}</p>
        <CopyLine text="sudo bulwark setup --mail-server other" />
      </>
    );
  }
  return (
    <>
      <p className="text-sm text-muted-foreground">{t.rich('missing_compose', { file: 'compose.override.yml', code })}</p>
      <CopyLine block text={COMPOSE_FILE} label="compose.override.yml" />
      <p className="text-sm text-muted-foreground">{t('missing_start')}</p>
      <CopyLine text="docker compose up -d" />
      <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="inline-block text-sm text-muted-foreground underline hover:text-foreground">{t('docs')}</a>
    </>
  );
}
