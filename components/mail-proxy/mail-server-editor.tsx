'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, CheckCircle2, AlertCircle, Minus } from '@/components/icons';
import { Field, Footer, Input, Notice, PrimaryButton, SecondaryButton, Select } from '@/app/(main)/setup/_wizard-ui';
import {
  MAIL_SERVICES,
  type InvitationSender, type MailServer, type MailService, type SavedMailServer, type Suggestion, type TestResult,
} from '@/lib/mail-proxy/types';
import { toAsciiDomain } from '@/lib/idn';
import { callMailProxyRoute, errorText, fieldText, MailProxyCallError, noteText, problemText, serviceName, type MailProxyRoute } from './api';
import { defaultSecurity, ServiceList, ServiceRows, USUAL_PORT } from './service-rows';

type Screen = 'find' | 'settings' | 'test';

function emptyServer(): MailServer {
  const service = (name: MailService) => ({
    host: '', port: USUAL_PORT[name][defaultSecurity(name)]!, security: defaultSecurity(name), login: 'address' as const,
  });
  return { domains: [], imap: service('imap'), smtp: service('smtp'), sieve: null, carddav: null, caldav: null };
}

/**
 * A mail server's settings, from an address to a tested and saved server:
 * find it, look over what was found, sign in once to test it, save. The
 * wizard and the admin console both use it.
 */
export function MailServerEditor({
  route,
  initial,
  others,
  invitationSenders = [],
  onSaved,
  onCancel,
}: {
  route: MailProxyRoute;
  /** The saved server that is changed; a new one without it. */
  initial?: SavedMailServer;
  /** The other saved servers: only one can be for every address. */
  others: readonly SavedMailServer[];
  /** Who can send invitations; none with a proxy that has no such setting. */
  invitationSenders?: readonly InvitationSender[];
  onSaved: () => void | Promise<void>;
  onCancel?: () => void;
}) {
  const [screen, setScreen] = useState<Screen>(initial ? 'settings' : 'find');
  const [query, setQuery] = useState('');
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [server, setServer] = useState<MailServer>(() => initial ?? emptyServer());
  const [open, setOpen] = useState<ReadonlySet<MailService>>(() => new Set());
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [username, setUsername] = useState('');
  // The domains decide who keeps signatures and folder order when the server moves,
  // so a new server asks for them.
  const [everyone, setEveryone] = useState(!!initial && initial.domains.length === 0);

  // The next screen replaces the button that led to it: the focus goes to its heading.
  const top = useRef<HTMLDivElement>(null);
  const shown = useRef(screen);
  useEffect(() => {
    if (shown.current === screen) return;
    shown.current = screen;
    if (!top.current?.contains(document.activeElement)) top.current?.focus();
  }, [screen]);

  function settings(next: MailServer, openServices: MailService[], found: Suggestion | null) {
    setServer(next);
    setOpen(new Set(openServices));
    setSuggestion(found);
    setProblems({});
    setScreen('settings');
  }

  function showProblems(next: Record<string, string>) {
    setProblems(next);
    if (next.domains) setEveryone(false);
    setOpen((prev) => new Set([...prev, ...MAIL_SERVICES.filter((s) => Object.keys(next).some((field) => field.startsWith(`${s}.`)))]));
    setScreen('settings');
  }

  return (
    <div ref={top} tabIndex={-1} className="outline-hidden">
      {screen === 'find' && (
        <FindScreen
          route={route}
          query={query}
          onQuery={setQuery}
          onCancel={onCancel}
          onManual={() => settings(emptyServer(), ['imap', 'smtp'], null)}
          onFound={(found) => {
            if (query.includes('@')) setUsername(query.trim());
            settings({ ...found.server, domains: found.domain ? [found.domain] : [] }, found.found ? [] : ['imap', 'smtp'], found);
          }}
        />
      )}
      {screen === 'settings' && (
        <SettingsScreen
          server={server}
          onServer={setServer}
          query={query}
          suggestion={suggestion}
          open={open}
          onOpen={(service) => setOpen((prev) => new Set([...prev, service]))}
          problems={problems}
          onProblems={showProblems}
          invitationSenders={invitationSenders}
          everyone={everyone}
          onEveryone={setEveryone}
          everyoneTaken={others.some((s) => s.domains.length === 0)}
          onBack={initial ? onCancel : () => setScreen('find')}
          onNext={() => { setProblems({}); setScreen('test'); }}
        />
      )}
      {screen === 'test' && (
        <TestScreen
          route={route}
          id={initial?.id}
          others={others}
          server={server}
          username={username}
          onUsername={setUsername}
          onProblems={showProblems}
          onBack={() => setScreen('settings')}
          onSaved={onSaved}
        />
      )}
    </div>
  );
}

function FindScreen({ route, query, onQuery, onCancel, onManual, onFound }: {
  route: MailProxyRoute;
  query: string;
  onQuery: (query: string) => void;
  onCancel?: () => void;
  onManual: () => void;
  onFound: (found: Suggestion) => void;
}) {
  const t = useTranslations('mail_proxy');
  const tSetup = useTranslations('setup');
  const tCommon = useTranslations('common');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function find(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onFound(await callMailProxyRoute<Suggestion>(route, { action: 'suggest', query: query.trim() }));
    } catch (err) {
      const field = err instanceof MailProxyCallError ? err.error.fields?.[0] : undefined;
      setError(field ? fieldText(t, field.code) : errorText(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={find} className="space-y-4">
      <Field label={t('find_label')} after={error ? <Notice tone="error" title={error} /> : null}>
        <Input value={query} onChange={onQuery} placeholder={t('find_placeholder')} required autoFocus />
      </Field>
      <button type="button" onClick={onManual} className="text-sm text-muted-foreground underline hover:text-foreground">
        {t('manual')}
      </button>
      <Footer>
        {onCancel && <SecondaryButton onClick={onCancel}>{tCommon('cancel')}</SecondaryButton>}
        <PrimaryButton type="submit" disabled={busy || !query.trim()}>{busy ? t('finding') : tSetup('next')}</PrimaryButton>
      </Footer>
    </form>
  );
}

function FoundNotice({ suggestion, query }: { suggestion: Suggestion; query: string }) {
  const t = useTranslations('mail_proxy');
  const host = suggestion.server.imap.host;
  const useless = suggestion.notes.some((n) => n.code === 'microsoft_no_password');
  const notes = suggestion.notes.map((n) => noteText(t, n.code, n.params)).filter((text): text is string => !!text);
  return (
    <div className="space-y-3" role="status">
      {!suggestion.found
        ? <Notice tone="warning" title={t('not_found', { query: query.trim() })} />
        : !useless && <Notice tone="success" title={suggestion.software ? t('found', { software: suggestion.software, host }) : t('found_plain', { host })} />}
      {notes.map((text) => <Notice key={text} tone="warning" title={text} />)}
    </div>
  );
}

function SettingsScreen({ server, onServer, query, suggestion, open, onOpen, problems, onProblems, invitationSenders, everyone, onEveryone, everyoneTaken, onBack, onNext }: {
  server: MailServer;
  onServer: (server: MailServer) => void;
  query: string;
  suggestion: Suggestion | null;
  open: ReadonlySet<MailService>;
  onOpen: (service: MailService) => void;
  problems: Record<string, string>;
  onProblems: (problems: Record<string, string>) => void;
  invitationSenders: readonly InvitationSender[];
  everyone: boolean;
  onEveryone: (everyone: boolean) => void;
  everyoneTaken: boolean;
  onBack?: () => void;
  onNext: () => void;
}) {
  const t = useTranslations('mail_proxy');
  const tSetup = useTranslations('setup');
  const [domains, setDomains] = useState(server.domains.join(', '));
  const login = server.imap.login ?? 'address';

  function next(e: FormEvent) {
    e.preventDefault();
    const list = everyone ? [] : domains.split(/[\s,;]+/).filter(Boolean);
    const found: Record<string, string> = {};
    for (const service of MAIL_SERVICES) {
      const s = server[service];
      if (!s) continue;
      if (!s.host.trim()) found[`${service}.host`] = t('field_required');
      if (!s.port || s.port > 65535) found[`${service}.port`] = t('field_port');
    }
    if (!everyone && !list.length) found.domains = t('field_required');
    onServer({ ...server, domains: list });
    if (Object.keys(found).length) onProblems(found);
    else onNext();
  }

  function setLogin(value: string) {
    const name = value === 'name' ? 'name' as const : 'address' as const;
    const changed = { ...server };
    for (const service of MAIL_SERVICES) {
      const s = changed[service];
      if (s) changed[service] = { ...s, login: name };
    }
    onServer(changed);
  }

  return (
    <form onSubmit={next} className="space-y-4" noValidate>
      {suggestion && <FoundNotice suggestion={suggestion} query={query} />}
      <ServiceRows server={server} open={open} problems={problems} invitationSenders={invitationSenders} onOpen={onOpen} onChange={onServer} />
      <fieldset>
        <legend className="mb-2 text-sm font-medium">{t('who')}</legend>
        <div className="space-y-2 text-sm">
          <label className="flex items-center gap-3">
            <input type="radio" name="mail-proxy-who" checked={!everyone} onChange={() => onEveryone(false)} className="h-4 w-4 shrink-0" />
            <span>{t('only_domains')}</span>
          </label>
          <label className="flex items-center gap-3">
            <input type="radio" name="mail-proxy-who" checked={everyone} disabled={everyoneTaken} onChange={() => onEveryone(true)} className="h-4 w-4 shrink-0" />
            <span className={everyoneTaken ? 'opacity-50' : undefined}>{t('everyone')}</span>
          </label>
        </div>
      </fieldset>
      {!everyone && (
        <Field label={t('domains')} hint={t('domains_hint')} after={problems.domains ? <Notice tone="error" title={problems.domains} /> : null}>
          <Input value={domains} onChange={setDomains} placeholder="example.com" />
        </Field>
      )}
      <details>
        <summary className="cursor-pointer text-sm font-medium">{tSetup('more.title')}</summary>
        <div className="mt-4">
          <Field label={t('login')}>
            <Select
              value={login}
              onChange={setLogin}
              options={[{ value: 'address', label: t('login_address') }, { value: 'name', label: t('login_name') }]}
            />
          </Field>
        </div>
      </details>
      <Footer>
        {onBack && <SecondaryButton onClick={onBack}>{tSetup('back')}</SecondaryButton>}
        <PrimaryButton type="submit">{tSetup('next')}</PrimaryButton>
      </Footer>
    </form>
  );
}

/** Which other server has which of these domains: "example.com: mail.example.com". */
function takenDomains(domains: readonly string[], others: readonly SavedMailServer[]): string[] {
  const key = (domain: string) => toAsciiDomain(domain) ?? domain.toLowerCase();
  const list = domains.flatMap((domain) => {
    const owner = others.find((s) => s.domains.some((d) => key(d) === key(domain)));
    return owner ? [`${domain}: ${owner.imap.host}`] : [];
  });
  return list.length ? [list.join(', ')] : [];
}

/** One tested service: its name and what came out. */
export function ResultRow({ service, state, children }: { service: MailService; state: 'busy' | 'ok' | 'failed' | 'skipped'; children: ReactNode }) {
  const t = useTranslations('mail_proxy');
  const Icon = state === 'busy' ? Loader2 : state === 'ok' ? CheckCircle2 : state === 'failed' ? AlertCircle : Minus;
  const color = state === 'ok' ? 'text-success' : state === 'failed' ? 'text-destructive' : 'text-muted-foreground';
  return (
    <li className="flex items-start gap-3 py-3">
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${color} ${state === 'busy' ? 'animate-spin' : ''}`} aria-hidden="true" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium">{serviceName(t, service)}</p>
        <div className="mt-0.5 break-words text-muted-foreground">{children}</div>
      </div>
    </li>
  );
}

function TestScreen({ route, id, others, server, username, onUsername, onProblems, onBack, onSaved }: {
  route: MailProxyRoute;
  id?: string;
  others: readonly SavedMailServer[];
  server: MailServer;
  username: string;
  onUsername: (name: string) => void;
  onProblems: (problems: Record<string, string>) => void;
  onBack: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const t = useTranslations('mail_proxy');
  const tSetup = useTranslations('setup');
  const tCommon = useTranslations('common');
  // Kept in this screen only: gone with it.
  const [password, setPassword] = useState('');
  const [results, setResults] = useState<Partial<Record<MailService, TestResult>> | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // How many accounts a change signs out, once it was asked; saving again confirms it.
  const [signsOut, setSignsOut] = useState(0);
  const wanted = MAIL_SERVICES.filter((s) => server[s]);
  const done = !!results && !testing && wanted.every((s) => results[s]);
  const allOk = done && wanted.every((s) => results[s]?.status === 'ok');
  // A test that couldn't run doesn't stand in the way either.
  const canSave = done || (!!error && !testing);

  /** Settings the proxy can't use go back to their fields; anything else is said here. */
  function failed(err: unknown, sent = server) {
    // Before the fields: the proxy marks the domains as wrong with these too.
    if (err instanceof MailProxyCallError && (err.error.code === 'everyone_taken' || err.error.code === 'domain_taken')) {
      const taken = err.error.code === 'domain_taken' ? takenDomains(sent.domains, others) : [];
      onProblems({ domains: [errorText(t, err), ...taken].join(' ') });
      return;
    }
    const fields = err instanceof MailProxyCallError ? err.error.fields ?? [] : [];
    const own = fields.filter((f) => f.field !== 'username' && f.field !== 'password');
    if (own.length) {
      onProblems(Object.fromEntries(own.map((f) => [f.field, fieldText(t, f.code)])));
      return;
    }
    setError(errorText(t, err));
  }

  async function test(e: FormEvent) {
    e.preventDefault();
    setTesting(true);
    setError(null);
    const seen: Partial<Record<MailService, TestResult>> = {};
    setResults(seen);
    const ask = async (service: MailService) => {
      const { results: [result] } = await callMailProxyRoute<{ results: TestResult[] }>(route, { action: 'test', server, ...(id ? { id } : {}), username: username.trim(), password, service });
      seen[service] = result ?? { service, status: 'failed' };
      setResults({ ...seen });
    };
    try {
      // IMAP first: a wrong password is tried once, not five times.
      await ask('imap');
      const rest = wanted.filter((s) => s !== 'imap');
      if (seen.imap?.code === 'wrong_password') {
        for (const service of rest) seen[service] = { service, status: 'skipped' };
        setResults({ ...seen });
      } else {
        await Promise.all(rest.map(ask));
      }
    } catch (err) {
      setResults(null);
      failed(err);
    } finally {
      setTesting(false);
    }
  }

  /** A mailbox that works belongs to the server: its domain may sign in, also when it wasn't entered. */
  function withTestedDomain(): MailServer {
    const domain = username.trim().split('@')[1]?.toLowerCase();
    if (!domain || !server.domains.length || results?.imap?.status !== 'ok') return server;
    return server.domains.some((d) => d.toLowerCase() === domain) ? server : { ...server, domains: [...server.domains, domain] };
  }

  async function save() {
    setSaving(true);
    setError(null);
    const server = withTestedDomain();
    try {
      if (id && !signsOut) {
        const { signedOut } = await callMailProxyRoute<{ signedOut: number }>(route, { action: 'preview', id, server });
        if (signedOut > 0) {
          setSignsOut(signedOut);
          return;
        }
      }
      await callMailProxyRoute(route, { action: 'save', server, ...(id ? { id } : {}) });
      setPassword('');
      await onSaved();
    } catch (err) {
      failed(err, server);
    } finally {
      setSaving(false);
    }
  }

  const testButton = testing ? tSetup('server.testing') : tSetup('server.test');
  return (
    <form onSubmit={test} className="space-y-4" autoComplete="off">
      <p className="text-sm text-muted-foreground">{t('test_body')}</p>
      <Field label={t('username')}>
        <Input value={username} onChange={onUsername} autoComplete="off" required autoFocus={!username} />
      </Field>
      <Field label={t('password')}>
        <Input value={password} onChange={setPassword} type="password" autoComplete="new-password" required autoFocus={!!username} />
      </Field>
      {results && (
        <ServiceList>
          {wanted.map((service) => {
            const result = results[service];
            if (!result) return <ResultRow key={service} service={service} state="busy">{tSetup('server.testing')}</ResultRow>;
            if (result.status === 'ok') return <ResultRow key={service} service={service} state="ok">{t('works')}</ResultRow>;
            if (result.status === 'skipped') return <ResultRow key={service} service={service} state="skipped">{t('not_tested')}</ResultRow>;
            return (
              <ResultRow key={service} service={service} state="failed">
                <p>{problemText(t, result.code, result.params)}</p>
                {result.serverText && <p className="mt-1">{t('server_said', { text: result.serverText })}</p>}
              </ResultRow>
            );
          })}
        </ServiceList>
      )}
      <div role="status" className="empty:hidden">
        {done && <Notice tone={allOk ? 'success' : 'warning'} title={allOk ? t('all_ok') : t('some_failed')} />}
      </div>
      {error && <Notice tone="error" title={error} />}
      <div role="alert" className="empty:hidden">
        {signsOut > 0 && <Notice tone="warning" title={t('signs_out', { count: signsOut })} />}
      </div>
      <Footer>
        <SecondaryButton onClick={onBack} disabled={testing || saving}>{tSetup('back')}</SecondaryButton>
        {canSave ? (
          <>
            <span className="ms-auto" />
            <button
              type="submit"
              disabled={saving || !password}
              className={buttonClass(!allOk)}
            >
              {testButton}
            </button>
            <button type="button" onClick={() => void save()} disabled={saving} className={buttonClass(allOk)}>
              {saving ? tSetup('saving') : allOk ? tCommon('save') : t('save_anyway')}
            </button>
          </>
        ) : (
          <PrimaryButton type="submit" disabled={testing || !username.trim() || !password}>{testButton}</PrimaryButton>
        )}
      </Footer>
    </form>
  );
}

function buttonClass(primary: boolean): string {
  return `inline-flex h-10 items-center justify-center rounded-md px-4 text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed ${
    primary ? 'bg-primary text-primary-foreground hover:bg-primary/90' : 'border border-border hover:bg-muted'}`;
}
