"use client";

import { useTranslations } from 'next-intl';
import { useSettingsStore } from '@/stores/settings-store';
import { SettingsSection, SettingItem, Select, ToggleSwitch } from './settings-section';
import { DownloadsSettings } from './downloads-settings';
import { PrivacyLinkRow, SettingsLinkRow, goToSettings } from './settings-link-row';
import { Check } from '@/components/icons';
import { cn } from '@/lib/cn';
import { IS_LITE } from '@/lib/lite';
import { stalwartSpamHeaders as spamHeadersShown } from '@/lib/trusted-authserv';
import { forgetEmailPrefetches } from '@/lib/email-prefetch';
import { useEmailStore } from '@/stores/email-store';
import { OrgLockedNote } from './org-locked-note';
import { usePolicyStore } from '@/stores/policy-store';
import { useReturnToListChoice } from '@/hooks/use-return-to-list';
import { chooseReturnToList, type ReturnToListChoice } from '@/lib/return-to-list';
import { usePopoutsAvailable } from '@/hooks/use-popouts-available';
import { useUIStore } from '@/stores/ui-store';
import { hasDesktopWindows } from '@/lib/popout/support';
import { useIsDesktopApp } from '@/hooks/use-is-desktop-app';
import { ALL_ATTACHMENT_ACTIONS, type AttachmentAction, type AttachmentPreviewIn, type MessageDoubleClick } from '@/stores/settings-state';

/**
 * The Reading page: the open message. Opening it, how its body is drawn,
 * attachments, and (Advanced) how downloads are named, the former Downloads
 * tab. Remote images and trusted senders are on Privacy, with a link here;
 * list, delete and swipe rows live on the Message list page.
 */
export function ReadingSettings() {
  const t = useTranslations('settings.email_behavior');
  const tPage = useTranslations('settings.reading_page');
  const returnToList = useReturnToListChoice();
  const { isSettingLocked, isSettingHidden, isFeatureEnabled } = usePolicyStore();
  const attachmentActionsLocked = isSettingLocked('attachmentActions');
  const phone = useUIStore((state) => state.isMobile);
  // On a phone a preview always takes the whole screen.
  const offerPreviewIn = !phone && !isSettingHidden('attachmentPreviewIn');
  // With each of its rows hidden by the admin, the section has nothing to show.
  const attachmentRowsHidden = isSettingHidden('mailAttachmentAction') && isSettingHidden('attachmentImagePreviewsEnabled') &&
    isSettingHidden('hideInlineImageAttachments') && isSettingHidden('attachmentActions') && !offerPreviewIn;
  // Save to Files only with the Files app, Copy as file only in the desktop app.
  const desktopApp = useIsDesktopApp();
  const offeredAttachmentActions = ALL_ATTACHMENT_ACTIONS.filter((action) =>
    (action.id !== 'saveToFiles' || isFeatureEnabled('filesEnabled')) && (action.id !== 'copyAsFile' || desktopApp));
  // Only where a message can open in a window of its own; the desktop app
  // has its own switch under its window settings (#1814).
  const messagePopouts = usePopoutsAvailable('message');
  const offerDoubleClick = messagePopouts && !hasDesktopWindows() && !isSettingHidden('messageDoubleClick');
  // A phone has no Ctrl or Shift to click with.
  const offerDesktopClicks = !phone && !isSettingHidden('desktopClicks');

  const {
    markAsReadDelay,
    markReadOnReply,
    messageDoubleClick,
    mailAttachmentAction,
    attachmentPreviewIn,
    hideInlineImageAttachments,
    attachmentImagePreviewsEnabled,
    attachmentActions,
    messageSpacing,
    emailAlwaysLightMode,
    alwaysCollapseQuotes,
    showConversationInReader,
    desktopClicks,
    stalwartSpamHeaders,
    updateSetting,
  } = useSettingsStore();

  return (
    <div className="space-y-8">
      <SettingsSection id="opening" title={tPage('title')} description={tPage('description')}>
        {!isSettingHidden('markAsReadDelay') && (
        <SettingItem label={t('mark_read.label')} description={t('mark_read.description')} locked={isSettingLocked('markAsReadDelay')}>
          <Select
            value={markAsReadDelay.toString()}
            onChange={(value) => updateSetting('markAsReadDelay', parseInt(value))}
            options={[
              { value: '0', label: t('mark_read.instant') },
              { value: '3000', label: t('mark_read.delay_3s') },
              { value: '5000', label: t('mark_read.delay_5s') },
              { value: '-1', label: t('mark_read.never') },
            ]}
          />
        </SettingItem>
        )}

        {!isSettingHidden('markReadOnReply') && (
        <SettingItem label={t('mark_read_on_reply.label')} description={t('mark_read_on_reply.description')} locked={isSettingLocked('markReadOnReply')}>
          <ToggleSwitch
            checked={markReadOnReply}
            onChange={(checked) => updateSetting('markReadOnReply', checked)}
            testId="settings-mark-read-on-reply"
          />
        </SettingItem>
        )}

        {offerDoubleClick && (
        <SettingItem label={t('message_double_click.label')} description={t('message_double_click.description')} locked={isSettingLocked('messageDoubleClick')}>
          <Select
            value={messageDoubleClick}
            onChange={(value) => updateSetting('messageDoubleClick', value as MessageDoubleClick)}
            options={[
              { value: 'reading-pane', label: t('message_double_click.reading_pane') },
              { value: 'new-window', label: t('message_double_click.new_window') },
            ]}
          />
        </SettingItem>
        )}

        {!isSettingHidden('returnToListAfterAction') && (
        <SettingItem
          label={t('after_action.label')}
          description={returnToList.choice === 'automatic' ? t('after_action.automatic_description') : undefined}
          locked={isSettingLocked('returnToListAfterAction')}
        >
          <Select
            value={returnToList.choice}
            onChange={(value) => chooseReturnToList(value as ReturnToListChoice)}
            options={returnToList.choices.map((choice) => ({ value: choice, label: t(`after_action.${choice}`) }))}
          />
        </SettingItem>
        )}

        {!isSettingHidden('showConversationInReader') && (
        <SettingItem label={t('show_conversation.label')} description={t('show_conversation.description')} locked={isSettingLocked('showConversationInReader')}>
          <ToggleSwitch
            checked={showConversationInReader}
            onChange={(checked) => updateSetting('showConversationInReader', checked)}
            testId="settings-show-conversation"
          />
        </SettingItem>
        )}

        {offerDesktopClicks && (
        <SettingItem label={t('desktop_clicks.label')} description={t('desktop_clicks.description')} locked={isSettingLocked('desktopClicks')}>
          <ToggleSwitch
            checked={desktopClicks}
            onChange={(checked) => updateSetting('desktopClicks', checked)}
            testId="settings-desktop-clicks"
          />
        </SettingItem>
        )}
      </SettingsSection>

      <SettingsSection id="display" title={tPage('sections.display')}>
        {!isSettingHidden('messageSpacing') && (
        <SettingItem label={t('message_spacing.label')} description={t('message_spacing.description')} locked={isSettingLocked('messageSpacing')}>
          <Select
            value={messageSpacing}
            onChange={(value) => updateSetting('messageSpacing', value as typeof messageSpacing)}
            options={[
              { value: 'auto', label: t('message_spacing.auto') },
              { value: 'always', label: t('message_spacing.always') },
              { value: 'edge', label: t('message_spacing.edge') },
            ]}
          />
        </SettingItem>
        )}

        {/* The plain text font is part of the font settings on Accessibility. */}
        <SettingsLinkRow
          label={tPage('plain_text_font_link.label')}
          description={tPage('plain_text_font_link.description')}
          button={tPage('plain_text_font_link.button')}
          onClick={() => goToSettings('accessibility', 'text')}
        />

        <SettingItem label={t('always_light_mode.label')} description={t('always_light_mode.description')}>
          <ToggleSwitch
            checked={emailAlwaysLightMode}
            onChange={(checked) => updateSetting('emailAlwaysLightMode', checked)}
          />
        </SettingItem>

        {!isSettingHidden('alwaysCollapseQuotes') && (
        <SettingItem label={t('always_collapse_quotes.label')} description={t('always_collapse_quotes.description')} locked={isSettingLocked('alwaysCollapseQuotes')}>
          <ToggleSwitch
            checked={alwaysCollapseQuotes}
            onChange={(checked) => updateSetting('alwaysCollapseQuotes', checked)}
            testId="settings-always-collapse-quotes"
          />
        </SettingItem>
        )}

        {/* The full edition leaves this to the admin (STALWART_SPAM_HEADERS). */}
        {IS_LITE && (
        <SettingItem label={t('stalwart_spam_score.label')} description={t('stalwart_spam_score.description')}>
          <ToggleSwitch
            checked={stalwartSpamHeaders ?? spamHeadersShown()}
            onChange={(checked) => {
              updateSetting('stalwartSpamHeaders', checked);
              // Loaded messages were read under the old choice: fetch them anew.
              forgetEmailPrefetches();
              useEmailStore.setState({ selectedEmail: null });
            }}
            testId="settings-stalwart-spam-score"
          />
        </SettingItem>
        )}

        <PrivacyLinkRow topic="images" />
      </SettingsSection>

      {!attachmentRowsHidden && (
      <SettingsSection id="attachments" title={tPage('sections.attachments')}>
        {!isSettingHidden('mailAttachmentAction') && (
        <SettingItem label={t('attachment_click_action.label')} description={t('attachment_click_action.description')} locked={isSettingLocked('mailAttachmentAction')}>
          <Select
            value={mailAttachmentAction}
            onChange={(value) => updateSetting('mailAttachmentAction', value as 'preview' | 'download')}
            options={[
              { value: 'preview', label: t('attachment_click_action.preview') },
              { value: 'download', label: t('attachment_click_action.download') },
            ]}
          />
        </SettingItem>
        )}

        {offerPreviewIn && (
        <SettingItem label={t('attachment_preview_in.label')} locked={isSettingLocked('attachmentPreviewIn')}>
          <Select
            value={attachmentPreviewIn}
            onChange={(value) => updateSetting('attachmentPreviewIn', value as AttachmentPreviewIn)}
            options={[
              { value: 'window', label: t('attachment_preview_in.window') },
              { value: 'mail-area', label: t('attachment_preview_in.mail_area') },
            ]}
          />
        </SettingItem>
        )}

        {!isSettingHidden('attachmentImagePreviewsEnabled') && (
        <SettingItem label={t('attachment_image_previews.label')} description={t('attachment_image_previews.description')} locked={isSettingLocked('attachmentImagePreviewsEnabled')}>
          <ToggleSwitch
            checked={attachmentImagePreviewsEnabled}
            onChange={(checked) => updateSetting('attachmentImagePreviewsEnabled', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('hideInlineImageAttachments') && (
        <SettingItem label={t('hide_inline_image_attachments.label')} description={t('hide_inline_image_attachments.description')} locked={isSettingLocked('hideInlineImageAttachments')}>
          <ToggleSwitch
            checked={hideInlineImageAttachments}
            onChange={(checked) => updateSetting('hideInlineImageAttachments', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('attachmentActions') && (
        <div data-search-label={t('attachment_actions.label')} className="py-3 border-b border-border last:border-0 space-y-3">
          <div>
            <label className="text-sm font-medium text-foreground">{t('attachment_actions.label')}</label>
            <p className="text-xs text-muted-foreground mt-1">{t('attachment_actions.description')}</p>
            {attachmentActionsLocked && <OrgLockedNote className="mt-1" />}
          </div>
          {/* As in a SettingItem: the admin's choice stays readable, inert keeps mouse and keyboard off it. */}
          <div className={cn('flex flex-wrap gap-2', attachmentActionsLocked && 'opacity-60')} inert={attachmentActionsLocked || undefined}>
            {offeredAttachmentActions.map((action) => {
              const isEnabled = attachmentActions.includes(action.id);
              return (
                <button
                  key={action.id}
                  type="button"
                  onClick={() => updateSetting('attachmentActions', isEnabled
                    ? attachmentActions.filter((a: AttachmentAction) => a !== action.id)
                    : [...attachmentActions, action.id])}
                  aria-pressed={isEnabled}
                  className={cn(
                    'inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-md transition-colors duration-150',
                    isEnabled ? 'bg-accent text-accent-foreground font-medium' : 'bg-muted hover:bg-accent text-muted-foreground',
                  )}
                >
                  {isEnabled && <Check className="w-3.5 h-3.5" />}
                  {t(`attachment_actions.${action.labelKey}`)}
                </button>
              );
            })}
          </div>
        </div>
        )}
      </SettingsSection>
      )}

      <DownloadsSettings />
    </div>
  );
}
