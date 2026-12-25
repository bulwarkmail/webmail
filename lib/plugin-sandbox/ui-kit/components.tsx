'use client';

// The plugin UI kit: the app's own controls, for plugin iframes. Plugins get
// it as `require('@plugin-host/ui')`; the runtime hands over this module, so
// a plugin bundle carries none of it and always matches the app it runs in.
//
// Every component is built from the same Tailwind classes as its
// counterpart in the app (named in each comment), and
// ui-kit.test.tsx checks that those classes are still the app's. The CSS
// comes from app/(sandbox)/plugin-kit.css, which scans this folder only, so
// classes must be written out in full here (no string building).
//
// Each component's root carries `bk`, which scopes the CSS reset to kit
// elements: a plugin's own markup keeps the browser defaults it was written
// against.

import * as React from 'react';
import { cn } from '@/lib/cn';
import { useSlotProps } from './dialog-buttons';
import { Button as AppButton } from '@/components/ui/button';
import { Input as AppInput } from '@/components/ui/input';
import { getFileIconByName, getFolderIcon } from '@/components/files/file-icons';
import { iconForName, toTablerName } from '@/components/icons/named';
import {
  AlertCircle, AlertTriangle, ArrowLeft, ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, Download, Filter,
  Info, Loader2, Minus, MoreHorizontal, MoreVertical, Paperclip, Plus, Printer, Puzzle, RefreshCw, Save, Search, Send, Settings, Trash2,
  Upload, X,
} from '@/components/icons';
import {
  isFloatingDropdownSupported,
  openFloatingDropdown,
  updateFloatingDropdown,
  closeFloatingDropdown,
  registerFloatingDropdownListener,
  openKitLink,
} from './floating-dropdown-bridge';
import { kitString } from './kit-strings';
import { KIT_NOTICE_ACTION_CLASS, KIT_NOTICE_ICON_CLASS, KIT_NOTICE_ROW_CLASS } from './notice-classes';
import { KIT_HIT_AREA, isOpenableHref } from './kit-shared';

type Children = { children?: React.ReactNode };
type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'primary';

// ─── Icons ─────────────────────────────────────────────────────

/** Icons that point along the line of text, drawn mirrored in a right-to-left language. */
const DIRECTIONAL_ICON = /^(?:tabler:)?(?:arrow-(?:left|right|back|forward|narrow-left|narrow-right|back-up|forward-up)|chevron-(?:left|right)|chevrons-(?:left|right)|arrow-bar-(?:left|right)|corner-up-(?:left|right)|ArrowLeft|ArrowRight|ChevronLeft|ChevronRight)$/;

// The names plugins use most for actions, drawn from the icons the kit ships.
// iconForName knows these only from the full Tabler set, which a frame would
// otherwise load (2.6 MB to parse) for one trash can or ⋮.
const ACTION_ICONS: Record<string, React.ComponentType<{ className?: string; 'aria-hidden'?: 'true' }>> = {
  trash: Trash2, plus: Plus, minus: Minus, download: Download, upload: Upload, x: X, refresh: RefreshCw,
  'dots-vertical': MoreVertical, dots: MoreHorizontal, 'alert-triangle': AlertTriangle, 'alert-circle': AlertCircle,
  'info-circle': Info, search: Search, copy: Copy, settings: Settings, send: Send, filter: Filter,
  'arrow-left': ArrowLeft, 'arrow-right': ArrowRight, 'chevron-left': ChevronLeft, 'chevron-right': ChevronRight,
  'chevron-down': ChevronDown, 'chevron-up': ChevronUp, paperclip: Paperclip, printer: Printer, 'device-floppy': Save,
};

/** An app icon by name (the names api.ui.setActions takes). Unknown names show a puzzle piece. Arrows and chevrons flip in RTL. */
export function Icon({ name, size = 'md', className }: { name?: string; size?: 'xs' | 'sm' | 'md' | 'lg'; className?: string }) {
  const Glyph = (name ? ACTION_ICONS[toTablerName(name) ?? ''] ?? iconForName(name) : null) ?? Puzzle;
  const sizeClass = { xs: 'w-3 h-3', sm: 'w-3.5 h-3.5', md: 'w-4 h-4', lg: 'w-5 h-5' }[size];
  return <Glyph className={cn('bk flex-shrink-0', sizeClass, name && DIRECTIONAL_ICON.test(name) && 'rtl:-scale-x-100', className)} aria-hidden="true" />;
}

/** The Files app's icon for a file name (by extension), or its folder icon. */
export function FileIcon({ name = '', folder = false, size = 'sm' }: { name?: string; folder?: boolean; size?: 'sm' | 'md' | 'lg' }) {
  return <span className="bk inline-flex flex-shrink-0" aria-hidden="true">{folder ? getFolderIcon(size) : getFileIconByName(name, size)}</span>;
}

/** Loader2 with animate-spin, as everywhere in the app. */
export function Spinner({ size = 'md', label }: { size?: 'sm' | 'md' | 'lg'; label?: string }) {
  const sizeClass = { sm: 'w-3.5 h-3.5', md: 'w-4 h-4', lg: 'w-6 h-6' }[size];
  return (
    <span className="bk inline-flex items-center gap-2 text-sm text-muted-foreground" role="status">
      <Loader2 className={cn(sizeClass, 'animate-spin')} aria-hidden="true" />
      {label ? <span>{label}</span> : <span className="sr-only">{kitString('loading')}</span>}
    </span>
  );
}

/**
 * A spinner in the middle of a page or panel, as the app's PaneSpinner draws
 * it. Only for what takes a while: a list that can be drawn from what the
 * plugin remembers draws that at once, and a short wait shows a Skeleton.
 */
export function Loading({ label }: { label?: string }) {
  return (
    <div className="bk flex flex-1 items-center justify-center p-8">
      <Spinner size="lg" label={label} />
    </div>
  );
}

// ─── Buttons ───────────────────────────────────────────────────

export interface KitButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** primary = the app's default button, secondary = outline. */
  variant?: 'primary' | 'secondary' | 'ghost' | 'destructive';
  size?: 'sm' | 'md' | 'icon';
  icon?: string;
  /** Shows a spinner and disables the button. */
  busy?: boolean;
  children?: React.ReactNode;
}

const BUTTON_VARIANT = { primary: 'default', secondary: 'outline', ghost: 'ghost', destructive: 'destructive' } as const;

/** components/ui/button.tsx itself. */
export const Button = React.forwardRef<HTMLButtonElement, KitButtonProps>(function Button(
  { variant = 'primary', size = 'md', icon, busy = false, disabled, className, children, type = 'button', ...rest },
  ref,
) {
  return (
    <AppButton
      ref={ref}
      type={type}
      variant={BUTTON_VARIANT[variant] ?? 'default'}
      size={size}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cn('bk gap-1.5', size !== 'icon' && size !== 'sm' && 'text-sm', className)}
      {...rest}
    >
      {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : icon ? <Icon name={icon} /> : null}
      {children}
    </AppButton>
  );
});

/**
 * A text link styled like the app's inline links ("Add condition"). A long one
 * wraps like a paragraph: lines start at the icon's side (a button centres its
 * text otherwise), with the icon beside the first line.
 */
export function LinkButton({ icon, children, className, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon?: string }) {
  return (
    <button type="button" className={cn('bk inline-flex items-start gap-1 text-start text-sm text-primary hover:underline disabled:opacity-50 disabled:pointer-events-none', KIT_HIT_AREA, className)} {...rest}>
      {icon && <Icon name={icon} size="sm" className="mt-[0.1875rem]" />}
      {children}
    </button>
  );
}

/**
 * An external link. The frame can't open a tab itself, so a click goes to
 * the host (api.ui.openExternalUrl): a new tab, after the link checks the
 * user has on, as for a link in a message. Only http and https addresses
 * are links; anything else shows as plain text.
 */
export function Link({ href, children, className }: { href: string; className?: string } & Children) {
  if (!isOpenableHref(href)) return <span className={cn('bk', className)}>{children}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        e.preventDefault();
        openKitLink(href);
      }}
      className={cn('bk text-primary hover:underline underline-offset-2', KIT_HIT_AREA, className)}
    >
      {children}
    </a>
  );
}

// ─── Form controls ─────────────────────────────────────────────

/** components/ui/input.tsx itself. */
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <AppInput ref={ref} className={cn('bk', className)} {...rest} />;
});

/** The textarea of the identity form (Input without the fixed height). */
export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return (
    <textarea
      ref={ref}
      className={cn('bk flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground transition-all duration-200 placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:outline-hidden focus-visible:border-ring disabled:cursor-not-allowed disabled:opacity-50', className)}
      {...rest}
    />
  );
});

export interface KitSelectProps extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'onChange'> {
  options?: { value: string; label: string; disabled?: boolean }[];
  /** Called with the new value. */
  onChange?: (value: string, event: React.ChangeEvent<HTMLSelectElement>) => void;
  /** Stretch to the width of its container (forms); settings rows keep it narrow. */
  block?: boolean;
}

// The thin chevron of the settings select (settings-section.tsx SELECT_CHEVRON).
const SELECT_CHEVRON = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238b95a5' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 9l6 6l6 -6'/%3E%3C/svg%3E")`;

/** The settings select (settings-section.tsx): the app's chevron, 44 px high on touch. */
export function Select({ options, children, onChange, disabled, block = false, className, style, ...rest }: KitSelectProps) {
  return (
    <select
      dir="auto"
      style={{ backgroundImage: SELECT_CHEVRON, ...style }}
      className={cn(
        'bk max-w-full px-3 py-1.5 text-sm rounded-md bg-muted border border-border text-foreground focus:outline-hidden transition-colors duration-150 large-targets:min-h-11',
        'appearance-none bg-no-repeat bg-size-[1rem] bg-position-[right_0.5rem_center] rtl:bg-position-[left_0.5rem_center]',
        disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:border-muted-foreground',
        block && 'w-full',
        className,
        'pe-8',
      )}
      disabled={disabled}
      onChange={(e) => onChange?.(e.target.value, e)}
      {...rest}
    >
      {options?.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      {children}
    </select>
  );
}

export interface KitComboboxOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface KitComboboxProps {
  options?: KitComboboxOption[];
  /** Currently selected value (string for single, string[] for multiple). */
  value?: string | string[] | null;
  /** Called with the selected value (string for single, string[] for multiple). */
  onChange?: (value: any) => void;
  placeholder?: string;
  disabled?: boolean;
  /** Stretch to the width of its container (forms); settings rows keep it narrow. */
  block?: boolean;
  /** Allow selecting multiple options (e.g. for tags). */
  multiple?: boolean;
  /** Whether the user can clear the selected value (default: true). */
  clearable?: boolean;
  id?: string;
  /** Accessible label when not wrapped by Field. */
  ariaLabel?: string;
  className?: string;
}

/** A searchable combobox with keyboard navigation, clear button and multiselect support. */
export function Combobox({
  options = [],
  value,
  onChange,
  placeholder,
  disabled = false,
  block = false,
  multiple = false,
  clearable = true,
  id,
  ariaLabel,
  className,
}: KitComboboxProps) {
  const autoId = React.useId();
  const inputId = id ?? autoId;
  const listboxId = `${inputId}-listbox`;

  const containerRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const optionRefs = React.useRef<(HTMLDivElement | null)[]>([]);

  const [isOpen, setIsOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [isTyping, setIsTyping] = React.useState(false);
  const [highlightedIndex, setHighlightedIndex] = React.useState(-1);

  const selectedValues = React.useMemo(() => {
    if (multiple) {
      return Array.isArray(value) ? value : value ? [value] : [];
    }
    return [];
  }, [multiple, value]);

  const singleValue = React.useMemo(() => {
    if (multiple) return '';
    return typeof value === 'string' ? value : '';
  }, [multiple, value]);

  const selectedOption = React.useMemo(() => {
    if (multiple || !singleValue) return null;
    return options.find((o) => o.value === singleValue) || null;
  }, [multiple, singleValue, options]);

  const selectedOptions = React.useMemo(() => {
    if (!multiple) return [];
    return options.filter((o) => selectedValues.includes(o.value));
  }, [multiple, options, selectedValues]);

  // Synchronize input query with selected option label when not typing in single-select mode
  React.useEffect(() => {
    if (!isTyping) {
      if (multiple) {
        setQuery('');
      } else {
        setQuery(selectedOption ? selectedOption.label : '');
      }
    }
  }, [selectedOption, isTyping, multiple]);

  const filteredOptions = React.useMemo(() => {
    if (!isTyping || !query.trim()) return options;
    const q = query.trim().toLowerCase();
    return options.filter((o) => o.label.toLowerCase().includes(q));
  }, [options, isTyping, query]);

  // Opened, the selected item is highlighted, else the first; typed text
  // highlights the first match that can be picked.
  React.useEffect(() => {
    if (!isOpen || filteredOptions.length === 0) {
      setHighlightedIndex(-1);
      return;
    }
    const typed = isTyping && query.trim() !== '';
    const idx = typed ? filteredOptions.findIndex((o) => !o.disabled)
      : multiple ? 0 : filteredOptions.findIndex((o) => o.value === singleValue);
    setHighlightedIndex(Math.max(0, idx));
  }, [isOpen, isTyping, query]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-scroll highlighted option into view
  React.useEffect(() => {
    if (isOpen && highlightedIndex >= 0 && optionRefs.current[highlightedIndex]) {
      const el = optionRefs.current[highlightedIndex];
      if (typeof el?.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [isOpen, highlightedIndex]);

  // Close when clicking outside
  React.useEffect(() => {
    if (!isOpen) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setIsTyping(false);
        if (multiple) {
          setQuery('');
        } else {
          setQuery(selectedOption ? selectedOption.label : '');
        }
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [isOpen, selectedOption, multiple]);

  const toggleMultipleOption = (opt: KitComboboxOption) => {
    if (opt.disabled) return;
    const exists = selectedValues.includes(opt.value);
    const next = exists ? selectedValues.filter((v) => v !== opt.value) : [...selectedValues, opt.value];
    onChange?.(next);
    setQuery('');
    setIsTyping(false);
    if (isOpen) {
      inputRef.current?.focus();
    }
  };

  const selectOption = (opt: KitComboboxOption) => {
    if (opt.disabled) return;
    if (multiple) {
      toggleMultipleOption(opt);
    } else {
      onChange?.(opt.value);
      setIsOpen(false);
      setIsTyping(false);
      setQuery(opt.value ? opt.label : '');
      inputRef.current?.focus();
    }
  };

  const isHostFloating = isFloatingDropdownSupported();

  const getContainerRect = () => {
    if (!containerRef.current) return null;
    const r = containerRef.current.getBoundingClientRect();
    return {
      left: Math.round(r.left),
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      width: Math.round(r.width),
      height: Math.round(r.height),
    };
  };

  const selectOptionRef = React.useRef(selectOption);
  selectOptionRef.current = selectOption;
  const selectedOptionRef = React.useRef(selectedOption);
  selectedOptionRef.current = selectedOption;

  // When isOpen changes: if host floating dropdown is active, open it on host and register listener
  React.useEffect(() => {
    if (!isHostFloating) return;
    if (isOpen) {
      const rect = getContainerRect();
      if (!rect) return;
      openFloatingDropdown({
        id: listboxId,
        rect,
        options: filteredOptions,
        multiple,
        selectedValues,
        singleValue,
        highlightedIndex,
        ariaLabel: ariaLabel ?? placeholder,
      });

      const unregister = registerFloatingDropdownListener(listboxId, (ev) => {
        if (ev.type === 'select') {
          selectOptionRef.current(ev.option);
        } else if (ev.type === 'highlight') {
          setHighlightedIndex(ev.index);
        } else if (ev.type === 'dismiss') {
          setIsOpen(false);
          setIsTyping(false);
          if (multiple) {
            setQuery('');
          } else {
            setQuery(selectedOptionRef.current ? selectedOptionRef.current.label : '');
          }
        }
      });

      return () => {
        unregister();
        closeFloatingDropdown(listboxId);
      };
    }
  }, [isOpen, isHostFloating, listboxId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Push updates to host dropdown when options, selection, or highlight changes while open
  React.useEffect(() => {
    if (!isHostFloating || !isOpen) return;
    const rect = getContainerRect();
    updateFloatingDropdown({
      id: listboxId,
      ...(rect ? { rect } : {}),
      options: filteredOptions,
      multiple,
      selectedValues,
      singleValue,
      highlightedIndex,
    });
  }, [isHostFloating, isOpen, filteredOptions, selectedValues, singleValue, highlightedIndex, multiple, listboxId]);

  const handleClear = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (multiple) {
      onChange?.([]);
    } else {
      onChange?.('');
    }
    setQuery('');
    setIsTyping(false);
    setIsOpen(false);
  };

  const handleToggle = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (disabled) return;
    if (isOpen) {
      setIsOpen(false);
      setIsTyping(false);
      if (multiple) {
        setQuery('');
      } else {
        setQuery(selectedOption ? selectedOption.label : '');
      }
    } else {
      setIsOpen(true);
      setIsTyping(false);
      inputRef.current?.focus();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setIsTyping(false);
      } else if (filteredOptions.length > 0) {
        setHighlightedIndex((prev) => (prev + 1 < filteredOptions.length ? prev + 1 : 0));
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setIsTyping(false);
      } else if (filteredOptions.length > 0) {
        setHighlightedIndex((prev) => (prev - 1 >= 0 ? prev - 1 : filteredOptions.length - 1));
      }
    } else if (e.key === 'Enter') {
      if (isOpen && highlightedIndex >= 0 && highlightedIndex < filteredOptions.length) {
        e.preventDefault();
        selectOption(filteredOptions[highlightedIndex]);
      }
    } else if (e.key === 'Escape') {
      if (isOpen) {
        e.preventDefault();
        setIsOpen(false);
        setIsTyping(false);
        if (multiple) {
          setQuery('');
        } else {
          setQuery(selectedOption ? selectedOption.label : '');
        }
      }
    } else if (e.key === 'Tab') {
      if (isOpen) {
        setIsOpen(false);
        setIsTyping(false);
        if (multiple) {
          setQuery('');
        } else {
          setQuery(selectedOption ? selectedOption.label : '');
        }
      }
    } else if (e.key === 'Backspace' && multiple && query === '' && selectedValues.length > 0) {
      const next = selectedValues.slice(0, -1);
      onChange?.(next);
    }
  };

  const hasValue = multiple ? selectedValues.length > 0 : Boolean(singleValue);

  return (
    <div
      ref={containerRef}
      className={cn('bk relative', block ? 'w-full' : 'w-56', className)}
    >
      <div
        onClick={() => {
          if (!disabled) inputRef.current?.focus();
        }}
        className={cn(
          'relative w-full rounded-md border border-input bg-background transition-colors duration-150 focus-within:ring-2 focus-within:ring-ring hover:border-muted-foreground',
          disabled && 'cursor-not-allowed opacity-50',
          multiple ? 'flex flex-wrap items-center gap-1.5 p-1.5 min-h-[2.375rem] pe-14' : 'flex items-center',
          'large-targets:min-h-11',
        )}
      >
        {multiple &&
          selectedOptions.map((opt) => (
            <span
              key={opt.value}
              role="checkbox"
              aria-checked="true"
              aria-label={opt.label}
              className="bk inline-flex items-center gap-1 rounded bg-muted px-2 py-0.5 text-xs text-foreground font-medium max-w-full"
            >
              <span className="truncate">{opt.label}</span>
              {!disabled && (
                <button
                  type="button"
                  tabIndex={-1}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    toggleMultipleOption(opt);
                  }}
                  aria-label={kitString('remove_named', { name: String(opt.label) })}
                  className={cn('text-muted-foreground hover:text-foreground p-0.5 rounded focus:outline-hidden', KIT_HIT_AREA)}
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
            </span>
          ))}

        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          autoComplete="off"
          disabled={disabled}
          aria-expanded={isOpen}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-label={ariaLabel}
          aria-activedescendant={isOpen && highlightedIndex >= 0 ? `${listboxId}-opt-${highlightedIndex}` : undefined}
          value={query}
          placeholder={multiple && selectedValues.length > 0 ? '' : placeholder}
          onChange={(e) => {
            setQuery(e.target.value);
            setIsTyping(true);
            if (!isOpen) setIsOpen(true);
          }}
          onFocus={() => {
            if (!disabled && !isOpen) {
              setIsOpen(true);
              setIsTyping(false);
            }
          }}
          onClick={() => {
            if (!disabled && !isOpen) {
              setIsOpen(true);
              setIsTyping(false);
            }
          }}
          onKeyDown={handleKeyDown}
          className={cn(
            multiple
              ? 'flex-1 min-w-[5rem] bg-transparent border-0 p-0 text-sm text-foreground placeholder:text-muted-foreground outline-none'
              : cn(
                  'w-full rounded-md border-0 bg-transparent ps-3 py-1.5 text-sm text-foreground placeholder:text-muted-foreground outline-none',
                  clearable && hasValue ? 'pe-14' : 'pe-8',
                ),
          )}
        />
        <div className="absolute end-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5 text-muted-foreground pointer-events-auto">
          {clearable && hasValue && !disabled && (
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={handleClear}
              aria-label={kitString('clear')}
              className={cn('p-1 rounded hover:text-foreground focus:outline-hidden', KIT_HIT_AREA)}
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onClick={handleToggle}
            aria-label={isOpen ? kitString('close') : kitString('open')}
            className={cn('p-1 rounded hover:text-foreground focus:outline-hidden disabled:opacity-50', KIT_HIT_AREA)}
          >
            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {isOpen && !isHostFloating && (
        <div
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-multiselectable={multiple || undefined}
          aria-label={ariaLabel ?? placeholder}
          className="absolute z-50 mt-1 max-h-60 w-full overflow-auto rounded-md border border-border bg-popover text-popover-foreground shadow-md p-1 focus:outline-hidden"
        >
          {filteredOptions.length === 0 ? (
            <div className="px-2 py-2 text-xs text-muted-foreground text-center" role="status">
              {kitString('no_results')}
            </div>
          ) : (
            filteredOptions.map((opt, i) => {
              const isSelected = multiple ? selectedValues.includes(opt.value) : opt.value === singleValue;
              const isHighlighted = highlightedIndex === i;
              return (
                <div
                  key={opt.value}
                  ref={(el) => { optionRefs.current[i] = el; }}
                  id={`${listboxId}-opt-${i}`}
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={opt.disabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => selectOption(opt)}
                  onMouseEnter={() => setHighlightedIndex(i)}
                  className={cn(
                    'relative flex cursor-pointer select-none items-center justify-between rounded-sm px-2 py-1.5 text-sm transition-colors',
                    isHighlighted ? 'bg-accent text-accent-foreground' : 'text-foreground',
                    isSelected && 'font-medium',
                    opt.disabled && 'pointer-events-none opacity-50',
                  )}
                >
                  <span className="truncate">{opt.label}</span>
                  {isSelected && <Check className="w-4 h-4 ms-2 shrink-0 text-primary" aria-hidden="true" />}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

export interface KitCheckboxProps {
  checked: boolean;
  onChange?: (checked: boolean) => void;
  label?: React.ReactNode;
  /** Name for screen readers when there is no visible label. */
  ariaLabel?: string;
  hint?: React.ReactNode;
  disabled?: boolean;
  id?: string;
}

/** The Files app's select box: a drawn box, not the browser's. */
export function Checkbox({ checked, onChange, label, hint, disabled = false, id, ariaLabel }: KitCheckboxProps) {
  const autoId = React.useId();
  const boxId = id ?? autoId;
  const box = (
    <button
      id={boxId}
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label ? undefined : ariaLabel}
      disabled={disabled}
      onClick={() => onChange?.(!checked)}
      className={cn(
        'bk mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border transition-colors focus-visible:outline-hidden disabled:opacity-50',
        KIT_HIT_AREA,
        checked ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/50 bg-background',
      )}
    >
      {checked && <Check className="w-3 h-3" strokeWidth={3} aria-hidden="true" />}
    </button>
  );
  if (!label) return box;
  return (
    <div className={cn('bk flex items-start gap-2', disabled && 'opacity-60')}>
      {box}
      <div className="min-w-0">
        <label htmlFor={boxId} className="text-sm text-foreground cursor-pointer">{label}</label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  );
}

/** ToggleSwitch from settings-section.tsx. */
export function Switch({ checked, onChange, disabled = false, label, id }: { checked: boolean; onChange?: (checked: boolean) => void; disabled?: boolean; label?: string; id?: string }) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange?.(!checked)}
      className={cn(
        'bk relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-150 focus-visible:outline-hidden',
        KIT_HIT_AREA,
        checked ? 'bg-primary' : 'bg-muted ring-1 ring-inset ring-muted-foreground',
        disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer',
      )}
    >
      <span
        className={cn(
          'inline-block h-4 w-4 transform rounded-full transition-transform duration-150',
          checked ? 'bg-background ltr:translate-x-6 rtl:-translate-x-6' : 'bg-muted-foreground ltr:translate-x-1 rtl:-translate-x-1',
        )}
      />
    </button>
  );
}

/** RadioGroup from settings-section.tsx: a row of segments. */
export function Segmented({ value, options, onChange, label }: { value: string; options: { value: string; label: string }[]; onChange?: (value: string) => void; label?: string }) {
  return (
    <div className="bk flex flex-wrap gap-1.5" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange?.(o.value)}
          className={cn(
            'px-3 py-1.5 text-xs rounded-md transition-colors duration-150 focus-visible:outline-hidden',
            KIT_HIT_AREA,
            o.value === value ? 'bg-primary text-primary-foreground font-medium' : 'bg-muted hover:bg-accent text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A form field: label above, hint and error below (identity form). The
 * control inside gets the label's id when it has none.
 */
export function Field({ label, hint, error, required = false, children }: { label: React.ReactNode; hint?: React.ReactNode; error?: React.ReactNode; required?: boolean } & Children) {
  const autoId = React.useId();
  type ControlProps = { id?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean; 'aria-required'?: boolean };
  const only = React.Children.count(children) === 1 && React.isValidElement(children) ? children as React.ReactElement<ControlProps> : null;
  const controlId = only?.props.id ?? autoId;
  // The hint or error is read with the field, an error marks it invalid,
  // and the asterisk is said as "required".
  const noteId = `${autoId}-note`;
  const note = error || hint;
  const control = only
    ? React.cloneElement(only, {
        id: controlId,
        'aria-describedby': [only.props['aria-describedby'], note ? noteId : null].filter(Boolean).join(' ') || undefined,
        ...(error ? { 'aria-invalid': true } : {}),
        ...(required ? { 'aria-required': true } : {}),
      })
    : children;
  return (
    <div className="bk">
      <label htmlFor={only ? controlId : undefined} className="text-sm font-medium mb-1 block text-foreground">
        {label}
        {required && <span className="text-destructive" aria-hidden="true"> *</span>}
      </label>
      {control}
      {hint && !error && <p id={noteId} className="text-xs text-muted-foreground mt-1">{hint}</p>}
      {error && <p id={noteId} className="text-sm text-destructive mt-1" role="alert">{error}</p>}
    </div>
  );
}

/** A search box like the Files toolbar's. */
export function SearchInput({ value, onChange, placeholder, label, className }: { value: string; onChange: (value: string) => void; placeholder?: string; label?: string; className?: string }) {
  return (
    <div className={cn('bk relative w-56 max-w-full', className)}>
      <Search className="absolute start-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" aria-hidden="true" />
      <input
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={label ?? placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full h-8 large-targets:h-11 rounded-md border border-input bg-background ps-8 pe-8 text-sm outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button type="button" onClick={() => onChange('')} aria-label={kitString('clear_search')} className={cn('absolute end-1.5 top-1/2 -translate-y-1/2 p-1 rounded text-muted-foreground hover:text-foreground', 'large-targets:after:absolute large-targets:after:top-1/2 large-targets:after:left-1/2 large-targets:after:size-full large-targets:after:min-h-11 large-targets:after:min-w-11 large-targets:after:-translate-x-1/2 large-targets:after:-translate-y-1/2')}>
          <X className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

// ─── Layout ────────────────────────────────────────────────────

const GAP = { 0: 'gap-0', 1: 'gap-1', 2: 'gap-2', 3: 'gap-3', 4: 'gap-4', 6: 'gap-6' } as const;
type Gap = keyof typeof GAP;

/** Children one below the other. */
export function Stack({ gap = 3, children, className }: { gap?: Gap; className?: string } & Children) {
  return <div className={cn('bk flex flex-col min-w-0', GAP[gap], className)}>{children}</div>;
}

/** Children side by side. */
export function Row({ gap = 2, wrap = true, justify = 'start', align, grow = false, fill = false, children, className }: {
  gap?: Gap; wrap?: boolean; justify?: 'start' | 'end' | 'between'; align?: 'start' | 'center' | 'baseline'; grow?: boolean;
  /** Children share the width equally, e.g. two Fields side by side; they wrap below 12rem each, and line up at the top. */
  fill?: boolean; className?: string;
} & Children) {
  return (
    <div className={cn(
      'bk flex min-w-0', GAP[gap], wrap && 'flex-wrap', grow && 'flex-1', fill && '[&>*]:flex-1 [&>*]:min-w-[12rem]',
      { start: 'justify-start', end: 'justify-end', between: 'justify-between' }[justify],
      { start: 'items-start', center: 'items-center', baseline: 'items-baseline' }[align ?? (fill ? 'start' : 'center')],
      className,
    )}>
      {children}
    </div>
  );
}

/**
 * Body text. `preLine` keeps the line breaks of the text (an address, a
 * note) and wraps the rest. `inline` makes it a part of a line (a span), so
 * one line can mix weights and tones: `<Text>Sent <Text inline weight="medium">23:40</Text></Text>`.
 */
export function Text({ tone = 'default', size = 'sm', weight = 'normal', truncate = false, preLine = false, inline = false, children, className }: {
  tone?: 'default' | 'muted' | 'danger' | 'success' | 'warning'; size?: 'xs' | 'sm' | 'base'; weight?: 'normal' | 'medium' | 'semibold'; truncate?: boolean;
  /** Line breaks in the text start a new line. */
  preLine?: boolean;
  /** Part of a line (a span) instead of a paragraph; inside another Text it takes that one's size unless given its own. */
  inline?: boolean;
  className?: string;
} & Children) {
  const Tag = inline ? 'span' : 'p';
  return (
    <Tag className={cn(
      'bk break-words',
      { default: 'text-foreground', muted: 'text-muted-foreground', danger: 'text-destructive', success: 'text-success', warning: 'text-warning' }[tone],
      { xs: 'text-xs', sm: 'text-sm', base: 'text-base' }[size],
      { normal: '', medium: 'font-medium', semibold: 'font-semibold' }[weight],
      truncate && 'truncate',
      preLine && !truncate && 'whitespace-pre-line',
      inline && truncate && 'inline-block max-w-full align-bottom',
      className,
    )}>
      {children}
    </Tag>
  );
}

/** A heading inside a section (settings subheading). */
export function Heading({ children, level = 3 }: { level?: 2 | 3 | 4 } & Children) {
  const Tag = `h${level}` as 'h2' | 'h3' | 'h4';
  return <Tag className={cn('bk text-foreground', level === 2 ? 'text-lg font-semibold' : level === 3 ? 'text-base font-medium' : 'text-sm font-medium')}>{children}</Tag>;
}

export function Divider() {
  return <div className="bk h-px bg-border" role="separator" />;
}

/**
 * A plugin's full page (app-page slot): the app's content width and
 * padding, with an optional header. Pages that are a tool, like a file
 * browser, pass `flush` and put a Toolbar first instead.
 */
export function Page({ flush = false, wide = false, children }: { flush?: boolean; wide?: boolean } & Children) {
  if (flush) return <div className="bk flex flex-col min-h-full text-foreground">{children}</div>;
  return <div className={cn('bk mx-auto p-4 md:p-6 space-y-6 text-foreground', wide ? 'max-w-6xl' : 'max-w-4xl')}>{children}</div>;
}

/** The admin pages' header: title, subtitle, actions on the right. */
/**
 * A page's or panel's title row. Where the host's own header already shows
 * the title (the phone's app header over a plugin page, the side panel's
 * header: the slot's hostShowsTitle prop), the title is left out and only
 * the description and the actions stay.
 */
export function PageHeader({ title, description, actions, icon }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; icon?: string }) {
  const hostShowsTitle = useSlotProps().hostShowsTitle === true;
  if (hostShowsTitle && !description && !actions) return null;
  return (
    <div className="bk flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        {!hostShowsTitle && (
          <h1 className="flex items-center gap-2 text-2xl font-semibold text-foreground">
            {icon && <Icon name={icon} size="lg" className="text-muted-foreground" />}
            <span className="min-w-0 truncate">{title}</span>
          </h1>
        )}
        {description && <p className={cn("text-sm text-muted-foreground", !hostShowsTitle && "mt-1")}>{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** SettingsSection: a titled group of settings. */
export function Section({ title, description, children }: { title?: React.ReactNode; description?: React.ReactNode } & Children) {
  return (
    <section className="bk space-y-4">
      {(title || description) && (
        <div>
          {title && <h3 className="text-lg font-medium text-foreground">{title}</h3>}
          {description && <p className="text-sm text-muted-foreground mt-1">{description}</p>}
        </div>
      )}
      <div className="space-y-4">{children}</div>
    </section>
  );
}

/** SettingItem: label and description on the left, the control on the right. */
export function SettingRow({ label, description, children, htmlFor }: { label: React.ReactNode; description?: React.ReactNode; htmlFor?: string } & Children) {
  return (
    <div className="bk flex gap-2 sm:items-start sm:justify-between sm:gap-4 py-3 border-b border-border last:border-b-0 flex-col sm:flex-row">
      <div className="flex-1 min-w-0 sm:pe-4">
        <label htmlFor={htmlFor} className="text-sm font-medium text-foreground">{label}</label>
        {description && <p className="text-xs text-muted-foreground mt-1">{description}</p>}
      </div>
      <div className="flex-shrink-0">{children}</div>
    </div>
  );
}

/**
 * A titled group: the title with its actions at the end, the content under
 * it, a line under the group. Drawn flat, without a box, since the design
 * rules have no boxed layouts.
 * @deprecated Use Section (a settings group) or SectionHeader (a group with
 * actions or a fold). `padded` is accepted and does nothing.
 */
export function Card({ title, actions, children }: { title?: React.ReactNode; actions?: React.ReactNode; /** @deprecated No effect. */ padded?: boolean } & Children) {
  return (
    <section className="bk pb-4 border-b border-border last:border-b-0">
      {(title || actions) && (
        <div className="flex items-center justify-between gap-2 min-h-9 mb-2">
          <h2 className="text-sm font-semibold text-foreground min-w-0 truncate">{title}</h2>
          {actions && <div className="flex items-center gap-1">{actions}</div>}
        </div>
      )}
      <div>{children}</div>
    </section>
  );
}

// ─── Tabs ──────────────────────────────────────────────────────

/** The tab bar of the app's dialogs (iCal import). */
export function Tabs({ value, tabs, onChange, label }: { value: string; tabs: { id: string; label: string; icon?: string; count?: number }[]; onChange: (id: string) => void; label?: string }) {
  return (
    <div className="bk flex border-b border-border overflow-x-auto" role="tablist" aria-label={label}>
      {tabs.map((tab) => {
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={cn(
              'flex items-center gap-1.5 px-4 py-2 text-sm font-medium border-b-2 -mb-px whitespace-nowrap transition-colors focus-visible:outline-hidden focus-inset large-targets:min-h-11',
              active ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {tab.icon && <Icon name={tab.icon} />}
            <span>{tab.label}</span>
            {tab.count !== undefined && <span className="text-xs font-semibold tabular-nums">{tab.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

// ─── Toolbar (Files app) ───────────────────────────────────────

/** The Files app's toolbar row. */
export function Toolbar({ children }: Children) {
  return (
    <div className="bk flex items-center gap-1 px-3 border-b border-border min-w-0 flex-shrink-0" style={{ paddingBlock: 'var(--density-header-py)' }}>
      {children}
    </div>
  );
}

/** ToolButton from the Files header: ghost, 32 px high, icon-only when compact. */
export function ToolbarButton({ icon, label, compact = false, active = false, danger = false, busy = false, disabled, onClick }: {
  icon?: string; label: string; compact?: boolean; active?: boolean; danger?: boolean; busy?: boolean; disabled?: boolean; onClick?: () => void;
}) {
  return (
    <AppButton
      type="button"
      variant="ghost"
      size={compact ? 'icon' : 'sm'}
      title={compact ? label : undefined}
      aria-label={compact ? label : undefined}
      aria-pressed={active || undefined}
      disabled={disabled || busy}
      onClick={onClick}
      className={cn(
        'bk h-8 shrink-0',
        compact ? 'w-8' : 'gap-1.5 px-2.5',
        active && 'bg-accent text-accent-foreground',
        danger && 'text-destructive hover:text-destructive hover:bg-destructive/10',
      )}
    >
      {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : icon ? <Icon name={icon} /> : null}
      {!compact && <span>{label}</span>}
    </AppButton>
  );
}

/** Takes the free space in a Toolbar. */
export function ToolbarSpacer() {
  return <div className="bk flex-1 min-w-0" />;
}

/** The Files app's breadcrumbs. */
export function Breadcrumbs({ items, onSelect, label }: { items: { id: string; label: string }[]; onSelect: (id: string) => void; label?: string }) {
  return (
    <nav className="bk flex-1 min-w-0" aria-label={label}>
      <ol className="flex items-center text-sm min-w-0">
        {items.map((item, i) => {
          const last = i === items.length - 1;
          return (
            <li key={item.id} className="flex items-center min-w-0 shrink-0 last:shrink">
              {i > 0 && <ChevronRight className="w-3.5 h-3.5 text-muted-foreground shrink-0 rtl:rotate-180" aria-hidden="true" />}
              <button
                type="button"
                onClick={() => onSelect(item.id)}
                aria-current={last ? 'page' : undefined}
                className={cn('px-1.5 py-1 rounded-md transition-colors truncate max-w-[16rem] large-targets:min-h-11', last ? 'font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-muted')}
              >
                {item.label}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

// ─── Lists (Files app rows) ────────────────────────────────────

/** A list like the Files app's: optional column header, rows below. */
export function List({ children, label, columns }: { label?: string; columns?: { label: string; align?: 'start' | 'end'; hideNarrow?: boolean }[] } & Children) {
  return (
    <div className="bk text-sm" role="list" aria-label={label}>
      {columns && (
        <div className="flex items-center gap-x-3 sticky top-0 z-10 bg-background/95 backdrop-blur border-b border-border px-4 h-9 text-xs font-medium text-muted-foreground" aria-hidden="true">
          {columns.map((c, i) => (
            <span key={i} className={cn(i === 0 ? 'flex-1 min-w-0 ps-8' : 'w-24 flex-shrink-0', c.align === 'end' && 'text-end', c.hideNarrow && 'hidden sm:block')}>{c.label}</span>
          ))}
        </div>
      )}
      {children}
    </div>
  );
}

export interface KitListRowProps {
  title: React.ReactNode;
  /** A line under the title. */
  subtitle?: React.ReactNode;
  /** Short right-hand columns (size, date). */
  meta?: React.ReactNode[];
  /**
   * An icon name ("calendar", as for Icon), or a node (Icon, FileIcon,
   * ColorDot). A string with a dot in it is still read as a file name
   * (kit 4 and before); use `fileName` for that.
   */
  icon?: React.ReactNode;
  /** The Files app's icon for this file name (by its extension). */
  fileName?: string;
  folder?: boolean;
  selected?: boolean;
  /** Shows a select box in front. */
  checked?: boolean;
  onCheck?: (checked: boolean) => void;
  /** Name of the select box for screen readers, e.g. "Select report.pdf". */
  checkLabel?: string;
  onClick?: () => void;
  onDoubleClick?: () => void;
  /** Buttons at the end of the row. */
  actions?: React.ReactNode;
  disabled?: boolean;
}

/** A row's icon: a named icon, a file's or folder's icon, or the node given. */
function rowIcon(icon: React.ReactNode, fileName: string | undefined, folder: boolean): React.ReactNode {
  if (fileName !== undefined) return <FileIcon name={fileName} folder={folder} />;
  if (typeof icon === 'string') {
    // The kit took a string as a file name before: "report.pdf" still is one,
    // and a folder row keeps the folder icon.
    return folder || icon.includes('.') ? <FileIcon name={icon} folder={folder} /> : <Icon name={icon} className="text-muted-foreground" />;
  }
  return icon ?? (folder ? <FileIcon folder /> : null);
}

/**
 * A row knows it is in a ListRow: its RowActions show on hover and focus
 * with a mouse, and always on a touch screen or with Large targets on, as
 * the Files app's row actions do.
 */
const RowContext = React.createContext<{ inRow: boolean; selected: boolean }>({ inRow: false, selected: false });

/**
 * A Files app row: icon, name, muted meta columns, hover and selected states.
 * Its height follows the list density (40 px at the default, as the Files
 * row), and on a phone or touch screen it is at least 44 px.
 */
export function ListRow({ title, subtitle, meta, icon, fileName, folder = false, selected = false, checked, onCheck, checkLabel, onClick, onDoubleClick, actions, disabled = false }: KitListRowProps) {
  const clickable = !!onClick && !disabled;
  const rowContext = React.useMemo(() => ({ inRow: true, selected: selected || checked === true }), [selected, checked]);
  return (
    <div
      role="listitem"
      aria-selected={selected || undefined}
      aria-disabled={disabled || undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={clickable ? onClick : undefined}
      onDoubleClick={disabled ? undefined : onDoubleClick}
      onKeyDown={clickable ? (e) => {
        // Keys of the checkbox and the buttons in the row are theirs.
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        onClick?.();
      } : undefined}
      style={{
        // One line: 40 px at the default density (12 px), 24 px at the
        // compact ones, 48 px comfortable; with a subtitle 52 px at the default.
        minHeight: subtitle
          ? 'max(var(--touch-row-min-h, 0px), calc(2.25rem + 2 * max(0.125rem, calc(var(--density-item-py, 12px) - 0.25rem))))'
          : 'max(var(--touch-row-min-h, 0px), calc(1.25rem + 2 * max(0.125rem, calc(var(--density-item-py, 12px) - 0.125rem))))',
        paddingBlock: '0.125rem',
      }}
      className={cn(
        'bk group flex items-center gap-x-3 px-4 border-b border-border/60 select-none transition-colors outline-none focus-inset leading-5',
        selected ? 'bg-primary/10' : clickable && 'hover:bg-muted/60',
        clickable ? 'cursor-pointer' : 'cursor-default',
        disabled && 'opacity-50',
      )}
    >
      {checked !== undefined && (
        <span onClick={(e) => e.stopPropagation()} className="flex">
          <Checkbox checked={checked} onChange={onCheck} disabled={disabled} ariaLabel={checkLabel ?? (typeof title === 'string' ? title : undefined)} />
        </span>
      )}
      <span className="flex items-center gap-3 min-w-0 flex-1">
        {rowIcon(icon, fileName, folder)}
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate text-start', folder && 'font-medium')}>{title}</span>
          {subtitle && <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>}
        </span>
      </span>
      {meta?.map((m, i) => (
        <span key={i} className={cn('flex-shrink-0 text-muted-foreground tabular-nums truncate text-end w-24', i > 0 && 'hidden sm:block')}>{m}</span>
      ))}
      {actions && (
        <RowContext.Provider value={rowContext}>
          <span className="flex items-center gap-1 flex-shrink-0" onClick={(e) => e.stopPropagation()}>{actions}</span>
        </RowContext.Provider>
      )}
    </div>
  );
}

/**
 * A row's icon button (Files row actions). In a ListRow it shows when the
 * row is pointed at, has the focus or is selected; on a touch screen and
 * with Large targets on it always shows, and it is 44 px to hit.
 */
export function RowAction({ icon, label, onClick, danger = false }: { icon: string; label: string; onClick?: () => void; danger?: boolean }) {
  const row = React.useContext(RowContext);
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={cn(
        'bk p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-foreground/10 transition-all focus-visible:outline-hidden',
        KIT_HIT_AREA,
        danger && 'hover:text-destructive',
        row.inRow && !row.selected && 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 large-targets:opacity-100',
      )}
    >
      <Icon name={icon} />
    </button>
  );
}

// ─── Status ────────────────────────────────────────────────────

/** The dot (or icon) colour of each tone; the text stays readable in every theme. */
const BADGE_MARK: Record<Tone, string> = {
  neutral: 'bg-muted-foreground',
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-destructive',
  primary: 'bg-primary',
};
const BADGE_ICON: Record<Tone, string> = {
  neutral: 'text-muted-foreground',
  info: 'text-info',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-destructive',
  primary: 'text-primary',
};

/**
 * A status as small text with a dot in its tone, or the icon you pass in
 * the tone instead ("Sent", "Default", "Overdue"). Neutral has no dot.
 */
export function Badge({ tone = 'neutral', icon, children }: { tone?: Tone; /** Drawn in the tone instead of the dot. */ icon?: string } & Children) {
  return (
    <span className={cn('bk inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap', tone === 'neutral' ? 'text-muted-foreground' : 'text-foreground')}>
      {icon
        ? <Icon name={icon} size="sm" className={BADGE_ICON[tone]} />
        : tone !== 'neutral' && <span aria-hidden="true" className={cn('h-1.5 w-1.5 shrink-0 rounded-full', BADGE_MARK[tone])} />}
      {children}
    </span>
  );
}

/** The reader's attachment chip: icon (or your own `leading` node), label, muted detail. Clickable when onClick is set. */
export function Chip({ icon, leading, label, detail, onClick, onRemove, removeLabel, title }: {
  icon?: string;
  /** Drawn first instead of the icon, e.g. a ColorDot or a small picture. */
  leading?: React.ReactNode;
  label: React.ReactNode; detail?: React.ReactNode; onClick?: () => void; onRemove?: () => void; removeLabel?: string; title?: string;
}) {
  const body = (
    <>
      {leading ?? (icon && <Icon name={icon} className="text-muted-foreground" />)}
      <span className="text-sm text-foreground truncate max-w-[12.5rem]">{label}</span>
      {/* Where the chip is cut short, the detail gives way long before the label. */}
      {detail && <span className="text-xs text-muted-foreground min-w-0 truncate shrink-[1000]">{detail}</span>}
    </>
  );
  const box = 'bk inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-muted/60 rounded-md border border-border/50 flex-shrink-0 max-w-full';
  if (onClick && !onRemove) {
    return <button type="button" title={title} onClick={onClick} className={cn(box, 'hover:bg-muted transition-colors focus-visible:outline-hidden')}>{body}</button>;
  }
  return (
    <span className={box} title={title}>
      {body}
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={removeLabel ?? (typeof label === 'string' ? kitString('remove_named', { name: label }) : kitString('remove'))} className={cn('p-0.5 -me-1 rounded hover:bg-accent transition-colors', KIT_HIT_AREA)}>
          <X className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

const INFO_TONE: Record<Tone, string> = {
  neutral: 'text-muted-foreground',
  info: 'text-info',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-destructive',
  primary: 'text-primary',
};

/**
 * The reader's info bar (external content, calendar invitation, read
 * receipt): the icon plain, in the bar's tone, as the reader's notices draw
 * theirs (ReaderNotice); the text in the foreground colour. The line, then
 * what the plugin passes as children, under it. `compact`: all of it on one
 * line, the children after the line.
 *
 * `eyebrow` is deprecated: there is no small label above the line any more.
 * What it says leads the line in muted text ("Invoice ACME GmbH, 120 €").
 */
export function InfoBar({ tone = 'neutral', icon, eyebrow, title, children, compact = false }: {
  tone?: Tone; icon?: string;
  /** @deprecated Put it in the title. Shown muted at the start of the line. */
  eyebrow?: React.ReactNode;
  title?: React.ReactNode; compact?: boolean;
} & Children) {
  const mark = icon && <span aria-hidden="true" className={cn(KIT_NOTICE_ICON_CLASS, INFO_TONE[tone])}><Icon name={icon} size="sm" /></span>;
  const lead = eyebrow ? <span className="font-normal text-muted-foreground">{eyebrow}{title ? ' ' : ''}</span> : null;
  if (compact) {
    return (
      <div className="bk flex flex-wrap items-center gap-x-3 gap-y-1.5 px-6 py-1.5 border-b border-border bg-muted/30 text-sm">
        {mark}
        {(lead || title) && <span className="min-w-0 flex-1 text-foreground [overflow-wrap:anywhere]">{lead}{title}</span>}
        {children}
      </div>
    );
  }
  return (
    <div className="bk border-b border-border bg-muted/30">
      <div className="px-6 py-1.5">
        <div className={KIT_NOTICE_ROW_CLASS}>
          {mark}
          <div className="flex-1 min-w-0 space-y-2">
            {(lead || title) && (
              <div className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">{lead}{title}</div>
            )}
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The buttons of the reader's info bars ("Load images", RSVP): as the reader's notice actions. */
export function BarButton({ icon, children, onClick, active = false, busy = false, disabled }: { icon?: string; onClick?: () => void; active?: boolean; busy?: boolean; disabled?: boolean } & Children) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      aria-pressed={active || undefined}
      className={cn('bk', KIT_NOTICE_ACTION_CLASS, KIT_HIT_AREA, 'focus-visible:outline-hidden', active && 'bg-primary/10 text-primary font-medium')}
    >
      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : icon ? <Icon name={icon} size="sm" /> : null}
      {children}
    </button>
  );
}

const ALERT_TONE: Record<Exclude<Tone, 'primary' | 'neutral'> | 'neutral', string> = {
  neutral: 'bg-muted text-foreground',
  info: 'bg-info/10 text-foreground',
  success: 'bg-success/10 text-success',
  warning: 'bg-warning/10 text-foreground',
  danger: 'bg-destructive/10 text-destructive',
};

/** The Files app's error bar, in other tones too. */
export function Alert({ tone = 'danger', icon, children, action }: { tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger'; icon?: string; action?: React.ReactNode } & Children) {
  return (
    <div className={cn('bk px-3 py-2 rounded-md text-sm flex items-center gap-2', ALERT_TONE[tone])} role={tone === 'danger' ? 'alert' : 'status'}>
      {icon && <Icon name={icon} />}
      <div className="flex-1 min-w-0 break-words">{children}</div>
      {action}
    </div>
  );
}

/** A thin progress bar; value 0..1, or null while unknown. */
export function ProgressBar({ value, label }: { value: number | null; label?: string }) {
  const pct = value === null ? null : Math.max(0, Math.min(1, value)) * 100;
  return (
    <div className="bk h-1.5 w-full rounded-full bg-muted overflow-hidden" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct === null ? undefined : Math.round(pct)}>
      <div className={cn('h-full bg-primary transition-[width] duration-200', pct === null && 'w-1/3 animate-pulse')} style={pct === null ? undefined : { width: `${pct}%` }} />
    </div>
  );
}

/**
 * The app's empty state: a large muted icon, title, text, buttons. On a
 * plugin page or a panel the frame fills, it takes at least 18rem, as the
 * app's does; in a smaller slot (a reader banner, a sidebar section) only
 * the room it needs. `compact` keeps it small everywhere.
 */
export function EmptyState({ icon, title, description, actions, compact = false }: { icon?: string; title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; compact?: boolean }) {
  return (
    <div className={cn('bk flex items-center justify-center', compact ? 'p-6' : 'p-6 [:root[data-kit-room=page]_&]:min-h-[18rem] [:root[data-kit-room=page]_&]:p-8')}>
      <div className="flex flex-col items-center text-center max-w-sm">
        {icon && <Icon name={icon} className="w-12 h-12 mb-4 text-muted-foreground/60 stroke-[1.5]" />}
        <h3 className="text-base font-medium text-foreground">{title}</h3>
        {description && <p className="text-sm text-muted-foreground mt-1">{description}</p>}
        {actions && <div className="flex gap-2 flex-wrap justify-center mt-5">{actions}</div>}
      </div>
    </div>
  );
}

/**
 * Something failed: the icon, what failed, why and what to do, and Try
 * again. Laid out as the app's error fallback, with the icon drawn plain
 * like the empty state's. Sized like EmptyState.
 */
export function ErrorState({ title, description, onRetry, retryLabel, actions, icon, compact = false }: {
  /** What failed, e.g. "Couldn't load your boards". */
  title: React.ReactNode;
  /** Why, and how to fix it, e.g. "Trello didn't answer. Check the address in Settings." */
  description?: React.ReactNode;
  /** Shows Try again (or `retryLabel`). */
  onRetry?: () => void;
  retryLabel?: string;
  /** More buttons after Try again, e.g. Open settings. */
  actions?: React.ReactNode;
  /** An app icon name instead of the alert circle. */
  icon?: string;
  compact?: boolean;
}) {
  return (
    <div role="alert" className={cn('bk flex items-center justify-center', compact ? 'p-6' : 'p-6 [:root[data-kit-room=page]_&]:min-h-[18rem] [:root[data-kit-room=page]_&]:p-8')}>
      <div className="flex flex-col items-center text-center max-w-md">
        {icon ? <Icon name={icon} className="w-12 h-12 mb-4 text-destructive stroke-[1.5]" /> : <AlertCircle className="bk w-12 h-12 mb-4 text-destructive" stroke={1.5} aria-hidden="true" />}
        <h3 className="text-base font-medium text-foreground">{title}</h3>
        {description && <p className="text-sm text-muted-foreground mt-1">{description}</p>}
        {(onRetry || actions) && (
          <div className="flex gap-2 flex-wrap justify-center mt-5">
            {onRetry && (
              <AppButton size="sm" onClick={onRetry} className="bk gap-1.5">
                <RefreshCw className="w-4 h-4" aria-hidden="true" />
                {retryLabel ?? kitString('try_again')}
              </AppButton>
            )}
            {actions}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Sidebar sections ──────────────────────────────────────────

/** A row in a sidebar section, like a folder row. `leading` replaces the icon (a ColorDot, a small picture). */
export function SidebarRow({ icon, leading, label, detail, onClick, title, ariaLabel }: { icon?: string; /** Drawn in the icon's place. */ leading?: React.ReactNode; label: React.ReactNode; detail?: React.ReactNode; onClick?: () => void; title?: string; /** What a click does, for screen readers. */ ariaLabel?: string }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      {...(onClick ? { type: 'button' as const, onClick } : {})}
      title={title}
      aria-label={ariaLabel}
      className={cn('bk w-full flex items-center gap-2 ps-[28px] pe-3 text-sm text-foreground text-start border-s-2 border-transparent transition-colors duration-150', onClick && 'hover:bg-muted/50 focus-visible:outline-hidden focus-visible:bg-muted/50')}
      // Folder rows are 44px tall on phones (max-lg); the frame's own
      // viewport can't tell, so the page passes the height in.
      style={{ paddingBlock: 'var(--density-sidebar-py)', minHeight: 'var(--touch-row-min-h, 0px)' }}
    >
      {(leading || icon) && <span className="flex items-center justify-center flex-shrink-0 w-4 h-4 text-muted-foreground">{leading ?? <Icon name={icon} />}</span>}
      <span className="flex-1 min-w-0 truncate">{label}</span>
      {detail && <span className="flex-shrink-0 text-xs text-muted-foreground tabular-nums">{detail}</span>}
    </Tag>
  );
}

/** The sidebar's "nothing here" line (as under Folders while loading). */
export function SidebarEmpty({ children }: Children) {
  return <p className="bk px-4 py-2 text-sm text-muted-foreground">{children}</p>;
}

// ─── Changes ───────────────────────────────────────────────────

export interface DiffPart {
  type: 'same' | 'add' | 'del';
  text: string;
}

/**
 * A text with its changes marked: removed words struck through in red,
 * added ones highlighted. For previews of a rewrite before it is applied.
 * `streaming` shows a caret at the end while the text is still coming in.
 */
export function DiffView({ parts, streaming = false, label }: { parts: DiffPart[]; streaming?: boolean; label?: string }) {
  return (
    <div className="bk rounded-md border border-border bg-muted/30 p-3 text-sm text-foreground leading-relaxed whitespace-pre-wrap break-words" aria-label={label} aria-busy={streaming || undefined}>
      {parts.map((p, i) => (
        p.type === 'del'
          ? <del key={i} className="rounded-sm bg-destructive/10 text-destructive line-through decoration-destructive/60">{p.text}</del>
          : p.type === 'add'
            ? <ins key={i} className="rounded-sm bg-success/15 text-foreground no-underline">{p.text}</ins>
            : <span key={i}>{p.text}</span>
      ))}
      {streaming && <span className="ms-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse rounded-sm bg-primary/60" aria-hidden="true" />}
    </div>
  );
}

// ─── Panels and details ────────────────────────────────────────

/** The padding of a side panel or detail section (message details, composer side panels). */
export function Panel({ children }: Children) {
  return <div className="bk p-4 space-y-3 text-sm text-foreground">{children}</div>;
}

/** The small caps heading of the message details' sections. */
export function DetailHeading({ children }: Children) {
  return <div className="bk text-[0.6875rem] font-semibold text-muted-foreground mb-1.5">{children}</div>;
}

/** Label and value rows like the message details (From, Date, Size...). Children are DetailRows. */
export function DetailList({ children }: Children) {
  return <dl className="bk grid grid-cols-[7rem_1fr] gap-x-4 gap-y-1.5">{children}</dl>;
}

export function DetailRow({ label, children, mono = false }: { label: React.ReactNode; mono?: boolean } & Children) {
  return (
    <>
      <dt className="text-muted-foreground text-xs pt-1">{label}</dt>
      <dd className={cn('text-sm text-foreground min-w-0 break-words', mono && 'font-mono text-xs')}>{children}</dd>
    </>
  );
}

export interface KitTableColumn {
  /** The key of the cell in each row. */
  key: string;
  label: React.ReactNode;
  /** `end` for amounts and numbers: right-aligned (left in RTL), in tabular figures. */
  align?: 'start' | 'end';
  /** Hidden when the frame is narrower than 640 px (a phone). */
  hideNarrow?: boolean;
  /** A fixed width such as `6rem`; the other columns share the rest. */
  width?: string;
}

export interface KitTableSummaryRow {
  label: React.ReactNode;
  value: React.ReactNode;
  /** The line that matters most, such as the amount due. */
  strong?: boolean;
}

/**
 * A table of data: a header row, one row per entry, and summary rows under
 * it whose label lines up with the last column (totals of an invoice).
 * Rows are objects keyed by column key; `key` names the row for React.
 * Wider than the frame, it scrolls sideways.
 */
export function Table({ columns, rows, summary, label, empty }: {
  columns: KitTableColumn[];
  rows: (Record<string, React.ReactNode> & { key?: string | number })[];
  summary?: KitTableSummaryRow[];
  /** The table's name for screen readers. */
  label?: string;
  /** Shown in place of the rows when there are none. */
  empty?: React.ReactNode;
}) {
  const cell = (c: KitTableColumn) => cn(
    'px-3 align-top',
    c.align === 'end' ? 'text-end tabular-nums whitespace-nowrap' : 'text-start',
    c.hideNarrow && 'hidden sm:table-cell',
  );
  const visibleSpan = columns.length - 1;
  return (
    <div className="bk overflow-x-auto">
      <table className="w-full border-collapse text-sm" aria-label={label}>
        <thead>
          <tr className="border-b border-border text-xs font-medium text-muted-foreground">
            {columns.map((c) => (
              <th key={c.key} scope="col" className={cn(cell(c), 'py-2 font-medium')} style={c.width ? { width: c.width } : undefined}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && empty !== undefined ? (
            <tr><td colSpan={columns.length} className="px-3 py-3 text-muted-foreground">{empty}</td></tr>
          ) : rows.map((row, i) => (
            <tr key={row.key ?? i} className="border-b border-border/60">
              {columns.map((c) => <td key={c.key} className={cn(cell(c), 'py-2 text-foreground break-words')}>{row[c.key]}</td>)}
            </tr>
          ))}
        </tbody>
        {summary && summary.length > 0 && (
          <tfoot>
            {summary.map((s, i) => (
              <tr key={i} className={cn(s.strong && 'border-t border-border')}>
                {/* On phones the hideNarrow columns are gone; the label still spans what is left. */}
                <th scope="row" colSpan={visibleSpan} className={cn('px-3 text-end font-normal', s.strong ? 'py-2 font-semibold text-foreground' : 'py-1 text-muted-foreground')}>{s.label}</th>
                <td className={cn('px-3 text-end tabular-nums whitespace-nowrap', s.strong ? 'py-2 font-semibold text-foreground' : 'py-1 text-foreground')}>{s.value}</td>
              </tr>
            ))}
          </tfoot>
        )}
      </table>
    </div>
  );
}

/**
 * A small round dot in a colour the data carries, like a calendar's or a
 * tag's colour. Only #rgb/#rrggbb values are used; anything else shows the
 * muted colour.
 */
export function ColorDot({ color, label }: { color?: string; label?: string }) {
  const safe = typeof color === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color) ? color : undefined;
  return (
    <span
      className={cn('bk inline-block h-2.5 w-2.5 shrink-0 rounded-full', !safe && 'bg-muted-foreground')}
      style={safe ? { backgroundColor: safe } : undefined}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
