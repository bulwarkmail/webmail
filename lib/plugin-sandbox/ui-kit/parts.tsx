'use client';

// More parts of the plugin UI kit (`@plugin-host/ui`), for what plugins drew
// by hand: a tooltip, skeletons, a section heading with a fold, a list
// editor, a file button, the tag colour picker and a chat input. Same rules
// as components.tsx: the app's classes written out in full, `bk` on each
// root, 44 px targets on touch.

import * as React from 'react';
import { cn } from '@/lib/cn';
import { Button as AppButton } from '@/components/ui/button';
import { TagInput as AppTagInput } from '@/components/ui/tag-input';
import { ChevronDown, Loader2, Send, Stop } from '@/components/icons';
import { Icon } from './components';
import { kitString } from './kit-strings';

type Children = { children?: React.ReactNode };

// ─── Tooltip ───────────────────────────────────────────────────

/**
 * A hint on hover, as the app gives one: the browser's own tooltip (the
 * `title` attribute) on the element you wrap. Only for extra detail; an
 * icon-only button still needs its own accessible name.
 */
export function Tooltip({ text, children }: { text: string } & Children) {
  if (React.isValidElement<{ title?: string }>(children)) {
    return React.cloneElement(children, { title: text });
  }
  return <span className="bk" title={text}>{children}</span>;
}

// ─── Skeleton ──────────────────────────────────────────────────

/**
 * Placeholder shapes for content that takes a moment, as the app's page
 * skeletons draw them: `lines` text lines (the last one shorter), or one
 * `block` or `circle` of the size you give. Screen readers hear "Loading"
 * (or `label`) once.
 */
export function Skeleton({ shape = 'lines', lines = 3, width, height, label }: {
  shape?: 'lines' | 'block' | 'circle';
  /** How many text lines (shape lines). */
  lines?: number;
  /** Any CSS length: "60%", "8rem". Lines take the full width by default. */
  width?: string;
  /** Any CSS length. A block is 4rem high and a circle 2rem by default. */
  height?: string;
  label?: string;
}) {
  const count = Math.max(1, Math.min(20, Math.floor(lines)));
  return (
    <div className="bk" aria-busy="true">
      <span role="status" className="sr-only">{label ?? kitString('loading')}</span>
      {shape === 'lines' ? (
        <div className="space-y-2" aria-hidden="true" style={width ? { width } : undefined}>
          {Array.from({ length: count }, (_, i) => (
            <span key={i} className="bk-sk block h-3 rounded" style={{ width: count > 1 && i === count - 1 ? '60%' : '100%', ...(height ? { height } : {}) }} />
          ))}
        </div>
      ) : (
        <span
          aria-hidden="true"
          className={cn('bk-sk block', shape === 'circle' ? 'rounded-full shrink-0' : 'rounded-md')}
          style={shape === 'circle'
            ? { width: width ?? height ?? '2rem', height: height ?? width ?? '2rem' }
            : { width: width ?? '100%', height: height ?? '4rem' }}
        />
      )}
    </div>
  );
}

// ─── Section header ────────────────────────────────────────────

/**
 * A group's heading line, like the sidebar's sections: the title, an optional
 * count or note, actions at the end. With `foldable` the title folds the
 * children away (open by default, or as `open` says when you control it).
 */
export function SectionHeader({ title, detail, actions, foldable = false, open: openProp, defaultOpen = true, onOpenChange, children }: {
  title: React.ReactNode;
  /** A short note after the title, e.g. a count. */
  detail?: React.ReactNode;
  /** Buttons at the end of the line (RowAction, Menu). */
  actions?: React.ReactNode;
  foldable?: boolean;
  /** Controlled: whether the children show. */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
} & Children) {
  const [ownOpen, setOwnOpen] = React.useState(defaultOpen);
  const open = openProp ?? ownOpen;
  const bodyId = React.useId();
  const toggle = () => {
    const next = !open;
    if (openProp === undefined) setOwnOpen(next);
    onOpenChange?.(next);
  };
  const heading = (
    <>
      <span className="min-w-0 truncate text-sm font-semibold text-foreground">{title}</span>
      {detail !== undefined && detail !== null && <span className="ms-2 flex-shrink-0 text-xs text-muted-foreground tabular-nums">{detail}</span>}
    </>
  );
  return (
    <section className="bk">
      <div className="flex items-center gap-1 min-h-8 large-targets:min-h-11">
        {foldable ? (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={open}
            aria-controls={children ? bodyId : undefined}
            className="flex flex-1 min-w-0 items-center gap-1.5 text-start rounded-sm focus-visible:outline-hidden large-targets:min-h-11"
          >
            <ChevronDown className={cn('w-3.5 h-3.5 flex-shrink-0 text-muted-foreground transition-transform duration-150', !open && '-rotate-90 rtl:rotate-90')} aria-hidden="true" />
            {heading}
          </button>
        ) : (
          <h3 className="flex flex-1 min-w-0 items-center">{heading}</h3>
        )}
        {actions && <div className="flex flex-shrink-0 items-center gap-1">{actions}</div>}
      </div>
      {children && (!foldable || open) && <div id={bodyId} className="pt-1">{children}</div>}
    </section>
  );
}

// ─── Tag input ─────────────────────────────────────────────────

/**
 * A list of short values in one field: addresses, domains, words. Enter, a
 * comma, a semicolon or leaving the field adds what was typed; pasting a
 * list adds each entry; Backspace in the empty field takes the last one off.
 * `validate` returns why an entry can't be added (shown under the field),
 * `normalize` tidies one up (lower case, no spaces) before it is checked.
 */
export function TagInput({ value, onChange, placeholder, label, validate, normalize, disabled = false, max, id }: {
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  /** The field's name for screen readers when it isn't in a Field. */
  label?: string;
  validate?: (entry: string) => string | null | undefined;
  normalize?: (entry: string) => string;
  disabled?: boolean;
  /** At most this many entries. */
  max?: number;
  id?: string;
}) {
  // The app's own tag field (components/ui/tag-input.tsx, as in a plugin's
  // settings), with the message under it that a kit field shows.
  const autoId = React.useId();
  const inputId = id ?? autoId;
  const errorId = `${inputId}-error`;
  const [error, setError] = React.useState<string | null>(null);
  return (
    <div className="bk">
      <AppTagInput
        id={inputId}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        validate={validate ? (entry) => validate(entry) ?? null : undefined}
        normalize={normalize}
        onError={setError}
        removeLabel={(entry) => kitString('remove_named', { name: entry })}
        invalid={!!error}
        disabled={disabled}
        max={max}
        aria-label={label}
        aria-describedby={error ? errorId : undefined}
      />
      {error && <p id={errorId} className="text-sm text-destructive mt-1" role="alert">{error}</p>}
    </div>
  );
}

// ─── File button ───────────────────────────────────────────────

/**
 * A button that lets the user pick files: `onFiles` gets them. `accept`
 * narrows the choice (".pdf", "image/*"), `multiple` allows more than one.
 */
export function FileButton({ onFiles, accept, multiple = false, children, icon = 'upload', variant = 'secondary', size = 'md', disabled = false, busy = false }: {
  onFiles: (files: File[]) => void;
  accept?: string;
  multiple?: boolean;
  /** The button's text; "Choose file" in the app language by default. */
  children?: React.ReactNode;
  icon?: string;
  variant?: 'primary' | 'secondary' | 'ghost';
  size?: 'sm' | 'md';
  disabled?: boolean;
  busy?: boolean;
}) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  return (
    <>
      <AppButton
        type="button"
        variant={variant === 'primary' ? 'default' : variant === 'ghost' ? 'ghost' : 'outline'}
        size={size}
        disabled={disabled || busy}
        aria-busy={busy || undefined}
        onClick={() => inputRef.current?.click()}
        className={cn('bk gap-1.5', size !== 'sm' && 'text-sm')}
      >
        {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Icon name={icon} />}
        {children ?? kitString('choose_file')}
      </AppButton>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        tabIndex={-1}
        aria-hidden="true"
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          // The same file picked again still reports a change.
          e.target.value = '';
          if (files.length > 0) onFiles(files);
        }}
      />
    </>
  );
}

// ─── Chat ──────────────────────────────────────────────────────

/** Attributes a ChatInput passes on to its text field (a suggestion list's aria, a tooltip, a test id). */
const CHAT_FIELD_ATTR = /^(aria-[a-z]+|data-[\w-]+|title|id|role)$/;

/**
 * A message box for a chat: it grows with the text up to `maxRows` (an
 * empty box as high as its placeholder needs), Enter sends (Shift+Enter
 * starts a new line), the send button sits at its end. Drawn as the
 * reader's quick reply box. `busy` shows the button spinning and keeps the
 * text from being sent again; with `onStop` the button is a Stop button
 * while busy. `onKeyDown` sees each key first: a key it prevents (an entry
 * picked from the plugin's suggestion list) doesn't send. `fieldProps`
 * passes aria, data, title, id and role attributes to the text field.
 */
export const ChatInput = React.forwardRef<HTMLTextAreaElement, {
  value: string;
  onChange: (value: string) => void;
  onSend: (value: string) => void;
  placeholder?: string;
  /** The send button's name; "Send" in the app language by default. */
  sendLabel?: string;
  busy?: boolean;
  disabled?: boolean;
  maxRows?: number;
  autoFocus?: boolean;
  /** The field's name for screen readers when the placeholder doesn't say it. */
  label?: string;
  /** More buttons before the send button. */
  actions?: React.ReactNode;
  /** While busy, the send button stops what runs (a streaming answer). */
  onStop?: () => void;
  /** The stop button's name; "Stop" in the app language by default. */
  stopLabel?: string;
  /** Called for every key before the box handles it; preventDefault() keeps Enter from sending. */
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onFocus?: (e: React.FocusEvent<HTMLTextAreaElement>) => void;
  onBlur?: (e: React.FocusEvent<HTMLTextAreaElement>) => void;
  /** aria-*, data-*, title, id and role for the text field; anything else is left out. */
  fieldProps?: Record<string, string | number | boolean | undefined>;
}>(function ChatInput({ value, onChange, onSend, placeholder, sendLabel, busy = false, disabled = false, maxRows = 8, autoFocus, label, actions, onStop, stopLabel, onKeyDown, onFocus, onBlur, fieldProps }, ref) {
  const localRef = React.useRef<HTMLTextAreaElement | null>(null);
  const setRefs = (el: HTMLTextAreaElement | null) => {
    localRef.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) ref.current = el;
  };
  // Grow with the text: as high as the placeholder while empty (a long one
  // in a narrow panel wraps instead of being cut), scrolling past maxRows.
  React.useLayoutEffect(() => {
    const el = localRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const style = getComputedStyle(el);
    const px = (v: string) => parseFloat(v) || 0;
    const borders = px(style.borderTopWidth) + px(style.borderBottomWidth);
    // scrollHeight has the padding but not the border, and not the placeholder.
    const limit = (px(style.lineHeight) || 20) * maxRows + px(style.paddingTop) + px(style.paddingBottom) + borders;
    let wanted = el.scrollHeight + borders;
    if (!value && placeholder) {
      el.value = placeholder;
      wanted = el.scrollHeight + borders;
      el.value = '';
    }
    el.style.height = `${Math.min(wanted, limit)}px`;
    el.style.overflowY = wanted > limit ? 'auto' : 'hidden';
  }, [value, maxRows, placeholder]);
  const canSend = !busy && !disabled && value.trim().length > 0;
  const send = () => { if (canSend) onSend(value); };
  const stopping = busy && !!onStop;
  const field: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fieldProps ?? {})) if (CHAT_FIELD_ATTR.test(k) && v !== undefined) field[k] = v;
  return (
    <div className="bk flex items-end gap-2">
      <textarea
        {...field}
        ref={setRefs}
        rows={1}
        value={value}
        dir="auto"
        disabled={disabled}
        autoFocus={autoFocus}
        aria-label={label}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={(e) => {
          onKeyDown?.(e);
          if (e.defaultPrevented) return;
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
        className={cn(
          'flex-1 min-w-0 min-h-10 px-3 py-2 text-sm leading-5 border border-border bg-background text-foreground rounded-lg',
          'hover:border-accent focus:border-primary focus:outline-hidden transition-all',
          'resize-none placeholder:text-muted-foreground disabled:opacity-50',
        )}
      />
      {actions}
      {stopping ? (
        <AppButton
          type="button"
          size="icon"
          variant="outline"
          onClick={onStop}
          aria-label={stopLabel ?? kitString('stop')}
          title={stopLabel ?? kitString('stop')}
          className="bk flex-shrink-0 rounded-lg"
        >
          <Stop className="w-4 h-4" aria-hidden="true" />
        </AppButton>
      ) : (
        <AppButton
          type="button"
          size="icon"
          onClick={send}
          disabled={!canSend}
          aria-busy={busy || undefined}
          aria-label={sendLabel ?? kitString('send')}
          title={sendLabel ?? kitString('send')}
          className="bk flex-shrink-0 rounded-lg"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Send className="w-4 h-4 rtl:-scale-x-100" aria-hidden="true" />}
        </AppButton>
      )}
    </div>
  );
});
