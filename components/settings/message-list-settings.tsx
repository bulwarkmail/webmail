"use client";

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSettingsStore } from '@/stores/settings-store';
import { useEffectiveMailLayout } from '@/hooks/use-effective-mail-layout';
import { useMediaQuery } from '@/hooks/use-media-query';
import type { ArchiveMode, EmptyFolderAction, MvInboxType, SwipeAction } from '@/stores/settings-state';
import { ALL_HOVER_ACTIONS } from '@/stores/settings-state';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { findArchiveMailbox } from '@/stores/email/archive';
import { cn } from '@/lib/cn';
import { SettingsSection, SettingItem, Select, ToggleSwitch, RadioGroup } from './settings-section';
import { HoverActionOrder } from './hover-action-order';
import { MessageListOrderSettings, refetchCurrentList } from './message-list-order-settings';
import { OrgLockedNote } from './org-locked-note';
import { PrivacyLinkRow } from './settings-link-row';
import { AlertTriangle, Check, Loader2, Archive } from '@/components/icons';
import { usePolicyStore } from '@/stores/policy-store';
import { allowEmailMove, createMailboxWithHooks, emitEmailMove } from '@/lib/plugin-mail-hooks';
import type { Mailbox } from '@/lib/jmap/types';
import type { SearchDefaultScope } from '@/lib/search-default-scope';
import { UNREAD_SECTION_SIZES, unreadSectionSize } from '@/lib/unread-first';

/**
 * The Message list page: what the list shows, what one hover or swipe does,
 * and what Delete and Archive mean. These rows used to be spread over
 * Reading, Layout and Appearance. Sender pictures from the web are on
 * Privacy, with a link here.
 */
export function MessageListSettings() {
  const t = useTranslations('settings.email_behavior');
  const tPage = useTranslations('settings.message_list');
  const tAppearance = useTranslations('settings.appearance');
  const [isReorganizing, setIsReorganizing] = useState(false);
  const [reorganizeResult, setReorganizeResult] = useState<string | null>(null);
  const { isSettingLocked, isSettingHidden, isFeatureEnabled } = usePolicyStore();
  const archiveActionEnabled = isFeatureEnabled('archiveActionEnabled');
  const hoverActionsLocked = isSettingLocked('hoverActions');
  // Swipes exist on touch screens only; a mouse user never sees these rows.
  const touchDevice = useMediaQuery('(pointer: coarse)');
  // With the Archive action off, a stored 'archive' swipe does nothing (the row
  // has no archive handler), so the select shows it as "none".
  const swipeShown = (action: SwipeAction) => (archiveActionEnabled || action !== 'archive' ? action : 'none');
  const swipeOptions = [
    { value: 'none', label: t('swipe_actions.none') },
    ...(archiveActionEnabled ? [{ value: 'archive', label: t('swipe_actions.archive') }] : []),
    { value: 'delete', label: t('swipe_actions.delete') },
    { value: 'markRead', label: t('swipe_actions.mark_read') },
    { value: 'star', label: t('swipe_actions.star') },
    { value: 'spam', label: t('swipe_actions.spam') },
  ];

  const {
    deleteAction,
    emptyFolderAction,
    permanentlyDeleteJunk,
    confirmBulkDelete,
    swipeRightAction,
    swipeLeftAction,
    clearSearchOnFolderChange,
    searchDefaultScope,
    showPreview,
    showVerificationCodes,
    showAttachmentChips,
    showTagChips,
    disableThreading,
    groupListByDate,
    emailsPerPage,
    archiveMode,
    hoverActions,
    hoverActionsMode,
    hoverActionsCorner,
    listColumns,
    interfaceLayout,
    mvInboxType,
    mvUnreadSectionSize,
    tintListRowsByTag,
    updateSetting,
  } = useSettingsStore();

  const isFocusedLayout = useEffectiveMailLayout() === 'focus';
  const mountainView = interfaceLayout === 'mountain-view';
  // With each of its rows hidden by the admin, a section has nothing to show.
  const actionRowsHidden = (!isFeatureEnabled('hoverActionsConfigEnabled') ||
    (isSettingHidden('hoverActions') && isSettingHidden('hoverActionsMode') && (hoverActionsMode !== 'floating' || isSettingHidden('hoverActionsCorner')))) &&
    (!touchDevice || (isSettingHidden('swipeRightAction') && isSettingHidden('swipeLeftAction')));
  const deleteRowsHidden = isSettingHidden('deleteAction') && isSettingHidden('emptyFolderAction') && (!archiveActionEnabled || isSettingHidden('archiveMode')) &&
    isSettingHidden('confirmBulkDelete') && isSettingHidden('permanentlyDeleteJunk');
  const loadingRowsHidden = isSettingHidden('emailsPerPage') && isSettingHidden('searchDefaultScope') && isSettingHidden('clearSearchOnFolderChange');

  const handleReorganizeArchive = async () => {
    const { client } = useAuthStore.getState();
    const { mailboxes, fetchMailboxes } = useEmailStore.getState();
    if (!client) return;

    const archiveMailbox = findArchiveMailbox(mailboxes, null);
    if (!archiveMailbox) return;

    setIsReorganizing(true);
    setReorganizeResult(null);

    try {
      const archiveId = archiveMailbox.originalId || archiveMailbox.id;
      const emails = await client.getEmailsInMailbox(archiveId);

      // One group per destination ("2024" or "2024/03"): plugins are asked
      // once per folder and move, and can refuse either; the groups they
      // refuse stay where they are.
      const groups = new Map<string, { year: string; month: string; ids: string[] }>();
      for (const email of emails) {
        const emailDate = new Date(email.receivedAt);
        const year = emailDate.getFullYear().toString();
        const month = (emailDate.getMonth() + 1).toString().padStart(2, '0');
        const key = archiveMode === 'year' ? year : `${year}/${month}`;
        const group = groups.get(key) ?? { year, month, ids: [] };
        group.ids.push(email.id);
        groups.set(key, group);
      }

      // An existing folder, or a new one; null when a plugin refused it.
      const folder = async (name: string, parentId: string): Promise<Mailbox | null> => {
        const existing = useEmailStore.getState().mailboxes.find(m => m.name === name && m.parentId === parentId);
        if (existing) return existing;
        const created = await createMailboxWithHooks(client, name, parentId);
        if (created) await fetchMailboxes(client);
        return useEmailStore.getState().mailboxes.find(m => m.name === name && m.parentId === parentId) ?? created;
      };

      let movedCount = 0;
      for (const { year, month, ids } of groups.values()) {
        const yearMailbox = await folder(year, archiveId);
        if (!yearMailbox) continue;
        const destination = archiveMode === 'year'
          ? yearMailbox
          : await folder(month, yearMailbox.originalId || yearMailbox.id);
        if (!destination) continue;

        const known = useEmailStore.getState().mailboxes;
        const move = { emailIds: ids, fromMailboxId: archiveMailbox.id, toMailboxId: destination.id };
        if (!(await allowEmailMove(move, known))) continue;
        await client.batchMoveEmails(ids, destination.originalId || destination.id);
        emitEmailMove(move, known);
        movedCount += ids.length;
      }

      setReorganizeResult(t('archive_mode.reorganize_success', { count: movedCount }));
    } catch (error) {
      console.error('Failed to reorganize archive:', error);
      setReorganizeResult(t('archive_mode.reorganize_error'));
    } finally {
      setIsReorganizing(false);
    }
  };

  return (
    <div className="space-y-8">
      <SettingsSection id="display" title={tPage('title')} description={tPage('description')}>
        {/* Stored as "disable threading"; shown as the positive choice. */}
        {!isSettingHidden('disableThreading') && (
        <SettingItem label={t('group_conversations.label')} description={t('group_conversations.description')} locked={isSettingLocked('disableThreading')}>
          <ToggleSwitch
            checked={!disableThreading}
            onChange={(checked) => updateSetting('disableThreading', !checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('groupListByDate') && (
        <SettingItem
          label={t('group_by_date.label')}
          description={t('group_by_date.description')}
          locked={isSettingLocked('groupListByDate')}
        >
          <ToggleSwitch
            checked={groupListByDate}
            onChange={(checked) => updateSetting('groupListByDate', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('showPreview') && (
        <SettingItem
          label={t('show_preview.label')}
          description={isFocusedLayout ? t('show_preview.focus_description') : t('show_preview.description')}
          locked={isSettingLocked('showPreview')}
        >
          <ToggleSwitch checked={showPreview} onChange={(checked) => updateSetting('showPreview', checked)} />
        </SettingItem>
        )}

        {!isSettingHidden('listColumns') && !mountainView && (
        <SettingItem label={t('list_columns.label')} description={t('list_columns.description')} locked={isSettingLocked('listColumns')}>
          <ToggleSwitch
            checked={listColumns}
            onChange={(checked) => updateSetting('listColumns', checked)}
          />
        </SettingItem>
        )}

        {/* Gmail's inbox types; "Unread first" puts the newest unread mail in a section above the rest. */}
        {mountainView && !isSettingHidden('mvInboxType') && (
        <SettingItem label={t('inbox_type.label')} description={t('inbox_type.description')} locked={isSettingLocked('mvInboxType')}>
          <Select
            value={mvInboxType}
            onChange={(value) => {
              updateSetting('mvInboxType', value as MvInboxType);
              refetchCurrentList();
            }}
            options={[
              { value: 'default', label: t('inbox_type.default') },
              { value: 'unread-first', label: t('inbox_type.unread_first') },
            ]}
          />
        </SettingItem>
        )}

        {mountainView && mvInboxType === 'unread-first' && !isSettingHidden('mvUnreadSectionSize') && (
        <SettingItem label={t('unread_section_size.label')} description={t('unread_section_size.description')} locked={isSettingLocked('mvUnreadSectionSize')}>
          <Select
            value={String(unreadSectionSize(mvUnreadSectionSize))}
            onChange={(value) => {
              updateSetting('mvUnreadSectionSize', Number(value));
              refetchCurrentList();
            }}
            options={UNREAD_SECTION_SIZES.map((size) => ({ value: String(size), label: t(`unread_section_size.${size}`) }))}
          />
        </SettingItem>
        )}

        <MessageListOrderSettings />

        {!isSettingHidden('tintListRowsByTag') && (
        <SettingItem label={tAppearance('tint_list_rows.label')} description={tAppearance('tint_list_rows.description')} locked={isSettingLocked('tintListRowsByTag')}>
          <ToggleSwitch
            checked={tintListRowsByTag}
            onChange={(checked) => updateSetting('tintListRowsByTag', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('showVerificationCodes') && (
        <SettingItem label={t('show_verification_codes.label')} description={t('show_verification_codes.description')} locked={isSettingLocked('showVerificationCodes')}>
          <ToggleSwitch
            checked={showVerificationCodes}
            onChange={(checked) => updateSetting('showVerificationCodes', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('showAttachmentChips') && (
        <SettingItem
          label={t('show_attachment_chips.label')}
          description={t('show_attachment_chips.description')}
          locked={isSettingLocked('showAttachmentChips')}
        >
          <ToggleSwitch
            checked={showAttachmentChips}
            onChange={(checked) => updateSetting('showAttachmentChips', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('showTagChips') && (
        <SettingItem
          label={t('show_tag_chips.label')}
          description={t('show_tag_chips.description')}
          locked={isSettingLocked('showTagChips')}
        >
          <ToggleSwitch
            checked={showTagChips}
            onChange={(checked) => updateSetting('showTagChips', checked)}
          />
        </SettingItem>
        )}

        <PrivacyLinkRow topic="senders" />
      </SettingsSection>

      {!actionRowsHidden && (
      <SettingsSection id="actions" title={tPage('sections.actions')}>
        {isFeatureEnabled('hoverActionsConfigEnabled') && !isSettingHidden('hoverActions') && (
        <div data-search-label={t('hover_actions.label')} className="py-3 border-b border-border last:border-0 space-y-3">
          <div>
            <label className="text-sm font-medium text-foreground">{t('hover_actions.label')}</label>
            <p className="text-xs text-muted-foreground mt-1">{t('hover_actions.description')}</p>
            {hoverActionsLocked && <OrgLockedNote className="mt-1" />}
          </div>
          {/* As in a SettingItem: the admin's choice stays readable, inert keeps mouse and keyboard off it. */}
          <div className={cn('flex flex-wrap gap-2', hoverActionsLocked && 'opacity-60')} inert={hoverActionsLocked || undefined}>
            {ALL_HOVER_ACTIONS.filter((action) => archiveActionEnabled || action.id !== 'archive').map((action) => {
              const isEnabled = hoverActions.includes(action.id);
              return (
                <button
                  key={action.id}
                  type="button"
                  onClick={() => {
                    const newActions = isEnabled
                      ? hoverActions.filter((a) => a !== action.id)
                      : [...hoverActions, action.id];
                    updateSetting('hoverActions', newActions);
                  }}
                  aria-pressed={isEnabled}
                  // Several can be on, so a check mark rather than the solid
                  // fill of a pick-one choice.
                  className={cn(
                    'inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-md transition-colors duration-150',
                    isEnabled ? 'bg-accent text-accent-foreground font-medium' : 'bg-muted hover:bg-accent text-muted-foreground',
                  )}
                >
                  {isEnabled && <Check className="w-3.5 h-3.5" />}
                  {t(`hover_actions.${action.labelKey}`)}
                </button>
              );
            })}
          </div>
          <HoverActionOrder archiveActionEnabled={archiveActionEnabled} locked={hoverActionsLocked} />
        </div>
        )}

        {/* Where the buttons sit: a row like the others, its control on the right. */}
        {isFeatureEnabled('hoverActionsConfigEnabled') && !isSettingHidden('hoverActionsMode') && (
          <SettingItem label={t('hover_actions.mode_label')} locked={isSettingLocked('hoverActionsMode')}>
            <RadioGroup
              value={hoverActionsMode}
              onChange={(mode) => updateSetting('hoverActionsMode', mode as 'inline' | 'floating')}
              options={(['inline', 'floating'] as const).map((mode) => ({ value: mode, label: t(`hover_actions.mode_${mode}`) }))}
            />
          </SettingItem>
        )}

        {isFeatureEnabled('hoverActionsConfigEnabled') && hoverActionsMode === 'floating' && !isSettingHidden('hoverActionsCorner') && (
          <SettingItem nested label={t('hover_actions.corner_label')} locked={isSettingLocked('hoverActionsCorner')}>
            <div className="grid grid-cols-2 gap-1.5 w-48">
              {(['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const).map((corner) => (
                <button
                  key={corner}
                  type="button"
                  aria-pressed={hoverActionsCorner === corner}
                  onClick={() => updateSetting('hoverActionsCorner', corner)}
                  className={cn(
                    'px-2 py-1.5 text-xs text-center rounded-md transition-colors duration-150',
                    hoverActionsCorner === corner ? 'bg-primary text-primary-foreground font-medium' : 'bg-muted hover:bg-accent text-foreground',
                  )}
                >
                  {t(`hover_actions.corner_${corner}`)}
                </button>
              ))}
            </div>
          </SettingItem>
        )}

        {touchDevice && !isSettingHidden('swipeRightAction') && (
          <SettingItem label={t('swipe_right_action.label')} description={t('swipe_right_action.description')} locked={isSettingLocked('swipeRightAction')}>
            <Select
              value={swipeShown(swipeRightAction)}
              onChange={(value) => updateSetting('swipeRightAction', value as typeof swipeRightAction)}
              options={swipeOptions}
            />
          </SettingItem>
        )}

        {touchDevice && !isSettingHidden('swipeLeftAction') && (
          <SettingItem label={t('swipe_left_action.label')} description={t('swipe_left_action.description')} locked={isSettingLocked('swipeLeftAction')}>
            <Select
              value={swipeShown(swipeLeftAction)}
              onChange={(value) => updateSetting('swipeLeftAction', value as typeof swipeLeftAction)}
              options={swipeOptions}
            />
          </SettingItem>
        )}
      </SettingsSection>
      )}

      {!deleteRowsHidden && (
      <SettingsSection id="delete" title={tPage('sections.delete')}>
        {!isSettingHidden('deleteAction') && (
        <SettingItem label={t('delete_action.label')} description={t('delete_action.description')} locked={isSettingLocked('deleteAction')}>
          <div className="flex flex-col gap-2">
            <Select
              value={deleteAction}
              onChange={(value) => updateSetting('deleteAction', value as 'trash' | 'trash-and-read' | 'permanent')}
              options={[
                { value: 'trash', label: t('delete_action.trash') },
                { value: 'trash-and-read', label: t('delete_action.trash_and_read') },
                { value: 'permanent', label: t('delete_action.permanent') },
              ]}
            />
            {deleteAction === 'permanent' && (
              <div className="flex items-start gap-2 p-2 rounded-md bg-destructive/10 text-destructive text-xs">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{t('delete_action.warning')}</span>
              </div>
            )}
          </div>
        </SettingItem>
        )}

        {!isSettingHidden('emptyFolderAction') && (
        <SettingItem label={t('empty_folder_action.label')} description={t('empty_folder_action.description')} locked={isSettingLocked('emptyFolderAction')}>
          <div className="flex flex-col gap-2">
            <Select
              value={emptyFolderAction}
              onChange={(value) => updateSetting('emptyFolderAction', value as EmptyFolderAction)}
              options={[
                { value: 'default', label: t('empty_folder_action.default') },
                { value: 'trash', label: t('empty_folder_action.trash') },
                { value: 'permanent', label: t('empty_folder_action.permanent') },
              ]}
            />
            {emptyFolderAction === 'permanent' && (
              <div className="flex items-start gap-2 p-2 rounded-md bg-destructive/10 text-destructive text-xs">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{t('empty_folder_action.warning')}</span>
              </div>
            )}
          </div>
        </SettingItem>
        )}

        {archiveActionEnabled && !isSettingHidden('archiveMode') && (
        <SettingItem label={t('archive_mode.label')} description={t('archive_mode.description')} locked={isSettingLocked('archiveMode')}>
          <div className="flex flex-col gap-2">
            <Select
              value={archiveMode}
              onChange={(value) => updateSetting('archiveMode', value as ArchiveMode)}
              options={[
                { value: 'single', label: t('archive_mode.single') },
                { value: 'year', label: t('archive_mode.year') },
                { value: 'month', label: t('archive_mode.month') },
              ]}
            />
            {archiveMode !== 'single' && (
              <div className="flex flex-col gap-2">
                <button
                  onClick={handleReorganizeArchive}
                  disabled={isReorganizing}
                  className="flex items-center gap-2 px-3 py-1.5 bg-muted hover:bg-accent rounded-md transition-colors text-sm disabled:opacity-50"
                >
                  {isReorganizing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Archive className="w-4 h-4" />
                  )}
                  <span>{t('archive_mode.reorganize')}</span>
                </button>
                {reorganizeResult && (
                  <p className="text-xs text-muted-foreground">{reorganizeResult}</p>
                )}
              </div>
            )}
          </div>
        </SettingItem>
        )}

        {!isSettingHidden('confirmBulkDelete') && (
        <SettingItem label={t('confirm_bulk_delete.label')} description={t('confirm_bulk_delete.description')} locked={isSettingLocked('confirmBulkDelete')}>
          <ToggleSwitch
            checked={confirmBulkDelete}
            onChange={(checked) => updateSetting('confirmBulkDelete', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('permanentlyDeleteJunk') && (
        <SettingItem label={t('permanently_delete_junk.label')} description={t('permanently_delete_junk.description')} locked={isSettingLocked('permanentlyDeleteJunk')} advanced>
          <ToggleSwitch
            checked={permanentlyDeleteJunk}
            onChange={(checked) => updateSetting('permanentlyDeleteJunk', checked)}
          />
        </SettingItem>
        )}
      </SettingsSection>
      )}

      {!loadingRowsHidden && (
      <SettingsSection id="loading" title={tPage('sections.loading')} advanced>
        {!isSettingHidden('emailsPerPage') && (
        <SettingItem label={t('emails_per_page.label')} description={t('emails_per_page.description')} locked={isSettingLocked('emailsPerPage')} advanced>
          <Select
            value={emailsPerPage.toString()}
            onChange={(value) => updateSetting('emailsPerPage', parseInt(value))}
            options={[
              { value: '10', label: t('emails_per_page.10') },
              { value: '25', label: t('emails_per_page.25') },
              { value: '50', label: t('emails_per_page.50') },
              { value: '100', label: t('emails_per_page.100') },
            ]}
          />
        </SettingItem>
        )}

        {!isSettingHidden('searchDefaultScope') && (
        <SettingItem label={t('search_default_scope.label')} description={t('search_default_scope.description')} locked={isSettingLocked('searchDefaultScope')} advanced>
          <Select
            value={searchDefaultScope}
            onChange={(value) => updateSetting('searchDefaultScope', value as SearchDefaultScope)}
            options={[
              { value: 'all', label: t('search_default_scope.all') },
              { value: 'folder', label: t('search_default_scope.folder') },
            ]}
          />
        </SettingItem>
        )}

        {!isSettingHidden('clearSearchOnFolderChange') && (
        <SettingItem label={t('clear_search_on_folder_change.label')} description={t('clear_search_on_folder_change.description')} locked={isSettingLocked('clearSearchOnFolderChange')} advanced>
          <ToggleSwitch
            checked={clearSearchOnFolderChange}
            onChange={(checked) => updateSetting('clearSearchOnFolderChange', checked)}
          />
        </SettingItem>
        )}
      </SettingsSection>
      )}
    </div>
  );
}
