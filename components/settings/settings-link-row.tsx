"use client";

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { ChevronRight } from '@/components/icons';
import { SettingItem } from './settings-section';

/** Opens another settings page (and section) the way deep links do. */
export function goToSettings(tab: string, section?: string) {
  window.dispatchEvent(new CustomEvent('settings-tab-change', { detail: section ? { tab, section } : tab }));
}

/**
 * A row that only points to the page holding a setting now, so people who
 * look for it in the old place still find it (one setting, one place).
 */
export function SettingsLinkRow({ label, description, button, onClick }: { label: string; description: string; button: string; onClick: () => void }) {
  return (
    <SettingItem label={label} description={description}>
      <Button variant="outline" size="sm" onClick={onClick}>
        {button}
        <ChevronRight className="w-4 h-4 ms-1" />
      </Button>
    </SettingItem>
  );
}

/** The link to Privacy on the pages these settings came from. */
export function PrivacyLinkRow({ topic }: { topic: 'images' | 'receipts' | 'senders' }) {
  const t = useTranslations('uxs_structure.privacy_links');
  const tReorg = useTranslations('settings_reorg');
  return (
    <SettingsLinkRow
      label={t(`${topic}_label`)}
      description={tReorg('privacy_link_description')}
      button={tReorg('tabs.privacy')}
      onClick={() => goToSettings('privacy', topic)}
    />
  );
}
