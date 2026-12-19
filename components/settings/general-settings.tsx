"use client";

import { useTranslations } from 'next-intl';
import { useSettingsStore } from '@/stores/settings-store';
import { usePolicyStore } from '@/stores/policy-store';
import { SettingsSection, SettingItem, ToggleSwitch } from './settings-section';
import { LanguageSettings } from './language-settings';
import { ProtocolHandlerSettings } from './protocol-handler-settings';
import { useTour } from '@/components/tour/tour-provider';
import { Button } from '@/components/ui/button';
import { Play } from '@/components/icons';
import { IS_LITE } from '@/lib/lite';

/**
 * The General page: language and time, which links the browser hands to
 * Bulwark (the former Default apps tab; its handler routes do not exist in
 * the static Lite build, and the desktop app has its own "Default mail app"
 * row on the Desktop app page instead), and the getting-started tour.
 * Settings reorg 2026-11-05: the app lock went to Privacy & security, the
 * desktop app's rows to Desktop app, its updates to About & updates and the
 * developer tools to Troubleshooting.
 */
export function GeneralSettings({ supportsCalendar }: { supportsCalendar: boolean }) {
  const tTour = useTranslations('tour');
  const { showOnboardingOnNewDevices, updateSetting } = useSettingsStore();
  const { isSettingLocked, isSettingHidden } = usePolicyStore();
  const { startTour, resetTourCompletion } = useTour();

  return (
    <div className="space-y-8">
      <LanguageSettings />

      {!IS_LITE && <ProtocolHandlerSettings supportsCalendar={supportsCalendar} />}

      <SettingsSection id="tour" title={tTour('settings_section')}>
        <SettingItem label={tTour('restart_title')} description={tTour('restart_desc')}>
          <Button
            variant="outline"
            size="sm"
            onClick={() => { resetTourCompletion(); startTour(); }}
            className="text-xs h-7"
          >
            <Play className="w-3.5 h-3.5 me-1" />
            {tTour('restart_button')}
          </Button>
        </SettingItem>

        {!isSettingHidden('showOnboardingOnNewDevices') && (
        <SettingItem label={tTour('show_on_new_devices_title')} description={tTour('show_on_new_devices_desc')} locked={isSettingLocked('showOnboardingOnNewDevices')} advanced>
          <ToggleSwitch
            checked={showOnboardingOnNewDevices}
            onChange={(checked) => updateSetting('showOnboardingOnNewDevices', checked)}
          />
        </SettingItem>
        )}
      </SettingsSection>
    </div>
  );
}
