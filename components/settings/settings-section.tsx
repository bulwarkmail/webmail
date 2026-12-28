'use client';

import './settings-search.css';
import { ReactNode, createContext, isValidElement, useContext, useEffect, useId, useState, useCallback, useMemo, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { OrgLockedNote } from './org-locked-note';
import { Check } from '@/components/icons';
import { cn } from '@/lib/cn';
import { TOUCH_HIT_AREA } from '@/components/ui/button';
import { TermInfo, type GlossaryId } from '@/components/ui/term';
import { useSettingsStore } from '@/stores/settings-store';
import { scrollBehavior } from '@/lib/reduced-motion';

/**
 * The Advanced switch. Rows and sections marked `advanced` render nothing
 * while it is off, but report themselves so the page can say how many it
 * hid. The provider wraps one settings page; without one (tests, plugin
 * previews) advanced rows simply show.
 *
 * A search result or link to one advanced row shows that row alone, once,
 * without turning the switch on (settings-p3-7): the page asks with a
 * `settings-reveal` event that says `advanced`. For a moment every advanced
 * block draws ("probe"), the target is looked up, and then only the blocks
 * it sits in stay (their `data-advanced-id`). Leaving the page forgets it:
 * the provider is mounted once per page.
 */
interface AdvancedSettingsContextValue {
  show: boolean;
  register: (id: string, hidden: boolean) => void;
  /** Advanced blocks shown as a one-off; "probe" while the target is looked for. */
  revealed: ReadonlySet<string> | 'probe' | null;
}
const AdvancedSettingsContext = createContext<AdvancedSettingsContextValue | null>(null);

/** What a page asks to see: a row by its search label, or a section by its id. */
export interface SettingsRevealRequest {
  label?: string;
  section?: string;
  /** The target is an advanced row: show it even with the switch off. */
  advanced?: boolean;
}

function findRevealTarget(request: SettingsRevealRequest): HTMLElement | null {
  if (request.section) return document.querySelector<HTMLElement>(`[data-settings-section="${request.section.replace(/"/g, '\\"')}"]`);
  if (request.label) return document.querySelector<HTMLElement>(`[data-search-label="${request.label.replace(/"/g, '\\"')}"]`);
  return null;
}

/** The advanced blocks an element sits in, itself included. */
function advancedBlocksOf(el: HTMLElement): Set<string> {
  const ids = new Set<string>();
  let at: HTMLElement | null = el.closest<HTMLElement>('[data-advanced-id]');
  while (at) {
    if (at.dataset.advancedId) ids.add(at.dataset.advancedId);
    at = at.parentElement?.closest<HTMLElement>('[data-advanced-id]') ?? null;
  }
  return ids;
}

/** How long a page may take to draw an advanced row it loads first. */
const REVEAL_WAIT_MS = 2000;

export function AdvancedSettingsProvider({ children }: { children: ReactNode }) {
  const show = useSettingsStore((s) => s.showAdvancedSettings);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [revealed, setRevealed] = useState<ReadonlySet<string> | 'probe' | null>(null);
  const [request, setRequest] = useState<SettingsRevealRequest | null>(null);
  const register = useCallback((id: string, isHidden: boolean) => {
    setHidden((prev) => {
      if (prev.has(id) === isHidden) return prev;
      const next = new Set(prev);
      if (isHidden) next.add(id); else next.delete(id);
      return next;
    });
  }, []);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<SettingsRevealRequest | null>).detail;
      if (!detail?.advanced || useSettingsStore.getState().showAdvancedSettings) return;
      // Already on screen: nothing to reveal.
      if (findRevealTarget(detail)) return;
      setRequest({ ...detail });
      setRevealed('probe');
    };
    window.addEventListener('settings-reveal', handler);
    return () => window.removeEventListener('settings-reveal', handler);
  }, []);

  // While probing, every advanced block draws: find the target, keep what holds it.
  useEffect(() => {
    if (revealed !== 'probe' || !request) return;
    const deadline = Date.now() + REVEAL_WAIT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const el = findRevealTarget(request);
      if (el) {
        setRevealed(advancedBlocksOf(el));
        setRequest(null);
        return;
      }
      if (Date.now() < deadline) timer = setTimeout(look, 80);
      else {
        setRevealed(null);
        setRequest(null);
      }
    };
    look();
    return () => { if (timer) clearTimeout(timer); };
  }, [revealed, request]);

  const value = useMemo(() => ({ show, register, revealed }), [show, register, revealed]);
  return (
    <AdvancedSettingsContext.Provider value={value}>
      {children}
      <HiddenAdvancedNotice count={hidden.size} />
    </AdvancedSettingsContext.Provider>
  );
}

/**
 * Whether an advanced block draws, and the attribute that marks it (so a
 * one-off reveal can tell which blocks hold its target). Registers it as
 * hidden while it doesn't draw. `revealed` is true while a search result
 * shows it as a one-off (or looks for its target).
 */
export function useAdvancedVisibility(advanced: boolean | undefined): { visible: boolean; revealed: boolean; marker: { 'data-advanced-id'?: string } } {
  const ctx = useContext(AdvancedSettingsContext);
  const id = useId();
  const revealedHere = ctx !== null && (ctx.revealed === 'probe' || (ctx.revealed !== null && ctx.revealed.has(id)));
  const hidden = Boolean(advanced) && ctx !== null && !ctx.show && !revealedHere;
  const register = ctx?.register;
  useEffect(() => {
    if (!register) return;
    register(id, hidden);
    return () => register(id, false);
  }, [register, id, hidden]);
  return { visible: !hidden, revealed: revealedHere, marker: advanced ? { 'data-advanced-id': id } : {} };
}

function HiddenAdvancedNotice({ count }: { count: number }) {
  const t = useTranslations('settings.advanced_switch');
  const updateSetting = useSettingsStore((s) => s.updateSetting);
  if (count === 0) return null;
  return (
    <div
      data-testid="settings-hidden-advanced"
      className="mt-6 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted-foreground"
    >
      {/* A plain line under the last row, not a box: it says what is left out. */}
      <span>{t('hidden_count', { count })}</span>
      <button
        type="button"
        onClick={() => updateSetting('showAdvancedSettings', true)}
        className="font-medium text-primary hover:underline"
      >
        {t('show')}
      </button>
    </div>
  );
}

/** The sidebar switch that reveals advanced rows and sections everywhere. */
export function AdvancedSettingsSwitch() {
  const t = useTranslations('settings.advanced_switch');
  const show = useSettingsStore((s) => s.showAdvancedSettings);
  const updateSetting = useSettingsStore((s) => s.updateSetting);
  const labelId = useId();
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
      <span id={labelId}>{t('label')}</span>
      <SettingLabelContext.Provider value={labelId}>
        <ToggleSwitch checked={show} onChange={(checked) => updateSetting('showAdvancedSettings', checked)} testId="settings-advanced-switch" />
      </SettingLabelContext.Provider>
    </div>
  );
}

/** Wraps a block that is not a SettingItem but should still hide with Advanced off. */
export function AdvancedOnly({ children }: { children: ReactNode }) {
  const { visible, marker } = useAdvancedVisibility(true);
  const show = useContext(AdvancedSettingsContext)?.show ?? true;
  if (!visible) return null;
  // Marked only while it is shown as a one-off, so the page's layout is as before otherwise.
  return show ? <>{children}</> : <div className="contents" {...marker}>{children}</div>;
}

const highlightTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/**
 * Scrolls the section with this id into view, if the open page has it, and
 * flashes the same halo a settings search result gets.
 */
export function scrollToSettingsSection(id: string, root: ParentNode = document): boolean {
  const el = root.querySelector<HTMLElement>(`[data-settings-section="${id.replace(/"/g, '\\"')}"]`);
  if (!el) return false;
  el.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  // Remove + reflow + add restarts the animation on a second click.
  clearTimeout(highlightTimers.get(el));
  el.classList.remove('settings-search-highlight');
  void el.offsetWidth;
  el.classList.add('settings-search-highlight');
  highlightTimers.set(el, setTimeout(() => {
    el.classList.remove('settings-search-highlight');
    highlightTimers.delete(el);
  }, 1800));
  return true;
}

/**
 * The jump row at the top of a page, in Settings and the admin console: the
 * names of its sections, read from the rendered ones so a page needs nothing
 * beyond giving its SettingsSections an id. Plain words in the page's own
 * column. Hidden while the page has fewer than two.
 */
export function SectionNav() {
  const ref = useRef<HTMLDivElement>(null);
  const [sections, setSections] = useState<{ id: string; title: string }[]>([]);

  useEffect(() => {
    const host = ref.current?.parentElement;
    if (!host) return;
    const collect = () => {
      const list = Array.from(host.querySelectorAll<HTMLElement>('[data-settings-section]'))
        // The section's own title, not the heading's text, which also holds
        // the Advanced badge ("Loading & searchAdvanced").
        .map((el) => ({ id: el.dataset.settingsSection ?? '', title: (el.dataset.searchLabel ?? el.querySelector('h3')?.textContent ?? '').trim() }))
        .filter((entry) => entry.id && entry.title);
      setSections((prev) => (
        prev.length === list.length && prev.every((p, i) => p.id === list[i].id && p.title === list[i].title) ? prev : list
      ));
    };
    collect();
    const observer = new MutationObserver(collect);
    observer.observe(host, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={ref} hidden={sections.length < 2} data-testid="settings-section-nav" data-section-nav="" className="flex flex-wrap gap-x-5 gap-y-1 mb-6">
      {sections.map((section) => (
        <button
          key={section.id}
          type="button"
          onClick={() => { if (ref.current?.parentElement) scrollToSettingsSection(section.id, ref.current.parentElement); }}
          className={cn('rounded-sm py-1 text-sm text-muted-foreground transition-colors hover:text-foreground', TOUCH_HIT_AREA)}
        >
          {section.title}
        </button>
      ))}
    </div>
  );
}

/** Small marker next to a label of a row that only shows with Advanced on. */
function AdvancedBadge() {
  const t = useTranslations('settings.advanced_switch');
  return (
    <span className="text-3xs px-1.5 py-0.5 rounded bg-accent text-accent-foreground font-medium">
      {t('badge')}
    </span>
  );
}

/**
 * Lets the controls inside a SettingItem borrow the row's visible label as
 * their accessible name. Without it a bare toggle announces as an unnamed
 * switch, since the row label is a <label> with nothing to point at (#722).
 */
const SettingLabelContext = createContext<string | undefined>(undefined);

interface SettingsSectionProps {
  title: string;
  description?: string;
  children: ReactNode;
  /** Hidden until the Advanced switch is on. */
  advanced?: boolean;
  /** Anchor for section deep links and the in-page jump row. */
  id?: string;
  /** A technical term in the title that gets an info button with its explanation. */
  term?: GlossaryId;
  /** The section's own action (Add address), at the end of the heading. */
  action?: ReactNode;
}

export function SettingsSection({ title, description, children, advanced, id, term, action }: SettingsSectionProps) {
  const { visible, marker } = useAdvancedVisibility(advanced);
  if (!visible) return null;
  return (
    <div data-search-label={title} data-settings-section={id} {...marker} className="space-y-4 scroll-mt-4">
      <div className={action ? "flex flex-wrap items-start justify-between gap-x-4 gap-y-3" : undefined}>
        <div className={action ? "min-w-[min(100%,20rem)] flex-1" : undefined}>
          <div className="flex items-center gap-2">
            <h3 className="text-lg font-medium text-foreground flex items-center gap-2">
              {title}
              {advanced && <AdvancedBadge />}
            </h3>
            {/* Beside the heading, so its name in the headings list stays the title. */}
            {term && <TermInfo id={term} />}
          </div>
          {description && (
            <p className="text-sm text-muted-foreground mt-1">{description}</p>
          )}
        </div>
        {action}
      </div>
      {/* Rows go by the width of the page and not of the window: it may stand in one half of it. */}
      <div className="@container space-y-4">{children}</div>
    </div>
  );
}

interface SettingItemProps {
  label: string;
  description?: ReactNode;
  children: ReactNode;
  locked?: boolean;
  /** Hidden until the Advanced switch is on. */
  advanced?: boolean;
  /** Indented under the row above it, for a sub-option of a toggle. */
  nested?: boolean;
  /**
   * A technical term in the label that gets an info button with its
   * explanation. The button sits beside the label, not inside it, so the
   * row's control keeps the label alone as its name.
   */
  term?: GlossaryId;
  /** Beside the label, after the term's button: an info button of the row's own. */
  info?: ReactNode;
}

/** A field that has a name of its own: aria-label, aria-labelledby or a <label>. */
function hasOwnName(el: HTMLElement): boolean {
  if (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')) return true;
  if (el.closest('label')) return true;
  return !!el.id && !!el.ownerDocument.querySelector(`label[for="${CSS.escape(el.id)}"]`);
}

export function SettingItem({ label, description, children, locked, advanced, nested, term, info }: SettingItemProps) {
  const labelId = useId();
  const { visible, marker } = useAdvancedVisibility(advanced);
  // A row with one text field, select or textarea and nothing naming it
  // (an <Input> dropped into the row) borrows the row's label, like the
  // toggles do through SettingLabelContext. Rows with several fields name
  // them one by one.
  const controlsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = controlsRef.current;
    if (!box) return;
    const fields = box.querySelectorAll<HTMLElement>('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), select, textarea');
    if (fields.length !== 1) return;
    const field = fields[0];
    if (!hasOwnName(field)) field.setAttribute('aria-labelledby', labelId);
  });
  if (!visible) return null;
  // A lone switch stays beside the label on a phone too, as on any phone's
  // settings; wider controls (selects, button rows) go under the text there.
  const inlineSwitch = isValidElement(children) && children.type === ToggleSwitch;
  return (
    <div
      data-search-label={label}
      data-setting-item=""
      {...marker}
      className={cn(
        // last:border-b-0, not last:border-0: a nested row that is the last
        // in its wrapper keeps its bar on the start side.
        "flex gap-2 sm:items-start sm:justify-between sm:gap-4 py-3 border-b border-border last:border-b-0",
        inlineSwitch ? "flex-row items-start justify-between gap-4" : "flex-col sm:flex-row @max-lg:flex-col @max-lg:items-start @max-lg:gap-2",
        nested && "ms-4 ps-3 border-s-2 border-s-border border-b-transparent py-2",
      )}
    >
      <div data-setting-label="" className="flex-1 min-w-0 sm:pe-4">
        <div className="flex items-center gap-1.5">
          <label id={labelId} className="text-sm font-medium text-foreground">{label}</label>
          {term && <TermInfo id={term} />}
          {info}
          {advanced && <AdvancedBadge />}
        </div>
        {description && (
          <p className="text-xs text-muted-foreground mt-1">{description}</p>
        )}
        {locked && <OrgLockedNote className="mt-1" />}
      </div>
      <SettingLabelContext.Provider value={labelId}>
        {/* The admin's value stays readable; inert keeps mouse and keyboard off it. */}
        <div ref={controlsRef} data-setting-control="" className={cn("flex-shrink-0 min-w-0 max-w-full sm:max-w-[70%] @max-lg:max-w-full wrap-anywhere", locked && "opacity-60")} inert={locked || undefined}>{children}</div>
      </SettingLabelContext.Provider>
    </div>
  );
}

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** Overrides the enclosing SettingItem label as the accessible name. */
  ariaLabel?: string;
  /** Test hook (data-testid) for integration tests. */
  testId?: string;
}

export function ToggleSwitch({ checked, onChange, disabled, ariaLabel, testId }: ToggleSwitchProps) {
  const labelledBy = useContext(SettingLabelContext);
  return (
    <button
      type="button"
      role="switch"
      data-testid={testId}
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabel ? undefined : labelledBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-150',
        // 44px to hit on a touch screen, drawn the same size (R1).
        TOUCH_HIT_AREA,
        // Off: an outlined track and a grey knob, 3:1 against the page in
        // both schemes (a light track with a white knob was ~1.1:1). The
        // ring is inset, so the on state keeps its size and look.
        checked ? 'bg-primary' : 'bg-muted ring-1 ring-inset ring-muted-foreground',
        disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
      )}
    >
      <span
        className={cn(
          'inline-block h-4 w-4 transform rounded-full transition-transform duration-150',
          checked ? 'bg-background ltr:translate-x-6 rtl:-translate-x-6' : 'bg-muted-foreground ltr:translate-x-1 rtl:-translate-x-1'
        )}
      />
    </button>
  );
}

interface CheckboxRowProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Between the box and the text: the folder's icon. */
  icon?: ReactNode;
  children: ReactNode;
}

/** One line of a list to pick several from: folders, shared mailboxes. */
export function CheckboxRow({ checked, onChange, icon, children }: CheckboxRowProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="w-full flex items-center gap-2.5 py-1.5 px-2 rounded-md hover:bg-muted/50 text-start"
    >
      <span className={cn(
        "flex items-center justify-center w-4 h-4 rounded border flex-shrink-0 transition-colors",
        checked ? "bg-primary border-primary text-primary-foreground" : "border-muted-foreground/50 bg-background"
      )}>
        {checked && <Check className="w-3 h-3" />}
      </span>
      {icon}
      <span className="text-sm text-foreground truncate">{children}</span>
    </button>
  );
}

interface RadioGroupProps {
  value: string;
  onChange: (value: string) => void;
  /** `disabled`: can't be picked now, `title` says why. */
  options: { value: string; label: string; disabled?: boolean; title?: string }[];
}

export function RadioGroup({ value, onChange, options }: RadioGroupProps) {
  const labelledBy = useContext(SettingLabelContext);
  return (
    <div data-segments="" className="flex flex-wrap gap-1.5" role="group" aria-labelledby={labelledBy}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          // Read by useOptionPreview, which draws the option under the pointer.
          data-option-value={option.value}
          aria-disabled={option.disabled || undefined}
          title={option.title}
          onClick={() => { if (!option.disabled) onChange(option.value); }}
          className={cn(
            'px-3 py-1.5 text-xs rounded-md transition-colors duration-150',
            value === option.value
              ? 'bg-primary text-primary-foreground font-medium'
              : 'bg-muted hover:bg-accent text-foreground',
            option.disabled && 'cursor-not-allowed opacity-60',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
}

// The thin chevron the searchable pickers (language, time zone) draw, so a
// page's dropdowns look alike instead of mixing in the system's arrow. One
// mid grey reads on the light and the dark field.
const SELECT_CHEVRON = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238b95a5' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 9l6 6l6 -6'/%3E%3C/svg%3E")`;

export function Select({ value, onChange, options, disabled, className, ariaLabel }: SelectProps) {
  const labelledBy = useContext(SettingLabelContext);
  return (
    <select
      data-field=""
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabel ? undefined : labelledBy}
      dir="auto"
      style={{ backgroundImage: SELECT_CHEVRON }}
      className={cn(
        "max-w-full px-3 py-1.5 text-sm rounded-md bg-muted border border-border text-foreground focus:outline-hidden transition-colors duration-150 pointer-coarse:min-h-11",
        "appearance-none bg-no-repeat bg-size-[1rem] bg-position-[right_0.5rem_center] rtl:bg-position-[left_0.5rem_center]",
        disabled ? "opacity-60 cursor-not-allowed" : "cursor-pointer hover:border-muted-foreground",
        className,
        // Room for the chevron, after className so a caller's px-* keeps it.
        "pe-8",
      )}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
