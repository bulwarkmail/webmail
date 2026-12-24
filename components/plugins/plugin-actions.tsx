'use client';

import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore, useState } from 'react';
import { useTranslations } from 'next-intl';
import { MoreVertical } from '@/components/icons';
import { lazyNamedIconComponent, useNamedIcon } from '@/components/icons/use-named-icon';
import { ContextMenu, ContextMenuCheckItem, ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu';
import { TOUCH_HIT_AREA } from '@/components/ui/button';
import { useContextMenu } from '@/hooks/use-context-menu';
import { cn } from '@/lib/cn';
import { TOOLBAR_ACTIVE } from '@/components/ui/toolbar';
import { SelectionPaneRow } from '@/components/ui/selection-pane';
import {
  ActionNotReadyError,
  actionApplies,
  actionsFor,
  actionsForComposer,
  badgeText,
  runAction,
  subscribeActions,
  type ActionFilter,
  type RegisteredAction,
} from '@/lib/plugin-sandbox/actions';
import { mailAccountKind, useConfirmedGroups, type MailAccountKind } from '@/lib/plugin-sandbox/account-kind';
import type { Email } from '@/lib/jmap/types';
import type { EmailListBadge } from '@/lib/plugin-types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { resolveEmailBlobContext } from '@/stores/email/routing';
import { usePolicyStore } from '@/stores/policy-store';
import { teamInboxHandedOver } from '@/lib/team-mailboxes/host-flag';
import { formatShortcutCombo } from '@/lib/shortcut-keys';
import { toast } from '@/stores/toast-store';
import { useEmailStoreApi } from '@/hooks/use-email-store-api';

const EMPTY: RegisteredAction[] = [];

/** An action's place for an icon when it has none: empty, the size of one, so entries stay aligned. */
export function NoIcon({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn('inline-block h-4 w-4 shrink-0', className)} />;
}

/** The host icon an action names, or the blank one. */
export function actionIcon(name: string | undefined): React.ComponentType<{ className?: string }> {
  return lazyNamedIconComponent(name, NoIcon);
}

/** The actions plugins declared for a surface, filtered by folder role, MIME type, account and keywords. */
export function usePluginActions(surface: string, filter: ActionFilter & { composerId?: string | null } = {}) {
  // With a composer: each action as the plugin set it for that composer (ui.setActionState).
  const composerId = filter.composerId;
  const all = useSyncExternalStore(subscribeActions, () => (composerId ? actionsForComposer(surface, composerId) : actionsFor(surface)), () => EMPTY);
  // Team inbox's buttons go while Bulwark's own team mailboxes do the job;
  // the policy and the server's group answer decide, so follow both.
  useConfirmedGroups((s) => s.revision);
  usePolicyStore((s) => s.rawPolicy);
  return all.filter((a) => actionApplies(a, filter) && !teamInboxHandedOver(a.pluginId));
}

/**
 * Every action plugins declared for a surface, whatever message or folder it
 * would show for: for the settings that order a surface's buttons (#2136).
 */
export function useSurfaceActions(surface: string): RegisteredAction[] {
  const all = useSyncExternalStore(subscribeActions, () => actionsFor(surface), () => EMPTY);
  useConfirmedGroups((s) => s.revision);
  usePolicyStore((s) => s.rawPolicy);
  return all.filter((a) => !teamInboxHandedOver(a.pluginId));
}

/** The message an action surface is about: its account and keywords. */
export interface MessageActionTarget {
  /** The JMAP account the message is in, when it isn't the signed-in account's own. */
  accountId?: string;
  accountKind: MailAccountKind | null;
  keywords: string[] | null;
  /** The keys of the message list row's plugin badges (usePluginRowBadges), for `hasBadge` / `notBadge`; only on the row's surfaces. */
  badges?: string[] | null;
}

type ActionEmail = Pick<Email, 'id' | 'keywords' | 'sourceAccountId' | 'sourceClientAccountId'>;

/**
 * The account and keywords of `email`, for the actions' `accounts`,
 * `hasKeyword` and `notKeyword` and the click's `accountId`. Follows the
 * server's answer on which accounts are groups, so a team mailbox's
 * actions appear once it is in.
 */
export function useMessageActionTarget(email: ActionEmail | null | undefined): MessageActionTarget {
  const emailStore = useEmailStoreApi();
  const groups = useConfirmedGroups((s) => s.revision);
  const client = useAuthStore((s) => s.client);
  const selectedMailbox = useEmailStore((s) => s.selectedMailbox);
  const mailboxes = useEmailStore((s) => s.mailboxes);
  const keywords = email?.keywords;
  const keywordKey = keywords ? Object.keys(keywords).filter((k) => keywords[k]).sort().join(' ') : '';
  const sourceAccountId = email?.sourceAccountId;
  const sourceClientAccountId = email?.sourceClientAccountId;
  const hasEmail = !!email;
  return useMemo(() => {
    if (!hasEmail) return { accountKind: null, keywords: null };
    const owner = resolveEmailBlobContext(emailStore.getState, { sourceAccountId, sourceClientAccountId }, client);
    const own = owner.client?.getAccountId?.();
    const accountId = owner.accountId && owner.accountId !== own ? owner.accountId : undefined;
    return {
      ...(accountId ? { accountId } : {}),
      accountKind: owner.client ? mailAccountKind(owner.client, owner.accountId) : null,
      keywords: keywordKey ? keywordKey.split(' ') : [],
    };
    // The group lists, the open folder and its mailboxes decide the account
    // (resolveEmailBlobContext reads them from the stores).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasEmail, keywordKey, sourceAccountId, sourceClientAccountId, client, groups, selectedMailbox, mailboxes]);
}

/** The account kind of the open folder, for surfaces about the selection (message-bulk-actions). */
export function useFolderAccountKind(): MailAccountKind | null {
  const emailStore = useEmailStoreApi();
  const groups = useConfirmedGroups((s) => s.revision);
  const client = useAuthStore((s) => s.client);
  const selectedMailbox = useEmailStore((s) => s.selectedMailbox);
  const mailboxes = useEmailStore((s) => s.mailboxes);
  return useMemo(() => {
    const owner = resolveEmailBlobContext(emailStore.getState, {}, client);
    return owner.client ? mailAccountKind(owner.client, owner.accountId) : null;
    // See useMessageActionTarget.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, groups, selectedMailbox, mailboxes]);
}

/** The context a message action's click carries: the surface's, plus the message's account. */
function withTarget(context: Record<string, unknown>, target: MessageActionTarget | undefined): Record<string, unknown> {
  return target?.accountId ? { ...context, accountId: target.accountId } : context;
}

export function targetFilter(target: MessageActionTarget | undefined, accountKind: MailAccountKind | null | undefined): Pick<ActionFilter, 'accountKind' | 'keywords' | 'badges'> {
  return { accountKind: target ? target.accountKind : accountKind ?? null, keywords: target?.keywords ?? null, badges: target?.badges ?? null };
}

/** `target` with the keys of the row's plugin badges, for the row's surfaces (message-row-actions). */
export function useRowActionTarget(target: MessageActionTarget, badges: readonly EmailListBadge[]): MessageActionTarget {
  const keys = badges.map((b) => b.key).join('\n');
  return useMemo(() => ({ ...target, badges: keys ? keys.split('\n') : [] }), [target, keys]);
}

interface PluginActionsProps {
  /** A surface of kind 'action' in lib/plugin-slot-catalog.ts. */
  surface: string;
  /** What the click is about (ids of the message, files, ...). Filtered per plugin before it is sent. A function is read at click time. */
  context: Record<string, unknown> | (() => Record<string, unknown>);
  /** Keep the focus (and a text selection) where it is through the click: the composer's format buttons. */
  keepSelection?: boolean;
  /** Buttons in a toolbar row, entries in a menu, or rows of a selection pane. */
  variant?: 'buttons' | 'menu' | 'rows';
  mailboxRole?: string | null;
  mimeType?: string | null;
  className?: string;
  /** Icon-only buttons with the label as tooltip (narrow toolbars). */
  compact?: boolean;
  /**
   * The buttons take the bar's free space (they stand where its spacer
   * would) and those that don't fit there are hidden, so they give way
   * before anything of the bar's own. The bar's More menu lists the hidden
   * ones with PluginMenuSection. `'shrink'` is for a cluster with no free
   * room of its own: the buttons shrink with it instead.
   */
  fold?: boolean | 'shrink';
  /** For a bar without a More: a ⋮ at the end of the folding buttons lists those that didn't fit. */
  foldMenu?: boolean;
  /**
   * For a bar that measures its own items (the reader's toolbar): the
   * buttons join its measurement, on one line, and give way before the
   * bar's own items. Those that gave way are named by
   * `data-plugin-action-key`, for `only` on the bar's menu.
   */
  overflowItems?: boolean;
  /** At most this many buttons; the rest are hidden as if they didn't fit (a row's hover buttons). */
  max?: number;
  /** Classes for each button, to match the bar's own buttons (size, shape). */
  buttonClassName?: string;
  /** Classes for each icon, to match the bar's own icons. */
  iconClassName?: string;
  /** Classes for each label, so it folds by the bar's own rule (e.g. a container query). */
  labelClassName?: string;
  /** Called after a click, e.g. to close the menu the entry sits in. */
  onRan?: () => void;
  /** The message the surface is about (useMessageActionTarget). */
  target?: MessageActionTarget;
  /** Surfaces about the selection: the open folder's account kind. */
  accountKind?: MailAccountKind | null;
  /** Draw only these actions, by `data-plugin-action-key`. */
  only?: ReadonlySet<string>;
}

/** Above every item of a toolbar's own, so that a plugin's button gives way first. */
const PLUGIN_OVERFLOW_PRIORITY_BASE = 100;
/** A plugin's main action: after its other buttons and the toolbar-actions frame (99), before the toolbar's own. */
const PLUGIN_PRIMARY_OVERFLOW_PRIORITY_BASE = 50;

/** The plugins' main actions first, the rest in their order. */
export function primaryFirst<T extends { primary?: boolean }>(actions: readonly T[]): T[] {
  return [...actions.filter((a) => a.primary), ...actions.filter((a) => !a.primary)];
}

/** The attribute on a button that gave way in a folding bar. */
const FOLDED = 'data-plugin-folded';

/**
 * Hide the buttons of a folding group that don't fit its width, in order
 * from the end, and show the group's own ⋮ (if it has one) when any are
 * hidden. Reads every width in one pass. Returns how many were hidden.
 */
export function foldPluginButtons(group: HTMLElement, max = Infinity, measure = true): number {
  const buttons = Array.from(group.querySelectorAll<HTMLElement>(':scope > [data-plugin-action-key]'));
  const more = group.querySelector<HTMLElement>(':scope > [data-plugin-fold-more]');
  for (const button of buttons) button.style.display = '';
  if (more) more.style.display = 'none';
  // Without a room to measure (a count limit only) every button fits.
  const room = measure ? group.clientWidth : Infinity;
  const gap = parseFloat(getComputedStyle(group).columnGap) || 0;
  const widths = buttons.map((button) => button.offsetWidth);
  const fits = (list: number[], space: number) => {
    let used = 0;
    let shown = 0;
    for (const width of list) {
      const next = used + (shown > 0 ? gap : 0) + width;
      if (next > space + 0.5) break;
      used = next;
      shown += 1;
    }
    return shown;
  };
  let shown = Math.min(max, fits(widths, room));
  if (shown < buttons.length && more) {
    more.style.display = '';
    shown = Math.min(shown, fits(widths, room - more.offsetWidth - gap));
  }
  buttons.forEach((button, i) => {
    const folded = i >= shown;
    button.style.display = folded ? 'none' : '';
    if (folded) button.setAttribute(FOLDED, '');
    else button.removeAttribute(FOLDED);
  });
  return buttons.length - shown;
}

/** The keys of the plugin buttons that gave way on a folding bar under `root`. */
export function foldedPluginActionKeys(root: ParentNode | null | undefined, surface: string): Set<string> {
  const keys = new Set<string>();
  root?.querySelectorAll<HTMLElement>(`[data-plugin-actions="${surface}"] > [${FOLDED}]`).forEach((button) => {
    if (button.dataset.pluginActionKey) keys.add(button.dataset.pluginActionKey);
  });
  return keys;
}

/** Keeps a folding group folded to its width, as the bar around it changes. */
function useFold(ref: React.RefObject<HTMLDivElement | null>, enabled: boolean, measure: boolean, shrink: boolean, max: number | undefined, layoutKey: string) {
  useLayoutEffect(() => {
    const group = ref.current;
    if (!enabled || !group) return;
    foldPluginButtons(group, max, measure);
    if (!measure || typeof ResizeObserver === 'undefined') return;
    // A spacing group's width is the bar's free space, whatever its own
    // buttons are, so hiding them can't change it and this never loops. A
    // shrinking group changes with its buttons: watch its bar instead.
    const observer = new ResizeObserver(() => { foldPluginButtons(group, max); });
    const watched = shrink ? group.parentElement : group;
    if (watched) observer.observe(watched);
    return () => observer.disconnect();
  }, [ref, enabled, measure, shrink, max, layoutKey]);
}

/**
 * Runs a click on a plugin action, telling the user quietly when the plugin
 * didn't come up in time for it (a button drawn from the last start).
 */
export function useRunPluginAction() {
  const t = useTranslations('plugin_actions');
  return useCallback(async (action: RegisteredAction, surface: string, context: Record<string, unknown>) => {
    try {
      await runAction(action, surface, context);
    } catch (err) {
      if (err instanceof ActionNotReadyError) toast.info(t('not_ready', { name: err.pluginName }));
      else throw err;
    }
  }, [t]);
}

/**
 * Buttons or menu entries plugins declared with api.ui.setActions. The host
 * draws them so they match the app; the plugin gets the click.
 */
export function PluginActions({ surface, context, keepSelection, variant = 'buttons', mailboxRole, mimeType, className, compact, fold, foldMenu, overflowItems, max, buttonClassName, iconClassName, labelClassName, onRan, target, accountKind, only }: PluginActionsProps) {
  const contextNow = () => (typeof context === 'function' ? context() : context);
  const composerValue = contextNow()?.composerId;
  const composerId = typeof composerValue === 'string' ? composerValue : undefined;
  const applicable = usePluginActions(surface, { mailboxRole, mimeType, ...targetFilter(target, accountKind), composerId });
  const actions = primaryFirst(only ? applicable.filter((a) => only.has(`${a.pluginId}:${a.id}`)) : applicable);
  const [busy, setBusy] = useState<string | null>(null);
  const runClick = useRunPluginAction();
  const groupRef = useRef<HTMLDivElement>(null);
  const folding = variant === 'buttons' && (!!fold || max !== undefined);
  // What the buttons look like, so the fold measures again when it changes.
  const layoutKey = actions.map((a) => `${a.pluginId}:${a.id}:${a.label}:${a.badge ?? ''}`).join('|') + (compact ? '|c' : '');
  useFold(groupRef, folding && actions.length > 0, !!fold, fold === 'shrink', max, layoutKey);
  if (actions.length === 0) return null;

  const run = async (action: RegisteredAction) => {
    const key = `${action.pluginId}:${action.id}`;
    setBusy(key);
    try {
      onRan?.();
      await runClick(action, surface, withTarget(contextNow(), target));
    } finally {
      setBusy((current) => (current === key ? null : current));
    }
  };

  if (variant === 'menu') {
    return (
      <>
        {actions.map((action) => action.pressed !== undefined ? (
          // A toggle of a button surface that landed in a menu: the phone
          // header's, or a toolbar's "more". On or off as a tick.
          <ContextMenuCheckItem
            key={`${action.pluginId}:${action.id}`}
            icon={actionIcon(action.icon)}
            label={action.label}
            title={action.pluginName}
            checked={action.pressed}
            disabled={action.disabled}
            onClick={() => { void run(action); }}
          />
        ) : (
          <ContextMenuItem
            key={`${action.pluginId}:${action.id}`}
            icon={actionIcon(action.icon)}
            label={action.label}
            title={action.pluginName}
            destructive={action.danger}
            badge={action.badge ? badgeText(action.badge) : undefined}
            shortcut={action.shortcut ? formatShortcutCombo(action.shortcut) : undefined}
            disabled={action.disabled}
            onClick={() => { void run(action); }}
          />
        ))}
      </>
    );
  }

  if (variant === 'rows') {
    return (
      <>
        {actions.map((action) => {
          const key = `${action.pluginId}:${action.id}`;
          return (
            <SelectionPaneRow
              key={key}
              icon={actionIcon(action.icon)}
              label={action.badge ? `${action.label} (${badgeText(action.badge)})` : action.label}
              title={action.pluginName}
              destructive={action.danger}
              busy={busy === key}
              onClick={() => { void run(action); }}
            />
          );
        })}
      </>
    );
  }

  return (
    <div
      ref={groupRef}
      className={cn(
        'inline-flex items-center gap-1',
        folding || overflowItems ? 'flex-nowrap' : 'flex-wrap',
        // The bar's spacer: free space only, never more. Its own content
        // can't widen it (basis 0), and what overflows is clipped sideways
        // until the fold has run, so the bar's own measurements don't see it.
        fold === true && 'min-w-0 flex-[1000_1_0%] overflow-x-clip',
        fold === 'shrink' && 'min-w-0 flex-[0_1_auto] overflow-x-clip',
        className,
      )}
      data-plugin-actions={surface}
    >
      {actions.map((action, index) => (
        <PluginActionBarButton
          key={`${action.pluginId}:${action.id}`}
          action={action}
          index={index}
          compact={compact}
          busy={busy}
          overflowItems={overflowItems}
          keepSelection={keepSelection}
          run={run}
          buttonClassName={buttonClassName}
          iconClassName={iconClassName}
          labelClassName={labelClassName}
        />
      ))}
      {foldMenu && fold && (
        <PluginFoldMenu
          surface={surface}
          groupRef={groupRef}
          context={context}
          mailboxRole={mailboxRole}
          mimeType={mimeType}
          target={target}
          accountKind={accountKind}
          buttonClassName={buttonClassName}
          iconClassName={iconClassName}
        />
      )}
    </div>
  );
}

/**
 * The ⋮ of a folding group on a bar that has no More of its own: hidden
 * until a button gives way, then it lists those that did.
 */
function PluginFoldMenu({ surface, groupRef, context, mailboxRole, mimeType, target, accountKind, buttonClassName, iconClassName }: Pick<PluginActionsProps, 'surface' | 'context' | 'mailboxRole' | 'mimeType' | 'target' | 'accountKind' | 'buttonClassName' | 'iconClassName'> & { groupRef: React.RefObject<HTMLDivElement | null> }) {
  const t = useTranslations('email_viewer');
  const { contextMenu, openContextMenuFrom, closeContextMenu, menuRef } = useContextMenu<true>();
  const [folded, setFolded] = useState<ReadonlySet<string>>(EMPTY_KEYS);
  return (
    <>
      <button
        type="button"
        data-plugin-fold-more=""
        style={{ display: 'none' }}
        title={t('more_actions')}
        aria-label={t('more_actions')}
        aria-haspopup="menu"
        aria-expanded={contextMenu.isOpen}
        onMouseDown={(e) => { if (contextMenu.isOpen) e.stopPropagation(); }}
        onClick={(e) => {
          e.stopPropagation();
          if (contextMenu.isOpen) { closeContextMenu(); return; }
          setFolded(foldedPluginActionKeys(groupRef.current?.parentElement, surface));
          openContextMenuFrom(e.currentTarget, true, 'end');
        }}
        className={cn(
          'relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors',
          TOUCH_HIT_AREA,
          'hover:bg-muted hover:text-foreground focus-visible:outline-hidden',
          buttonClassName,
        )}
      >
        <MoreVertical className={cn('h-4 w-4', iconClassName)} />
      </button>
      <ContextMenu ref={menuRef} isOpen={contextMenu.isOpen} position={contextMenu.position} onClose={closeContextMenu} label={t('more_actions')}>
        <PluginActions
          surface={surface}
          variant="menu"
          context={context}
          mailboxRole={mailboxRole}
          mimeType={mimeType}
          target={target}
          accountKind={accountKind}
          only={folded}
          onRan={closeContextMenu}
        />
      </ContextMenu>
    </>
  );
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();

interface PluginMenuSectionProps extends Pick<PluginActionsProps, 'surface' | 'context' | 'mailboxRole' | 'mimeType' | 'target' | 'accountKind' | 'onRan'> {
  /**
   * The bar whose folded buttons the section lists (PluginActions with
   * `fold`), read when the menu opens. Without it the section lists every
   * action of the surface: for a bar that shows none (a phone). 'document'
   * for a bar the menu has no handle on, where only one bar of the surface
   * is on screen.
   */
  root?: React.RefObject<HTMLElement | null> | 'document';
  /** The keys to list, when the caller read them itself (foldedPluginActionKeys). */
  only?: ReadonlySet<string>;
  /** A separator above the section (default); false where the menu starts with it. */
  separator?: boolean;
}

/**
 * Plugin actions as the last section of a bar's own More (or Options)
 * menu: the buttons that didn't fit the bar, or all of them where the bar
 * shows none. Named for screen readers; nothing when there is nothing to list.
 */
export function PluginMenuSection({ root, only, separator = true, ...props }: PluginMenuSectionProps) {
  const t = useTranslations('plugin_actions');
  const [folded, setFolded] = useState<ReadonlySet<string> | null>(root ? null : only ?? null);
  // Read once the menu is open: the bar is drawn and folded by then.
  useLayoutEffect(() => {
    if (root) setFolded(foldedPluginActionKeys(root === 'document' ? document : root.current, props.surface));
  }, [root, props.surface]);
  const keys = root ? folded : only;
  const applicable = usePluginActions(props.surface, { mailboxRole: props.mailboxRole, mimeType: props.mimeType, ...targetFilter(props.target, props.accountKind) });
  const listed = keys ? applicable.filter((a) => keys.has(`${a.pluginId}:${a.id}`)) : applicable;
  if (listed.length === 0) return null;
  return (
    <>
      {separator && <ContextMenuSeparator />}
      <div role="group" aria-label={t('section')} data-plugin-menu-section={props.surface}>
        <PluginActions {...props} variant="menu" only={keys ?? undefined} />
      </div>
    </>
  );
}

interface PluginActionBarButtonProps {
  action: RegisteredAction;
  index: number;
  compact?: boolean;
  busy: string | null;
  overflowItems?: boolean;
  keepSelection?: boolean;
  run: (action: RegisteredAction) => Promise<void>;
  buttonClassName?: string;
  iconClassName?: string;
  labelClassName?: string;
}

function PluginActionBarButton({
  action,
  index,
  compact,
  busy,
  overflowItems,
  keepSelection,
  run,
  buttonClassName,
  iconClassName,
  labelClassName,
}: PluginActionBarButtonProps) {
  const Icon = useNamedIcon(action.icon);
  // Without an icon a button shows its words, also where the bar draws icons only.
  const iconOnly = !!compact && !!Icon;
  const key = `${action.pluginId}:${action.id}`;
  const isBusy = busy === key;
  const shortcut = action.shortcut ? formatShortcutCombo(action.shortcut) : null;
  const tip = `${action.label}${shortcut ? ` (${shortcut})` : ''}`;
  return (
    <button
      type="button"
      disabled={isBusy || action.disabled}
      // The words and their key as the app's own buttons have them; the plugin's name where nothing else says it.
      title={iconOnly ? `${tip} (${action.pluginName})` : shortcut ? tip : action.pluginName}
      aria-label={action.label}
      aria-pressed={action.pressed}
      aria-busy={isBusy || undefined}
      aria-keyshortcuts={action.shortcut}
      data-plugin-action-key={key}
      {...(overflowItems ? { 'data-overflow-item': '', 'data-overflow-priority': (action.primary ? PLUGIN_PRIMARY_OVERFLOW_PRIORITY_BASE : PLUGIN_OVERFLOW_PRIORITY_BASE) + index } : {})}
      onMouseDown={keepSelection ? (e) => e.preventDefault() : undefined}
      onClick={(e) => { e.stopPropagation(); void run(action); }}
      className={cn(
        'relative inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground transition-colors',
        TOUCH_HIT_AREA,
        'hover:bg-muted hover:text-foreground focus-visible:outline-hidden',
        'disabled:opacity-50',
        isBusy && 'cursor-progress',
        action.badge && 'bg-primary/10 text-primary hover:bg-primary/10 hover:text-primary',
        // As the header rows' own toggles that are on.
        action.pressed && TOOLBAR_ACTIVE,
        action.danger && 'text-destructive hover:bg-destructive/10 hover:text-destructive',
        buttonClassName,
      )}
    >
      {Icon && <Icon className={cn('h-4 w-4 flex-shrink-0', isBusy && 'animate-pulse', iconClassName)} />}
      {!iconOnly && <span data-toolbar-label="" className={cn('whitespace-nowrap', labelClassName)}>{action.label}</span>}
      {/* The count as the search's filter button draws its own. */}
      {action.badge ? (
        <span
          data-plugin-action-badge=""
          className="absolute -top-1 -end-1 flex items-center justify-center min-w-4 h-4 px-1 text-[0.625rem] font-bold rounded-full bg-primary text-primary-foreground"
        >
          {badgeText(action.badge)}
        </span>
      ) : null}
    </button>
  );
}
