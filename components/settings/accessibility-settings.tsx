"use client";

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useSettingsStore } from '@/stores/settings-store';
import type { SettingsState } from '@/stores/settings-state';
import { usePolicyStore } from '@/stores/policy-store';
import { SettingsSection, SettingItem, RadioGroup, Select, ToggleSwitch } from './settings-section';
import { Button } from '@/components/ui/button';
import { ChevronRight, Keyboard } from '@/components/icons';
import { useAuthStore } from '@/stores/auth-store';
import { openKeyboardShortcuts } from '@/lib/app-commands';
import { voicesForLocale } from '@/lib/read-aloud';
import { wordingFor } from '@/lib/desktop/wording';
import { percentLabel } from '@/lib/percent-label';
import { useSpeechVoices } from '@/hooks/use-read-aloud';
import {
  ACCESSIBILITY_KEYS,
  FONT_SIZES,
  MAIL_MIN_FONT_SIZES,
  MAIL_TEXT_SCALES,
  READ_ALOUD_RATES,
  TOAST_DURATIONS,
  toastDurationAtLeast,
  type FontSize,
} from '@/lib/accessibility-settings';
import {
  ACCESSIBILITY_PRESET_IDS,
  PRESET_SETTING_LABELS,
  presetChanges,
  type AccessibilityPresetId,
  type PresetChange,
} from '@/lib/accessibility-presets';
import { AccessibilityPresetPreview } from './accessibility-preset-preview';
import { FONT_SIZES as COMPOSE_FONT_SIZES } from '@/components/email/font-size';
import { COMPOSE_FONTS } from '@/lib/compose-fonts';

type SettingKey = Parameters<ReturnType<typeof useSettingsStore.getState>['updateSetting']>[0];

/** What Reset gives back: the settings only this page has. */
// Do not disturb lives on Notifications now (settings-p3-6): this page's Reset leaves it.
const RESET_KEYS: SettingKey[] = [...ACCESSIBILITY_KEYS.filter((key) => key !== 'doNotDisturb'), 'fontSize', 'plainTextFont', 'sendConfirmation'];

/** Opens another settings page (and section) the way deep links do. */
function goToSettings(tab: string, section?: string) {
  window.dispatchEvent(new CustomEvent('settings-tab-change', { detail: section ? { tab, section } : tab }));
}

type BooleanSetting = { [K in SettingKey]: SettingsState[K] extends boolean ? K : never }[SettingKey];
type ChoiceSetting = { [K in SettingKey]: SettingsState[K] extends string ? K : never }[SettingKey];

interface RowText {
  label: string;
  description: string;
}

/** A row that turns one setting on or off. */
function ToggleRow({ label, description, setting, locked }: RowText & { setting: BooleanSetting; locked?: boolean }) {
  const checked = useSettingsStore((s) => s[setting]);
  const updateSetting = useSettingsStore((s) => s.updateSetting);
  return (
    <SettingItem label={label} description={description} locked={locked}>
      <ToggleSwitch checked={checked} onChange={(value) => updateSetting(setting, value)} />
    </SettingItem>
  );
}

/** A row that picks one of a few values of a setting. */
function RadioRow({ label, description, setting, options }: RowText & { setting: ChoiceSetting; options: { value: string; label: string }[] }) {
  const value = useSettingsStore((s) => s[setting]);
  const updateSetting = useSettingsStore((s) => s.updateSetting);
  return (
    <SettingItem label={label} description={description}>
      <RadioGroup value={value} onChange={(next) => updateSetting(setting, next as never)} options={options} />
    </SettingItem>
  );
}

/** A row that leads to the page where a related setting lives. */
function LinkRow({ label, description, button, onClick }: RowText & { button: string; onClick: () => void }) {
  return (
    <SettingItem label={label} description={description}>
      <Button variant="outline" size="sm" onClick={onClick}>
        {button}
        <ChevronRight className="w-4 h-4 ms-1" />
      </Button>
    </SettingItem>
  );
}

/**
 * Settings > Accessibility: presets on top, then the options by topic. Only
 * settings about access live here; everyday preferences that help too
 * (density, conversation view, undo send, sounds…) stay on their own page,
 * and a link row in the matching section leads there. One setting, one place.
 */
export function AccessibilitySettings() {
  const t = useTranslations('settings.accessibility');
  const tRoot = useTranslations();
  const tLinks = useTranslations('uxs_structure.a11y_links');
  const tWords = useTranslations('ux_p3_words');
  const settings = useSettingsStore();
  const { updateSetting, resetSettings } = settings;
  const { isSettingLocked, isSettingHidden, getRestriction, isFeatureEnabled } = usePolicyStore();
  const calendarShown = (useAuthStore((s) => s.client)?.supportsCalendars() ?? false) && isFeatureEnabled('calendarEnabled');
  const [applied, setApplied] = useState<{ id: AccessibilityPresetId; changes: PresetChange[] } | null>(null);
  const [resetDone, setResetDone] = useState(false);
  const locale = useLocale();
  const speechVoices = useSpeechVoices();

  const toastMin = getRestriction('toastDuration')?.min;
  const allowsValue = (key: string, value: unknown) =>
    key !== 'toastDuration' || typeof toastMin !== 'number' || toastDurationAtLeast(value as number, toastMin);

  const set = (key: string, value: unknown) => updateSetting(key as SettingKey, value as never);

  const applyPreset = (id: AccessibilityPresetId) => {
    const changes = presetChanges(id, useSettingsStore.getState() as unknown as Record<string, unknown>, isSettingLocked, allowsValue);
    for (const change of changes) set(change.key, change.to);
    setApplied({ id, changes });
    setResetDone(false);
  };

  const undoPreset = () => {
    if (!applied) return;
    for (const change of applied.changes) set(change.key, change.from);
    setApplied(null);
  };

  // Forgets the user's own values, so the organisation's defaults (or
  // Bulwark's) apply again. Shared everyday settings shown here too stay.
  const resetAll = () => {
    resetSettings(RESET_KEYS.filter((key) => !isSettingLocked(key)));
    setApplied(null);
    setResetDone(true);
  };

  const systemToggle = (key: 'reduceMotion' | 'reduceTransparency' | 'pauseAnimatedImages' | 'largeTargets') => (
    <RadioGroup
      value={settings[key]}
      onChange={(value) => set(key, value)}
      options={[
        { value: 'system', label: t('system') },
        { value: 'on', label: t('on') },
        { value: 'off', label: t('off') },
      ]}
    />
  );

  // Voices for the interface language, plus the one already chosen even if
  // this browser doesn't have it (another device may).
  const localeVoices = voicesForLocale(speechVoices, locale);
  const readAloudVoiceOptions = [
    { value: '', label: wordingFor({ app: tWords('voice_default_app'), browser: t('read_aloud_voice.default') }) },
    ...localeVoices.map((voice) => ({ value: voice.voiceURI, label: voice.name })),
    ...(settings.readAloudVoice && !localeVoices.some((voice) => voice.voiceURI === settings.readAloudVoice)
      ? [{ value: settings.readAloudVoice, label: speechVoices.find((voice) => voice.voiceURI === settings.readAloudVoice)?.name ?? settings.readAloudVoice }]
      : []),
  ];

  const toastOptions = TOAST_DURATIONS
    .filter((value) => allowsValue('toastDuration', value))
    .map((value) => ({
      value: String(value),
      label: value === 0 ? t('toast_duration.until_closed') : t('toast_duration.seconds', { seconds: value }),
    }));

  return (
    <div className="space-y-8">
      <SettingsSection id="presets" title={t('presets.title')} description={t('presets.description')}>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label={t('presets.title')}>
          {ACCESSIBILITY_PRESET_IDS.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => applyPreset(id)}
              className="flex items-start gap-3 text-start rounded-md border border-border px-3 py-2.5 hover:bg-muted transition-colors"
            >
              <AccessibilityPresetPreview id={id} />
              <span className="min-w-0 wrap-anywhere">
                <span className="block text-sm font-medium text-foreground">{t(`presets.${id}.label`)}</span>
                <span className="block text-xs text-muted-foreground mt-0.5">{t(`presets.${id}.description`)}</span>
              </span>
            </button>
          ))}
        </div>
        <div role="status" aria-live="polite">
          {applied && (
            <div className="rounded-md border border-border bg-muted/40 px-3 py-2.5 space-y-2" data-testid="preset-summary">
              <p className="text-sm font-medium text-foreground">
                {applied.changes.length === 0
                  ? t('presets.nothing_changed', { name: t(`presets.${applied.id}.label`) })
                  : t('presets.applied', { name: t(`presets.${applied.id}.label`), count: applied.changes.length })}
              </p>
              {applied.changes.length > 0 && (
                <ul className="text-xs text-muted-foreground list-disc ps-5 space-y-0.5">
                  {applied.changes.map((change) => (
                    <li key={change.key}>{PRESET_SETTING_LABELS[change.key] ? tRoot(PRESET_SETTING_LABELS[change.key]) : change.key}</li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap gap-2">
                {applied.changes.length > 0 && (
                  <Button variant="outline" size="sm" onClick={undoPreset}>{t('presets.undo')}</Button>
                )}
                {!settings.showAccessibilityButton && (
                  <Button variant="outline" size="sm" onClick={() => set('showAccessibilityButton', true)}>
                    {t('presets.show_button')}
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
        <ToggleRow label={t('quick_button.label')} description={t('quick_button.description')} setting="showAccessibilityButton" />
      </SettingsSection>

      <SettingsSection id="text" title={t('sections.text')}>
        <SettingItem label={t('text_size.label')} description={wordingFor({ app: tWords('text_size_app'), browser: t('text_size.description') })}>
          <Select
            value={settings.fontSize}
            onChange={(value) => set('fontSize', value as FontSize)}
            options={FONT_SIZES.map((size) => ({ value: size, label: t(`text_size.${size}`) }))}
          />
        </SettingItem>
        <SettingItem label={t('font.label')} description={t('font.description')}>
          <Select
            value={settings.appFont}
            onChange={(value) => set('appFont', value)}
            options={[
              { value: 'default', label: t('font.default') },
              { value: 'atkinson', label: 'Atkinson Hyperlegible' },
              { value: 'lexend', label: 'Lexend' },
              { value: 'opendyslexic', label: 'OpenDyslexic' },
            ]}
          />
        </SettingItem>
        <SettingItem label={t('plain_text_font.label')} description={t('plain_text_font.description')}>
          <Select
            value={settings.plainTextFont}
            onChange={(value) => set('plainTextFont', value)}
            options={[
              { value: 'sans', label: t('plain_text_font.sans') },
              { value: 'mono', label: t('plain_text_font.mono') },
            ]}
          />
        </SettingItem>
        <RadioRow
          label={t('line_spacing.label')}
          description={t('line_spacing.description')}
          setting="lineSpacing"
          options={[
            { value: 'normal', label: t('spacing.normal') },
            { value: 'relaxed', label: t('spacing.relaxed') },
            { value: 'loose', label: t('spacing.loose') },
          ]}
        />
        <RadioRow
          label={t('letter_spacing.label')}
          description={t('letter_spacing.description')}
          setting="letterSpacing"
          options={[
            { value: 'normal', label: t('spacing.normal') },
            { value: 'wide', label: t('spacing.wide') },
            { value: 'wider', label: t('spacing.wider') },
          ]}
        />
        <RadioRow
          label={t('word_spacing.label')}
          description={t('word_spacing.description')}
          setting="wordSpacing"
          options={[
            { value: 'normal', label: t('spacing.normal') },
            { value: 'wide', label: t('spacing.wide') },
          ]}
        />
        <RadioRow
          label={t('paragraph_spacing.label')}
          description={t('paragraph_spacing.description')}
          setting="paragraphSpacing"
          options={[
            { value: 'normal', label: t('spacing.normal') },
            { value: 'wide', label: t('spacing.wide') },
          ]}
        />
        <RadioRow
          label={t('reading_width.label')}
          description={t('reading_width.description')}
          setting="readingWidth"
          options={[
            { value: 'full', label: t('reading_width.full') },
            { value: 'centered', label: t('reading_width.centered') },
            { value: 'comfortable', label: t('reading_width.comfortable') },
          ]}
        />
        <ToggleRow label={t('reading_mask.label')} description={t('reading_mask.description')} setting="readingMask" />
        <LinkRow label={tLinks('text.label')} description={tLinks('text.description')} button={tRoot('settings.tabs.appearance')} onClick={() => goToSettings('appearance', 'text')} />
      </SettingsSection>

      <SettingsSection id="contrast" title={t('sections.contrast')}>
        <RadioRow
          label={t('contrast.label')}
          description={t('contrast.description')}
          setting="contrast"
          options={[
            { value: 'system', label: t('system') },
            { value: 'more', label: t('contrast.more') },
            { value: 'normal', label: t('contrast.normal') },
          ]}
        />
        <SettingItem label={t('transparency.label')} description={t('transparency.description')}>
          {systemToggle('reduceTransparency')}
        </SettingItem>
        <ToggleRow label={t('underline_links.label')} description={t('underline_links.description')} setting="underlineLinks" />
        <ToggleRow label={t('color_names.label')} description={t('color_names.description')} setting="showColorNames" />
        <ToggleRow label={t('cvd_palette.label')} description={t('cvd_palette.description')} setting="colorBlindPalette" />
        <LinkRow label={t('theme_link.label')} description={t('theme_link.description')} button={t('theme_link.button')} onClick={() => goToSettings('appearance', 'theme')} />
        <LinkRow label={tLinks('light_mode.label')} description={tLinks('light_mode.description')} button={tRoot('settings.tabs.reading')} onClick={() => goToSettings('reading', 'display')} />
      </SettingsSection>

      <SettingsSection id="motion" title={t('sections.motion')}>
        <SettingItem label={t('reduce_motion.label')} description={t('reduce_motion.description')}>
          {systemToggle('reduceMotion')}
        </SettingItem>
        <SettingItem label={t('pause_images.label')} description={t('pause_images.description')}>
          {systemToggle('pauseAnimatedImages')}
        </SettingItem>
      </SettingsSection>

      <SettingsSection id="keyboard" title={t('sections.keyboard')}>
        {!isSettingHidden('singleKeyShortcuts') && (
          <ToggleRow label={t('single_key_shortcuts.label')} description={t('single_key_shortcuts.description')} setting="singleKeyShortcuts" locked={isSettingLocked('singleKeyShortcuts')} />
        )}
        <SettingItem label={t('shortcut_list.label')} description={t('shortcut_list.description')}>
          <Button variant="outline" size="sm" onClick={openKeyboardShortcuts}>
            <Keyboard className="w-4 h-4 me-1" />
            {t('shortcut_list.button')}
          </Button>
        </SettingItem>
        <RadioRow
          label={t('focus_ring.label')}
          description={t('focus_ring.description')}
          setting="focusRing"
          options={[
            { value: 'off', label: t('focus_ring.off') },
            { value: 'normal', label: t('focus_ring.normal') },
            { value: 'thick', label: t('focus_ring.thick') },
            { value: 'extra', label: t('focus_ring.extra') },
          ]}
        />
        <SettingItem label={t('focus_always.label')} description={t('focus_always.description')}>
          {/* Off draws no outline, after a click or otherwise. */}
          <ToggleSwitch checked={settings.focusAlwaysVisible} onChange={(checked) => set('focusAlwaysVisible', checked)} disabled={settings.focusRing === 'off'} />
        </SettingItem>
      </SettingsSection>

      <SettingsSection id="pointer" title={t('sections.pointer')}>
        <SettingItem label={t('large_targets.label')} description={t('large_targets.description')}>
          {systemToggle('largeTargets')}
        </SettingItem>
        <ToggleRow label={t('large_cursor.label')} description={t('large_cursor.description')} setting="largeCursor" />
        <ToggleRow label={t('open_on_hover.label')} description={t('open_on_hover.description')} setting="openOnHover" />
        <ToggleRow label={t('row_action_button.label')} description={t('row_action_button.description')} setting="showRowActionButton" />
        <ToggleRow label={t('native_scrollbars.label')} description={wordingFor({ app: tWords('scrollbars_app'), browser: t('native_scrollbars.description') })} setting="nativeScrollbars" />
        <LinkRow label={t('row_actions_link.label')} description={t('row_actions_link.description')} button={t('row_actions_link.button')} onClick={() => goToSettings('message_list', 'actions')} />
        {calendarShown && (
          <LinkRow label={tLinks('calendar.label')} description={tLinks('calendar.description')} button={tRoot('settings.tabs.calendar')} onClick={() => goToSettings('calendar')} />
        )}
      </SettingsSection>

      <SettingsSection id="mail" title={t('sections.mail')}>
        <RadioRow
          label={t('mail_view.label')}
          description={t('mail_view.description')}
          setting="mailViewMode"
          options={[
            { value: 'html', label: t('mail_view.html') },
            { value: 'plain', label: t('mail_view.plain') },
          ]}
        />
        <SettingItem label={t('mail_text_size.label')} description={t('mail_text_size.description')}>
          <Select
            value={String(settings.mailTextScale)}
            onChange={(value) => set('mailTextScale', Number(value))}
            options={MAIL_TEXT_SCALES.map((scale) => ({
              value: String(scale),
              label: scale === 0 ? t('mail_text_size.follow') : percentLabel(scale, locale),
            }))}
          />
        </SettingItem>
        <SettingItem label={t('mail_min_font_size.label')} description={t('mail_min_font_size.description')}>
          <Select
            value={String(settings.mailMinFontSize)}
            onChange={(value) => set('mailMinFontSize', Number(value))}
            options={MAIL_MIN_FONT_SIZES.map((size) => ({
              value: String(size),
              label: size === 0 ? t('mail_min_font_size.none') : t('mail_min_font_size.px', { size }),
            }))}
          />
        </SettingItem>
        <SettingItem label={t('mail_override.label')} description={t('mail_override.description')}>
          <Select
            value={settings.mailOverrideStyles}
            onChange={(value) => set('mailOverrideStyles', value)}
            options={[
              { value: 'never', label: t('mail_override.never') },
              { value: 'high-contrast', label: t('mail_override.high_contrast') },
              { value: 'always', label: t('mail_override.always') },
            ]}
          />
        </SettingItem>
        <ToggleRow label={t('mail_fit_width.label')} description={t('mail_fit_width.description')} setting="mailFitWidth" />
        <SettingItem label={t('read_aloud_rate.label')} description={t('read_aloud_rate.description')}>
          <RadioGroup
            value={String(settings.readAloudRate)}
            onChange={(value) => set('readAloudRate', Number(value))}
            options={READ_ALOUD_RATES.map((rate) => ({ value: String(rate), label: `${rate}×` }))}
          />
        </SettingItem>
        <SettingItem label={t('read_aloud_voice.label')} description={wordingFor({ app: tWords('voice_app'), browser: t('read_aloud_voice.description') })}>
          <Select
            value={settings.readAloudVoice}
            onChange={(value) => set('readAloudVoice', value)}
            options={readAloudVoiceOptions}
          />
        </SettingItem>
        {!isSettingHidden('composeFontFamily') && (
        <SettingItem label={t('compose_font.label')} description={t('compose_font.description')} locked={isSettingLocked('composeFontFamily')}>
          <Select
            value={settings.composeFontFamily}
            onChange={(value) => set('composeFontFamily', value)}
            options={[
              { value: '', label: t('compose_font.default') },
              { value: 'sans-serif', label: t('compose_font.sans') },
              { value: 'serif', label: t('compose_font.serif') },
              { value: 'monospace', label: t('compose_font.mono') },
              ...COMPOSE_FONTS.map(({ name, stack }) => ({ value: stack, label: name })),
            ]}
          />
        </SettingItem>
        )}
        {!isSettingHidden('composeFontSize') && (
        <SettingItem label={t('compose_size.label')} description={t('compose_size.description')} locked={isSettingLocked('composeFontSize')}>
          <Select
            value={settings.composeFontSize}
            onChange={(value) => set('composeFontSize', value)}
            options={[
              { value: '', label: t('compose_size.default') },
              // "14 px", as the smallest-text list above writes it, not "14px".
              ...COMPOSE_FONT_SIZES.map((size) => ({ value: size, label: t('mail_min_font_size.px', { size: parseInt(size, 10) }) })),
            ]}
          />
        </SettingItem>
        )}
        <LinkRow label={tLinks('list.label')} description={tLinks('list.description')} button={tRoot('settings.tabs.message_list')} onClick={() => goToSettings('message_list', 'display')} />
        <LinkRow label={tLinks('reading.label')} description={tLinks('reading.description')} button={tRoot('settings.tabs.reading')} onClick={() => goToSettings('reading', 'opening')} />
      </SettingsSection>

      <SettingsSection id="timing" title={t('sections.timing')}>
        <SettingItem label={t('toast_duration.label')} description={t('toast_duration.description')} locked={isSettingLocked('toastDuration')}>
          <Select
            value={String(settings.toastDuration)}
            onChange={(value) => set('toastDuration', Number(value))}
            options={toastOptions}
          />
        </SettingItem>
        {!isSettingHidden('sendConfirmation') && (
          <ToggleRow label={t('confirm_send.label')} description={t('confirm_send.description')} setting="sendConfirmation" locked={isSettingLocked('sendConfirmation')} />
        )}
        {!isSettingHidden('confirmDelete') && (
          <ToggleRow label={t('confirm_delete.label')} description={t('confirm_delete.description')} setting="confirmDelete" locked={isSettingLocked('confirmDelete')} />
        )}
        {!isSettingHidden('confirmArchive') && (
          <ToggleRow label={t('confirm_archive.label')} description={t('confirm_archive.description')} setting="confirmArchive" locked={isSettingLocked('confirmArchive')} />
        )}
        <LinkRow label={t('send_warnings_link.label')} description={tLinks('send_warnings_description')} button={t('send_warnings_link.button')} onClick={() => goToSettings('composing', 'sending')} />
        <LinkRow label={tLinks('bulk_delete.label')} description={tLinks('bulk_delete.description')} button={tRoot('settings.tabs.message_list')} onClick={() => goToSettings('message_list', 'delete')} />
      </SettingsSection>

      <SettingsSection id="alerts" title={t('sections.alerts')}>
        <ToggleRow label={t('visual_alerts.label')} description={wordingFor({ app: tWords('visual_alerts_app'), browser: t('visual_alerts.description') })} setting="visualAlerts" />
        <RadioRow
          label={t('unread_counts.label')}
          description={t('unread_counts.description')}
          setting="unreadCountStyle"
          options={[
            { value: 'count', label: t('unread_counts.count') },
            { value: 'dot', label: t('unread_counts.dot') },
            { value: 'hidden', label: t('unread_counts.hidden') },
          ]}
        />
        {/* The switch is on Notifications, next to quiet hours (settings-p3-6). */}
        <LinkRow label={tWords('dnd_title')} description={wordingFor({ app: tWords('dnd_link_app'), browser: tWords('dnd_link_browser') })} button={tRoot('settings.tabs.notifications')} onClick={() => goToSettings('notifications', 'pause')} />
        <LinkRow label={tLinks('sounds.label')} description={wordingFor({ app: tWords('sounds_link_app'), browser: tLinks('sounds.description') })} button={tRoot('settings.tabs.notifications')} onClick={() => goToSettings('notifications', 'sound')} />
      </SettingsSection>

      <SettingsSection id="screen-readers" title={t('sections.screen_readers')}>
        <ToggleRow label={t('announce_new_mail.label')} description={t('announce_new_mail.description')} setting="announceNewMail" />
        <ToggleRow label={t('announce_preview.label')} description={t('announce_preview.description')} setting="announceRowPreview" />
        <ToggleRow label={t('simple_mode.label')} description={t('simple_mode.description')} setting="simpleMode" />
        {settings.simpleMode && (
          <SettingItem nested label={t('simple_mode_paged.label')} description={t('simple_mode_paged.description')}>
            <ToggleSwitch checked={settings.simpleModePagedList} onChange={(checked) => set('simpleModePagedList', checked)} />
          </SettingItem>
        )}
      </SettingsSection>

      <SettingsSection id="reset" title={t('reset.title')}>
        <SettingItem label={t('reset.label')} description={t('reset.description')}>
          <div className="flex flex-col items-end gap-1">
            <Button variant="outline" size="sm" onClick={resetAll}>{t('reset.button')}</Button>
            <p role="status" className="text-xs text-muted-foreground">{resetDone ? t('reset.done') : ''}</p>
          </div>
        </SettingItem>
      </SettingsSection>
    </div>
  );
}
