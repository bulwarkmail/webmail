'use client';

import { createContext, useContext, useId, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { CheckCircle2, AlertTriangle, AlertCircle } from '@/components/icons';
import { SETUP_STEPS } from '@/lib/setup/steps';

// The wizard follows the browser's language, like the login page; the
// labels are setup.steps.<id>. The token comes before them and is no step.
export const STEPS = SETUP_STEPS;

export type SetupT = ReturnType<typeof useTranslations<'setup'>>;

/** Literal values in the texts (a variable, a URL, a path) as inline code, for t.rich. */
export const code = (chunks: ReactNode) => <code className="font-mono text-xs text-foreground">{chunks}</code>;

/** A short screen on its own: the read-only, finished and HTTP notices. */
export function CenteredCard({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen px-4 pt-12 pb-16 sm:pt-[4.5rem]">
      <div className="mx-auto w-full max-w-md">
        {children}
      </div>
    </div>
  );
}

export function ErrorBanner({ error, onDismiss }: { error: string; onDismiss: () => void }) {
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
export function friendlyError(raw: string, t: SetupT): string {
  const lower = raw.toLowerCase();
  if (lower.includes('invalid or expired token')) return t('errors.token_expired');
  if (lower.includes('wizard session required')) return t('errors.session_expired');
  if (lower.includes('token required')) return t('errors.token_required');
  if (lower.includes('setup is not active')) return t('errors.already_finished');
  return raw;
}

/** A group inside "More settings": a heading and its fields. */
export function MoreSection({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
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


export function StepHeader({ title, subtitle }: { title: string; subtitle?: ReactNode }) {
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

export function Field({ label, hint, after, children }: { label: string; hint?: string; after?: ReactNode; children: ReactNode }) {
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
export function Notice({ tone, title, children }: { tone: 'error' | 'warning' | 'success'; title?: ReactNode; children?: ReactNode }) {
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

export function Input({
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

export function Select({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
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

export function Toggle({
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
export function Footer({ children }: { children: ReactNode }) {
  return <div className="flex items-center gap-2 pt-4">{children}</div>;
}

export function PrimaryButton({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      className="ms-auto inline-flex h-10 items-center justify-center rounded-md bg-primary text-primary-foreground px-4 text-sm font-medium hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {children}
    </button>
  );
}

export function SecondaryButton({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) {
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

export function humanError(e: unknown, t: SetupT): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  return t('unknown_error');
}
