import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';

// The wizard has three steps (mail server, sign-in, admin password). The
// session secret, settings sync, usage stats, logging, branding and the
// config lock are folded into "More settings" on the last step, with their
// defaults spelled out, and are saved when the admin finishes.

vi.unmock('next-intl');
const router = vi.hoisted(() => ({ replace: () => {}, push: () => {} }));
const calls = vi.hoisted(() => ({ list: [] as Array<{ url: string; body: unknown }>, failStep: '', failStatus: false }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : null;
    calls.list.push({ url, body });
    if (url === '/api/setup/status' && calls.failStatus) {
      return Response.json({ error: "Setup is temporarily unavailable: the shared store can't be reached. Try again in a moment." }, { status: 503 });
    }
    if (url === '/api/setup/status') {
      return Response.json({ state: 'bootstrap', authenticated: true, readOnly: false, partialConfig: { jmapServerUrl: 'https://mail.example.com' } });
    }
    if (url === '/api/setup/step' && body?.step === calls.failStep) {
      return Response.json({ error: 'Config directory is not writable' }, { status: 500 });
    }
    return Response.json({ ok: true });
  }),
  getPathPrefix: () => '',
  withBasePath: (p: string) => p,
}));
vi.mock('@/lib/setup/url-token', () => ({ takeSetupTokenFromUrl: () => '' }));

const { default: SetupWizardPage } = await import('../page');

async function toPasswordStep() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SetupWizardPage />
    </NextIntlClientProvider>,
  );
  await screen.findByRole('heading', { name: en.setup.steps.auth });
  fireEvent.submit(screen.getByRole('button', { name: en.setup.next }).closest('form')!);
  await screen.findByText(en.setup.review.password_title);
}

function typePassword() {
  fireEvent.change(screen.getByLabelText(en.setup.review.new_password), { target: { value: 'correct horse battery' } });
  fireEvent.change(screen.getByLabelText(en.setup.review.confirm), { target: { value: 'correct horse battery' } });
}

const moreButton = () => screen.getByRole('button', { name: new RegExp(en.setup.more.title) });

describe('setup wizard in three steps', () => {
  beforeEach(() => { calls.list = []; calls.failStep = ''; calls.failStatus = false; });

  it('says why the status could not be read, not that setup is complete, and tries again', async () => {
    calls.failStatus = true;
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SetupWizardPage />
      </NextIntlClientProvider>,
    );
    expect((await screen.findByRole('alert')).textContent).toContain('Setup is temporarily unavailable');
    expect(screen.queryByText(en.setup.already.title)).toBeNull();
    calls.failStatus = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: en.setup.steps.auth })).toBeTruthy();
  });

  it('names three steps and marks the current one', async () => {
    await toPasswordStep();
    const steps = screen.getAllByRole('listitem').filter((li) => li.closest('ol'));
    expect(steps.map((li) => li.textContent)).toEqual([en.setup.steps.server, en.setup.steps.auth, en.setup.steps.password]);
    expect(steps[2]).toHaveAttribute('aria-current', 'step');
  });

  it('folds the rest away with its defaults spelled out', async () => {
    await toPasswordStep();
    expect(moreButton()).toHaveAttribute('aria-expanded', 'false');
    expect(moreButton().textContent).toContain('Session secret generated, logs as text at info, Bulwark branding');
    expect(screen.queryByLabelText(en.setup.logging.format)).toBeNull();
    fireEvent.click(moreButton());
    expect(moreButton()).toHaveAttribute('aria-expanded', 'true');
    // Every setting the old steps had is here.
    for (const label of [en.setup.logging.format, en.setup.logging.level, en.setup.server.app_name, en.setup.branding.company,
      en.setup.branding.website, en.setup.branding.imprint, en.setup.branding.privacy, en.setup.security.sync,
      en.setup.security.telemetry, en.setup.review.lock]) {
      expect(screen.getAllByLabelText(label, { exact: false }).length).toBeGreaterThan(0);
    }
    fireEvent.change(screen.getByLabelText(en.setup.logging.format), { target: { value: 'json' } });
    fireEvent.click(screen.getByLabelText(en.setup.security.telemetry, { exact: false }));
    expect(moreButton().textContent).toContain('logs as json at info, Bulwark branding, usage stats on');
  });

  it('saves the folded settings, then finishes', async () => {
    await toPasswordStep();
    fireEvent.click(moreButton());
    fireEvent.change(screen.getByLabelText(en.setup.server.app_name), { target: { value: 'Example Mail' } });
    fireEvent.change(screen.getByLabelText(en.setup.branding.company), { target: { value: 'Example GmbH' } });
    typePassword();
    fireEvent.submit(screen.getByRole('button', { name: en.setup.review.finish }).closest('form')!);
    expect(await screen.findByText(en.setup.done.title)).toBeTruthy();
    const saved = calls.list.filter((c) => c.url === '/api/setup/step' || c.url === '/api/setup/finish');
    expect(saved.map((c) => (c.url === '/api/setup/finish' ? 'finish' : (c.body as { step: string }).step)))
      .toEqual(['auth', 'security', 'logging', 'branding', 'server', 'finish']);
    const values = (step: string) => (saved.find((c) => (c.body as { step?: string })?.step === step)!.body as { values: Record<string, unknown> }).values;
    expect(String(values('security').sessionSecret).length).toBeGreaterThanOrEqual(32);
    expect(values('security')).toMatchObject({ settingsSyncEnabled: true, telemetryConsent: 'off' });
    expect(values('logging')).toEqual({ logFormat: 'text', logLevel: 'info' });
    expect(values('branding')).toMatchObject({ loginCompanyName: 'Example GmbH', loginLogoLightUrl: '' });
    expect(values('server')).toEqual({ appName: 'Example Mail' });
  });

  it('says which part failed and why, opens More settings, and does not finish', async () => {
    calls.failStep = 'logging';
    await toPasswordStep();
    typePassword();
    fireEvent.submit(screen.getByRole('button', { name: en.setup.review.finish }).closest('form')!);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe("Couldn't save Logging: Config directory is not writable");
    expect(moreButton()).toHaveAttribute('aria-expanded', 'true');
    expect(calls.list.some((c) => c.url === '/api/setup/finish')).toBe(false);
  });

  it('drops the error of a failed step once it is saved', async () => {
    calls.failStep = 'auth';
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SetupWizardPage />
      </NextIntlClientProvider>,
    );
    await screen.findByRole('heading', { name: en.setup.steps.auth });
    fireEvent.submit(screen.getByRole('button', { name: en.setup.next }).closest('form')!);
    await screen.findByRole('alert');
    calls.failStep = '';
    fireEvent.submit(screen.getByRole('button', { name: en.setup.next }).closest('form')!);
    await screen.findByText(en.setup.review.password_title);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('refuses a session secret the server would refuse, and says how to fix it', async () => {
    await toPasswordStep();
    fireEvent.click(moreButton());
    fireEvent.click(screen.getByRole('button', { name: en.setup.security.customize }));
    fireEvent.change(screen.getByLabelText(en.setup.security.secret_label), { target: { value: 'short' } });
    expect(moreButton().textContent).toContain(en.setup.more.secret_own);
    typePassword();
    fireEvent.submit(screen.getByRole('button', { name: en.setup.review.finish }).closest('form')!);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(
      'The session secret needs at least 32 characters. Regenerate it or paste a longer one.',
    ));
    expect(calls.list.some((c) => c.url === '/api/setup/step' && (c.body as { step: string }).step === 'security')).toBe(false);
  });
});
