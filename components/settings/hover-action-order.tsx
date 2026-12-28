"use client";

import type { ComponentType } from 'react';
import { useTranslations } from 'next-intl';
import { GripVertical, Users } from '@/components/icons';
import { MoveButtons } from '@/components/ui/move-buttons';
import { hoverActionIcon, ROW_HOVER_PLUGIN_MAX } from '@/components/email/email-hover-actions';
import { actionIcon, primaryFirst, useSurfaceActions } from '@/components/plugins/plugin-actions';
import { useAnyLoginHasTeam } from '@/components/team-mailboxes/use-team';
import { useListReorder } from '@/hooks/use-list-reorder';
import { TEAM_HOVER_ENTRY, hoverBarOrder, isHoverAction, pluginHoverEntry, withPlacesKept } from '@/lib/hover-actions';
import { cn } from '@/lib/cn';
import { useSettingsStore } from '@/stores/settings-store';
import { ALL_HOVER_ACTIONS, type HoverEntry } from '@/stores/settings-state';
import { moveItem } from '@/lib/move-item';

interface HoverButton {
  icon: ComponentType<{ className?: string }>;
  label: string;
  /** The plugin a button comes from. */
  pluginName?: string;
}

/**
 * The order of a message row's hover buttons (#2136): the app's actions
 * turned on above, the team mailbox buttons where a signed-in login has a
 * team mailbox, and every plugin's button, moved by dragging a row or with
 * its arrows. A button not listed here (a plugin turned off) keeps its place.
 * An admin's lock on the hover actions leaves the order readable but out of
 * reach, as a SettingItem does with its control.
 */
export function HoverActionOrder({ archiveActionEnabled, locked = false }: { archiveActionEnabled: boolean; locked?: boolean }) {
  const t = useTranslations('settings.email_behavior');
  const stored = useSettingsStore((s) => s.hoverActions);
  const updateSetting = useSettingsStore((s) => s.updateSetting);
  const plugins = primaryFirst(useSurfaceActions('message-row-actions'));
  const hasTeam = useAnyLoginHasTeam();

  const buttons = new Map<HoverEntry, HoverButton>();
  for (const action of ALL_HOVER_ACTIONS) {
    buttons.set(action.id, { icon: hoverActionIcon(action.id), label: t(`hover_actions.${action.labelKey}`) });
  }
  if (hasTeam) buttons.set(TEAM_HOVER_ENTRY, { icon: Users, label: t('hover_actions.team') });
  for (const action of plugins) {
    buttons.set(pluginHoverEntry(`${action.pluginId}:${action.id}`), { icon: actionIcon(action.icon), label: action.label, pluginName: action.pluginName });
  }
  const shown = hoverBarOrder(
    stored.filter((entry) => archiveActionEnabled || entry !== 'archive'),
    [...buttons.keys()].filter((entry) => !isHoverAction(entry)),
  );
  const reorder = useListReorder(shown.length, (from, to) => {
    const listed = new Set(shown);
    updateSetting('hoverActions', withPlacesKept(moveItem(shown, from, to), stored, (entry) => listed.has(entry)));
  });
  if (shown.length < 2) return null;

  return (
    <div data-testid="hover-action-order">
      <div className="text-sm font-medium text-foreground">{t('hover_actions.order_label')}</div>
      <p className="text-xs text-muted-foreground mt-1">{t('hover_actions.order_description')}</p>
      {plugins.length > ROW_HOVER_PLUGIN_MAX && (
        <p className="text-xs text-muted-foreground mt-1">{t('hover_actions.order_plugin_limit', { count: ROW_HOVER_PLUGIN_MAX })}</p>
      )}
      <ol className={cn('mt-2 flex flex-col', locked && 'opacity-60')} inert={locked || undefined}>
        {shown.map((entry, index) => {
          const button = buttons.get(entry);
          if (!button) return null;
          const Icon = button.icon;
          return (
            <li
              key={entry}
              {...reorder.rowProps(index)}
              className={cn(
                'flex items-center gap-3 px-2 py-1.5 rounded-md transition-colors',
                reorder.dragIndex === index && 'opacity-50',
                reorder.dragOverIndex === index ? 'bg-primary/10' : 'hover:bg-muted/50',
              )}
              data-hover-entry={entry}
            >
              <GripVertical className="w-4 h-4 shrink-0 cursor-grab text-muted-foreground/50" aria-hidden="true" />
              <Icon className="w-4 h-4 shrink-0 text-muted-foreground" />
              <div className="flex-1 min-w-0">
                <div className="text-sm truncate">{button.label}</div>
                {button.pluginName && <div className="text-xs text-muted-foreground truncate">{button.pluginName}</div>}
              </div>
              <MoveButtons index={index} count={shown.length} name={button.label} onMove={reorder.move} />
            </li>
          );
        })}
      </ol>
    </div>
  );
}
