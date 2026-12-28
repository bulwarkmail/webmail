'use client';

// Host-rendered modal for plugin-requested confirm/alert/prompt dialogs.
// Subscribes to the host-dialog queue and renders the head request, one at
// a time. Closing the modal advances the queue. Prompts collect one or more
// (optionally masked) fields so plugins never fall back to `window.prompt`,
// which the sandbox blocks.
//
// They look like the app's own dialogs: a custom dialog (api.ui.openDialog)
// is the filter editor's layout, with the plugin's buttons (kit
// DialogButtons) drawn by the host in its footer; confirm, alert and prompt
// are the app's ConfirmDialog and PromptDialog. A custom dialog opened with
// `anchor: 'trigger'` is a popover beside the control the user clicked
// (dialog-anchor.ts), `anchor: 'frame'` one beside the plugin frame that
// opened it (a rail button), with a one-line header naming the plugin. `fill: true`
// gives either form a fixed height the plugin's frame fills (a chat), so an
// anchored, filled dialog is a tall popover beside the control.
//
// In the desktop app a confirm or alert is a window of its own instead, but for
// the host's guarded questions
// (lib/desktop/dialog-window.ts), with the same parts: the title, the
// "From the plugin" line, the ⋮ menu and the buttons. A prompt is the page's
// own card in a window of its own (dialog-surface.tsx). Custom dialogs stay
// over the page: the plugin's frame talks to the page's window, and in
// another window its messages would go to that window instead.

import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { cancelForPlugin, head, overlay, resolveDialog, subscribe, type DialogRequest, type PromptVerdict } from '@/lib/plugin-sandbox/host-dialog';
import { placePopover, POPOVER_MARGIN, trackTriggers, type AnchorRect, type PopoverSide } from '@/lib/plugin-sandbox/dialog-anchor';
import type { DialogButtonSpec } from '@/lib/plugin-sandbox/ui-kit/dialog-buttons';
import { usePluginStore } from '@/stores/plugin-store';
import { useFocusTrap } from '@/hooks/use-focus-trap';
import { toast } from '@/stores/toast-store';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Loader2, Puzzle, X } from '@/components/icons';
import { NamedIcon } from '@/components/icons/use-named-icon';
import { pluginDeviceType, useUIStore } from '@/stores/ui-store';
import { useDeviceDetection } from '@/hooks/use-media-query';
import { useCloseOnBack } from '@/hooks/use-close-on-back';
import { useAnswerGuard } from '@/hooks/use-answer-guard';
import { isOnTop } from '@/lib/on-top';
import { PluginDialogMenu } from './plugin-dialog-menu';
import { FocusGuardEnd, FocusGuardStart } from './frame-focus-guards';
import { PluginPhoneViewHost } from './plugin-phone-view-host';
import { cn } from '@/lib/cn';
import { askInWindow, dialogWindowsAvailable } from '@/lib/desktop/dialog-window';
import { DialogSurfacePortal, useDialogSurface } from '@/components/ui/dialog-surface';
import { PluginIframeSlot } from './plugin-iframe-slot';
import type { SlotName } from '@/lib/plugin-types';
import { displayNameById, usePluginDisplayName } from '@/lib/plugin-sandbox/plugin-display';
import { Spinner } from '@/components/ui/spinner';

/** How long a custom dialog's body stays empty before the spinner shows: a quick frame comes without one. */
const FRAME_WAIT_SPINNER_MS = 150;
/** The body's height while the frame starts, so the sheet doesn't open as a title bar and then jump. */
const FRAME_WAIT_MIN_HEIGHT = 160;

/**
 * How many ** delimiters a message's bold runs use at most (an even number,
 * so the text after them is plain). The rest shows as written, ** and all:
 * one element per run would let a message of nothing but ** fill the page
 * with elements.
 */
const MAX_BOLD_DELIMITERS = 64;

// Lightweight **bold** support in plugin dialog messages. Everything else is
// rendered literally (newlines come from the parent's white-space: pre-wrap).
// Splitting on the ** delimiter yields alternating plain/bold segments (odd
// indices are bold), up to MAX_BOLD_DELIMITERS of them.
function renderMessage(message?: string): React.ReactNode {
  if (!message) return null;
  const segments: string[] = [];
  let from = 0;
  while (segments.length < MAX_BOLD_DELIMITERS) {
    const at = message.indexOf('**', from);
    if (at < 0) break;
    segments.push(message.slice(from, at));
    from = at + 2;
  }
  segments.push(message.slice(from));
  return segments.map((seg, i) =>
    i % 2 === 1
      ? <strong key={i}>{seg}</strong>
      : <React.Fragment key={i}>{seg}</React.Fragment>,
  );
}

export function PluginDialogHost(): React.JSX.Element | null {
  // The device type plugins see (and the host's phone forms below) comes from the UI store,
  // which only the mail view kept in step with the window: a page opened straight
  // into Calendar, Contacts, Files or Settings counted as a desktop on a phone. This
  // host is on every page.
  useDeviceDetection();
  const base = useSyncExternalStore(subscribe, head, () => null);
  const top = useSyncExternalStore(subscribe, overlay, () => null);
  const t = useTranslations('plugins.dialog');

  // What the user clicked last, for a dialog that opens beside it.
  useEffect(() => trackTriggers(), []);

  // Say so when a plugin was turned off for failing; otherwise it just
  // stops working with no hint why.
  useEffect(() => {
    const onDisabled = (e: Event) => {
      const id = (e as CustomEvent<{ pluginId: string }>).detail?.pluginId;
      const name = (id && displayNameById(id)) || id;
      if (id) toast.warning(t('toast_auto_disabled', { name }));
    };
    window.addEventListener('plugin:auto-disabled', onDisabled);
    return () => window.removeEventListener('plugin:auto-disabled', onDisabled);
  }, [t]);

  return (
    <>
      {/* Plugin panels over the whole screen on a phone; a plugin's dialog stands above them. */}
      <PluginPhoneViewHost />
      {base && (inWindow(base)
        ? <PluginDialogWindow key={base.id} current={base} layer={top ? 'below' : 'only'} />
        : <PluginDialogView key={base.id} current={base} layer={top ? 'below' : 'only'} />)}
      {top && (inWindow(top)
        ? <PluginDialogWindow key={top.id} current={top} layer="above" />
        : <PluginDialogView key={top.id} current={top} layer="above" />)}
    </>
  );
}

/** A confirm or alert, in the desktop app: a window of its own. */
function inWindow(request: DialogRequest): boolean {
  // A list, a checkbox or a link are drawn in the page; the window takes text and buttons only.
  // So is a guarded question, whose keys and presses the page has to hold.
  const structured = !!(request.items?.length || request.detail || request.checkbox || request.link || request.sections?.length);
  return (request.kind === 'confirm' || request.kind === 'alert') && !structured && !request.guarded && dialogWindowsAvailable();
}

const TURN_OFF = 'turn-off';

/**
 * A plugin's confirm or alert in a window of the app's own. The host names the plugin
 * in the window's own line, which the plugin's text can't change, and the ⋮ menu
 * still turns it off. If the shell refuses, the dialog is drawn in the page.
 */
function PluginDialogWindow({ current, layer }: { current: DialogRequest; layer: 'only' | 'below' | 'above' }): React.JSX.Element | null {
  const t = useTranslations('plugins.dialog');
  const pluginName = usePluginDisplayName(current.pluginId);
  const disablePlugin = usePluginStore((s) => s.disablePlugin);
  const [refused, setRefused] = useState(false);
  const name = pluginName ?? current.pluginId;

  useEffect(() => {
    if (refused) return;
    const confirm = current.kind === 'confirm';
    const okLabel = current.confirmLabel ?? (confirm ? t('confirm') : t('ok'));
    const buttons = confirm
      ? [{ label: current.cancelLabel ?? t('cancel'), variant: 'secondary' as const }, { label: okLabel, variant: current.danger ? 'destructive' as const : 'primary' as const }]
      : [{ label: okLabel, variant: 'primary' as const }];
    const yes = buttons.length - 1;
    const asked = askInWindow({
      title: current.title || name,
      message: current.message,
      boldMarks: true,
      source: t('from_plugin', { name }),
      buttons,
      // As in the page: a destructive confirm only says yes from its own button.
      defaultIndex: confirm && current.danger ? 0 : yes,
      menu: { label: t('plugin_menu', { name }), items: [{ id: TURN_OFF, label: t('turn_off', { name }), destructive: true }] },
    });
    if (!asked) return;
    let live = true;
    void asked.answer.then((answer) => {
      if (!live) return;
      live = false;
      if (answer === 'failed') {
        setRefused(true);
      } else if (answer && 'menu' in answer && answer.menu === TURN_OFF) {
        cancelForPlugin(current.pluginId);
        disablePlugin(current.pluginId);
      } else {
        resolveDialog(current.id, Boolean(answer && 'button' in answer && answer.button === yes));
      }
    });
    return () => {
      if (!live) return;
      live = false;
      asked.cancel();
    };
  }, [current, name, refused, t, disablePlugin]);

  return refused ? <PluginDialogView current={current} layer={layer} /> : null;
}

/** Keys that move the focus or press what has it: after one, a dialog's frame no longer takes the focus by itself. */
const MOVING_KEYS = new Set(['Tab', 'Enter', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

const DIALOG_BUTTON_VARIANT = { primary: 'default', secondary: 'outline', ghost: 'ghost', destructive: 'destructive' } as const;
const DIALOG_BUTTON_ID_RE = /^[A-Za-z0-9._-]{1,40}$/;
export const MAX_DIALOG_BUTTONS = 4;

/** The buttons a plugin dialog asked for (kit DialogButtons), checked. */
export function readDialogButtons(value: unknown): DialogButtonSpec[] {
  if (!Array.isArray(value)) return [];
  const out: DialogButtonSpec[] = [];
  for (const raw of value.slice(0, MAX_DIALOG_BUTTONS)) {
    if (!raw || typeof raw !== 'object') continue;
    const b = raw as Record<string, unknown>;
    if (typeof b.id !== 'string' || !DIALOG_BUTTON_ID_RE.test(b.id)) continue;
    if (typeof b.label !== 'string') continue;
    // eslint-disable-next-line no-control-regex -- one line of text
    const label = b.label.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 40);
    if (!label) continue;
    const variant = b.variant === 'secondary' || b.variant === 'ghost' || b.variant === 'destructive' ? b.variant : 'primary';
    const icon = typeof b.icon === 'string' && /^[A-Za-z0-9:-]{1,48}$/.test(b.icon) ? b.icon : undefined;
    out.push({
      id: b.id, label, variant,
      ...(b.disabled === true ? { disabled: true } : {}),
      ...(b.busy === true ? { busy: true } : {}),
      ...(icon ? { icon } : {}),
    });
  }
  return out;
}

/**
 * One plugin dialog. `below`: a custom dialog with a confirm or prompt of
 * the same plugin open on top of it; it stays mounted but takes no keys.
 */
function PluginDialogView({ current, layer }: { current: DialogRequest; layer: 'only' | 'below' | 'above' }): React.JSX.Element | null {
  const t = useTranslations('plugins.dialog');
  const tCommon = useTranslations('common');
  const titleId = useId();
  const pluginName = usePluginDisplayName(current.pluginId);
  const disablePlugin = usePluginStore((s) => s.disablePlugin);
  const resolveThis = (result: unknown) => resolveDialog(current.id, result);

  const isPrompt = current.kind === 'prompt';
  const fields = useMemo(() => (isPrompt ? current.fields ?? [] : []), [isPrompt, current]);
  const hasPassword = fields.some((f) => f.type === 'password');

  // Field values for a prompt, re-initialised whenever a new dialog surfaces.
  const [values, setValues] = useState<Record<string, string>>({});
  useEffect(() => {
    const init: Record<string, string> = {};
    for (const f of current.fields ?? []) init[f.name] = '';
    setValues(init);
  }, [current]);

  // Footer buttons of a custom dialog: the plugin declares them, the host
  // draws them and passes each click back as `dialogButtonClick` ({ id, n }).
  const [buttons, setButtons] = useState<DialogButtonSpec[]>([]);
  const viewportHeight = useVisibleHeight(current.kind === 'custom' && current.fill === true);
  const [buttonClick, setButtonClick] = useState<{ id: string; n: number }>({ id: '', n: 0 });
  const setDialogButtons = useCallback((value: unknown) => { setButtons(readDialogButtons(value)); }, []);
  const pressButton = (id: string) => setButtonClick((c) => ({ id, n: c.n + 1 }));

  // The custom slot's onResult answers its own dialog only; a stray second
  // call after it closed must not resolve the next one in the queue.
  const customProps = useMemo(() => {
    if (current.kind !== 'custom') return undefined;
    const id = current.id;
    return {
      ...(current.extraProps ?? {}),
      onResult: (value: unknown) => resolveDialog(id, value),
      setDialogButtons,
      dialogButtonClick: buttonClick,
    };
  }, [current, setDialogButtons, buttonClick]);

  // A confirm's or alert's checkbox; the answer then carries its state.
  const [checked, setChecked] = useState(false);
  useEffect(() => { setChecked(current.checkbox?.checked === true); }, [current]);

  // A custom dialog's frame stays hidden until it has drawn (plugin-iframe-slot.tsx).
  // Meanwhile the body shows the app's spinner, after a moment, at a height
  // that keeps the sheet from jumping when the content comes.
  // Settled: the frame has drawn, or it failed and the slot shows its line.
  const [frameSettled, setFrameSettled] = useState(false);
  const [slowStart, setSlowStart] = useState(false);
  const frameSettles = useCallback(() => setFrameSettled(true), []);
  useEffect(() => {
    setFrameSettled(false);
    setSlowStart(false);
    if (current.kind !== 'custom') return;
    const timer = setTimeout(() => setSlowStart(true), FRAME_WAIT_SPINNER_MS);
    return () => clearTimeout(timer);
  }, [current.id, current.kind]);
  const answer = (yes: boolean) => (current.checkbox ? { confirmed: yes, checked } : yes);

  // What the plugin's validator said about the prompt's values, and whether it is still checking.
  const [verdict, setVerdict] = useState<PromptVerdict>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => { setVerdict(null); setChecking(false); }, [current]);

  const canSubmit = !checking && fields.every((f) => !f.required || (values[f.name] ?? '').length > 0);

  const cancel = () => resolveThis(current.kind === 'prompt' || current.kind === 'custom' ? null : answer(false));
  const submitPrompt = async () => {
    if (!canSubmit) return;
    const validate = current.validate;
    if (!validate) { resolveThis(values); return; }
    setChecking(true);
    setVerdict(null);
    let result: PromptVerdict;
    try {
      result = await validate({ ...values });
    } catch {
      result = t('validate_failed');
    }
    setChecking(false);
    if (result) setVerdict(result);
    else resolveThis(values);
  };
  const turnOff = () => {
    const id = current.pluginId;
    cancelForPlugin(id);
    disablePlugin(id);
  };

  // A prompt in the desktop app: a window of its own.
  const surface = useDialogSurface(current.kind === 'prompt' && layer !== 'below', { title: current.title ?? '', onClose: () => cancel() });
  const surfaceDoc = surface.mode === 'window' ? surface.surface.doc : null;

  useEffect(() => {
    if (layer === 'below') return;
    function onKey(e: KeyboardEvent) {
      // A guarded question behind another dialog leaves that one its keys.
      if (current.guarded && panelRef.current && !isOnTop(panelRef.current)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        // This closes the dialog and nothing else: an event popover behind it
        // listens for Escape on the window.
        e.stopPropagation();
        cancel();
      } else if (e.key === 'Enter' && (current.kind === 'confirm' || current.kind === 'alert')) {
        // For prompts, Enter is handled by the form (so it respects required
        // validation and works from within an input); confirm/alert accept.
        // Custom dialogs resolve only via their own onResult callback or the
        // host's X/Escape - an Enter press has no defined meaning for them.
        // On a button Enter is that button's: Cancel must not answer yes. And
        // a destructive or guarded confirm only says yes from its own button.
        if ((e.target as Element | null)?.closest?.('button, input, a') || current.danger || current.guarded) return;
        e.preventDefault();
        resolveThis(answer(true));
      }
    }
    const doc = surfaceDoc ?? document;
    doc.addEventListener('keydown', onKey, true);
    return () => doc.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, layer, canSubmit, values, surfaceDoc, checked]);

  // Tab stays in the dialog and the focus goes back to what opened it. The
  // first field of a prompt takes the focus, a confirm's safe button (Cancel
  // when it is destructive or guarded), else the first control. A dialog under another
  // one lets go. Escape is the listener above.
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useFocusTrap({
    isActive: layer !== 'below' && surface.mode !== 'pending',
    waitUntilOnTop: current.guarded,
    restoreFocus: true,
    initialFocus: () => {
      if (current.kind === 'prompt') return panelRef.current?.querySelector<HTMLElement>('input');
      if (current.kind === 'confirm' && (current.danger || current.guarded)) return cancelButtonRef.current;
      if (current.kind === 'confirm' || current.kind === 'alert') return confirmButtonRef.current;
      // A custom dialog: its first host control (the plugin menu), not the focus guard before it.
      const panel = panelRef.current;
      return panel?.querySelector<HTMLElement>('button:not(:disabled)') ?? undefined;
    },
  });

  useAnswerGuard(current.guarded && surface.mode !== 'pending' ? current.id : null, panelRef);

  // A custom dialog's frame takes the focus once it has started (0025), so
  // what is typed after the key or click that opened the dialog reaches the
  // field the plugin focuses. Until then the focus is where the trap put it
  // (the first control, the plugin menu). Not for a dialog under another one,
  // and not once the user has moved the focus in the dialog meanwhile (a
  // click, Tab, Enter or Space, an arrow key).
  const movedRef = useRef(false);
  const layerRef = useRef(layer);
  layerRef.current = layer;
  useEffect(() => { movedRef.current = false; }, [current]);
  const noteMove = (e: React.KeyboardEvent | React.MouseEvent) => {
    if (e.type === 'mousedown' || MOVING_KEYS.has((e as React.KeyboardEvent).key)) movedRef.current = true;
  };
  const frameTakesFocus = useCallback(() => {
    const panel = panelRef.current;
    if (!panel || layerRef.current === 'below' || movedRef.current) return false;
    const active = panel.ownerDocument.activeElement;
    return !active || active === panel.ownerDocument.body || panel.contains(active);
  }, [panelRef]);

  const anchor = current.kind === 'custom' ? current.anchor : undefined;
  const side = current.kind === 'custom' ? current.anchorSide : undefined;
  // On a phone: a sheet from the bottom (confirm, alert, prompt, a popover)
  // or a full-screen view (a custom dialog), never a fixed plugin width; it
  // stands on the keyboard, and Back or a swipe down closes it.
  const phone = useUIStore(pluginDeviceType) === 'mobile' && surface.mode !== 'window';
  const place = usePopoverPlace(phone ? undefined : anchor, side, panelRef);
  const keyboardInset = useKeyboardInset(phone);
  const drag = useSheetDrag(() => cancel());
  useCloseOnBack({ onBack: () => cancel(), active: phone });

  if (surface.mode === 'pending') return null;
  const inWindow = surface.mode === 'window';

  const name = pluginName ?? current.pluginId;
  // Several plugins' confirms during one send, as one dialog (host-dialog.ts gatherConfirms):
  // the title and buttons are the host's, each section names its plugin.
  const together = !!current.sections?.length;
  const confirmLabel = current.confirmLabel ?? (together ? t('together_send') : current.kind === 'alert' ? t('ok') : current.kind === 'prompt' ? t('submit') : t('confirm'));
  const cancelLabel = current.cancelLabel ?? t('cancel');
  const custom = current.kind === 'custom';
  const fill = custom && current.fill === true;
  // A filled dialog is as tall as the visible window lets it be (a phone's
  // keyboard takes its share), centred or as a popover alike.
  const fillHeight = Math.min(640, Math.round(viewportHeight * 0.9) - 16);

  // Plugins choose the title, however long: it scrolls within its own part of
  // the dialog, so it can't push the line below and the buttons out of it.
  const titleClass = 'max-h-[30vh] overflow-y-auto text-lg font-semibold text-foreground [overflow-wrap:anywhere]';
  // Who is asking, under the title: plugins choose the title and message, so
  // the host names the plugin in a place the plugin can't change.
  const attribution = together ? null : (
    <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground" data-plugin-dialog-source="">
      <Puzzle className="h-3 w-3 flex-shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{t('from_plugin', { name })}</span>
    </p>
  );
  const sections = together ? (
    <div className="mb-4 flex flex-col gap-5 text-sm" data-plugin-dialog-sections="">
      {current.sections!.map((section) => (
        <section key={section.pluginId} data-plugin-dialog-section={section.pluginId} className="flex flex-col gap-1.5">
          <p className="flex items-center gap-1 text-xs text-muted-foreground" data-plugin-dialog-source="">
            <Puzzle className="h-3 w-3 flex-shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">{t('from_plugin', { name: displayNameById(section.pluginId) ?? section.pluginId })}</span>
          </p>
          {section.title && <h3 className="font-medium text-foreground [overflow-wrap:anywhere]">{section.title}</h3>}
          {section.message && <p className="whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{renderMessage(section.message)}</p>}
          {section.items && section.items.length > 0 && (
            <ul className="flex flex-col gap-1 text-foreground [overflow-wrap:anywhere]">
              {section.items.map((item, i) => <li key={i}>{item}</li>)}
            </ul>
          )}
          {section.detail && <p className="whitespace-pre-wrap text-xs text-muted-foreground [overflow-wrap:anywhere]">{section.detail}</p>}
        </section>
      ))}
    </div>
  ) : null;
  const message = current.message ? (
    <p className="mb-4 whitespace-pre-wrap text-sm text-muted-foreground [overflow-wrap:anywhere]">
      {renderMessage(current.message)}
    </p>
  ) : null;
  // A confirm's or alert's list, second paragraph and link (ui.confirm `items`, `detail`, `link`).
  const structured = together ? sections : !custom && (current.items?.length || current.detail || current.link) ? (
    <div className="mb-4 flex flex-col gap-3 text-sm" data-plugin-dialog-structured="">
      {current.items && current.items.length > 0 && (
        <ul className="flex flex-col gap-1 text-foreground [overflow-wrap:anywhere]" data-plugin-dialog-items="">
          {current.items.map((item, i) => <li key={i}>{item}</li>)}
        </ul>
      )}
      {current.detail && <p className="whitespace-pre-wrap text-xs text-muted-foreground [overflow-wrap:anywhere]">{current.detail}</p>}
      {current.link && (
        <button
          type="button"
          className="self-start text-start text-primary underline underline-offset-2 [overflow-wrap:anywhere]"
          title={current.link.url}
          onClick={() => current.link?.open()}
        >
          {current.link.label}
        </button>
      )}
    </div>
  ) : null;
  const checkbox = current.checkbox && !custom ? (
    <label className="flex items-center gap-2 px-6 pb-3 text-sm text-foreground" data-plugin-dialog-checkbox="">
      <input type="checkbox" className="h-4 w-4" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
      <span className="[overflow-wrap:anywhere]">{current.checkbox.label}</span>
    </label>
  ) : null;
  const fieldError = (name: string): string | null => (verdict && typeof verdict === 'object' ? verdict[name] ?? null : null);

  const footer = buttons.length > 0 && (
    <div
      className={cn(
        'flex flex-wrap items-center justify-end gap-2 border-t border-border',
        // On a phone at the bottom of the sheet, side by side and 44 px high, in reach of a thumb.
        phone ? 'px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]' : anchor ? 'px-3 py-2' : 'px-6 py-4',
      )}
      data-plugin-dialog-buttons=""
    >
      {buttons.map((b) => (
        <Button
          key={b.id}
          type="button"
          variant={DIALOG_BUTTON_VARIANT[b.variant ?? 'primary']}
          size={phone ? 'lg' : anchor ? 'sm' : undefined}
          disabled={b.disabled || b.busy}
          aria-busy={b.busy || undefined}
          className={cn('gap-1.5', phone && 'min-w-[7rem] grow basis-auto whitespace-nowrap px-4')}
          onClick={() => pressButton(b.id)}
        >
          {b.busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <NamedIcon name={b.icon} className="w-4 h-4" aria-hidden="true" />}
          {b.label}
        </Button>
      ))}
    </div>
  );
  const frame = (
    <div
      className={cn('relative', fill && 'flex min-h-0 flex-1 flex-col')}
      style={frameSettled ? undefined : { minHeight: FRAME_WAIT_MIN_HEIGHT }}
      aria-busy={frameSettled ? undefined : true}
    >
      <PluginIframeSlot
        pluginId={current.pluginId}
        slot={(current.slot ?? 'plugin-dialog') as SlotName}
        extraProps={customProps}
        fill={fill}
        takeFocus={frameTakesFocus}
        onShownChange={frameSettles}
      />
      {!frameSettled && slowStart && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center" data-plugin-dialog-waiting="">
          <Spinner label={tCommon('loading')} />
        </div>
      )}
    </div>
  );

  // A prompt's fields, its validator's message and the password note.
  const promptFields = (
    <div className="mb-6 flex flex-col gap-4">
      {fields.map((f) => (
        <label key={f.name} className="block">
          <span className="text-sm font-medium mb-1 block text-foreground">
            {f.label}{f.required && <span className="text-destructive" aria-hidden="true"> *</span>}
          </span>
          <Input
            type={f.type === 'password' ? 'password' : 'text'}
            value={values[f.name] ?? ''}
            placeholder={f.placeholder}
            aria-required={f.required || undefined}
            aria-invalid={fieldError(f.name) ? true : undefined}
            aria-describedby={fieldError(f.name) ? `${titleId}-err-${f.name}` : undefined}
            autoComplete={f.type === 'password' ? 'off' : undefined}
            onChange={(e) => {
              setValues((v) => ({ ...v, [f.name]: e.target.value }));
              if (verdict) setVerdict(null);
            }}
          />
          {fieldError(f.name) && (
            <span id={`${titleId}-err-${f.name}`} role="alert" className="mt-1 block text-xs text-destructive">{fieldError(f.name)}</span>
          )}
        </label>
      ))}
      {typeof verdict === 'string' && (
        <p role="alert" className="text-sm text-destructive" data-plugin-dialog-error="">{verdict}</p>
      )}
      {hasPassword && (
        <p className="rounded-md bg-warning/10 px-3 py-2 text-xs text-foreground">{t('password_note', { name })}</p>
      )}
    </div>
  );

  if (phone) {
    // A custom dialog fills the screen, as the app's own large dialogs do on
    // a phone; the rest is a sheet from the bottom that grows with its
    // content. Either stands on the keyboard.
    const full = custom && !anchor;
    // As wide as its label and sharing the rest of the row; a label too long for the row puts its button on a line of its own.
    const phoneButton = 'h-11 min-w-[7rem] grow basis-auto whitespace-nowrap';
    const handle = !full && (
      <div
        {...drag.handlers}
        aria-hidden="true"
        className="flex h-6 shrink-0 cursor-grab touch-none items-center justify-center"
        data-plugin-dialog-handle=""
      >
        <span className="h-1 w-10 rounded-full bg-muted-foreground/40" />
      </div>
    );
    const header = custom ? (
      <div
        {...(full ? {} : drag.handlers)}
        className={cn('flex shrink-0 items-center gap-1 border-b border-border ps-4 pe-1', full ? 'min-h-14 py-1' : 'touch-none pb-1')}
        data-plugin-dialog-header=""
      >
        <div className="min-w-0 flex-1 pe-1">
          <h2 id={titleId} className={cn(titleClass, 'text-base')}>{current.title || name}</h2>
          {attribution}
        </div>
        <PluginDialogMenu name={name} onTurnOff={turnOff} size="touch" />
        <IconButton size="icon-lg" label={t('close')} onClick={cancel}>
          <X />
        </IconButton>
      </div>
    ) : (
      <div className="flex shrink-0 items-start gap-1 ps-4 pe-1" data-plugin-dialog-header="">
        <div className="min-w-0 flex-1 pe-1 pt-1">
          <h2 id={titleId} className={titleClass}>{current.title || (together ? t('together_title') : '')}</h2>
          {attribution}
        </div>
        {!together && <PluginDialogMenu name={name} onTurnOff={turnOff} size="touch" />}
      </div>
    );
    const sheetButtonRow = 'flex shrink-0 flex-wrap gap-2 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]';
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-hidden={layer === 'below' ? true : undefined}
        className={cn(
          'fixed inset-0 flex flex-col justify-end',
          layer === 'above' ? 'z-[100001] bg-black/30' : 'z-[100000] bg-black/50 animate-in fade-in duration-150',
        )}
        style={keyboardInset ? { paddingBottom: keyboardInset } : undefined}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) cancel();
        }}
        data-plugin-dialog-layer=""
        data-plugin-dialog-sheet={full ? 'full' : 'sheet'}
      >
        <div
          ref={panelRef}
          className={cn(
            'flex w-full flex-col overflow-hidden bg-background text-foreground',
            full
              ? 'h-full pt-[var(--app-top-inset)]'
              : 'max-h-[calc(100%-0.75rem-var(--app-top-inset))] rounded-t-xl border-t border-border transition-transform animate-in slide-in-from-bottom-4 duration-200',
          )}
          style={drag.style}
          data-plugin-dialog={current.pluginId}
          {...(anchor ? { 'data-plugin-dialog-popover': '' } : {})}
          onKeyDownCapture={custom ? noteMove : undefined}
          onMouseDownCapture={custom ? noteMove : undefined}
          // A host field the keyboard came up for stays in view above it.
          onFocusCapture={(e) => {
            const el = e.target as HTMLElement;
            if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') setTimeout(() => el.scrollIntoView?.({ block: 'nearest' }), 300);
          }}
        >
          <FocusGuardStart containerRef={panelRef} />
          {handle}
          {header}
          {custom ? (
            <>
              <div className={cn('min-h-0 flex-1 px-4 py-3 overflow-y-auto', (fill || full) && 'flex flex-col')}>
                {message}
                {frame}
              </div>
              {footer}
            </>
          ) : isPrompt ? (
            <form onSubmit={(e) => { e.preventDefault(); void submitPrompt(); }} className="flex min-h-0 flex-1 flex-col" aria-busy={checking || undefined}>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3" tabIndex={message ? 0 : undefined}>
                {message}
                {promptFields}
              </div>
              <div className={sheetButtonRow}>
                <Button type="button" variant="outline" className={phoneButton} onClick={cancel}>{cancelLabel}</Button>
                <Button type="submit" disabled={!canSubmit} aria-busy={checking || undefined} className={cn(phoneButton, 'gap-1.5')}>
                  {checking && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  {confirmLabel}
                </Button>
              </div>
            </form>
          ) : (
            <>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3" tabIndex={message || structured ? 0 : undefined}>{message}{structured}</div>
              {checkbox && <div className="-mx-2">{checkbox}</div>}
              <div className={sheetButtonRow}>
                {current.kind === 'confirm' && (
                  <Button ref={cancelButtonRef} type="button" variant="outline" className={phoneButton} onClick={cancel}>{cancelLabel}</Button>
                )}
                <Button
                  ref={confirmButtonRef}
                  type="button"
                  variant={current.danger ? 'destructive' : 'default'}
                  className={phoneButton}
                  onClick={() => resolveThis(answer(true))}
                >
                  {confirmLabel}
                </Button>
              </div>
            </>
          )}
          <FocusGuardEnd containerRef={panelRef} />
        </div>
      </div>
    );
  }

  // Beside the control the user clicked: no backdrop, no big header. The
  // plugin is still named in the host's own line, with the way to turn it
  // off; a click outside or Escape closes it as the dialog's X does.
  if (anchor) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-hidden={layer === 'below' ? true : undefined}
        className="fixed inset-0 z-[100000]"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) cancel();
        }}
        data-plugin-dialog-popover=""
        // A list the frame asks for is drawn in here (plugin-iframe-slot.tsx).
        data-plugin-dialog-layer=""
      >
        <div
          ref={panelRef}
          className={cn(
            'absolute flex flex-col overflow-hidden rounded-lg border border-border bg-background text-foreground shadow-xl',
            // Unseen until its content has drawn or takes a moment: the height decides
            // whether it stands below or above its button. It takes the focus meanwhile.
            frameSettled || slowStart ? 'animate-in fade-in zoom-in-95 duration-150' : 'opacity-0',
          )}
          style={{
            left: place?.left ?? 0,
            top: place?.top ?? 0,
            visibility: place ? undefined : 'hidden',
            width: `min(${current.width ?? 560}px, calc(100vw - ${2 * POPOVER_MARGIN}px))`,
            maxHeight: `calc(100vh - ${2 * POPOVER_MARGIN}px)`,
            ...(fill ? { height: fillHeight } : {}),
          }}
          data-plugin-dialog={current.pluginId}
          onKeyDownCapture={noteMove}
          onMouseDownCapture={noteMove}
        >
          <FocusGuardStart containerRef={panelRef} />
          <div className="flex items-center gap-1 border-b border-border ps-3 pe-1 py-0.5" data-plugin-dialog-header="">
            <h2 id={titleId} className="sr-only">{current.title || name}</h2>
            <p className="flex min-w-0 flex-1 items-center gap-1 text-xs text-muted-foreground" data-plugin-dialog-source="">
              <Puzzle className="h-3 w-3 flex-shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate">{t('from_plugin', { name })}</span>
            </p>
            <PluginDialogMenu name={name} onTurnOff={turnOff} size="compact" />
          </div>
          <div className={cn('min-h-0 flex-1', fill ? 'flex flex-col overflow-hidden' : 'overflow-y-auto')}>{frame}</div>
          {footer}
          <FocusGuardEnd containerRef={panelRef} />
        </div>
      </div>
    );
  }

  const tree = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-hidden={layer === 'below' ? true : undefined}
      // In its own window there is no backdrop: the window behind can't be used meanwhile.
      className={inWindow
        ? 'flex max-h-full w-full items-center justify-center'
        : layer === 'above'
          ? 'fixed inset-0 z-[100001] flex items-center justify-center bg-black/30 p-4'
          : 'fixed inset-0 z-[100000] flex items-center justify-center bg-black/50 backdrop-blur-[1px] p-4 animate-in fade-in duration-150'}
      onMouseDown={inWindow ? undefined : (e) => {
        if (e.target === e.currentTarget) cancel();
      }}
      // A list the frame asks for is drawn in here (plugin-iframe-slot.tsx).
      data-plugin-dialog-layer=""
    >
      <div
        ref={panelRef}
        className="flex w-full flex-col overflow-hidden rounded-lg border border-border bg-background text-foreground shadow-xl animate-in zoom-in-95 duration-200"
        style={fill
          ? { maxWidth: current.width ?? 560, height: fillHeight }
          : { maxWidth: custom ? (current.width ?? 560) : 448, maxHeight: '90vh' }}
        data-plugin-dialog={current.pluginId}
        onKeyDownCapture={custom ? noteMove : undefined}
        onMouseDownCapture={custom ? noteMove : undefined}
      >
        <FocusGuardStart containerRef={panelRef} />
        {custom ? (
          <>
            <div className="flex items-start gap-1 px-6 py-4 border-b border-border" data-plugin-dialog-header="">
              <div className="min-w-0 flex-1 pe-2">
                <h2 id={titleId} className={titleClass}>{current.title}</h2>
                {attribution}
              </div>
              <PluginDialogMenu name={name} onTurnOff={turnOff} />
              <button
                type="button"
                onClick={cancel}
                aria-label={t('close')}
                className="p-1.5 rounded-md hover:bg-muted transition-colors duration-150 text-muted-foreground hover:text-foreground"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <div className={cn('min-h-0 flex-1 px-6 py-4', fill ? 'flex flex-col overflow-hidden' : 'overflow-y-auto')}>
              {message}
              {frame}
            </div>
            {footer}
          </>
        ) : (
          <>
            <div className="flex shrink-0 items-start gap-1 px-6 pt-6" data-dialog-drag="" data-plugin-dialog-header="">
              <div className="min-w-0 flex-1 pe-2">
                <h2 id={titleId} className={titleClass}>{current.title || (together ? t('together_title') : '')}</h2>
                {attribution}
              </div>
              {!together && <PluginDialogMenu name={name} onTurnOff={turnOff} />}
            </div>
            {/* A long message scrolls here, under the title and over the buttons.
                The panel itself clips: the focus on a button would scroll the
                title away for good. A stop for Tab, so the arrow keys can scroll it. */}
            {isPrompt ? (
              <form onSubmit={(e) => { e.preventDefault(); void submitPrompt(); }} className="flex min-h-0 flex-1 flex-col" aria-busy={checking || undefined}>
                <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-3" tabIndex={message ? 0 : undefined}>
                  {message}
                  {promptFields}
                </div>
                <div className="flex shrink-0 items-center justify-end gap-3 px-6 pb-6">
                  <Button type="button" variant="outline" onClick={cancel}>{cancelLabel}</Button>
                  <Button type="submit" disabled={!canSubmit} aria-busy={checking || undefined} className="gap-1.5">
                    {checking && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                    {confirmLabel}
                  </Button>
                </div>
              </form>
            ) : (
              <>
                <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-3" tabIndex={message || structured ? 0 : undefined}>{message}{structured}</div>
                {checkbox}
                <div className={cn('flex shrink-0 items-center justify-end gap-3 px-6 pb-6', !current.message && !structured && 'mt-3')}>
                  {current.kind === 'confirm' && (
                    <Button ref={cancelButtonRef} type="button" variant="outline" onClick={cancel}>{cancelLabel}</Button>
                  )}
                  <Button
                    ref={confirmButtonRef}
                    type="button"
                    variant={current.danger ? 'destructive' : 'default'}
                    onClick={() => resolveThis(answer(true))}
                  >
                    {confirmLabel}
                  </Button>
                </div>
              </>
            )}
          </>
        )}
        <FocusGuardEnd containerRef={panelRef} />
      </div>
    </div>
  );
  return surface.mode === 'window' ? <DialogSurfacePortal surface={surface.surface}>{tree}</DialogSurfacePortal> : tree;
}

/**
 * Where a popover dialog's panel stands: measured before it paints and again
 * when its content (the plugin's frame) or the window changes size.
 */
function usePopoverPlace(anchor: AnchorRect | undefined, side: PopoverSide | undefined, panelRef: React.RefObject<HTMLElement | null>): { left: number; top: number } | null {
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const update = () => {
      // Not getBoundingClientRect: it is 5% short while the zoom-in runs.
      const next = placePopover(
        anchor,
        { width: panel.offsetWidth, height: panel.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        document.documentElement.dir === 'rtl',
        side,
      );
      setPlace((p) => (p && p.left === next.left && p.top === next.top ? p : next));
    };
    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(panel);
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [anchor, side, panelRef]);
  return place;
}

/** The height of what the window shows now (the visual viewport, without a phone's keyboard), followed while `on`. */
function useVisibleHeight(on: boolean): number {
  const read = () => (typeof window === 'undefined' ? 800 : Math.round(window.visualViewport?.height ?? window.innerHeight));
  const [height, setHeight] = useState(read);
  useEffect(() => {
    if (!on || typeof window === 'undefined') return;
    const update = () => setHeight(read());
    update();
    const target = window.visualViewport ?? window;
    target.addEventListener('resize', update);
    return () => target.removeEventListener('resize', update);
  }, [on]);
  return height;
}

/**
 * How far a phone's keyboard reaches into the window from the bottom (0 without
 * one), followed while `on`: a sheet stands on it instead of under it.
 */
export function useKeyboardInset(on: boolean): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    if (!on || typeof window === 'undefined' || !window.visualViewport) return;
    const vv = window.visualViewport;
    const update = () => setInset(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)));
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, [on]);
  return on ? inset : 0;
}

/** How far a sheet is dragged down before letting go closes it. */
export const SHEET_CLOSE_DRAG = 80;

/**
 * Dragging a phone sheet down by its handle: it follows the finger, and
 * closes when let go far enough down (or flicked); else it goes back.
 */
export function useSheetDrag(onClose: () => void) {
  const [offset, setOffset] = useState(0);
  const start = useRef<{ y: number; t: number; id: number } | null>(null);
  const handlers = {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      start.current = { y: e.clientY, t: e.timeStamp, id: e.pointerId };
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (!start.current || start.current.id !== e.pointerId) return;
      setOffset(Math.max(0, e.clientY - start.current.y));
    },
    onPointerUp: (e: React.PointerEvent) => {
      const s = start.current;
      start.current = null;
      if (!s) return;
      const dy = Math.max(0, e.clientY - s.y);
      const fast = dy > 24 && dy / Math.max(1, e.timeStamp - s.t) > 0.6;
      setOffset(0);
      if (dy >= SHEET_CLOSE_DRAG || fast) onClose();
    },
    onPointerCancel: () => {
      start.current = null;
      setOffset(0);
    },
  };
  const style: React.CSSProperties | undefined = offset > 0 ? { transform: `translateY(${offset}px)`, transition: 'none' } : undefined;
  return { handlers, style };
}
