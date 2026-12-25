import { useIsDesktop, useMediaQuery } from '@/hooks/use-media-query';
import { usePolicyStore } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';
import type { InterfaceLayout } from '@/stores/settings-state';

/** Tabs are a setting of their own (`proInterface`), since they are on this device alone. To the user they are the third layout. */
export type InterfaceChoice = InterfaceLayout | 'tabs';

/** Their texts: `settings.appearance.interface_layout.<key>` and `layout_preview.<key>_description`. */
export const INTERFACE_LAYOUT_KEYS: Record<InterfaceChoice, string> = {
  default: 'default',
  'mountain-view': 'mountain_view',
  tabs: 'tabs',
};

/** Which interface layouts there are to choose from here, and the one in use: for Settings and the desktop app's first run. */
export function useInterfaceLayoutChoice() {
  const interfaceLayout = useSettingsStore((s) => s.interfaceLayout);
  const proInterface = useSettingsStore((s) => s.proInterface);
  const updateSetting = useSettingsStore((s) => s.updateSetting);
  const { isSettingLocked, isSettingHidden } = usePolicyStore();
  const layoutLocked = isSettingLocked('interfaceLayout');
  const tabsLocked = isSettingLocked('proInterface');
  // Tabs need a desktop's width: a narrower window says so, a phone doesn't have them. An
  // operator can turn them off, or on for everybody.
  const narrow = !useIsDesktop();
  const touch = useMediaQuery('(pointer: coarse)');
  const tabsOffered = !(narrow && touch) && !isSettingHidden('proInterface') && !(tabsLocked && !proInterface);
  const choice: InterfaceChoice = tabsOffered && proInterface ? 'tabs' : interfaceLayout;
  const choices = (Object.keys(INTERFACE_LAYOUT_KEYS) as InterfaceChoice[]).filter((value) => value === choice
    || (value === 'tabs' ? tabsOffered : !layoutLocked && !(tabsLocked && proInterface)));
  return {
    choice,
    choices,
    narrow,
    locked: choices.length === 1 && (layoutLocked || tabsLocked),
    hidden: isSettingHidden('interfaceLayout'),
    setLayout: (value: InterfaceLayout) => updateSetting('interfaceLayout', value),
    setTabs: (on: boolean) => { if (on !== proInterface && tabsOffered) updateSetting('proInterface', on); },
  };
}
