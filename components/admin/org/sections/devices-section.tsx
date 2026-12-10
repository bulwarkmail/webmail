'use client';

import { AlertTriangle } from '@/components/icons';
import { SettingItem, SettingsSection, ToggleSwitch } from '@/components/settings/settings-section';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';
import { warningNoteClass } from '@/components/admin/config-items';

const DOCS_URL = 'https://bulwarkmail.org/docs/guides/organisation/device-policies';

type DeviceKey = 'noDownloads' | 'noExport' | 'noPrint' | 'noInstallPrompt' | 'noNotificationPrompt' | 'pushWithoutContent' | 'watermark';

interface DeviceField {
  key: DeviceKey;
  label: string;
  description: string;
}

export const DEVICE_FIELDS: DeviceField[] = [
  {
    key: 'noDownloads',
    label: 'No downloads',
    description: 'Attachments and files open in the preview only, in mail and in Files.',
  },
  {
    key: 'noExport',
    label: 'No export',
    description: 'No saving messages as .eml, View source or exporting folders. Contacts and events can still be exported.',
  },
  {
    key: 'noPrint',
    label: 'No printing',
    description: 'Hides every Print button. Ctrl+P prints a page that says printing is off.',
  },
  {
    key: 'noInstallPrompt',
    label: 'No install prompt',
    description: 'Bulwark doesn’t offer to install itself as an app.',
  },
  {
    key: 'noNotificationPrompt',
    label: 'No notification prompt',
    description: 'People can still turn notifications on in Settings.',
  },
  {
    key: 'pushWithoutContent',
    label: 'Push without sender and subject',
    description: 'Browser notifications say only “New mail”. The mobile app isn’t covered yet.',
  },
  {
    key: 'watermark',
    label: 'Watermark',
    description: 'The user’s address and the date across messages, previews and printouts.',
  },
];

const onOff = (on: boolean) => (on ? 'on' : 'off');

/**
 * Organisation > Devices (enterprise pack item 13): the switches of
 * policy.json `organisation.devices`, each off by default and scoped. A
 * message's own account decides; where there is none (the install prompt,
 * Ctrl+P) the strictest account signed in decides.
 */
export function DevicesSection({ draft }: { draft: OrgPolicyDraft }) {
  const nav = useAdminNavText();
  return (
    <SettingsSection
      id="devices"
      title={nav.section('org-devices', 'devices')}
      description="Make it harder to copy mail out of Bulwark."
    >
      <div className={warningNoteClass} data-testid="org-devices-warning">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <p>
          These don&apos;t stop screenshots, other mail apps or the browser&apos;s developer tools. Most are only checked
          in the browser.{' '}
          <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className={docsLinkClass}>
            What each switch covers
          </a>
        </p>
      </div>

      {DEVICE_FIELDS.map((field) => {
        const { value, own, everyone } = draft.orgValue('devices', field.key);
        return (
          <SettingItem key={field.key} label={field.label} description={field.description}>
            <div className="flex flex-col items-start gap-1 sm:items-end">
              <ToggleSwitch checked={value} onChange={(v) => draft.setOrgValue('devices', field.key, v)} testId={`org-devices-${field.key}`} />
              <InheritNote draft={draft} own={own} everyone={onOff(everyone)} onReset={() => draft.clearOrgValue('devices', field.key)} />
            </div>
          </SettingItem>
        );
      })}

    </SettingsSection>
  );
}
