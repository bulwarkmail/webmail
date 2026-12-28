'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { apiFetch } from '@/lib/browser-navigation';
import { SETUP_STEPS } from '@/lib/setup/steps';
import { takeSetupTokenFromUrl } from '@/lib/setup/url-token';
import { SetupSkeleton } from '@/components/boot-skeleton/setup-skeleton';
import { type State, type StatusResponse, type WizardConfig, EMPTY_CONFIG, savedConfig, usesMailProxy, detectInsecureContext } from '@/lib/setup/wizard-config';
import { friendlyError, humanError, code, CenteredCard, ErrorBanner, Footer, Notice, PrimaryButton } from './_wizard-ui';
import { Header, ProgressBar, CompletedScreen, InsecureContextScreen, AlreadyConfiguredScreen } from './_screens';
import { WelcomeStep } from './_steps/welcome-step';
import { StepContent } from './_steps/step-content';

export default function SetupWizardPage() {
  const t = useTranslations('setup');
  const tAdminCommon = useTranslations('admin.common');
  const tLogin = useTranslations('login.error');
  const router = useRouter();
  const [tokenFromUrl, setTokenFromUrl] = useState('');

  const [bootstrapping, setBootstrapping] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The status couldn't be read: the server's reason, or '' without one.
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusTry, setStatusTry] = useState(0);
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
        if (!res.ok) {
          const failure = await res.json().catch(() => ({}));
          if (!cancelled) setStatusError(typeof failure?.error === 'string' ? failure.error : '');
          return;
        }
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
          setConfig((prev) => savedConfig(prev, data));
          // If auth is OK and we already have a JMAP URL persisted, jump
          // ahead to the next unfilled step.
          if (data.authenticated && data.partialConfig.jmapServerUrl) {
            setStepIndex(usesMailProxy(data.partialConfig) ? 2 : 1);
          }
        }
      } catch {
        if (!cancelled) setStatusError('');
      } finally {
        if (!cancelled) setBootstrapping(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router, statusTry]);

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
    // The status load ran before the token was accepted, so it could not
    // see what the installer saved (--jmap-url): load it now. The first step
    // shows only then, or a choice made there would be overwritten.
    try {
      const status = await apiFetch('/api/setup/status', { cache: 'no-store' });
      const data = (await status.json()) as StatusResponse;
      if (data.partialConfig) setConfig((prev) => savedConfig(prev, data));
    } catch {
      // The steps still work without it; the fields stay empty.
    }
    setAuthenticated(true);
    setStepIndex(0);
  }

  // ─── Step persistence ───────────────────────────────────────────────────
  function sessionExpired(message: string) {
    // Session expired mid-flow - back to the token, without a refresh.
    if (/wizard session required/i.test(message)) {
      setError(message);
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

  if (statusError !== null) {
    return (
      <CenteredCard>
        <h1 className="text-lg font-semibold">{t('title')}</h1>
        <div className="mt-4">
          <Notice tone="error" title={statusError ? friendlyError(statusError, t) : tLogin('connection_failed')} />
        </div>
        <Footer>
          <PrimaryButton
            type="button"
            onClick={() => {
              setStatusError(null);
              setBootstrapping(true);
              setStatusTry((n) => n + 1);
            }}
          >
            {tAdminCommon('retry')}
          </PrimaryButton>
        </Footer>
      </CenteredCard>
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
        {authenticated && <ProgressBar stepIndex={stepIndex} withSignIn={!config.usesMailProxy} />}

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
              // The proxy signs in with the mail password only, so there is no
              // sign-in step after it.
              onSaved={() => setStepIndex(2)}
              onNext={async (step, values) => {
                setError(null);
                try {
                  await saveStep(step, values);
                  setStepIndex((i) => Math.min(i + 1, SETUP_STEPS.length - 1));
                } catch (e) {
                  const msg = humanError(e, t);
                  setError(msg);
                  sessionExpired(msg);
                }
              }}
              saveStep={saveStep}
              onSessionExpired={sessionExpired}
              onBack={() => setStepIndex((i) => (config.usesMailProxy ? 0 : Math.max(i - 1, 0)))}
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
