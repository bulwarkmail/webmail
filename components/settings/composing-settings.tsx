"use client";

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSettingsStore } from '@/stores/settings-store';
import { undoSendOptions } from '@/stores/settings-state';
import type { MentionAddsRecipientTo, ReplyIdentityMatch, ReplyQuoteDisplay, SendDelaySeconds } from '@/stores/settings-state';
import { useAuthStore } from '@/stores/auth-store';
import { usePolicyStore } from '@/stores/policy-store';
import { SettingsSection, SettingItem, Select, ToggleSwitch } from './settings-section';
import { TemplateSettings } from './template-settings';
import { ProofreadingSettings } from './proofreading-settings';
import { PrivacyLinkRow, SettingsLinkRow, goToSettings } from './settings-link-row';
import { X } from '@/components/icons';
import { cn } from '@/lib/cn';
import { OrgLockedNote } from './org-locked-note';

/**
 * The Composing page: the editor, replying, what happens before a send,
 * templates (their own tab before), when signatures go in, and pointers to
 * where each address's signature and read receipts live, since people look
 * for them here.
 */
export function ComposingSettings() {
  const t = useTranslations('settings.email_behavior');
  const tPage = useTranslations('settings.composing_page');
  const tWords = useTranslations('compose_words');
  const tSignatures = useTranslations('uxs2_ident.signatures');
  const tTabs = useTranslations('settings.tabs');
  const templatesEnabled = usePolicyStore((s) => s.isFeatureEnabled('templatesEnabled'));
  // Each row follows an admin's lock or hide on its setting.
  const { isSettingLocked, isSettingHidden } = usePolicyStore();
  const keywordsLocked = isSettingLocked('attachmentReminderKeywords');
  const [newKeyword, setNewKeyword] = useState('');

  const {
    quickReplyEnabled,
    replyQuoteDisplay,
    replyUnderMessage,
    interfaceLayout,
    autoSelectReplyIdentity,
    replyIdentityMatch,
    plainTextMode,
    rtlEditingSupport,
    attachmentReminderEnabled,
    attachmentReminderKeywords,
    emptySubjectWarningEnabled,
    placeholderWarningEnabled,
    recipientMentionsEnabled,
    mentionAddsRecipientTo,
    sharedSentRecipientSuggestions,
    collectRecipientAddresses,
    sendDelaySeconds,
    signaturePosition,
    signatureNewMailEnabled,
    signatureReplyForwardEnabled,
    signatureSeparatorEnabled,
    archiveAfterReply,
    requireTlsDefault,
    updateSetting,
  } = useSettingsStore();
  const { client } = useAuthStore();
  const delayedSendSupported = client?.hasDelayedSend() ?? false;
  const requireTlsSupported = client?.supportsSubmissionExtension?.('REQUIRETLS') ?? false;
  // Catch-all matching only rewrites From, which the admin can switch off.
  const customFromEnabled = usePolicyStore((s) => s.isFeatureEnabled('customFromEnabled'));
  const archiveActionEnabled = usePolicyStore((s) => s.isFeatureEnabled('archiveActionEnabled'));

  return (
    <div className="space-y-8">
      <SettingsSection id="editor" title={tPage('title')} description={tPage('description')}>
        {!isSettingHidden('plainTextMode') && (
        <SettingItem label={t('plain_text_mode.label')} description={t('plain_text_mode.description')} locked={isSettingLocked('plainTextMode')}>
          <ToggleSwitch
            checked={plainTextMode}
            onChange={(checked) => updateSetting('plainTextMode', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('recipientMentionsEnabled') && (
        <SettingItem label={t('recipient_mentions.label')} description={t('recipient_mentions.description')} locked={isSettingLocked('recipientMentionsEnabled')}>
          <ToggleSwitch
            checked={recipientMentionsEnabled}
            onChange={(checked) => updateSetting('recipientMentionsEnabled', checked)}
          />
        </SettingItem>
        )}

        {recipientMentionsEnabled && !isSettingHidden('mentionAddsRecipientTo') && (
          <SettingItem nested label={t('mention_adds_recipient.label')} description={t('mention_adds_recipient.description')} locked={isSettingLocked('mentionAddsRecipientTo')}>
            <Select
              value={mentionAddsRecipientTo}
              onChange={(value) => updateSetting('mentionAddsRecipientTo', value as MentionAddsRecipientTo)}
              options={[
                { value: 'to', label: t('mention_adds_recipient.to') },
                { value: 'cc', label: t('mention_adds_recipient.cc') },
                { value: 'off', label: t('mention_adds_recipient.off') },
              ]}
            />
          </SettingItem>
        )}

        {!isSettingHidden('sharedSentRecipientSuggestions') && (
        <SettingItem label={t('shared_sent_recipients.label')} description={t('shared_sent_recipients.description')} locked={isSettingLocked('sharedSentRecipientSuggestions')}>
          <ToggleSwitch
            checked={sharedSentRecipientSuggestions}
            onChange={(checked) => updateSetting('sharedSentRecipientSuggestions', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('collectRecipientAddresses') && (
        <SettingItem label={t('collect_recipient_addresses.label')} description={t('collect_recipient_addresses.description')} locked={isSettingLocked('collectRecipientAddresses')}>
          <ToggleSwitch
            checked={collectRecipientAddresses}
            onChange={(checked) => updateSetting('collectRecipientAddresses', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('rtlEditingSupport') && (
        <SettingItem advanced label={t('rtl_editing.label')} description={t('rtl_editing.description')} locked={isSettingLocked('rtlEditingSupport')}>
          <ToggleSwitch
            checked={rtlEditingSupport}
            onChange={(checked) => updateSetting('rtlEditingSupport', checked)}
          />
        </SettingItem>
        )}
      </SettingsSection>

      <ProofreadingSettings />

      <SettingsSection id="replying" title={tPage('sections.replying')}>
        {/* Mountain View floats a reply in a window over the list instead. */}
        {interfaceLayout !== 'mountain-view' && !isSettingHidden('replyUnderMessage') && (
        <SettingItem label={t('reply_under_message.label')} description={t('reply_under_message.description')} locked={isSettingLocked('replyUnderMessage')}>
          <ToggleSwitch
            checked={replyUnderMessage}
            onChange={(checked) => updateSetting('replyUnderMessage', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('quickReplyEnabled') && (
        <SettingItem label={t('quick_reply.label')} description={t('quick_reply.description')} locked={isSettingLocked('quickReplyEnabled')}>
          <ToggleSwitch
            checked={quickReplyEnabled}
            onChange={(checked) => updateSetting('quickReplyEnabled', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('replyQuoteDisplay') && (
        <SettingItem label={t('reply_quote.label')} description={t('reply_quote.description')} locked={isSettingLocked('replyQuoteDisplay')}>
          <Select
            value={replyQuoteDisplay}
            onChange={(value) => updateSetting('replyQuoteDisplay', value as ReplyQuoteDisplay)}
            options={[
              { value: 'collapsed', label: t('reply_quote.collapsed') },
              { value: 'expanded', label: t('reply_quote.expanded') },
            ]}
          />
        </SettingItem>
        )}

        {!isSettingHidden('autoSelectReplyIdentity') && (
        <SettingItem label={tWords('reply_from_received.label')} description={tWords('reply_from_received.description')} locked={isSettingLocked('autoSelectReplyIdentity')}>
          <ToggleSwitch
            checked={autoSelectReplyIdentity}
            onChange={(checked) => updateSetting('autoSelectReplyIdentity', checked)}
          />
        </SettingItem>
        )}

        {autoSelectReplyIdentity && customFromEnabled && !isSettingHidden('replyIdentityMatch') && (
          <SettingItem nested label={t('reply_identity_match.label')} description={t('reply_identity_match.description')} locked={isSettingLocked('replyIdentityMatch')}>
            <Select
              value={replyIdentityMatch}
              onChange={(value) => updateSetting('replyIdentityMatch', value as ReplyIdentityMatch)}
              options={[
                { value: 'exact', label: t('reply_identity_match.exact') },
                { value: 'domain', label: t('reply_identity_match.domain') },
              ]}
            />
          </SettingItem>
        )}

        {/* Each address's signature is on Account, with the address. */}
        <SettingsLinkRow
          label={tSignatures('title')}
          description={tSignatures('link_description')}
          button={tTabs('account')}
          onClick={() => goToSettings('account', 'addresses')}
        />

        {!isSettingHidden('signaturePosition') && (
        <SettingItem label={t('signature_position.label')} description={t('signature_position.description')} locked={isSettingLocked('signaturePosition')}>
          <Select
            value={signaturePosition}
            onChange={(value) => updateSetting('signaturePosition', value as 'above_quote' | 'below_quote')}
            options={[
              { value: 'above_quote', label: t('signature_position.above_quote') },
              { value: 'below_quote', label: t('signature_position.below_quote') },
            ]}
          />
        </SettingItem>
        )}

        {!isSettingHidden('signatureNewMailEnabled') && (
        <SettingItem label={t('signature_new_mail.label')} description={t('signature_new_mail.description')} locked={isSettingLocked('signatureNewMailEnabled')}>
          <ToggleSwitch
            checked={signatureNewMailEnabled}
            onChange={(checked) => updateSetting('signatureNewMailEnabled', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('signatureReplyForwardEnabled') && (
        <SettingItem label={t('signature_reply_forward.label')} description={t('signature_reply_forward.description')} locked={isSettingLocked('signatureReplyForwardEnabled')}>
          <ToggleSwitch
            checked={signatureReplyForwardEnabled}
            onChange={(checked) => updateSetting('signatureReplyForwardEnabled', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('signatureSeparatorEnabled') && (
        <SettingItem advanced label={t('signature_separator.label')} description={t('signature_separator.description')} locked={isSettingLocked('signatureSeparatorEnabled')}>
          <ToggleSwitch
            checked={signatureSeparatorEnabled}
            onChange={(checked) => updateSetting('signatureSeparatorEnabled', checked)}
          />
        </SettingItem>
        )}
      </SettingsSection>

      <SettingsSection id="sending" title={tPage('sections.sending')}>
        {!isSettingHidden('sendDelaySeconds') && (
        <SettingItem label={tWords('undo_send.label')} description={tWords('undo_send.description')} locked={isSettingLocked('sendDelaySeconds')}>
          <div className="flex flex-col items-end gap-1">
            <Select
              value={String(sendDelaySeconds)}
              onChange={(value) => updateSetting('sendDelaySeconds', Number(value) as SendDelaySeconds)}
              options={undoSendOptions(sendDelaySeconds).map((seconds) => ({
                value: String(seconds),
                label: seconds === 0 ? t('send_delay.off') : t('send_delay.seconds', { seconds }),
              }))}
            />
            {sendDelaySeconds > 0 && !delayedSendSupported && (
              <p className="max-w-64 text-end text-xs text-amber-600 dark:text-amber-400">{t('send_delay.unsupported')}</p>
            )}
          </div>
        </SettingItem>
        )}

        {!isSettingHidden('attachmentReminderEnabled') && (
        <SettingItem label={t('attachment_reminder.label')} description={t('attachment_reminder.description')} locked={isSettingLocked('attachmentReminderEnabled')}>
          <ToggleSwitch
            checked={attachmentReminderEnabled}
            onChange={(checked) => updateSetting('attachmentReminderEnabled', checked)}
          />
        </SettingItem>
        )}
        {attachmentReminderEnabled && !isSettingHidden('attachmentReminderKeywords') && (
          <div className="py-3 border-b border-border space-y-2">
            <div>
              <label className="text-sm font-medium text-foreground">{t('attachment_reminder.keywords_label')}</label>
              <p className="text-xs text-muted-foreground mt-1">{t('attachment_reminder.keywords_description')}</p>
              {keywordsLocked && <OrgLockedNote className="mt-1" />}
            </div>
            {/* As in a SettingItem: the admin's words stay readable, inert keeps mouse and keyboard off them. */}
            <div className={cn('flex flex-wrap gap-1.5', keywordsLocked && 'opacity-60')} inert={keywordsLocked || undefined}>
              {attachmentReminderKeywords.map((kw) => (
                <span key={kw} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-muted text-foreground">
                  {kw}
                  <button
                    type="button"
                    aria-label={t('attachment_reminder.remove')}
                    onClick={() => updateSetting('attachmentReminderKeywords', attachmentReminderKeywords.filter(k => k !== kw))}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
            <form
              className={cn('flex gap-2', keywordsLocked && 'opacity-60')}
              inert={keywordsLocked || undefined}
              onSubmit={(e) => {
                e.preventDefault();
                const trimmed = newKeyword.trim().toLowerCase();
                if (trimmed && !attachmentReminderKeywords.includes(trimmed)) {
                  updateSetting('attachmentReminderKeywords', [...attachmentReminderKeywords, trimmed]);
                }
                setNewKeyword('');
              }}
            >
              <input
                aria-label={t('attachment_reminder.add_placeholder')}
                type="text"
                value={newKeyword}
                onChange={(e) => setNewKeyword(e.target.value)}
                placeholder={t('attachment_reminder.add_placeholder')}
                className="flex-1 min-w-0 px-2 py-1 text-sm bg-background border border-border rounded-md focus:outline-hidden"
              />
              <button
                type="submit"
                disabled={!newKeyword.trim()}
                className="px-3 py-1 text-sm bg-muted hover:bg-accent rounded-md disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {t('attachment_reminder.add')}
              </button>
            </form>
          </div>
        )}

        {!isSettingHidden('emptySubjectWarningEnabled') && (
        <SettingItem label={t('empty_subject_warning.label')} description={t('empty_subject_warning.description')} locked={isSettingLocked('emptySubjectWarningEnabled')}>
          <ToggleSwitch
            checked={emptySubjectWarningEnabled}
            onChange={(checked) => updateSetting('emptySubjectWarningEnabled', checked)}
          />
        </SettingItem>
        )}

        {!isSettingHidden('placeholderWarningEnabled') && (
        <SettingItem label={t('placeholder_warning.label')} description={t('placeholder_warning.description')} locked={isSettingLocked('placeholderWarningEnabled')}>
          <ToggleSwitch
            checked={placeholderWarningEnabled}
            onChange={(checked) => updateSetting('placeholderWarningEnabled', checked)}
          />
        </SettingItem>
        )}

        {archiveActionEnabled && !isSettingHidden('archiveAfterReply') && (
          <SettingItem label={t('archive_after_reply.label')} description={t('archive_after_reply.description')} locked={isSettingLocked('archiveAfterReply')}>
            <ToggleSwitch
              checked={archiveAfterReply}
              onChange={(checked) => updateSetting('archiveAfterReply', checked)}
            />
          </SettingItem>
        )}

        {/* Advanced, as its switch in the composer. */}
        {requireTlsSupported && !isSettingHidden('requireTlsDefault') && (
        <SettingItem advanced label={t('require_tls.label')} description={t('require_tls.description')} locked={isSettingLocked('requireTlsDefault')}>
          <ToggleSwitch
            checked={requireTlsDefault}
            onChange={(checked) => updateSetting('requireTlsDefault', checked)}
          />
        </SettingItem>
        )}

        <PrivacyLinkRow topic="receipts" />
      </SettingsSection>

      {templatesEnabled && <TemplateSettings />}
    </div>
  );
}
