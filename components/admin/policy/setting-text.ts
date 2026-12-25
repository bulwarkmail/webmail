'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { CATEGORY_LABEL_KEYS, type RestrictionKeyDef } from '@/lib/admin/restriction-keys';
import { settingOption, type PolicySettingOption } from '@/lib/admin/policy-settings';

/**
 * The words the admin panel shows for the settings it locks and presets, in
 * the admin's language. lib/admin/restriction-keys.ts and
 * lib/admin/policy-settings.ts keep the ids and name the messages; a setting
 * is called what users see in their own settings wherever they have it.
 */
export interface SettingText {
  name: (setting: { label: string; labelKey?: string }) => string;
  /** What locking or hiding the setting does, for the admin. */
  description: (def: RestrictionKeyDef) => string | undefined;
  category: (id: string) => string;
  group: (setting: { group?: string; groupKey?: string }) => string | undefined;
  option: (option: PolicySettingOption) => string;
  /** "On", "Large", "20 seconds": a value as the admin reads it. */
  value: (key: string, value: unknown) => string;
}

export function useSettingText(): SettingText {
  const t = useTranslations();
  return useMemo(() => {
    const option = (o: PolicySettingOption) => (o.labelKey ? t(o.labelKey, o.labelValues) : o.label);
    // A description that names one of the setting's values ('Untick "{value}"')
    // names it as the checkbox next to it does.
    const descriptionValues = (def: RestrictionKeyDef) => def.descriptionValues && Object.fromEntries(
      Object.entries(def.descriptionValues).map(([name, value]) => {
        const match = settingOption(def.key, value);
        return [name, match ? option(match) : value];
      }),
    );
    return {
      name: (setting) => (setting.labelKey ? t(setting.labelKey) : setting.label),
      description: (def) => (def.descriptionKey ? t(def.descriptionKey, descriptionValues(def)) : def.description),
      category: (id) => (CATEGORY_LABEL_KEYS[id] ? t(CATEGORY_LABEL_KEYS[id]) : id),
      group: (setting) => (setting.groupKey ? t(setting.groupKey) : setting.group),
      option,
      value: (key, value) => {
        const match = settingOption(key, value);
        if (match) return option(match);
        if (typeof value === 'boolean') return t(value ? 'admin.common.on' : 'admin.common.off');
        if (value === '' || value === undefined) return t('admin.restrictions.value_not_set');
        return String(value);
      },
    };
  }, [t]);
}
