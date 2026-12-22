"use client";

import { useTranslations } from 'next-intl';
import { useSettingsStore } from '@/stores/settings-store';
import { usePolicyStore } from '@/stores/policy-store';
import { START_APPS, type StartApp } from '@/stores/settings-state';
import { useBuiltInAppsShown } from '@/hooks/use-built-in-apps-shown';
import { useProInterfaceActive } from '@/components/pro/pro-interface-redirect';
import { SettingsSection, SettingItem, Select, ToggleSwitch } from './settings-section';
import { LanguageSettings } from './language-settings';
import { ProtocolHandlerSettings } from './protocol-handler-settings';
import { useTour } from '@/components/tour/tour-provider';
import { Button } from '@/components/ui/button';
import { Play } from '@/components/icons';
import { IS_LITE } from '@/lib/lite';

/**
 * The General page: language and time, the app that opens at start (#2164),
 * which links the browser hands to
 * Bulwark (the former Default apps tab; its handler routes do not exist in
 * the static Lite build, and the desktop app has its own "Default mail app"
 * row on the Desktop app page instead), and the getting-started tour.
 * Settings reorg 2026-11-05: the app lock went to Privacy & security, the
 * desktop app's rows to Desktop app, its updates to About & updates and the
 * developer tools to Troubleshooting.
 */
export function GeneralSettings({ supportsCalendar }: { supportsCalendar: boolean }) {
  const tTour = useTranslations('tour');
  const tStart = useTranslations('settings.start_app');
  const { showOnboardingOnNewDevices, startApp, updateSetting } = useSettingsStore();
  const appsShown = useBuiltInAppsShown();
  // The Pro interface opens its own tabs at start.
  const proActive = useProInterfaceActive();
  const { isSettingLocked, isSettingHidden } = usePolicyStore();
  const { startTour, resetTourCompletion } = useTour();

  return (
    <div className="space-y-8">
      <LanguageSettings />

      {!proActive && !isSettingHidden('startApp') && (
      <SettingsSection id="start-app" title={tStart('title')}>
        <SettingItem label={tStart('label')} description={tStart('description')} locked={isSettingLocked('startApp')}>
          <Select
            value={startApp}
            onChange={(value) => updateSetting('startApp', value as StartApp)}
            // Apps that are not shown are left out, unless already chosen (Mail opens then).
            options={START_APPS.filter((app) => app === 'mail' || app === startApp || appsShown[app])
              .map((app) => ({ value: app, label: tStart(app) }))}
          />
        </SettingItem>
      </SettingsSection>
      )}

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
