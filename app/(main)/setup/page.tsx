'use client';

import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Check, CheckCircle2, AlertTriangle, AlertCircle, ChevronDown, Copy } from '@/components/icons';
import { defaultLocale, locales } from '@/i18n/routing';
import { oauthCallbackUri } from '@/lib/oauth/callback-uri';
import { apiFetch, getPathPrefix, withBasePath } from '@/lib/browser-navigation';
import { takeSetupTokenFromUrl } from '@/lib/setup/url-token';
import { SetupSkeleton } from '@/components/boot-skeleton/setup-skeleton';
import { SETUP_STEPS } from '@/lib/setup/steps';

type State = 'bootstrap' | 'configured' | 'env-managed';

interface StatusResponse {
  state: State;
  authenticated: boolean;
  readOnly: boolean;
  partialConfig: Record<string, unknown> | null;
}

interface JmapServerRow {
  id: string;
  label: string;
  url: string;
  /** comma-separated, parsed before save */
  domains: string;
}

interface WizardConfig {
  // Server
  appName: string;
  jmapServerUrl: string;
  stalwartFeaturesEnabled: boolean;
  jmapServers: JmapServerRow[];
  jmapServerAutoPickByDomain: boolean;
  // Auth
  oauthEnabled: boolean;
  oauthOnly: boolean;
  oauthClientId: string;
  oauthClientSecret: string;
  oauthIssuerUrl: string;
  // Security
  sessionSecret: string;
  settingsSyncEnabled: boolean;
  telemetryEnabled: boolean;
  // Logging
  logFormat: 'text' | 'json';
  logLevel: 'error' | 'warn' | 'info' | 'debug';
  // Branding
  faviconUrl: string;
  appLogoLightUrl: string;
  appLogoDarkUrl: string;
  loginLogoLightUrl: string;
  loginLogoDarkUrl: string;
  loginCompanyName: string;
  loginImprintUrl: string;
  loginPrivacyPolicyUrl: string;
  loginWebsiteUrl: string;
}

const EMPTY_CONFIG: WizardConfig = {
  appName: 'Bulwark Webmail',
  jmapServerUrl: '',
  stalwartFeaturesEnabled: true,
  jmapServers: [],
  jmapServerAutoPickByDomain: false,
  oauthEnabled: false,
  oauthOnly: false,
  oauthClientId: '',
  oauthClientSecret: '',
  oauthIssuerUrl: '',
  sessionSecret: '',
  settingsSyncEnabled: true,
  telemetryEnabled: false,
  logFormat: 'text',
  logLevel: 'info',
  faviconUrl: '',
  appLogoLightUrl: '',
  appLogoDarkUrl: '',
  loginLogoLightUrl: '',
  loginLogoDarkUrl: '',
  loginCompanyName: '',
  loginImprintUrl: '',
  loginPrivacyPolicyUrl: '',
  loginWebsiteUrl: '',
};

// The wizard follows the browser's language, like the login page; the
// labels are setup.steps.<id>. The token comes before them and is no step.
const STEPS = SETUP_STEPS;

/** The shortest session secret the server takes (app/api/setup/step). */
const MIN_SESSION_SECRET_LENGTH = 32;

type SetupT = ReturnType<typeof useTranslations<'setup'>>;

/** Literal values in the texts (a variable, a URL, a path) as inline code, for t.rich. */
const code = (chunks: ReactNode) => <code className="font-mono text-xs text-foreground">{chunks}</code>;

export default function SetupWizardPage() {
  const t = useTranslations('setup');
  // For the one-time status load: a language switch must not rerun it.
  const tRef = useRef(t);
  tRef.current = t;
  const router = useRouter();
  const [tokenFromUrl, setTokenFromUrl] = useState('');

  const [bootstrapping, setBootstrapping] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<State>('bootstrap');
  const [authenticated, setAuthenticated] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [config, setConfig] = useState<WizardConfig>(EMPTY_CONFIG);
  const [stepIndex, setStepIndex] = useState(0);
  const [completed, setCompleted] = useState(false);
  const [adminSignedIn, setAdminSignedIn] = useState(false);
  // Resolved in a post-mount effect, not at render, so the server-rendered
  // HTML (where window is absent) matches the client's first paint and
  // doesn't trip a hydration mismatch.
  const [insecureContext, setInsecureContext] = useState(false);
  const [insecureAcknowledged, setInsecureAcknowledged] = useState(false);
  useEffect(() => {
    setInsecureContext(detectInsecureContext());
    setTokenFromUrl(takeSetupTokenFromUrl(window.location, window.history));
  }, []);

  // ─── Initial status load ────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch('/api/setup/status', { cache: 'no-store' });
        const data = (await res.json()) as StatusResponse;
        if (cancelled) return;

        setState(data.state);
        setReadOnly(data.readOnly);

        if (data.state === 'configured' || data.state === 'env-managed') {
          // Wizard not active - bounce to login. Middleware will 404 us
          // before we get here in practice, but defensive.
          router.replace('/');
          return;
        }

        setAuthenticated(data.authenticated);
        if (data.partialConfig) {
          setConfig((prev) => mergePartial(prev, data.partialConfig!));
          // If auth is OK and we already have a JMAP URL persisted, jump
          // ahead to the next unfilled step.
          if (data.authenticated && data.partialConfig.jmapServerUrl) {
            setStepIndex(1);
          }
        }
      } catch (e) {
        if (!cancelled) setError(humanError(e, tRef.current));
      } finally {
        if (!cancelled) setBootstrapping(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  // ─── Token submit (welcome step) ────────────────────────────────────────
  async function submitToken(token: string) {
    setError(null);
    const res = await apiFetch('/api/setup/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error ?? t('errors.token_rejected', { status: res.status }));
    }
    setAuthenticated(true);
    setStepIndex(0);
  }

  // ─── Step persistence ───────────────────────────────────────────────────
  function sessionExpired(message: string) {
    // Session expired mid-flow - back to the token, without a refresh.
    if (/wizard session required/i.test(message)) {
      setAuthenticated(false);
      setStepIndex(0);
    }
  }

  async function saveStep(step: string, values: Record<string, unknown>) {
    const res = await apiFetch('/api/setup/step', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ step, values }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error ?? t('errors.step_failed', { status: res.status }));
    }
  }

  // ─── Render shell ───────────────────────────────────────────────────────
  if (insecureContext && !insecureAcknowledged) {
    return <InsecureContextScreen onContinue={() => setInsecureAcknowledged(true)} />;
  }

  // The server HTML, and every visit until the status answers: the wizard's
  // frame with the welcome step, where a fresh install starts.
  if (bootstrapping) {
    return (
      <SetupSkeleton
        label={t('loading')}
        strings={{
          title: t('title'),
          welcomeTitle: t('welcome.title'),
          welcomeBody: t('welcome.body'),
          tokenLabel: t('welcome.token_label'),
          tokenPlaceholder: t('welcome.token_placeholder'),
          continueLabel: t('welcome.continue'),
        }}
      />
    );
  }

  if (completed) {
    return <CompletedScreen adminSignedIn={adminSignedIn} />;
  }

  if (state !== 'bootstrap') {
    return <AlreadyConfiguredScreen />;
  }

  if (readOnly) {
    return (
      <CenteredCard>
        <h1 className="text-lg font-semibold">{t('read_only.title')}</h1>
        <p className="text-sm text-muted-foreground mt-2">
          {t.rich('read_only.body', { variable: 'ADMIN_CONFIG_READONLY', code })}
        </p>
      </CenteredCard>
    );
  }

  return (
    <div className="min-h-screen px-4 pt-12 pb-16 sm:pt-[4.5rem]">
      <div className="mx-auto w-full max-w-xl">
        <Header />
        {authenticated && <ProgressBar stepIndex={stepIndex} />}

        <div className="mt-10">
          {error && <ErrorBanner error={error} onDismiss={() => setError(null)} />}

          {!authenticated ? (
            <WelcomeStep
              tokenFromUrl={tokenFromUrl}
              onSubmit={async (token) => {
                try {
                  await submitToken(token);
                } catch (e) {
                  setError(humanError(e, t));
                }
              }}
            />
          ) : (
            <StepContent
              stepIndex={stepIndex}
              config={config}
              setConfig={setConfig}
              onNext={async (step, values) => {
                try {
                  await saveStep(step, values);
                  setStepIndex((i) => Math.min(i + 1, STEPS.length - 1));
                } catch (e) {
                  const msg = humanError(e, t);
                  setError(msg);
                  sessionExpired(msg);
                }
              }}
              saveStep={saveStep}
              onSessionExpired={sessionExpired}
              onBack={() => setStepIndex((i) => Math.max(i - 1, 0))}
              // The finished screen stays until the admin picks where to go.
              onFinish={(signedIn) => {
                setAdminSignedIn(signedIn);
                setCompleted(true);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Layout helpers ───────────────────────────────────────────────────────

function Header() {
  const t = useTranslations('setup');
  return <h1 className="text-2xl font-semibold">{t('title')}</h1>;
}

/** The three steps as bars with their names; the current one is named in bold. */
function ProgressBar({ stepIndex }: { stepIndex: number }) {
  const t = useTranslations('setup');
  return (
    <ol className="mt-5 grid grid-cols-3 gap-1.5 text-xs">
      {STEPS.map((step, i) => (
        <li key={step.id} className="min-w-0" aria-current={i === stepIndex ? 'step' : undefined}>
          <div className={'h-1 rounded-full ' + (i < stepIndex ? 'bg-primary' : i === stepIndex ? 'bg-primary/60' : 'bg-muted')} />
          <div className={'mt-1.5 truncate ' + (i === stepIndex ? 'font-medium text-foreground' : 'text-muted-foreground')}>
            {t(`steps.${step.id}`)}
          </div>
        </li>
      ))}
    </ol>
  );
}

function CompletedScreen({ adminSignedIn }: { adminSignedIn: boolean }) {
  const t = useTranslations('setup');
  return (
    <CenteredCard>
      <h1 className="text-xl font-semibold">{t('done.title')}</h1>
      <p className="text-sm text-muted-foreground mt-2">
        {t('done.body', { appName: 'Bulwark Webmail' })}
      </p>
      <div className="mt-6 space-y-2">
        {/* The finish signed the admin in: the dashboard opens without the password. */}
        <a
          href={`${getPathPrefix()}${adminSignedIn ? '/admin' : '/admin/login'}`}
          className="block w-full rounded-md bg-primary text-primary-foreground text-center px-4 py-2.5 text-sm font-medium hover:bg-primary/90"
        >
          {t(adminSignedIn ? 'done.open_admin' : 'done.admin_sign_in')}
        </a>
        <a
          href={`${getPathPrefix()}/`}
          className="block w-full rounded-md border border-border text-center px-4 py-2.5 text-sm font-medium hover:bg-muted"
        >
          {t('done.webmail_login')}
        </a>
      </div>
    </CenteredCard>
  );
}

function InsecureContextScreen({ onContinue }: { onContinue: () => void }) {
  const t = useTranslations('setup');
  const httpsUrl =
    typeof window !== 'undefined'
      ? `https://${window.location.host}${window.location.pathname}${window.location.search}`
      : '';
  return (
    <CenteredCard>
      <h1 className="flex items-start gap-2 text-xl font-semibold">
        <AlertTriangle className="mt-1 h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
        {t('insecure.title')}
      </h1>
      <p className="text-sm text-muted-foreground mt-2 leading-relaxed">
        {t('insecure.body')}
      </p>
      <div className="mt-6 space-y-2">
        {httpsUrl && (
          <a
            href={httpsUrl}
            className="block w-full rounded-md bg-primary text-primary-foreground text-center px-4 py-2.5 text-sm font-medium hover:bg-primary/90"
          >
            {t('insecure.try_https')}
          </a>
        )}
        <button
          type="button"
          onClick={onContinue}
          className="block w-full rounded-md border border-border text-center px-4 py-2.5 text-sm font-medium hover:bg-muted"
        >
          {t('insecure.continue_http')}
        </button>
      </div>
    </CenteredCard>
  );
}

function AlreadyConfiguredScreen() {
  const t = useTranslations('setup');
  return (
    <CenteredCard>
      <h1 className="text-xl font-semibold">{t('already.title')}</h1>
      <p className="text-sm text-muted-foreground mt-2">
        {t('already.body', { appName: 'Bulwark Webmail' })}
      </p>
      <div className="mt-6 space-y-2">
        <a
          href={`${getPathPrefix()}/admin/login`}
          className="block w-full rounded-md bg-primary text-primary-foreground text-center px-4 py-2.5 text-sm font-medium hover:bg-primary/90"
        >
          {t('done.admin_sign_in')}
        </a>
        <a
          href={`${getPathPrefix()}/`}
          className="block w-full rounded-md border border-border text-center px-4 py-2.5 text-sm font-medium hover:bg-muted"
        >
          {t('done.webmail_login')}
        </a>
      </div>
    </CenteredCard>
  );
}

/** A short screen on its own: the read-only, finished and HTTP notices. */
function CenteredCard({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen px-4 pt-12 pb-16 sm:pt-[4.5rem]">
      <div className="mx-auto w-full max-w-md">
        {children}
      </div>
    </div>
  );
}

function ErrorBanner({ error, onDismiss }: { error: string; onDismiss: () => void }) {
  const t = useTranslations('setup');
  return (
    <div className="mb-4 flex items-start gap-3">
      <div className="flex-1 min-w-0">
        <Notice tone="error" title={friendlyError(error, t)} />
      </div>
      <button
        onClick={onDismiss}
        className="text-xs text-muted-foreground hover:text-foreground underline shrink-0 mt-0.5"
        type="button"
      >
        {t('dismiss')}
      </button>
    </div>
  );
}

/**
 * Translate raw API error strings into user-facing copy. Matches the friendly
 * tone of the JMAP probe cards.
 */
function friendlyError(raw: string, t: SetupT): string {
  const lower = raw.toLowerCase();
  if (lower.includes('invalid or expired token')) return t('errors.token_expired');
  if (lower.includes('wizard session required')) return t('errors.session_expired');
  if (lower.includes('token required')) return t('errors.token_required');
  if (lower.includes('setup is not active')) return t('errors.already_finished');
  return raw;
}

// ─── Welcome / token step ────────────────────────────────────────────────

function WelcomeStep({ tokenFromUrl, onSubmit }: { tokenFromUrl: string; onSubmit: (t: string) => Promise<void> }) {
  const t = useTranslations('setup');
  const [token, setToken] = useState(tokenFromUrl);
  const [submitting, setSubmitting] = useState(false);

  // Auto-submit if token came in via URL.
  useEffect(() => {
    if (tokenFromUrl && !submitting) {
      setToken(tokenFromUrl);
      setSubmitting(true);
      onSubmit(tokenFromUrl).finally(() => setSubmitting(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokenFromUrl]);

  async function handle(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await onSubmit(token.trim());
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handle} className="space-y-4">
      <h2 className="text-lg font-semibold">{t('welcome.title')}</h2>
      <p className="text-sm text-muted-foreground">
        {t('welcome.body')}
      </p>
      <Field label={t('welcome.token_label')}>
        <Input value={token} onChange={(v) => setToken(v)} autoFocus required placeholder={t('welcome.token_placeholder')} />
      </Field>
      <Footer>
        <PrimaryButton type="submit" disabled={submitting || !token.trim()}>
          {submitting ? t('welcome.verifying') : t('welcome.continue')}
        </PrimaryButton>
      </Footer>
    </form>
  );
}

// ─── Step router ─────────────────────────────────────────────────────────

interface StepProps {
  stepIndex: number;
  config: WizardConfig;
  setConfig: React.Dispatch<React.SetStateAction<WizardConfig>>;
  /** Saves a step and goes on to the next one; errors go to the banner. */
  onNext: (step: string, values: Record<string, unknown>) => Promise<void>;
  /** Saves a step and throws on failure, for the last step's own error line. */
  saveStep: (step: string, values: Record<string, unknown>) => Promise<void>;
  /** Back to the token when the wizard session ran out. */
  onSessionExpired: (message: string) => void;
  onBack: () => void;
  onFinish: (adminSignedIn: boolean) => void;
}

function StepContent({ stepIndex, config, setConfig, onNext, saveStep, onSessionExpired, onBack, onFinish }: StepProps) {
  switch (stepIndex) {
    case 0:
      return <ServerStep config={config} setConfig={setConfig} onNext={onNext} />;
    case 1:
      return <AuthStep config={config} setConfig={setConfig} onNext={onNext} onBack={onBack} />;
    default:
      return (
        <PasswordStep
          config={config}
          setConfig={setConfig}
          saveStep={saveStep}
          onSessionExpired={onSessionExpired}
          onBack={onBack}
          onFinish={onFinish}
        />
      );
  }
}

// ─── Server step ─────────────────────────────────────────────────────────

type ProbeStatus = 'jmap_detected' | 'reachable_no_jmap' | 'unreachable' | 'invalid_url';

function ServerStep({ config, setConfig, onNext }: Pick<StepProps, 'config' | 'setConfig' | 'onNext'>) {
  const t = useTranslations('setup');
  const [submitting, setSubmitting] = useState(false);
  const [probe, setProbe] = useState<{ status: ProbeStatus; message: string; url: string } | null>(null);
  const [probing, setProbing] = useState(false);
  // When the server is reachable but isn't a JMAP endpoint, the wizard
  // shows a "looks wrong, are you sure?" inline confirmation. The flag
  // resets every time the URL changes.
  const [confirmedNonJmap, setConfirmedNonJmap] = useState(false);

  async function testJmap(): Promise<{ status: ProbeStatus; message: string; url: string } | null> {
    setProbe(null);
    setProbing(true);
    setConfirmedNonJmap(false);
    try {
      const res = await apiFetch('/api/setup/test-jmap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: config.jmapServerUrl }),
      });
      const data = await res.json();
      let entry: { status: ProbeStatus; message: string; url: string };
      if (data.status === 'jmap_detected') {
        entry = { status: 'jmap_detected', message: t('server.probe_ok'), url: config.jmapServerUrl };
      } else if (data.status === 'reachable_no_jmap') {
        entry = { status: 'reachable_no_jmap', message: t('server.probe_not_jmap'), url: config.jmapServerUrl };
      } else if (data.status === 'invalid_url') {
        entry = { status: 'invalid_url', message: t('server.probe_invalid'), url: config.jmapServerUrl };
      } else {
        entry = { status: 'unreachable', message: unreachableMessage(data, t), url: config.jmapServerUrl };
      }
      setProbe(entry);
      return entry;
    } catch (e) {
      const entry = { status: 'unreachable' as ProbeStatus, message: humanError(e, t), url: config.jmapServerUrl };
      setProbe(entry);
      return entry;
    } finally {
      setProbing(false);
    }
  }

  const [showAdditional, setShowAdditional] = useState(config.jmapServers.length > 0);

  function updateRow(index: number, patch: Partial<JmapServerRow>) {
    setConfig({
      ...config,
      jmapServers: config.jmapServers.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    });
  }

  function addRow() {
    setConfig({
      ...config,
      jmapServers: [...config.jmapServers, { id: '', label: '', url: '', domains: '' }],
    });
    setShowAdditional(true);
  }

  function removeRow(index: number) {
    setConfig({
      ...config,
      jmapServers: config.jmapServers.filter((_, i) => i !== index),
    });
  }

  // Validate the multi-server rows: each must have a unique id matching the
  // schema, a usable URL, and no collision with the primary server.
  const rowErrors: string[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < config.jmapServers.length; i++) {
    const r = config.jmapServers[i];
    const id = r.id.trim();
    if (!id) {
      rowErrors.push(t('server.row_id_required', { index: i + 1 }));
    } else if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id)) {
      rowErrors.push(t('server.row_id_invalid', { index: i + 1 }));
    } else if (seenIds.has(id)) {
      rowErrors.push(t('server.row_id_duplicate', { index: i + 1, id }));
    } else {
      seenIds.add(id);
    }
    const url = r.url.trim();
    if (!url) {
      rowErrors.push(t('server.row_url_required', { index: i + 1 }));
    } else if (!/^https?:\/\//i.test(url)) {
      rowErrors.push(t('server.row_url_scheme', { index: i + 1 }));
    }
  }
  const hasRowErrors = rowErrors.length > 0;
  // A freshly added row is empty: its errors wait until the admin tries Next.
  const [showRowErrors, setShowRowErrors] = useState(false);

  async function handle(e: FormEvent) {
    e.preventDefault();
    if (hasRowErrors) {
      setShowRowErrors(true);
      setShowAdditional(true);
      return;
    }
    setSubmitting(true);
    try {
      // Auto-probe the URL on Next so the operator can't accidentally
      // skip past a wrong URL. If the URL changed since the last probe,
      // re-run; otherwise reuse the cached result.
      let result = probe && probe.url === config.jmapServerUrl ? probe : null;
      if (!result) {
        result = await testJmap();
      }
      if (!result) return;

      // Hard-fail on these - no "are you sure" since they can't be right.
      if (result.status === 'invalid_url' || result.status === 'unreachable') {
        return;
      }

      // Soft warning: server responded but it's not a JMAP endpoint at the
      // standard paths. Could be legitimate (reverse proxy routing) so we
      // ask for explicit confirmation rather than blocking.
      if (result.status === 'reachable_no_jmap' && !confirmedNonJmap) {
        return;
      }

      await onNext('server', {
        jmapServerUrl: config.jmapServerUrl,
        stalwartFeaturesEnabled: config.stalwartFeaturesEnabled,
        // The API route runs parseJmapServers on this; we pre-canonicalize
        // here so the round-trip is clean.
        jmapServers: rowsToCanonical(config.jmapServers),
        jmapServerAutoPickByDomain: config.jmapServerAutoPickByDomain,
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handle} className="space-y-4">
      <StepHeader title={t('steps.server')} subtitle={t('server.subtitle')} />
      <Field
        label={t('server.url_label')}
        hint={t('server.url_hint')}
        after={
          <>
            {probe && probe.url === config.jmapServerUrl && (
              probe.status === 'jmap_detected' ? (
                <Notice tone="success" title={probe.message} />
              ) : probe.status === 'reachable_no_jmap' ? (
                <Notice tone="warning" title={probe.message}>
                  <p>{t('server.not_jmap_hint')}</p>
                  <label className="mt-2 flex items-center gap-2 cursor-pointer text-foreground">
                    <input
                      type="checkbox"
                      checked={confirmedNonJmap}
                      onChange={(e) => setConfirmedNonJmap(e.target.checked)}
                      className="h-4 w-4 shrink-0"
                    />
                    <span>{t('server.not_jmap_confirm')}</span>
                  </label>
                </Notice>
              ) : (
                <Notice tone="error" title={probe.message} />
              )
            )}
            {isInsecureHttpUrl(config.jmapServerUrl) && (
              <Notice tone="warning" title={t('server.http_title')}>
                {t.rich('server.http_body', { https: 'https://', code })}
              </Notice>
            )}
            {isPrivateOrLocalHostUrl(config.jmapServerUrl) && (
              <Notice tone="warning" title={t('server.local_title')}>
                {t.rich('server.local_body', { example: 'https://mail.example.com', code })}
              </Notice>
            )}
          </>
        }
      >
        <div className="flex gap-2">
          <Input
            value={config.jmapServerUrl}
            onChange={(v) => {
              setConfig({ ...config, jmapServerUrl: v });
              // Any URL change invalidates the previous probe result.
              if (probe && probe.url !== v) {
                setProbe(null);
                setConfirmedNonJmap(false);
              }
            }}
            required
            placeholder="https://"
            type="url"
          />
          <button
            type="button"
            onClick={() => { void testJmap(); }}
            disabled={!config.jmapServerUrl || probing}
            className="px-3 py-2 text-sm border border-border rounded-md hover:bg-muted disabled:opacity-50"
          >
            {probing ? t('server.testing') : t('server.test')}
          </button>
        </div>
      </Field>

      {/* Additional servers (optional) */}
      <div className="border-y border-border py-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-sm font-medium">{t('server.additional_title')}</div>
            <p className="text-xs text-muted-foreground mt-0.5">
              {t('server.additional_hint')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowAdditional((v) => !v)}
            className="text-xs underline text-muted-foreground hover:text-foreground shrink-0"
          >
            {showAdditional ? t('hide') : config.jmapServers.length > 0 ? t('server.additional_show', { count: config.jmapServers.length }) : t('server.add')}
          </button>
        </div>

        {showAdditional && (
          <div className="mt-3 space-y-3">
            {config.jmapServers.map((row, i) => (
              <div key={i} className="space-y-2 border-t border-border pt-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted-foreground">{t('server.row_title', { index: i + 1 })}</span>
                  <button
                    type="button"
                    onClick={() => removeRow(i)}
                    className="text-xs text-destructive hover:underline"
                  >
                    {t('remove')}
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Field label={t('server.id_label')} hint={t('server.id_hint')}>
                    <Input value={row.id} onChange={(v) => updateRow(i, { id: v })} placeholder="eu-1" required />
                  </Field>
                  <Field label={t('server.label_label')} hint={t('server.label_hint')}>
                    <Input value={row.label} onChange={(v) => updateRow(i, { label: v })} placeholder="Europe (primary)" />
                  </Field>
                </div>
                <Field label={t('server.row_url')}>
                  <Input value={row.url} onChange={(v) => updateRow(i, { url: v })} placeholder="https://" type="url" required />
                </Field>
                <Field label={t('server.domains_label')} hint={t('server.domains_hint')}>
                  <Input value={row.domains} onChange={(v) => updateRow(i, { domains: v })} placeholder="example.com, mail.example.com" />
                </Field>
              </div>
            ))}

            <button
              type="button"
              onClick={addRow}
              className="w-full px-3 py-2 text-sm border border-dashed border-border rounded-md hover:bg-muted text-muted-foreground hover:text-foreground"
            >
              + {t('server.add_server')}
            </button>

            {config.jmapServers.length > 0 && (
              <Toggle
                checked={config.jmapServerAutoPickByDomain}
                onChange={(v) => setConfig({ ...config, jmapServerAutoPickByDomain: v })}
                label={t('server.auto_pick')}
                hint={t('server.auto_pick_hint')}
              />
            )}

            {showRowErrors && hasRowErrors && (
              <ul className="text-xs text-destructive list-disc ps-5 space-y-0.5">
                {rowErrors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <Toggle
        checked={config.stalwartFeaturesEnabled}
        onChange={(v) => setConfig({ ...config, stalwartFeaturesEnabled: v })}
        label={t('server.stalwart')}
        hint={t('server.stalwart_hint')}
      />

      <Footer>
        <PrimaryButton
          type="submit"
          disabled={
            submitting ||
            !config.jmapServerUrl ||
            (showRowErrors && hasRowErrors) ||
            // Once probed, gate the button on the result so the user gets a
            // visual signal rather than a silent no-op when clicking Next.
            (probe?.url === config.jmapServerUrl &&
              ((probe.status === 'reachable_no_jmap' && !confirmedNonJmap) ||
                probe.status === 'invalid_url' ||
                probe.status === 'unreachable'))
          }
        >
          {submitting ? t('saving') : probing ? t('server.testing') : t('next')}
        </PrimaryButton>
      </Footer>
    </form>
  );
}

// ─── Auth step ───────────────────────────────────────────────────────────

function AuthStep({ config, setConfig, onNext, onBack }: Pick<StepProps, 'config' | 'setConfig' | 'onNext' | 'onBack'>) {
  const t = useTranslations('setup');
  const [submitting, setSubmitting] = useState(false);

  async function handle(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const values: Partial<WizardConfig> = { oauthEnabled: config.oauthEnabled };
      if (config.oauthEnabled) {
        values.oauthOnly = config.oauthOnly;
        values.oauthClientId = config.oauthClientId;
        values.oauthIssuerUrl = config.oauthIssuerUrl;
        if (config.oauthClientSecret) {
          values.oauthClientSecret = config.oauthClientSecret;
        }
      }
      await onNext('auth', values);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handle} className="space-y-4">
      <StepHeader title={t('steps.auth')} subtitle={t('auth.subtitle')} />
      <Toggle
        checked={config.oauthEnabled}
        onChange={(v) => setConfig({ ...config, oauthEnabled: v })}
        label={t('auth.oauth')}
      />
      {config.oauthEnabled && (
        <>
          <Toggle
            checked={config.oauthOnly}
            onChange={(v) => setConfig({ ...config, oauthOnly: v })}
            label={t('auth.oauth_only')}
          />
          <RedirectUris />
          <Field label={t('auth.client_id')}>
            <Input value={config.oauthClientId} onChange={(v) => setConfig({ ...config, oauthClientId: v })} required />
          </Field>
          <Field label={t('auth.client_secret')} hint={t('auth.client_secret_hint')}>
            <Input
              value={config.oauthClientSecret}
              onChange={(v) => setConfig({ ...config, oauthClientSecret: v })}
              type="password"
              placeholder={t('auth.client_secret_placeholder')}
            />
          </Field>
          <Field label={t('auth.issuer')} hint={t('auth.issuer_hint')}>
            <Input value={config.oauthIssuerUrl} onChange={(v) => setConfig({ ...config, oauthIssuerUrl: v })} type="url" />
          </Field>
        </>
      )}
      <Footer>
        <SecondaryButton onClick={onBack}>{t('back')}</SecondaryButton>
        <PrimaryButton type="submit" disabled={submitting}>
          {submitting ? t('saving') : t('next')}
        </PrimaryButton>
      </Footer>
    </form>
  );
}

/**
 * The redirect URIs to register at the identity provider, for this origin.
 * The sign-in puts the user's language in the path, so there is one per
 * locale: the default one and the wizard's own show, the rest on request.
 */
function RedirectUris() {
  const t = useTranslations('setup');
  const locale = useLocale();
  const [origin, setOrigin] = useState('');
  const [showAll, setShowAll] = useState(false);
  useEffect(() => setOrigin(window.location.origin), []);
  if (!origin) return null;
  const first = [...new Set([defaultLocale, locale])].filter((l) => (locales as readonly string[]).includes(l));
  const shown = showAll ? [...first, ...locales.filter((l) => !first.includes(l))] : first;
  return (
    <div>
      <p className="text-sm font-medium mb-1">{t('auth.redirect_uris')}</p>
      <ul className="space-y-0.5">
        {shown.map((l) => <RedirectUriLine key={l} uri={oauthCallbackUri(origin, l)} />)}
      </ul>
      <p className="text-xs text-muted-foreground mt-1">
        {t('auth.redirect_uris_hint')}
        {!showAll && (
          <>
            {' '}
            <button type="button" onClick={() => setShowAll(true)} className="underline hover:text-foreground">
              {t('auth.redirect_uris_show_all', { count: locales.length })}
            </button>
          </>
        )}
      </p>
    </div>
  );
}

function RedirectUriLine({ uri }: { uri: string }) {
  const t = useTranslations('setup');
  const textRef = useRef<HTMLElement>(null);
  const [status, setStatus] = useState<'copied' | 'failed' | null>(null);
  useEffect(() => {
    if (status !== 'copied') return;
    const timer = setTimeout(() => setStatus(null), 2000);
    return () => clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(uri);
      setStatus('copied');
    } catch {
      // No clipboard over plain HTTP: select the line so Ctrl+C copies it.
      const node = textRef.current;
      const selection = window.getSelection();
      if (node && selection) {
        const range = document.createRange();
        range.selectNodeContents(node);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      setStatus('failed');
    }
  }
  const Icon = status === 'copied' ? Check : Copy;
  return (
    <li>
      <div className="flex items-center gap-2">
        <code ref={textRef} dir="ltr" className="min-w-0 flex-1 break-all font-mono text-xs text-foreground">{uri}</code>
        <button
          type="button"
          onClick={() => void copy()}
          aria-label={t('auth.copy_uri', { uri })}
          title={t('auth.copy')}
          className="-mr-2 shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Icon className={'h-4 w-4 ' + (status === 'copied' ? 'text-success' : '')} aria-hidden="true" />
        </button>
      </div>
      <span role="status" className={status === 'failed' ? 'block text-xs text-destructive' : 'sr-only'}>
        {status === 'copied' ? t('auth.copied') : status === 'failed' ? t('auth.copy_failed') : ''}
      </span>
    </li>
  );
}

// ─── Session secret ──────────────────────────────────────────────────────

function generateSessionSecret(): string {
  // 32 random bytes, base64-encoded - same shape as `openssl rand -base64 32`.
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// ─── Branding ────────────────────────────────────────────────────────────

type BrandingSlot =
  | 'faviconUrl'
  | 'appLogoLightUrl'
  | 'appLogoDarkUrl'
  | 'loginLogoLightUrl'
  | 'loginLogoDarkUrl';

/**
 * One branding asset slot: shows a thumbnail preview if a value is set,
 * a file picker (uploads to /api/setup/branding), and a URL field for
 * operators who'd rather paste a link. Upload and URL are mutually
 * compatible - the URL field always reflects the persisted value.
 */
function BrandingAsset({
  label,
  hint,
  slot,
  value,
  onChange,
  previewBg = 'light',
}: {
  label: string;
  hint?: string;
  slot: BrandingSlot;
  value: string;
  onChange: (v: string) => void;
  previewBg?: 'light' | 'dark';
}) {
  const t = useTranslations('setup');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [showUrlField, setShowUrlField] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  async function handleFile(file: File) {
    setUploadError(null);
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('slot', slot);
      const res = await apiFetch('/api/setup/branding', {
        method: 'POST',
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        setUploadError(data?.error ?? t('errors.upload_failed', { status: res.status }));
        return;
      }
      onChange(data.url);
    } catch (e) {
      setUploadError(humanError(e, t));
    } finally {
      setUploading(false);
    }
  }

  async function clearAsset() {
    setUploadError(null);
    try {
      await apiFetch('/api/setup/branding', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slot }),
      }).catch(() => null);
    } finally {
      onChange('');
    }
  }

  const previewClasses =
    'shrink-0 w-16 h-16 rounded-md border border-border flex items-center justify-center overflow-hidden transition-colors ' +
    (previewBg === 'dark' ? 'bg-zinc-900' : 'bg-muted/40') +
    (dragOver ? ' ring-2 ring-primary border-primary' : '');

  return (
    <div>
      <div className="flex items-center gap-3">
        <label
          className={previewClasses + (uploading ? ' opacity-50' : ' cursor-pointer hover:border-foreground/30')}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f) void handleFile(f);
          }}
        >
          <input
            type="file"
            aria-label={label}
            accept="image/svg+xml,image/png,image/jpeg,image/webp,image/x-icon,image/vnd.microsoft.icon"
            disabled={uploading}
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
              e.target.value = '';
            }}
          />
          {value ? (
            <img src={withBasePath(value)} alt="" className="max-w-full max-h-full object-contain" />
          ) : (
            <span className="text-[0.625rem] text-muted-foreground text-center px-1">{t('branding.drop')}</span>
          )}
        </label>
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline justify-between gap-2">
            <div className="text-sm font-medium truncate">{label}</div>
            {value && (
              <button
                type="button"
                onClick={clearAsset}
                className="text-xs text-muted-foreground hover:text-destructive shrink-0"
              >
                {t('remove')}
              </button>
            )}
          </div>
          {hint && <p className="text-xs text-muted-foreground mt-0.5">{hint}</p>}
          <div className="mt-1.5 flex items-center gap-2 text-xs">
            {uploading ? (
              <span className="text-muted-foreground">{t('branding.uploading')}</span>
            ) : value ? (
              <span className="text-muted-foreground truncate">
                {value.startsWith('/api/') ? t('branding.uploaded') : value}
              </span>
            ) : (
              <span className="text-muted-foreground">{t('branding.formats')}</span>
            )}
            <button
              type="button"
              onClick={() => setShowUrlField((v) => !v)}
              className="text-muted-foreground hover:text-foreground underline shrink-0"
            >
              {showUrlField ? t('branding.hide_url') : t('branding.use_url')}
            </button>
          </div>
        </div>
      </div>

      {showUrlField && (
        <div className="mt-3 ps-[4.75rem]">
          <Input
            value={value}
            onChange={onChange}
            placeholder={t('branding.url_placeholder')}
            aria-label={label}
          />
        </div>
      )}

      {uploadError && (
        <p className="mt-2 ps-[4.75rem] text-xs text-destructive">{uploadError}</p>
      )}
    </div>
  );
}

// ─── Admin password step ─────────────────────────────────────────────────

/** The branding fields that have a value. Empty ones would shadow the bundled defaults. */
function brandingValues(config: WizardConfig): Record<string, string> {
  const fields = {
    faviconUrl: config.faviconUrl,
    appLogoLightUrl: config.appLogoLightUrl,
    appLogoDarkUrl: config.appLogoDarkUrl,
    loginLogoLightUrl: config.loginLogoLightUrl,
    loginLogoDarkUrl: config.loginLogoDarkUrl,
    loginCompanyName: config.loginCompanyName,
    loginImprintUrl: config.loginImprintUrl,
    loginPrivacyPolicyUrl: config.loginPrivacyPolicyUrl,
    loginWebsiteUrl: config.loginWebsiteUrl,
  };
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value.trim() !== '') values[key] = value.trim();
  }
  return values;
}

/** The line under "More settings": what the folded settings are set to. */
function moreSettingsSummary(config: WizardConfig, ownSecret: boolean, lockConfig: boolean, t: SetupT): string {
  const parts = [
    ownSecret ? t('more.secret_own') : t('security.generated'),
    t('more.logs', { format: config.logFormat, level: config.logLevel }),
    hasAnyBranding(config) || config.appName.trim() !== EMPTY_CONFIG.appName ? t('more.branding_custom') : t('more.branding_default'),
  ];
  if (!config.settingsSyncEnabled) parts.push(t('more.sync_off'));
  if (config.telemetryEnabled) parts.push(t('more.telemetry_on'));
  if (lockConfig) parts.push(t('more.locked'));
  return parts.join(', ');
}

function PasswordStep({
  config,
  setConfig,
  saveStep,
  onSessionExpired,
  onBack,
  onFinish,
}: Pick<StepProps, 'config' | 'setConfig' | 'saveStep' | 'onSessionExpired' | 'onBack' | 'onFinish'>) {
  const t = useTranslations('setup');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirm, setAdminConfirm] = useState('');
  const [lockConfig, setLockConfig] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // Pasted or typed by the admin, rather than generated here.
  const [ownSecret, setOwnSecret] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const moreId = useId();

  // The recommended path needs no click: a secret is there from the start.
  useEffect(() => {
    if (!config.sessionSecret) {
      setConfig((prev) => ({ ...prev, sessionSecret: generateSessionSecret() }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handle(e: FormEvent) {
    e.preventDefault();
    setLocalError(null);
    if (adminPassword.length < 8) {
      setLocalError(t('review.too_short'));
      return;
    }
    if (adminPassword !== adminConfirm) {
      setLocalError(t('review.mismatch'));
      return;
    }
    if (config.sessionSecret.length < MIN_SESSION_SECRET_LENGTH) {
      setMoreOpen(true);
      setLocalError(t('more.secret_too_short', { count: MIN_SESSION_SECRET_LENGTH }));
      return;
    }
    setSubmitting(true);
    try {
      // The folded settings, each saved as the step it used to be. The
      // telemetry consent goes to the telemetry state, not the config.
      const sections: { title: string; step: string; values: Record<string, unknown> }[] = [
        {
          title: t('security.title'),
          step: 'security',
          values: {
            sessionSecret: config.sessionSecret,
            settingsSyncEnabled: config.settingsSyncEnabled,
            telemetryConsent: config.telemetryEnabled ? 'on' : 'off',
          },
        },
        { title: t('logging.title'), step: 'logging', values: { logFormat: config.logFormat, logLevel: config.logLevel } },
        { title: t('branding.title'), step: 'branding', values: brandingValues(config) },
        { title: t('branding.title'), step: 'server', values: { appName: config.appName.trim() || EMPTY_CONFIG.appName } },
      ];
      for (const section of sections) {
        try {
          await saveStep(section.step, section.values);
        } catch (err) {
          const message = humanError(err, t);
          setMoreOpen(true);
          setLocalError(t('more.save_failed', { section: section.title, reason: friendlyError(message, t) }));
          onSessionExpired(message);
          return;
        }
      }
      const res = await apiFetch('/api/setup/finish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminPassword, lockConfig }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const message = data.error ?? t('errors.finish_failed', { status: res.status });
        setLocalError(friendlyError(message, t));
        onSessionExpired(message);
        return;
      }
      const data = await res.json().catch(() => ({}));
      onFinish(data?.signedIn === true);
    } catch (err) {
      setLocalError(humanError(err, t));
    } finally {
      setSubmitting(false);
    }
  }

  const passwordsMatch = adminConfirm.length > 0 && adminPassword === adminConfirm;
  const passwordTooShort = adminPassword.length > 0 && adminPassword.length < 8;
  const canSubmit = !submitting && adminPassword.length >= 8 && passwordsMatch;

  return (
    <form onSubmit={handle} className="space-y-4">
      <StepHeader title={t('review.password_title')} subtitle={t.rich('review.password_hint', { path: '/admin', code })} />
      <Field label={t('review.new_password')} after={passwordTooShort ? <Notice tone="warning" title={t('review.too_short')} /> : null}>
        <Input value={adminPassword} onChange={setAdminPassword} type="password" required autoFocus />
      </Field>
      <Field
        label={t('review.confirm')}
        after={
          adminConfirm.length > 0 && !passwordsMatch ? (
            <Notice tone="error" title={t('review.mismatch')} />
          ) : passwordsMatch && adminPassword.length >= 8 ? (
            <Notice tone="success" title={t('review.looks_good')} />
          ) : null
        }
      >
        <Input value={adminConfirm} onChange={setAdminConfirm} type="password" required />
      </Field>

      {/* Everything nearly everyone leaves at its default, with the defaults spelled out. */}
      <div className="mt-8 border-y border-border">
        <button
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
          aria-expanded={moreOpen}
          aria-controls={moreId}
          className="flex w-full items-center justify-between gap-4 py-3.5 text-start"
        >
          <span className="min-w-0">
            <span className="block text-sm font-medium">{t('more.title')}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">{moreSettingsSummary(config, ownSecret, lockConfig, t)}</span>
          </span>
          <ChevronDown className={'h-4 w-4 shrink-0 text-muted-foreground ' + (moreOpen ? 'rotate-180' : '')} aria-hidden="true" />
        </button>
        {moreOpen && (
          <div id={moreId} className="space-y-8 pb-6 pt-2">
            <SessionSettings config={config} setConfig={setConfig} ownSecret={ownSecret} onOwnSecret={setOwnSecret} />
            <MoreSection title={t('logging.title')} subtitle={t('logging.subtitle')}>
              <Field label={t('logging.format')}>
                <Select
                  value={config.logFormat}
                  onChange={(v) => setConfig({ ...config, logFormat: v as WizardConfig['logFormat'] })}
                  options={[
                    { value: 'text', label: t('logging.format_text') },
                    { value: 'json', label: t('logging.format_json') },
                  ]}
                />
              </Field>
              <Field label={t('logging.level')}>
                <Select
                  value={config.logLevel}
                  onChange={(v) => setConfig({ ...config, logLevel: v as WizardConfig['logLevel'] })}
                  options={[
                    { value: 'error', label: 'error' },
                    { value: 'warn', label: 'warn' },
                    { value: 'info', label: t('logging.level_info') },
                    { value: 'debug', label: 'debug' },
                  ]}
                />
              </Field>
            </MoreSection>
            <BrandingSettings config={config} setConfig={setConfig} />
            <MoreSection title={t('review.advanced')}>
              <Toggle checked={lockConfig} onChange={setLockConfig} label={t('review.lock')} hint={t('review.lock_hint')} />
            </MoreSection>
          </div>
        )}
      </div>

      {localError && <Notice tone="error" title={localError} />}

      <Footer>
        <SecondaryButton onClick={onBack} disabled={submitting}>{t('back')}</SecondaryButton>
        <PrimaryButton type="submit" disabled={!canSubmit}>
          {submitting ? t('review.applying') : t('review.finish')}
        </PrimaryButton>
      </Footer>
    </form>
  );
}

/** A group inside "More settings": a heading and its fields. */
function MoreSection({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <section className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {subtitle && <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>}
      </div>
      {children}
    </section>
  );
}

/** The session secret, settings sync and the usage stats. */
function SessionSettings({
  config,
  setConfig,
  ownSecret,
  onOwnSecret,
}: Pick<StepProps, 'config' | 'setConfig'> & { ownSecret: boolean; onOwnSecret: (own: boolean) => void }) {
  const t = useTranslations('setup');
  const [reveal, setReveal] = useState(false);
  const [customize, setCustomize] = useState(false);
  return (
    <MoreSection title={t('security.title')} subtitle={t('security.subtitle')}>
      {/* A row like the toggles below it, with a check where they have a box. */}
      <div className="flex items-start gap-3">
        <Check className="mt-1 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium">{ownSecret ? t('more.secret_own') : t('security.generated')}</div>
          {!ownSecret && <div className="text-xs text-muted-foreground mt-0.5">{t('security.generated_hint')}</div>}
        </div>
        <button
          type="button"
          onClick={() => setCustomize((v) => !v)}
          aria-expanded={customize}
          className="text-xs underline text-muted-foreground hover:text-foreground shrink-0 mt-0.5"
        >
          {customize ? t('hide') : t('security.customize')}
        </button>
      </div>

      {customize && (
        <Field label={t('security.secret_label')} hint={t('security.secret_hint')}>
          <div className="flex gap-2">
            <Input
              value={config.sessionSecret}
              onChange={(v) => {
                setConfig({ ...config, sessionSecret: v });
                onOwnSecret(true);
              }}
              type={reveal ? 'text' : 'password'}
            />
            <button
              type="button"
              onClick={() => setReveal((v) => !v)}
              className="px-3 py-2 text-sm border border-border rounded-md hover:bg-muted"
            >
              {reveal ? t('hide') : t('show')}
            </button>
            <button
              type="button"
              onClick={() => {
                setConfig({ ...config, sessionSecret: generateSessionSecret() });
                onOwnSecret(false);
              }}
              className="px-3 py-2 text-sm border border-border rounded-md hover:bg-muted"
            >
              {t('security.regenerate')}
            </button>
          </div>
        </Field>
      )}

      <Toggle
        checked={config.settingsSyncEnabled}
        onChange={(v) => setConfig({ ...config, settingsSyncEnabled: v })}
        label={t('security.sync')}
        hint={t('security.sync_hint')}
        disabled={!config.sessionSecret}
      />
      <Toggle
        checked={config.telemetryEnabled}
        onChange={(v) => setConfig({ ...config, telemetryEnabled: v })}
        label={t('security.telemetry')}
        hint={t('security.telemetry_hint')}
      />
    </MoreSection>
  );
}

/** The application name, company details and logos. */
function BrandingSettings({ config, setConfig }: Pick<StepProps, 'config' | 'setConfig'>) {
  const t = useTranslations('setup');
  return (
    <MoreSection title={t('branding.title')} subtitle={t('branding.subtitle')}>
      <Field label={t('server.app_name')}>
        <Input value={config.appName} onChange={(v) => setConfig({ ...config, appName: v })} placeholder={EMPTY_CONFIG.appName} />
      </Field>
      <Field label={t('branding.company')}>
        <Input value={config.loginCompanyName} onChange={(v) => setConfig({ ...config, loginCompanyName: v })} />
      </Field>

      <div className="space-y-4">
        <BrandingAsset
          label={t('branding.favicon')}
          hint={t('branding.favicon_hint')}
          slot="faviconUrl"
          value={config.faviconUrl}
          onChange={(v) => setConfig((prev) => ({ ...prev, faviconUrl: v }))}
        />
        <BrandingAsset
          label={t('branding.login_light')}
          hint={t('branding.login_light_hint')}
          slot="loginLogoLightUrl"
          value={config.loginLogoLightUrl}
          onChange={(v) => setConfig((prev) => ({ ...prev, loginLogoLightUrl: v }))}
        />
        <BrandingAsset
          label={t('branding.login_dark')}
          hint={t('branding.login_dark_hint')}
          slot="loginLogoDarkUrl"
          value={config.loginLogoDarkUrl}
          onChange={(v) => setConfig((prev) => ({ ...prev, loginLogoDarkUrl: v }))}
          previewBg="dark"
        />
        <BrandingAsset
          label={t('branding.sidebar_light')}
          hint={t('branding.sidebar_light_hint')}
          slot="appLogoLightUrl"
          value={config.appLogoLightUrl}
          onChange={(v) => setConfig((prev) => ({ ...prev, appLogoLightUrl: v }))}
        />
        <BrandingAsset
          label={t('branding.sidebar_dark')}
          hint={t('branding.sidebar_dark_hint')}
          slot="appLogoDarkUrl"
          value={config.appLogoDarkUrl}
          onChange={(v) => setConfig((prev) => ({ ...prev, appLogoDarkUrl: v }))}
          previewBg="dark"
        />
      </div>

      <Field label={t('branding.website')}>
        <Input value={config.loginWebsiteUrl} onChange={(v) => setConfig({ ...config, loginWebsiteUrl: v })} type="url" />
      </Field>
      <Field label={t('branding.imprint')}>
        <Input value={config.loginImprintUrl} onChange={(v) => setConfig({ ...config, loginImprintUrl: v })} type="url" />
      </Field>
      <Field label={t('branding.privacy')}>
        <Input value={config.loginPrivacyPolicyUrl} onChange={(v) => setConfig({ ...config, loginPrivacyPolicyUrl: v })} type="url" />
      </Field>
    </MoreSection>
  );
}

// ─── Atoms ────────────────────────────────────────────────────────────────

function StepHeader({ title, subtitle }: { title: string; subtitle?: ReactNode }) {
  return (
    <div className="pb-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      {subtitle && <p className="text-sm text-muted-foreground mt-1">{subtitle}</p>}
    </div>
  );
}

// The Field's label points at the Input or Select inside it, and its hint
// is read with that control.
const FieldContext = createContext<{ id: string; hintId?: string } | null>(null);

function Field({ label, hint, after, children }: { label: string; hint?: string; after?: ReactNode; children: ReactNode }) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium mb-1">{label}</label>
      <FieldContext.Provider value={{ id, hintId }}>{children}</FieldContext.Provider>
      {hint && <p id={hintId} className="text-xs text-muted-foreground mt-1">{hint}</p>}
      {/* Results and warnings about the value, below its hint. */}
      {after && <div className="mt-3 space-y-3 empty:hidden">{after}</div>}
    </div>
  );
}

/** A result or warning as a plain line: a small icon and the text, no box. */
function Notice({ tone, title, children }: { tone: 'error' | 'warning' | 'success'; title?: ReactNode; children?: ReactNode }) {
  const Icon = tone === 'error' ? AlertCircle : tone === 'warning' ? AlertTriangle : CheckCircle2;
  const color = tone === 'error' ? 'text-destructive' : tone === 'warning' ? 'text-warning' : 'text-success';
  return (
    <div role={tone === 'error' ? 'alert' : undefined} className="flex items-start gap-2 text-sm leading-relaxed">
      <Icon className={'w-4 h-4 mt-[0.1875rem] shrink-0 ' + color} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        {title && <p className={tone === 'error' ? 'text-destructive' : 'font-medium text-foreground'}>{title}</p>}
        {children && <div className="text-muted-foreground">{children}</div>}
      </div>
    </div>
  );
}

function Input({
  value,
  onChange,
  type = 'text',
  placeholder,
  required,
  autoFocus,
  id,
  'aria-label': ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
  required?: boolean;
  autoFocus?: boolean;
  id?: string;
  'aria-label'?: string;
}) {
  const field = useContext(FieldContext);
  return (
    <input
      id={id ?? field?.id}
      aria-label={ariaLabel}
      aria-describedby={field?.hintId}
      type={type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      required={required}
      autoFocus={autoFocus}
      className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-hidden"
    />
  );
}

function Select({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  const field = useContext(FieldContext);
  return (
    <select
      id={field?.id}
      aria-describedby={field?.hintId}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-hidden"
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <label className={'flex items-start gap-3 cursor-pointer ' + (disabled ? 'opacity-50 cursor-not-allowed' : '')}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-1 h-4 w-4 shrink-0"
      />
      <div>
        <div className="text-sm font-medium">{label}</div>
        {hint && <div className="text-xs text-muted-foreground mt-0.5">{hint}</div>}
      </div>
    </label>
  );
}

/** Back at the start, the step's primary action at the end. */
function Footer({ children }: { children: ReactNode }) {
  return <div className="flex items-center gap-2 pt-4">{children}</div>;
}

function PrimaryButton({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      className="ms-auto inline-flex h-10 items-center justify-center rounded-md bg-primary text-primary-foreground px-4 text-sm font-medium hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {children}
    </button>
  );
}

function SecondaryButton({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex h-10 items-center justify-center rounded-md border border-border px-4 text-sm font-medium hover:bg-muted disabled:opacity-50"
    >
      {children}
    </button>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────

function mergePartial(prev: WizardConfig, partial: Record<string, unknown>): WizardConfig {
  const next: WizardConfig = { ...prev };
  for (const key of Object.keys(prev) as (keyof WizardConfig)[]) {
    const incoming = partial[key];
    if (incoming === undefined) continue;
    if (key === 'jmapServers') {
      // Server stores canonical shape; wizard form uses csv domains string.
      next.jmapServers = canonicalToRows(incoming);
      continue;
    }
    if (typeof incoming === typeof prev[key] || prev[key] === '' || prev[key] === false) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (next as any)[key] = incoming;
    }
  }
  return next;
}

function canonicalToRows(value: unknown): JmapServerRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item): JmapServerRow | null => {
      if (!item || typeof item !== 'object') return null;
      const e = item as Record<string, unknown>;
      const id = typeof e.id === 'string' ? e.id : '';
      const label = typeof e.label === 'string' ? e.label : '';
      const url = typeof e.url === 'string' ? e.url : '';
      const domains = Array.isArray(e.domains)
        ? (e.domains as unknown[])
            .filter((d): d is string => typeof d === 'string')
            .join(', ')
        : '';
      if (!id || !url) return null;
      return { id, label, url, domains };
    })
    .filter((r): r is JmapServerRow => r !== null);
}

function rowsToCanonical(rows: JmapServerRow[]) {
  return rows
    .map((r) => {
      const id = r.id.trim();
      const url = r.url.trim();
      if (!id || !url) return null;
      const domains = r.domains
        .split(',')
        .map((d) => d.trim())
        .filter(Boolean);
      return {
        id,
        label: r.label.trim() || id,
        url,
        ...(domains.length > 0 ? { domains } : {}),
      };
    })
    .filter((e): e is { id: string; label: string; url: string; domains?: string[] } => e !== null);
}

function hasAnyBranding(c: WizardConfig): boolean {
  return Boolean(
    c.loginCompanyName ||
      c.faviconUrl ||
      c.appLogoLightUrl ||
      c.appLogoDarkUrl ||
      c.loginLogoLightUrl ||
      c.loginLogoDarkUrl ||
      c.loginWebsiteUrl ||
      c.loginImprintUrl ||
      c.loginPrivacyPolicyUrl,
  );
}

function isInsecureHttpUrl(url: string): boolean {
  return /^http:\/\//i.test(url.trim());
}

/**
 * The JMAP URL is called directly from the user's browser. A URL that only
 * resolves on the operator's machine or LAN (localhost, RFC1918, .local mDNS)
 * works during setup but breaks for any real user. Surface a soft warning
 * so the operator catches this before going live.
 */
function isPrivateOrLocalHostUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  let host: string;
  try {
    host = new URL(trimmed).hostname.toLowerCase();
  } catch {
    return false;
  }
  // Strip IPv6 brackets, if any.
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local')) return true;
  if (host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
  // IPv4 literal: only flag the well-known private/loopback/link-local ranges.
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

function detectInsecureContext(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.location.protocol !== 'http:') return false;
  // Browsers treat localhost/loopback as "potentially trustworthy" and accept
  // Secure cookies even without TLS, so the wizard still works there. In dev
  // we still want to render the warning so we can preview it without spinning
  // up a non-loopback host.
  const host = window.location.hostname;
  const isLoopback =
    host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (isLoopback && process.env.NODE_ENV !== 'development') {
    return false;
  }
  return true;
}

const PROBE_FAILURES = ['dns', 'refused', 'refused_local', 'timeout', 'tls', 'port', 'redirect'] as const;

/** Why the connection test failed and what to fix, from the probe's reason. */
function unreachableMessage(data: { reason?: unknown; host?: unknown }, t: SetupT): string {
  const reason = PROBE_FAILURES.find((r) => r === data.reason);
  if (!reason || typeof data.host !== 'string') return t('server.probe_unreachable');
  return t(`server.unreachable_${reason}`, { host: data.host });
}

function humanError(e: unknown, t: SetupT): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  return t('unknown_error');
}
